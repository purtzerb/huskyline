import {execFile} from 'node:child_process';
import {mkdir, open, readFile, readdir, rename, statfs, writeFile} from 'node:fs/promises';
import {cpus, totalmem} from 'node:os';
import {join} from 'node:path';
import {heldByOmp} from './agents.mjs';
import {ternSessions} from './chats.mjs';
import {expectedWork} from './expected.mjs';
import {FSEVENTS_FILE} from './fsevents.mjs';
import {limitOf, listQueue, nextIn, RULES} from './heavy.mjs';
import {diskRoom, listNeeds, parseFree} from './heavy-needs.mjs';
import {limitLines, limitProblems, MEASURE_EVERY, readShares} from './limits.mjs';
import {WATCHMAN_STUCK} from './watchman.mjs';
import {isMounted, WORK_DISK_SEEN, workDiskProblems} from './work-disk.mjs';
import {describeGroups, emptyMemory, findProblems, groupProcesses, guardKills, IDLE_SERVER, kindOf, listeners, roomFor} from './machine.mjs';
import {readLimits} from './gemini.mjs';
import {DATA_DIR, feature, HOME, program, run} from './util.mjs';

/**
 * Takes the samples, keeps a day of them and says what they show. One `ps` and a few kernel counters each minute; ports,
 * simulators, chats and `top` every fifth, `top` also when memory is short. Memory is what `top` calls it, the
 * `phys_footprint`: `ps` leaves out what is compressed or swapped out.
 */

const MINUTE = 60_000;
const EVERY = MINUTE;
const SLOWLY = 5;
const DAY = 24 * 60 * MINUTE;
/** So many new programs since `top` was asked, and it is asked again. */
const MANY = 100;
/** How often `fseventsd` is noted, and for how long. A little under, so that a look that comes early still counts. */
const FSEVENTS_EVERY = 15 * MINUTE - EVERY / 2;
const FSEVENTS_KEPT = 7 * DAY;
const GUARD_LOG = join(HOME, 'Library/Logs/runaway-guard.log');
/** Where Simdeck says which devices are in use and whose they are. */
const SIMDECK = join(HOME, '.local/state/simdeck/status.json');
/** It writes every 10 s; an older file is from one that no longer runs. */
const SIMDECK_FRESH = MINUTE;
const OMP = program('omp');
/** Claude's limits are asked of the account, without a model, every fifteen minutes. */
const LIMITS_EVERY = 15;
/** A heavy job that waits this long for memory with nothing before it is told. */
const STARVED = 10 * MINUTE;
/** Nothing runs and the one whose turn it is does not start: a job asks every few seconds. */
const STILL = 3 * MINUTE;

const seconds = text => text.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
const elapsed = text => {
  const [rest, days] = text.split('-').reverse();
  return (Number(days ?? 0) * 86_400 + seconds(rest)) * 1000;
};

/** `ps -Aww -o pid=,ppid=,state=,rss=,time=,etime=,command=`, with each process's share of a core since the last look. */
export const parseProcesses = (ps, before = new Map(), ms = EVERY) => ps.split('\n').flatMap(line => {
  const [, pid, ppid, state, rss, time, etime, command] = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+([\d:.-]+)\s+([\d:.-]+)\s+(.*)$/) ?? [];
  if (!command) return [];
  const used = seconds(time);
  const age = elapsed(etime);
  const last = before.get(Number(pid));
  // One not seen before is taken at its average since it started.
  const cpu = last !== undefined && used >= last ? ((used - last) * 1000 * 100) / ms : (used * 1000 * 100) / Math.max(age, 1000);
  return [{pid: Number(pid), ppid: Number(ppid), state, memory: Number(rss) * 1024, used, age, cpu, command}];
});

/** `top -stats pid,mem,ports`: memory with what is compressed or swapped out, which `ps` leaves out. */
export const parseTop = text => new Map(text.split('\n').flatMap(line => {
  const [, pid, number, unit] = line.match(/^\s*(\d+)\*?\s+([\d.]+)([KMGT])[+-]?(?:\s+\d+[+-]?)?\s*$/) ?? [];
  return pid ? [[Number(pid), Number(number) * 1024 ** ('KMGT'.indexOf(unit) + 1)]] : [];
}));

/** The Mach ports of one process in the same listing: each program that follows file events holds some at `fseventsd`. */
export const topPorts = (text, pid) => Number(text.match(new RegExp(`^\\s*${pid}\\*?\\s+\\S+\\s+(\\d+)`, 'm'))?.[1] ?? NaN);

export const parsePorts = (listening, netstat) => {
  const used = new Set(netstat.split('\n').flatMap(l => {
    const port = l.match(/^tcp\S*\s+\d+\s+\d+\s+\S+\.(\d+)\s+\S+\s+ESTABLISHED/)?.[1];
    return port ? [Number(port)] : [];
  }));
  const ports = {};
  let pid;
  for (const line of listening.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n') {
      const port = Number(line.match(/:(\d+)$/)?.[1]);
      if (!port) continue;
      ports[pid] ??= {listening: true, connected: false};
      ports[pid].connected ||= used.has(port);
    }
  }
  return ports;
};

const number = (text, pattern) => Number(text.match(pattern)?.[1] ?? NaN);

export const parseSystem = ({sysctl, iostat, ioreg, disk, processes, vmstat = ''}) => {
  // Run with `-C -d`, the last three columns are the processor's: user, system, idle.
  const id = Number(iostat.trim().split('\n').at(-1).trim().split(/\s+/).at(-1));
  return {
    cpuIdle: id,
    pressure: number(sysctl, /memorystatus_vm_pressure_level:\s*(\d+)/) || 1,
    available: number(sysctl, /memorystatus_level:\s*(\d+)/),
    ...(vmstat && {free: parseFree(vmstat), swapped: number(vmstat, /Swapins:\s+(\d+)/) + number(vmstat, /Swapouts:\s+(\d+)/)}),
    swapUsed: number(sysctl, /used = ([\d.]+)M/) * 1024 ** 2,
    load: number(sysctl, /loadavg: \{ ([\d.]+)/),
    written: [...ioreg.matchAll(/"Bytes \(Write\)"=(\d+)/g)].reduce((sum, m) => sum + Number(m[1]), 0),
    diskFree: disk.bavail * disk.bsize,
    // Waiting on the disk or on memory being paged in: the closest this system gives to disk wait.
    waiting: processes.filter(p => p.state.startsWith('U')).length,
  };
};

const cwdsOf = async pids => {
  const cwds = {};
  if (!pids.length) return cwds;
  const out = await run('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-p', pids.join(), '-Fpn'], {allowFailure: true});
  let pid;
  for (const line of out.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n') cwds[pid] = line.slice(1);
  }
  return cwds;
};

const readJson = async (file, empty) => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return empty;
  }
};

/** `omp usage --json`, down to what is needed: how much of each window is used. */
export const parseLimits = text => (JSON.parse(text).reports ?? []).filter(r => r.provider === 'anthropic').flatMap(r => {
  const account = (r.metadata?.email ?? r.email ?? r.account?.email ?? 'Claude').split('@')[0];
  return r.limits.filter(l => l.amount?.used !== undefined && !/fable/.test(l.id))
    .map(l => ({id: `${account} ${l.window.label}`, used: l.amount.used, resetsAt: l.window.resetsAt, lasts: l.window.durationMs}));
});

/** The same for the Antigravity account that `huskyline gemini` runs on. */
export const antigravityLimits = limits => limits.map(l => ({
  id: `Antigravity ${/claude|gpt/i.test(l.group) ? 'Claude and GPT' : 'Gemini'} ${l.window}`,
  used: 100 - l.percent, resetsAt: l.resetsAt, lasts: l.window === 'weekly' ? 7 * 24 * 60 * MINUTE : 5 * 60 * MINUTE,
}));

/** A new reading, with the last one kept for a source that could not be read this time. */
export const mergeLimits = (read, last = []) => {
  const source = l => l.id.startsWith('Antigravity ');
  return [...read, ...last.filter(l => !read.some(r => source(r) === source(l)))];
};

/** How fast each limit goes, from what was read over the last hours, and when it would run out at that rate. */
export const limitRates = (history, now) => {
  const latest = history.at(-1);
  if (!latest) return [];
  return latest.limits.map(limit => {
    // Only the same window: after a reset the count starts over.
    const seen = history.filter(h => now - h.at <= 3 * 60 * MINUTE).flatMap(h => h.limits.filter(l => l.id === limit.id && l.resetsAt === limit.resetsAt).map(l => ({at: h.at, used: l.used})));
    const hours = seen.length > 1 ? (seen.at(-1).at - seen[0].at) / (60 * MINUTE) : 0;
    const perHour = hours >= 0.4 ? Math.max(0, (seen.at(-1).used - seen[0].used) / hours) : null;
    const left = perHour > 0 ? (100 - limit.used) / perHour : null;
    return {
      name: limit.id, used: limit.used, resetsAt: limit.resetsAt,
      perHour: perHour === null ? null : Math.round(perHour * 10) / 10,
      ...(left !== null && now + left * 60 * MINUTE < limit.resetsAt && {runsOutAt: Math.round(now + left * 60 * MINUTE)}),
    };
  });
};

const SESSION_ID = /^[\da-f-]{36}$/;

/**
 * The session each of these processes carries in its environment. The environment holds secrets, so its text never
 * leaves this function: only the three session values are read from it, only ids and an agent's name of the expected
 * shape come out, and a failure says nothing, as an error would carry the output along.
 */
export const sessionsOf = (pids, exec = execFile) => new Promise(done => {
  const read = text => Object.fromEntries(text.split('\n').flatMap(line => {
    const pid = line.match(/^\s*(\d+)\s/)?.[1];
    if (!pid) return [];
    const value = name => line.match(new RegExp(` ${name}=([^ ]+)`))?.[1];
    const claude = value('CLAUDE_CODE_SESSION_ID');
    if (claude && SESSION_ID.test(claude)) return [[pid, {chat: claude}]];
    const id = value('PI_SESSION_ID');
    if (!id || !SESSION_ID.test(id)) return [];
    // An agent's file lies in a folder named after its chat's: …/<when>_<chat id>/<Name>.jsonl
    const [, chat, agent] = line.match(/ PI_SESSION_FILE=\S*?_([\da-f-]{36})\/([\w.-]+)\.jsonl(?= |$)/) ?? [];
    return [[pid, chat ? {chat, agent} : {chat: id}]];
  }));
  try {
    exec('/bin/ps', ['-Eww', '-o', 'pid=,command=', '-p', pids.join()], {env: {LC_ALL: 'C'}, maxBuffer: 16 * 1024 * 1024}, (error, stdout) => {
      try {
        // `ps` fails when one of them has gone meanwhile, and still tells about the others.
        done(read(String(stdout ?? '')));
      } catch {
        done({});
      }
    });
  } catch {
    done({});
  }
});

/** A chat's title and whether a running omp holds it, for the ids that processes name. Unknown ones are left out. */
const createChats = () => {
  const files = new Map();
  let lease = {ids: '', at: 0, held: null};
  return async ids => {
    if (!ids.length) return {};
    const root = join(HOME, '.omp/agent/sessions');
    if (ids.some(id => !files.has(id))) {
      for (const folder of await readdir(root).catch(() => [])) {
        for (const name of await readdir(join(root, folder)).catch(() => [])) {
          const id = name.endsWith('.jsonl') && name.slice(0, -6).split('_').at(-1);
          if (ids.includes(id)) files.set(id, join(root, folder, name));
        }
      }
    }
    const mine = ids.filter(id => files.has(id)).sort();
    // Asking omp starts a program, so it is asked again only for new chats or every few minutes.
    if (mine.length && (lease.ids !== mine.join() || Date.now() - lease.at > SLOWLY * MINUTE)) {
      lease = {ids: mine.join(), at: Date.now(), held: await heldByOmp(mine).catch(() => null)};
    }
    const {held} = lease;
    const known = {};
    for (const id of mine) {
      const handle = await open(files.get(id)).catch(() => null);
      if (!handle) continue;
      const {buffer, bytesRead} = await handle.read(Buffer.alloc(16_384), 0, 16_384, 0).finally(() => handle.close());
      const entries = buffer.toString('utf8', 0, bytesRead).split('\n').flatMap(line => {
        try {
          return [JSON.parse(line)];
        } catch {
          return []; // cut off
        }
      });
      // As the list of chats takes it: a later name, else the one it was opened with.
      const title = entries.find(e => e.type === 'title')?.title || entries.find(e => e.type === 'session')?.title;
      known[id] = {title, ...(held && {open: held.has(id)})};
    }
    return known;
  };
};

const readSimdeck = async now => {
  const status = await readJson(SIMDECK, null);
  return status && now - status.at <= SIMDECK_FRESH ? status : null;
};

/** The real Mac. Each call gives one sample; what is costly is kept from the call before until its turn comes. */
export const createProbe = () => {
  let used = new Map();
  let written = null;
  let swapped = null;
  let at = 0;
  let turn = 0;
  let slow = {ports: {}, simulators: {}, chats: []};
  /** By pid: what `top` found, and the resident size then. */
  let footprint = new Map();
  let shortBefore = false;
  const cwds = new Map();
  const sessions = new Map();
  const chatsOf = createChats();
  const C = {env: {LC_ALL: 'C'}};

  return async () => {
    const now = Date.now();
    const [ps, sysctl, iostat, ioreg, disk, vmstat, {room}] = await Promise.all([
      run('/bin/ps', ['-Aww', '-o', 'pid=,ppid=,state=,rss=,time=,etime=,command='], C),
      run('/usr/sbin/sysctl', ['vm.swapusage', 'vm.loadavg', 'kern.memorystatus_vm_pressure_level', 'kern.memorystatus_level'], C),
      run('/usr/sbin/iostat', ['-C', '-d', '-n', '1', '-w', '1', '-c', '2'], C),
      run('/usr/sbin/ioreg', ['-r', '-c', 'IOBlockStorageDriver', '-w0'], {allowFailure: true}),
      statfs(HOME),
      run('/usr/bin/vm_stat', [], C),
      diskRoom(),
    ]);
    const processes = parseProcesses(ps, used, at ? now - at : EVERY);
    const system = parseSystem({sysctl, iostat, ioreg, disk, processes, vmstat});
    if (room !== null) system.diskRoom = room * 1024 ** 3;
    system.writeRate = written !== null && system.written >= written && at ? ((system.written - written) * 1000) / (now - at) : 0;
    system.swapRate = swapped !== null && system.swapped >= swapped && at ? ((system.swapped - swapped) * 1000) / (now - at) : 0;
    ({written, swapped} = system);
    used = new Map(processes.map(p => [p.pid, p.used]));
    at = now;

    let limits;
    if (turn % LIMITS_EVERY === 0) {
      const found = await Promise.all([
        run(OMP, ['usage', '--json'], {timeout: 30_000}).then(parseLimits).catch(() => []),
        feature('gemini') ? readLimits().then(antigravityLimits, () => []) : [],
      ]);
      limits = found.flat().length ? found.flat() : undefined;
    }
    const short = system.pressure >= 2 || system.available < 10;
    let fsevents;
    // `ps` counts what programs share once for each, so the 250 of a simulator that just started would pass for 30 GB.
    const unseen = processes.filter(p => !footprint.has(p.pid)).length;
    if (turn % SLOWLY === 0 || (short && !shortBefore) || unseen > MANY) {
      const listing = await run('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem,ports'], {...C, allowFailure: true});
      const top = parseTop(listing);
      // Root's, so only `top` can say what it holds.
      const daemon = processes.find(p => p.command.endsWith('/fseventsd'));
      if (daemon && top.has(daemon.pid)) fsevents = {pid: daemon.pid, memory: top.get(daemon.pid), ports: topPorts(listing, daemon.pid), ...listeners(processes)};
      footprint = new Map(processes.flatMap(p => (top.has(p.pid) ? [[p.pid, {memory: top.get(p.pid), resident: p.memory}]] : [])));
    }
    shortBefore = short;
    if (turn++ % SLOWLY === 0) {
      const [listening, netstat, simctl, tern] = await Promise.all([
        run('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], {allowFailure: true}),
        run('/usr/sbin/netstat', ['-an', '-p', 'tcp'], {allowFailure: true}),
        feature('simulators') ? run('/usr/bin/xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], {allowFailure: true, timeout: 20_000}) : '{}',
        ternSessions().catch(() => []),
      ]);
      let devices = {};
      try {
        devices = JSON.parse(simctl).devices ?? {};
      } catch {} // No Xcode, or it did not answer: simulators keep their short ids
      slow = {
        ports: parsePorts(listening, netstat),
        simulators: Object.fromEntries(Object.values(devices).flat().map(d => [d.udid, d.name])),
        chats: tern.flatMap(s => s.tabs.flatMap(t => t.blocks)).filter(b => b.live),
      };
    }
    // What it holds, not what it shares with others; what it grew since is added.
    for (const p of processes) {
      const known = footprint.get(p.pid);
      if (known) p.memory = known.memory + Math.max(0, p.memory - known.resident);
    }

    // Only what a person would ask about needs its folder, and each is asked once.
    const wanted = processes.filter(p => !cwds.has(p.pid) && !['browser', 'simulator', 'helper', 'docker', null].includes(kindOf(p.command)));
    const fresh = await cwdsOf(wanted.map(p => p.pid));
    for (const p of wanted) cwds.set(p.pid, fresh[p.pid] ?? null);
    for (const pid of cwds.keys()) if (!used.has(pid)) cwds.delete(pid);

    // Who started what no chat holds as a child: the session named by it or by what stands above it.
    const byPid = new Map(processes.map(p => [p.pid, p]));
    const asked = new Set();
    for (const g of groupProcesses(processes)) {
      if ((g.chat && g.kind !== 'chat') || !['chat', 'dev', 'watch', 'test', 'build', 'database', 'emulator', 'simulator'].includes(g.kind)) continue;
      for (let p = g.head, steps = 0; p && p.pid > 1 && steps < 30; p = byPid.get(p.ppid), steps++) if (!sessions.has(p.pid)) asked.add(p.pid);
    }
    if (asked.size) {
      const found = await sessionsOf([...asked]);
      for (const pid of asked) sessions.set(pid, found[pid] ?? null);
    }
    for (const pid of sessions.keys()) if (!used.has(pid)) sessions.delete(pid);
    const carried = Object.fromEntries([...sessions].filter(([, v]) => v));
    const resumed = processes.flatMap(p => (kindOf(p.command) === 'chat' ? p.command.match(/--resume[= ]([\da-f-]{36})/)?.[1] ?? [] : []));
    const known = await chatsOf([...new Set([...Object.values(carried).map(s => s.chat), ...resumed])]);

    return {
      at: now, processes, system, ports: slow.ports, simulators: slow.simulators, chats: slow.chats, simdeck: await readSimdeck(now), ...(limits && {limits}), ...(fsevents && {fsevents}),
      cwds: Object.fromEntries([...cwds].filter(([, v]) => v)),
      sessions: carried,
      known,
      guardLog: await readFile(GUARD_LOG, 'utf8').then(t => t.slice(-20_000), () => ''),
    };
  };
};

/** Marks the groups that run in a slot of the queue with its name; the others nobody waited for. A server is no job: it stays up. */
const markQueued = (groups, processes, tickets) => {
  const slots = new Map(tickets.filter(t => t.kind !== 'server').flatMap(t => [[t.pid, t.name], [t.child, t.name]]).filter(([pid]) => pid));
  const parents = new Map(processes.map(p => [p.pid, p.ppid]));
  for (const g of groups) {
    for (let pid = g.pid, steps = 0; pid > 1 && steps < 40 && !g.queued; pid = parents.get(pid), steps++) g.queued = slots.get(pid);
  }
};

/**
 * `areas` gives the projects. `onUrgent` is called once when something urgent first shows. Everything is kept in
 * `machine.json`, so that the page and `room` still have it after a restart.
 */
export const createMachine = ({areas, probe = createProbe(), folder = DATA_DIR, onUrgent = () => {}, shutdown = run, simdeck = readSimdeck, home = HOME, ncpu = cpus().length, memoryTotal = totalmem()}) => {
  const file = join(folder, 'machine.json');
  let state = null;
  let looking = null;
  const load = async () => {
    if (!state) {
      state = {samples: [], groups: [], findings: [], expected: {lines: [], release: false}, log: [], limits: [], fsevents: [], at: 0, ...(await readJson(file, {}))};
      state.memory = {...emptyMemory(), ...state.memory};
    }
    return state;
  };

  const look = async () => {
    await load();
    const sample = await probe();
    const groups = describeGroups(sample, areas(), home);
    if (sample.limits) state.limits = [...state.limits.filter(l => sample.at - l.at < DAY), {at: sample.at, limits: mergeLimits(sample.limits, state.limits.at(-1)?.limits)}];
    const tickets = await listQueue(folder);
    markQueued(groups, sample.processes, tickets);
    const work = expectedWork(tickets, groups, sample.at);
    const problems = findProblems(sample, groups, state.memory, {within: work.within, ncpu});
    const critical = problems.some(f => /^machine:(memory|disk):critical:/.test(f.key));
    const held = tickets.filter(t => !work.findings.some(f => f.key.endsWith(`:${t.name}`)) && t.kind !== 'server' && t.startedAt && sample.at - t.startedAt > limitOf(t.kind)).map(t => ({
      key: `machine:slot:${t.name}`, urgent: false,
      text: `“${t.what}” has held a heavy-work slot for ${Math.round((sample.at - t.startedAt) / MINUTE)} min (process ${t.pid})${t.now ? `, using ${t.now.memory} GB and ${t.now.cores} cores` : ''}. It stops counting against the others once it does nothing any more`,
      action: 'Ask whoever runs it whether it is hanging',
    }));
    // Nothing else runs, so only somebody giving memory back lets it start.
    const starved = tickets.filter(t => t.short && sample.at - t.short > STARVED).map(t => ({
      key: `machine:starved:${t.name}`, urgent: t.kind === 'release',
      text: `“${t.what}” has waited ${Math.round((sample.at - t.short) / MINUTE)} min for memory although nothing else runs: ${t.waiting}`,
      action: `Have the owners of the biggest stop what they do not use. After ${RULES.starved} min it starts anyway, and the Mac may get slow`,
      who: 'self', does: `Starts by itself, at the latest ${RULES.starved} min after it began to wait for memory`,
    }));
    // Somebody always has the turn, so a line that stands still with nothing running is a fault of the queue itself.
    const next = nextIn(tickets);
    const idle = next && !next.short && !tickets.some(t => t.startedAt && t.kind !== 'server') && !groups.some(g => (g.kind === 'build' || g.kind === 'test') && g.cpu > 50);
    state.memory.queueStill = idle ? state.memory.queueStill ?? sample.at : undefined;
    const still = idle && sample.at - state.memory.queueStill > STILL ? [{
      key: `machine:queue:${next.name}`, urgent: true,
      text: `The queue for heavy work stands still: nothing runs, and “${next.what}”, whose turn it is, has not started for ${Math.round((sample.at - state.memory.queueStill) / MINUTE)} min: ${next.waiting ?? 'it gives no reason'}`,
      action: 'Have whoever started it stop its `huskyline heavy` and queue it again, and find the fault in src/heavy.mjs',
    }] : [];
    const restart = await readJson(join(folder, FSEVENTS_FILE), null);
    const fsevents = restart?.problem && sample.at - restart.at < DAY ? [{key: `machine:fsevents:${restart.at}`, urgent: true, text: restart.problem, action: 'Put it right before the next test run'}] : [];
    // Written by the hourly cleanup; one it has not renewed is from a cleanup that no longer looks.
    const stuck = await readJson(join(folder, WATCHMAN_STUCK), null);
    const watchman = stuck && sample.at - stuck.at < 90 * MINUTE ? [{
      key: `machine:watchman:${stuck.since}`, urgent: false,
      text: `Watchman holds ${stuck.gb} GB and was left running: ${stuck.why}`,
      action: 'Once that is done, run `watchman shutdown-server`; it starts again when needed',
    }] : [];
    // Written every hour, as asking the disk takes a while. Whether it is there is asked each time, and at login it takes a moment.
    const diskSeen = await readJson(join(folder, WORK_DISK_SEEN), null);
    state.memory.diskGone = diskSeen && !isMounted(diskSeen.mount) ? state.memory.diskGone ?? sample.at : undefined;
    const workDisk = !diskSeen ? [] : state.memory.diskGone
      ? sample.at - state.memory.diskGone >= 2 * MINUTE ? workDiskProblems({...diskSeen, mounted: false}) : []
      : sample.at - diskSeen.at < 90 * MINUTE && diskSeen.mounted ? workDiskProblems(diskSeen) : [];
    const measured = await readShares(folder);
    const over = measured && sample.at - measured.at < 2 * MEASURE_EVERY ? limitProblems(measured).map(({key, ...said}) => ({key: `machine:limit:${key}`, urgent: false, ...said})) : [];
    const findings = [...problems, ...over, ...workDisk.map(p => ({key: `machine:work-disk:${p.key}`, urgent: false, ...p.say})), ...work.findings, ...held, ...starved, ...still, ...fsevents, ...watchman, ...guardKills(sample.guardLog ?? '', state.memory, sample.at, critical)].map(f => ({who: 'lead', ...f}));
    const before = new Set(state.findings.map(f => f.key));
    const fresh = findings.filter(f => !before.has(f.key));
    state.log = [...state.log.filter(f => sample.at - f.at < DAY), ...fresh.map(f => ({at: sample.at, ...f}))].slice(-100);
    const {cpuIdle, available, free, swapUsed, diskFree, diskRoom, load: average, writeRate, swapRate = 0, waiting, pressure} = sample.system;
    state.samples = [...state.samples.filter(s => sample.at - s.at < DAY), {at: sample.at, cpuIdle, available, ...(free && {free}), swapUsed, diskFree, ...(diskRoom && {diskRoom}), load: average, writeRate: Math.round(writeRate), swapRate: Math.round(swapRate), waiting, pressure}];
    if (sample.fsevents && sample.at - (state.fsevents.at(-1)?.at ?? 0) >= FSEVENTS_EVERY) {
      state.fsevents = [...state.fsevents.filter(f => sample.at - f.at < FSEVENTS_KEPT), {at: sample.at, ...sample.fsevents}];
    }
    state.findings = findings;
    state.expected = {lines: work.lines, release: work.release};
    state.groups = groups.filter(g => g.memory > 300 * 1024 ** 2 || g.cpu >= 10 || ['chat', 'simulator', 'emulator', 'dev', 'build', 'test'].includes(g.kind));
    state.at = sample.at;
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writeFile(`${file}.tmp`, JSON.stringify(state), {mode: 0o600});
    await rename(`${file}.tmp`, file);
    if (fresh.some(f => f.urgent)) await onUrgent();
  };

  const shut = async id => {
    const [kind, name] = [id.slice(0, 3), id.slice(4)];
    const device = (await simdeck(Date.now()))?.devices?.find(d => (kind === 'sim' ? d.id : d.name) === name);
    if (device?.state === 'in use') throw new Error('It is in use again');
    if (kind === 'sim') await shutdown('/usr/bin/xcrun', ['simctl', 'shutdown', name]);
    else {
      const {pid} = state.groups.find(g => g.id === id) ?? {};
      const command = pid ? await shutdown('/bin/ps', ['-ww', '-o', 'command=', '-p', String(pid)], {allowFailure: true}) : '';
      if (kindOf(command) !== 'emulator' || !command.includes(name)) throw new Error('It is not running any more');
      await shutdown('/bin/kill', ['-TERM', String(pid)]);
    }
    state.findings = state.findings.filter(f => f.stop !== id);
    return {};
  };

  const stale = () => !state.at || Date.now() - state.at > 5 * MINUTE;

  return {
    /** One look. A second one asked for meanwhile is the same one. */
    look: () => (looking ??= look().finally(() => (looking = null))),
    start: () => {
      const tick = () => (looking ??= look().finally(() => (looking = null))).catch(error => console.error(`Machine: ${error.message}`));
      setInterval(tick, EVERY);
      return tick();
    },
    /** What a restart of fseventsd is decided by; null when it is not known how things are now. */
    upkeep: async () => {
      await load();
      return stale() ? null : {memory: state.fsevents.at(-1)?.memory, groups: state.groups};
    },
    findings: async () => {
      await load();
      // Old findings must not pass for how things are now.
      if (stale()) throw new Error(state.at ? 'the Mac has not been measured for over 5 minutes' : 'the Mac has not been measured yet');
      return state.findings;
    },
    /** Said in the log of the last day, for what Huskyline itself did. */
    noted: async (key, text) => {
      await load();
      state.log.push({at: Date.now(), key: `machine:${key}`, text});
    },
    /** Shuts down a device that is nobody's, once the owner tapped its button. */
    stop: async ({id} = {}) => {
      await load();
      if (stale() || !state.findings.some(f => f.who === 'you' && f.stop === id)) throw new Error('That has changed meanwhile');
      return shut(id);
    },
    /** Shuts down what agents started and nobody has used for a while. Gives what went. */
    endIdleDevices: async () => {
      await load();
      if (stale()) return [];
      const over = state.groups.filter(g => ['simulator', 'emulator'].includes(g.kind) && g.proven && !g.inUse && !g.queued && Date.now() - g.quietSince >= IDLE_SERVER);
      if (!over.length) return [];
      const ended = [];
      // Asked again: only what simdeck says now counts.
      const {devices = []} = (await simdeck(Date.now())) ?? {};
      const resting = g => devices.some(d => (g.kind === 'simulator' ? d.id === g.udid : d.name === g.tool) && d.startedBy === 'agent' && d.state !== 'in use' && d.lastUsedAt && Date.now() - d.lastUsedAt >= IDLE_SERVER);
      for (const g of over.filter(resting)) await shut(g.id).then(() => ended.push(g), error => console.error(`${g.name}: ${error.message}`));
      return ended;
    },
    /** `told` has the keys of what the lead has really heard of. */
    view: async ({told = {}} = {}) => {
      await load();
      const last = state.samples.at(-1);
      const forYou = state.findings.filter(f => f.who === 'you');
      const handled = [
        ...state.findings.filter(f => f.who !== 'you').map(f => ({text: f.text, who: f.does ?? (told[f.key] ? 'The lead is on it' : 'The lead hears of it at its next look')})),
        ...state.expected.lines.map(text => ({text})),
      ];
      const problems = handled.length - state.expected.lines.length;
      const urgent = state.findings.some(f => f.who !== 'you' && f.urgent);
      return {
        at: state.at, stale: stale(),
        title: stale() ? 'The Mac is not being measured right now' : forYou.length ? `${forYou.length} ${forYou.length === 1 ? 'thing' : 'things'} for you`
          : urgent ? 'Something urgent is being handled.' : `All fine${state.expected.release ? ', a release is running' : state.expected.lines.length ? ', heavy work is running' : ''}.${problems ? ` ${problems} ${problems === 1 ? 'thing is' : 'things are'} being handled.` : ''}`,
        forYou: forYou.map(({key, text, does, stop}) => ({key, text, does, stop})), handled,
        now: last ?? null, ncpu, memoryTotal,
        limits: limitRates(state.limits, state.at),
        disk: limitLines(await readShares(folder)),
        rules: {...RULES, fsevents: feature('fsevents')},
        needs: (await listNeeds(folder)).slice(0, 12),
        lately: state.log.toReversed().slice(0, 30),
        uses: state.groups.toSorted((a, b) => b.memory - a.memory).slice(0, 25).map(({name, owner, kind, project, batch, cpu, memory, count, age}) => ({name, owner, kind, project, batch, cpu, memory, count, age})),
        // The last day of it; `machine.json` holds a week.
        fsevents: state.fsevents.slice(-96),
        // A point each quarter of an hour is enough for a day on a phone.
        history: state.samples.filter((s, i) => i % 15 === 0 || i === state.samples.length - 1),
      };
    },
    room: async () => {
      await load();
      if (stale()) return {fits: {heavy: 0, light: 0, simulator: 0}, why: ['The Mac has not been measured in the last 5 minutes, so nothing is promised']};
      return {...roomFor({samples: state.samples.slice(-5), groups: state.groups, findings: state.findings, ncpu, memoryTotal}), modelLimits: limitRates(state.limits, state.at)};
    },
  };
};
