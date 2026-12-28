import {KEEP_DISK, LEAST_DISK} from './heavy-needs.mjs';
import {CODE_FOLDER, feature, OWNER, usualName} from './util.mjs';

/**
 * What the Mac is doing, whose it is and what of it is wasted. Everything here works on a sample already taken, with no
 * model and no commands, so that it can be tried on made-up process lists. It never stops anything.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GB = 1024 ** 3;
/** About what is normal on this Mac, when Simdeck does not say. */
const DEVICES = 10;

/** First that fits. What a command is, not who started it. */
const KINDS = [
  ['chat', /(^|\/)(omp|claude)(\s+(?!__omp)|$)/, c => !/browser-relay|__omp_worker|\bdaemon\b|--type=/.test(c)],
  ['simulator', /(^|\/)launchd_sim\s/],
  ['emulator', /qemu-system-|\/emulator\/emulator\s/],
  ['build', /(^|\/|\s)(xcodebuild|gradle|gradlew|eas build|swift build|cargo build|next build|expo prebuild|pod install)(\s|$)|GradleDaemon|GradleWrapperMain/],
  ['test', /(^|\/|\s)(jest|vitest|rspec|pytest|playwright test|detox|maestro)(\s|$|\.js)|node .*--test(\s|$)|\.bin\/(jest|vitest)/],
  ['dev', /(^|\/|\s)(next dev|next-server|expo start|react-native start|vite(\s|$)|webpack(-dev-server| serve)|nodemon|rails (s|server)|puma|uvicorn .*--reload|http\.server)|metro/],
  // Not `-w`, which in most commands means something else.
  ['watch', /(^|\s)--watch(\s|=|$)|\bwatchman\b/],
  ['database', /(^|\/)(postgres|mongod|redis-server|mysqld|elasticsearch)(\s|$|:)/],
  ['docker', /com\.docker|Docker\.app|com\.apple\.Virtualization/],
  ['browser', /Google Chrome|Chromium|headless_shell|Safari\.app/],
  ['helper', /mcp|idb_companion|language-server|tsserver/],
];
/** What such a process starts is part of it: workers, compilers, the whole of a simulator. */
const HOLDS = new Set(['simulator', 'emulator', 'build', 'test', 'dev', 'watch', 'database', 'docker', 'browser']);
const NAMES = {
  chat: 'Chat', simulator: 'iOS simulator', emulator: 'Android emulator', build: 'Build', test: 'Tests', dev: 'Dev server', watch: 'Watcher',
  database: 'Database', docker: 'Docker', browser: 'Browser', helper: 'Helper tools', other: 'Other',
};
/** What a finding about a process group may be about; the system's own programs are never blamed. */
const OURS = new Set(['dev', 'watch', 'test', 'build', 'database']);

export const kindOf = command => KINDS.find(([, pattern, also]) => pattern.test(command) && (!also || also(command)))?.[0] ?? null;

/** Gathers processes into the things a person would name, each headed by the process that started the rest. */
export const groupProcesses = processes => {
  const byPid = new Map(processes.map(p => [p.pid, p]));
  const groups = new Map();
  const groupOf = new Map();
  const assign = p => {
    if (groupOf.has(p.pid)) return groupOf.get(p.pid);
    groupOf.set(p.pid, null); // A loop in a torn process list must not recurse for ever
    const parent = byPid.get(p.ppid);
    const above = parent && parent.pid !== p.pid ? assign(parent) : null;
    const own = kindOf(p.command);
    let group;
    if (above && HOLDS.has(above.kind)) group = above;
    else if (own) {
      group = {kind: own, head: p, heavy: p, pids: [], cpu: 0, memory: 0, chat: above?.kind === 'chat' ? above : above?.chat ?? null};
      groups.set(p.pid, group);
    } else group = above;
    if (group) {
      group.pids.push(p.pid);
      group.cpu += p.cpu;
      group.memory += p.memory;
      if (p.memory > group.heavy.memory) group.heavy = p;
    }
    groupOf.set(p.pid, group);
    return group;
  };
  for (const p of processes) assign(p);
  return [...groups.values()];
};

const inside = (folder, parent) => folder === parent || folder?.startsWith(`${parent}/`);

/** Which project, and which batch, a folder belongs to. */
export const placeOf = (folder, areas, home) => {
  if (!folder || folder === '/') return {};
  folder = usualName(folder);
  for (const area of areas) {
    if (inside(folder, area.tasks)) return {project: area.name, batch: folder.slice(area.tasks.length + 1).split('/')[0] || undefined};
    if (area.folders.some(f => inside(folder, f))) return {project: area.name};
  }
  const coding = `${CODE_FOLDER.replace(/^~(?=\/)/, home)}/`;
  if (folder.startsWith(coding)) return {project: folder.slice(coding.length).split('/')[0]};
  const task = `${home}/.cache/huskyline-tasks/`;
  if (folder.startsWith(task)) return {project: 'Huskyline', batch: folder.slice(task.length).split('/')[0]};
  return {};
};

const udidOf = command => command.match(/CoreSimulator\/Devices\/([0-9A-F-]{36})/i)?.[1];
const avdOf = command => command.match(/(?:-avd\s+|@)([\w.-]+)/)?.[1];
/**
 * The name of the tool a command runs, and nothing else of it: what follows may hold passwords. A server and the worker
 * it starts go by one name.
 */
export const toolOf = command => {
  const known = command.match(/next dev|next-server|next build|expo start|react-native start|vitest|vite|metro|nodemon|jest|xcodebuild|gradle|postgres|mongod|redis-server|mysqld|puma|rails|tsc|webpack/i)?.[0].toLowerCase();
  if (known) return known === 'next-server' ? 'next dev' : known;
  const name = command.split(/\s+/).find(word => word && !word.includes('='))?.split('/').at(-1);
  return /^[\w.+-]{1,30}:?$/.test(name ?? '') ? name.replace(/:$/, '') : 'a program';
};

/**
 * What the simulator tool knows about a device, when it runs. `startedBy` "unknown" is the owner or unproven, never an agent's.
 */
const deviceOf = (simdeck, group, udid, tool) => simdeck?.devices?.find(d => (group.kind === 'simulator' ? d.id === udid : d.platform === 'android' && d.name === tool));

/** The session a process was started from: its own, or its nearest ancestor's that still shows one. */
export const sessionAbove = (head, byPid, sessions) => {
  for (let p = head, steps = 0; p && steps < 30; p = byPid.get(p.ppid), steps++) {
    if (sessions[p.pid]) return sessions[p.pid];
  }
  return null;
};

/**
 * Names each group and says whose it is. `sample` has `cwds` (pid to folder), `chats` (chats Tern shows: id, title, cwd),
 * `sessions` (pid to {chat, agent} from the session id a process carries), `known` (chat id to {title, open}),
 * `simulators` (udid to name), `ports` (pid to {listening, connected}) and `simdeck`, its status file or null.
 *
 * `proven` says that the owner rests on something certain: the parent chain, the session id, or Simdeck. A folder is not
 * proof, as several chats work in one.
 */
export const describeGroups = (sample, areas, home) => {
  const groups = groupProcesses(sample.processes);
  const byPid = new Map(sample.processes.map(p => [p.pid, p]));
  const chats = groups.filter(g => g.kind === 'chat');
  const clean = title => title?.replace(/[\ue000-\uf8ff\u{f0000}-\u{fffff}]/gu, '').trim();
  for (const chat of chats) {
    const resumed = chat.head.command.match(/--resume[= ](\S+)/)?.[1];
    chat.cwd = sample.cwds[chat.head.pid];
    const only = chats.filter(c => sample.cwds[c.head.pid] === chat.cwd).length === 1 ? sample.chats.filter(c => c.cwd === chat.cwd) : [];
    chat.id = resumed && sample.known?.[resumed] ? resumed : null;
    const known = sample.known?.[resumed] ?? sample.chats.find(c => resumed && c.command?.includes(resumed)) ?? (only.length === 1 ? only[0] : null);
    chat.title = clean(known?.title) || `unknown, in ${chat.cwd?.split('/').at(-1) ?? 'an unknown folder'}`;
  }
  return groups.map(g => {
    const udid = g.kind === 'simulator' ? udidOf(g.head.command) : undefined;
    const tool = g.kind === 'simulator' ? sample.simulators[udid] ?? udid?.slice(0, 8) : g.kind === 'emulator' ? avdOf(g.head.command) : g.kind === 'chat' ? g.title : g.kind === 'docker' ? 'its virtual machine and helpers' : toolOf(g.head.command);
    const device = g.kind === 'simulator' || g.kind === 'emulator' ? deviceOf(sample.simdeck, g, udid, tool) : undefined;
    const folder = device?.owner?.cwd ?? sample.cwds[g.head.pid] ?? g.chat?.cwd;
    const place = placeOf(folder, areas, home);
    const session = g.kind === 'chat' || g.chat ? null : sessionAbove(g.head, byPid, sample.sessions ?? {});
    const from = session && sample.known?.[session.chat];
    const named = `chat “${clean(from?.title) || 'unknown'}”`;
    const agentDevice = device && device.startedBy === 'agent';
    const holder = device?.owner?.chat && (sample.known?.[device.owner.chat] ?? sample.chats.find(c => c.command?.includes(device.owner.chat)));
    const owner = g.kind === 'chat' ? place.batch ? `batch ${place.batch}` : place.project ?? 'no project'
      : device ? agentDevice ? holder ? `chat “${clean(holder.title)}”` : 'an agent' : `started by ${OWNER} or unknown`
      : g.chat ? `chat “${g.chat.title}”`
      : session ? `${session.agent ? `agent ${session.agent} of ` : ''}${named}${from?.open === false ? ', which is closed' : ''}`
      : 'unknown owner';
    // Proof that names nobody is none: nothing may be ended on the word of an unknown owner.
    const proven = Boolean(g.chat || session || agentDevice) && !owner.includes('unknown');
    // Only an omp chat is known by its id, and only that can be told something.
    const chat = g.kind === 'chat' ? null : session ? from && session.chat : g.chat?.id;
    const isDevice = g.kind === 'simulator' || g.kind === 'emulator';
    const ports = g.pids.map(pid => sample.ports?.[pid]).filter(Boolean);
    // A chat started by a script or an agent carries the session of whoever started it.
    const starter = g.kind === 'chat' ? sessionAbove(g.head, byPid, sample.sessions ?? {}) : null;
    const startedBy = starter && `${starter.agent ? `agent ${starter.agent} of ` : ''}chat “${clean(sample.known?.[starter.chat]?.title) || 'unknown'}”`;
    return {
      id: g.kind === 'simulator' ? `sim:${udid}` : g.kind === 'emulator' ? `avd:${tool}` : `${g.kind}:${g.head.pid}`,
      signature: `${g.kind}:${udid ?? folder ?? ''}:${tool}`,
      kind: g.kind, pid: g.head.pid, heavy: {pid: g.heavy.pid, memory: g.heavy.memory}, folder, ...place, udid, tool,
      name: g.kind === 'chat' ? `Chat “${g.title}”` : `${NAMES[g.kind]} ${g.kind === 'simulator' || g.kind === 'emulator' ? tool ?? '' : `(${tool})`}${place.batch || place.project ? ` for ${place.batch ?? place.project}` : ''}`.replace(/\s+/g, ' ').trim(),
      owner,
      proven,
      ...(chat && {chat}),
      ...(startedBy && {startedBy}),
      gone: proven && Boolean(session && from?.open === false),
      orphan: !g.chat && g.kind !== 'chat' && g.head.ppid === 1,
      chatOpen: Boolean(g.chat) || chats.some(c => folder && c.cwd && placeOf(c.cwd, areas, home).project && (inside(folder, c.cwd) || inside(c.cwd, folder))),
      age: g.head.age,
      count: g.pids.length,
      cpu: Math.round(g.cpu),
      memory: g.memory,
      listening: ports.some(p => p.listening),
      connected: ports.some(p => p.connected),
      // With nothing to show who started a device, it may be the owner's own.
      ...(isDevice && !proven && {unproven: true}),
      ...(device && {inUse: device.state === 'in use', ...(device.state !== 'in use' && device.lastUsedAt && {lastUsedAt: device.lastUsedAt})}),
    };
  });
};

const size = bytes => (bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);
const minutes = ms => (ms >= 2 * HOUR ? `${Math.round(ms / HOUR)} h` : `${Math.round(ms / MINUTE)} min`);

/** How long something has to hold before it is a problem and not a spike. */
export const LASTING = {memory: 5 * MINUTE, critical: 2 * MINUTE, disk: 2 * MINUTE, snapshots: HOUR, cpu: 8 * MINUTE, wait: 8 * MINUTE, growth: 10 * MINUTE, leftover: 15 * MINUTE, duplicate: 10 * MINUTE, unused: 10 * MINUTE, idleSimulator: 10 * MINUTE, spinning: 30 * MINUTE, copies: 10 * MINUTE, chats: 10 * MINUTE, big: 10 * MINUTE};
/** A chat's dev server nobody is connected to ends by itself after this long, and so does a simulator or emulator an agent started. */
export const IDLE_SERVER = 20 * MINUTE;
/** A server that takes less costs nothing: one of a few pages, say. */
export const SMALL_SERVER = 300 * 1024 ** 2;
/** In percent of a core. A device that only stands there takes less. */
const DRIVEN = 10;
/** The owner is asked about a device of nobody's after this. */
const IDLE_UNKNOWN = 12 * HOUR;
/** In percent of a core: more than a chat needs that thinks and edits. */
const CHAT_CPU = 400;
/** With expected work running, the processor is a problem only when what else runs takes this share of it. */
const ELSE_SHARE = 0.3;
/** Once they held 360 GB of a disk of 2 TB, and 17 GB were left. */
const SNAPSHOTS = 250 * GB;
/** A dev server this big is wrong however short it lasts. */
const BLOATED = 16 * GB;
/** Past this size, or restarted this often, it is running away: told at the next look, also in the quiet hours. */
const RUNAWAY = 20 * GB;
/** Restarted this often is a loop. It runs away only when what restarts is large: a small one restarts for good reasons. */
const LOOPING = 4;
const LOOPED = 8 * GB;
/** A server's peak is remembered a little longer than the half hour between two routine looks. */
const PEAK_KEPT = 45 * MINUTE;
/** An episode is over, and the next one news again, only after this long without it. */
const OVER = 30 * MINUTE;
/** A longer break between looks was sleep, and counts towards nothing. */
const GAP = 5 * MINUTE;

/** Remembered between samples: since when each thing holds, and how each group and server has changed. */
export const emptyMemory = () => ({at: 0, since: {}, episodes: {}, groups: {}, servers: {}, swap: [], guardSince: 0});

/**
 * The problems that hold now and have held long enough. `memory` is changed in place. Each finding has a key that stays
 * the same while the problem does, so that whoever hears of it is told once; one that ends and comes back, or turns
 * critical, has a new one. `who` deals with it: the lead unless it says "you", which is the owner, or "self", and `does` then
 * says what they can do or what happens by itself. `within` names the heavy jobs that take what they took before.
 */
export const findProblems = (sample, groups, memory, {within = new Set(), ncpu = 18} = {}) => {
  const now = sample.at;
  const {system} = sample;
  const found = [];
  if (memory.at && now - memory.at > GAP) Object.assign(memory, {since: {}, groups: {}, swap: []});
  memory.at = now;
  const holding = new Set();
  /** True once `condition` has held, without a break, for as long as its sort needs. */
  const lasted = (key, sort, condition) => {
    if (!condition) return false;
    holding.add(key);
    memory.since[key] ??= now;
    return now - memory.since[key] >= LASTING[sort];
  };
  /** The same number for as long as this goes on. */
  const episode = key => {
    const kept = (memory.episodes[key] ??= {id: now});
    kept.last = now;
    return kept.id;
  };
  // Several processes can be the same thing twice over; it is one finding.
  const add = (key, text, action, {urgent = false, owner, runaway = false, who = 'lead', does, stop} = {}) => {
    if (!found.some(f => f.key === `machine:${key}`)) found.push({key: `machine:${key}`, text, action, urgent, ...(owner && {owner}), ...(runaway && {runaway}), who, ...(does && {does}), ...(stop && {stop})});
  };
  const share = list => list.reduce((sum, one) => sum + one.cpu, 0);
  const besides = groups.filter(g => !within.has(g.queued));
  /** What is expected keeps the Mac busy, and nothing else does, programs without a name here included. */
  const expected = within.size > 0 && share(sample.processes) - share(groups.filter(g => within.has(g.queued))) < ELSE_SHARE * ncpu * 100;
  const strangers = () => {
    const named = new Set(groupProcesses(sample.processes).flatMap(g => g.pids));
    return sample.processes.filter(p => p.cpu >= 100 && !named.has(p.pid)).map(p => ({name: toolOf(p.command), cpu: Math.round(p.cpu), owner: 'no project'}));
  };
  const top = (by, n = 3) => (by === 'cpu' ? [...besides, ...strangers()] : groups).toSorted((a, b) => b[by] - a[by]).slice(0, n).map(g => `${g.name} (${by === 'cpu' ? `${g.cpu}% CPU` : size(g.memory)}, ${g.owner})`).join('; ');
  const lasting = (name, short, critical, say) => {
    const worse = lasted(`${name}-critical`, 'critical', critical);
    const bad = lasted(name, name, short || critical);
    if (!worse && !bad) return;
    const level = worse ? 'critical' : 'short';
    say(`${name}:${level}:${episode(`${name}-${level}`)}`, worse);
  };

  memory.swap = [...memory.swap.filter(s => now - s.at <= 10 * MINUTE), {at: now, used: system.swapUsed}];
  const swapGrowth = system.swapUsed - memory.swap[0].used;
  const short = system.pressure >= 2 || system.available < 10 || swapGrowth > 6 * GB;
  // Swap stays high long after memory is free again, so much of it is critical only while memory is short too.
  lasting('memory', short, system.pressure >= 4 || system.available < 5 || (short && system.swapUsed > 40 * GB), (key, critical) =>
    add(key, `Memory is ${critical ? 'critically ' : ''}short: ${system.available}% available, ${size(system.swapUsed)} of swap${swapGrowth > GB ? `, up ${size(swapGrowth)} in 10 min` : ''}. Most used by: ${top('memory')}`,
      'Start nothing heavy; ask the owners of the biggest to stop what they are not using', {urgent: critical}));
  lasting('disk', system.diskFree < 25 * GB, system.diskFree < 10 * GB, (key, critical) =>
    add(key, `Only ${size(system.diskFree)} of disk is free${critical ? ', which is critical' : ''}`, 'Run the cleanup, and remove old build output and unused simulators after asking', {urgent: critical}));
  // What macOS could free beyond what is free is nearly all in the hourly snapshots: things deleted in the last day.
  const held = (system.diskRoom ?? 0) - system.diskFree;
  if (lasted('snapshots', 'snapshots', held > SNAPSHOTS)) add('snapshots', `The hourly snapshots hold about ${size(held)} of what was deleted in the last day`, 'Find out what writes and deletes so much on the main volume, and move that work to the volume for it');
  if (lasted('cpu', 'cpu', system.cpuIdle < 10) && !expected) add('cpu', `The processor has been busy for ${minutes(now - memory.since.cpu)} (${system.cpuIdle}% idle). Using it: ${top('cpu')}`, 'Start nothing heavy until it eases; ask whether the biggest has to run now');
  if (lasted('wait', 'wait', system.waiting >= 8 || system.writeRate > 300 * 1024 ** 2)) add('wait', `The disk has been overloaded for ${minutes(now - memory.since.wait)}: ${system.waiting} processes waiting on it, ${size(system.writeRate)}/s written. Using the processor: ${top('cpu')}`, 'Look for a build or cache being rewritten again and again');

  // A server is followed by what it is and where, not by process: it and its workers are replaced again and again.
  const alive = new Set(sample.processes.map(p => p.pid));
  const servers = Object.groupBy(groups.filter(g => g.kind === 'dev' || g.kind === 'watch'), g => g.signature);
  for (const signature of new Set([...Object.keys(memory.servers), ...Object.keys(servers)])) {
    const same = servers[signature] ?? [];
    const kept = (memory.servers[signature] ??= {points: [], restarts: [], heads: [], heavy: null, seen: now});
    const heads = same.map(g => g.pid);
    if (same.length) {
      const heavy = same.toSorted((a, b) => b.heavy.memory - a.heavy.memory)[0].heavy;
      const replaced = kept.heads.some(pid => !heads.includes(pid)) && heads.some(pid => !kept.heads.includes(pid));
      const workerGone = kept.heavy && kept.heavy.memory > GB && !alive.has(kept.heavy.pid);
      // Gone between two looks and back again counts as well.
      if (replaced || workerGone || kept.away) kept.restarts.push(now);
      Object.assign(kept, {heads, heavy: {pid: heavy.pid, memory: heavy.memory}, seen: now, away: false, last: same[0]});
      kept.points.push({at: now, memory: same.reduce((sum, g) => sum + g.memory, 0)});
    } else kept.away = true;
    kept.points = kept.points.filter(p => now - p.at <= PEAK_KEPT);
    kept.restarts = kept.restarts.filter(at => now - at <= 30 * MINUTE);
    if (now - kept.seen > PEAK_KEPT) {
      delete memory.servers[signature];
      continue;
    }
    const g = kept.last;
    if (!g) continue;
    const peak = Math.max(0, ...kept.points.map(p => p.memory));
    const again = kept.restarts.length;
    const who = g.proven ? `Ask ${g.owner} to` : 'Find out who runs it, then have them';
    const runaway = peak >= RUNAWAY || (again >= LOOPING && peak >= LOOPED);
    // Its own key once it runs away, so that having heard of a large one does not keep this from being told.
    const sort = runaway ? 'runaway' : 'big';
    if (g.queued && !runaway) continue; // Its job is measured as a whole
    // Small commands with `--watch` in them come and go; only one that serves something is missed when it restarts.
    if (g.kind === 'watch' && !g.listening && peak <= LOOPED) continue;
    if (runaway || again >= LOOPING || peak > BLOATED || (again && peak > 8 * GB)) {
      const size_ = peak > 8 * GB ? `reached ${size(peak)}${same.length ? ` (now ${size(kept.points.at(-1).memory)})` : ''}${again ? ` and was restarted ${again} ${again === 1 ? 'time' : 'times'} in 30 min` : ''}` : `has restarted ${again} times in 30 min`;
      add(`${sort}:${signature}:${episode(`${sort}:${signature}`)}`, `${g.name} ${size_} (${g.owner})`,
        `${who} ${peak > 8 * GB ? 'stop it, and find why it grows' : 'read its output and stop it until it is fixed'}`, {owner: g.owner, runaway});
    }
  }

  const seen = new Set();
  for (const g of groups) {
    seen.add(g.id);
    const kept = (memory.groups[g.id] ??= {history: [], quietSince: now, busySince: now});
    kept.history = [...kept.history.filter(h => now - h.at <= 30 * MINUTE), {at: now, memory: g.memory}];
    if (g.cpu >= 3 || g.connected || g.inUse) kept.quietSince = now;
    // Simdeck knows when a device was last really used, but not of a test that drives one without it: that shows in what it takes.
    if (g.cpu >= DRIVEN || g.connected) kept.drivenAt = now;
    if (g.lastUsedAt) kept.quietSince = Math.max(Math.min(kept.quietSince, g.lastUsedAt), kept.drivenAt ?? 0);
    if (g.cpu < 80) kept.busySince = now;
    g.quietSince = kept.quietSince;
    if (g.queued) continue; // Its job is measured as a whole
    const about = {owner: g.owner};
    /** Nothing is suggested to be ended unless it is certain whose it is. */
    const unless = action => (g.proven ? action : 'Find out who started it before ending anything');

    const first = kept.history[0];
    const rise = g.memory - first.memory;
    // Steadily: it never fell back by much on the way.
    const steady = kept.history.every((h, i) => !i || h.memory >= kept.history[i - 1].memory - 0.3 * GB);
    // A test run or a build grows as it starts its workers, and ends by itself; only what stays up should not grow.
    if (['dev', 'watch', 'database'].includes(g.kind) && now - first.at >= LASTING.growth && rise > 2 * GB && g.memory > 4 * GB && steady && !found.some(f => f.key.startsWith(`machine:big:${g.signature}:`) || f.key.startsWith(`machine:runaway:${g.signature}:`))) {
      add(`growth:${g.signature}:${episode(`growth:${g.signature}`)}`, `${g.name} keeps growing: ${size(g.memory)}, up ${size(rise)} in ${minutes(now - first.at)} (${g.owner}, process ${g.pid})`, unless(`Ask ${g.owner} to restart it, and to find why it grows`), about);
    } else if (lasted(`big:${g.signature}`, 'big', (g.kind === 'test' || g.kind === 'build' || g.kind === 'database') && g.memory > BLOATED)) {
      add(`big:${g.signature}:${episode(`big:${g.signature}`)}`, `${g.name} holds ${size(g.memory)} (${g.owner}, process ${g.pid})`, unless(`Ask ${g.owner} whether it needs to run`), about);
    }
    // Left behind: its chat is known to be closed, or nothing at all holds it.
    if (lasted(`left:${g.signature}`, 'leftover', OURS.has(g.kind) && g.age >= LASTING.leftover && (g.gone || (!g.proven && g.orphan && !g.chatOpen && Boolean(g.project))))) {
      add(`left:${g.signature}`, `${g.name} ${g.gone ? 'was left running' : 'seems to be left running'} (${g.owner}): process ${g.pid}, ${minutes(g.age)} old, ${size(g.memory)}, ${g.cpu}% CPU`,
        g.gone ? `Its chat is closed. It can be stopped if nobody wants it: kill ${g.pid}` : 'Find out who started it before ending anything', about);
    } else if ((g.kind === 'dev' || g.kind === 'watch') && (g.memory >= SMALL_SERVER || !(g.proven && g.chat)) && g.listening && !g.connected && now - kept.quietSince >= LASTING.unused) {
      add(`unused:${g.signature}`, `${g.name} has been idle for ${minutes(now - kept.quietSince)} with nobody connected (${g.owner}, ${size(g.memory)})`, unless(`Ask ${g.owner} to stop it`),
        {...about, ...(g.kind === 'dev' && g.proven && g.chat && {who: 'self', does: now - kept.quietSince < IDLE_SERVER ? `Ends by itself in ${minutes(IDLE_SERVER - (now - kept.quietSince))} if nobody uses it` : 'Ends by itself in a few minutes'})});
    }
    if ((g.kind === 'simulator' || g.kind === 'emulator') && !g.inUse && now - kept.quietSince >= (g.unproven ? IDLE_UNKNOWN : LASTING.idleSimulator)) {
      add(`idle:${g.signature}`, `${g.name} has been idle for ${minutes(now - kept.quietSince)} (${size(g.memory)}, ${g.owner})`, g.unproven ? `Nothing shows whose it is, so only ${OWNER} can say: they have a button for it on the Machine page` : 'Shut it down if no chat is using it',
        {...about, ...(g.unproven ? {who: 'you', does: 'Nobody but you can say whether it is still needed.', stop: g.id} : g.proven && feature('daemons') && {who: 'self', does: 'Is shut down by itself after 20 min without use'})});
    }
    if (OURS.has(g.kind) && g.kind !== 'database' && now - kept.busySince >= LASTING.spinning && (g.orphan || !g.connected)) {
      add(`spin:${g.signature}`, `${g.name} has used ${g.cpu}% CPU for ${minutes(now - kept.busySince)} (${g.owner}, process ${g.pid})`, unless(`Ask ${g.owner} whether it is stuck`), about);
    }
  }
  for (const key of Object.keys(memory.groups)) if (!seen.has(key)) delete memory.groups[key];

  // The same project served or built twice.
  const twice = Object.groupBy(groups.filter(g => (g.kind === 'dev' || g.kind === 'build') && g.folder && !g.queued), g => `${g.kind}:${g.folder}:${g.tool}`);
  for (const [key, same] of Object.entries(twice)) {
    if (lasted(`twice:${key}`, 'duplicate', same.length > 1)) {
      add(`twice:${key}`, `${same[0].name} is running ${same.length} times in the same folder (${same.map(g => `process ${g.pid}, ${g.owner}`).join('; ')})`, 'Ask the owners to keep one; end none whose owner is unknown');
    }
  }
  // Those one script started are looked at together: each is small, and new ones follow all the time.
  for (const [who, same] of Object.entries(Object.groupBy(groups.filter(g => g.kind === 'chat' && !within.has(g.queued)), g => g.startedBy ?? g.id))) {
    const used = Math.round(share(same));
    if (lasted(`chats:${who}`, 'chats', used > CHAT_CPU)) {
      const [first] = same;
      const what = same.length > 1 ? `${same.length} chats started by ${who} use` : `${first.name}${first.startedBy ? `, started by ${who},` : ''} uses`;
      add(`chats:${who}:${episode(`chats:${who}`)}`, `${what} ${Math.round(used / 100)} cores for ${minutes(now - memory.since[`chats:${who}`])}`,
        `Ask ${first.startedBy ? who : first.name} what it does; several chats at once belong in the queue (\`huskyline heavy\`, kind chats)`, {owner: first.startedBy ?? first.owner});
    }
  }
  // Many agents each with their own helpers is normal. Copies are waste only once nobody's chat holds them.
  for (const [tool, same] of Object.entries(Object.groupBy(groups.filter(g => g.kind !== 'chat' && g.kind !== 'browser' && g.orphan && !g.chatOpen), g => `${g.kind}:${g.tool}`))) {
    const memoryUsed = same.reduce((sum, g) => sum + g.memory, 0);
    if (lasted(`copies:${tool}`, 'copies', same.length >= 8 && memoryUsed > 4 * GB)) {
      add(`copies:${tool}`, `${same.length} copies of ${same[0].tool} are running with no open chat, ${size(memoryUsed)} together`, 'They are often left by closed chats; find out who started them before ending any');
    }
  }
  const simulators = groups.filter(g => g.kind === 'simulator' || g.kind === 'emulator');
  if (lasted('devices', 'duplicate', simulators.length > (sample.simdeck?.limits?.maxDevices ?? DEVICES))) add('devices', `${simulators.length} simulators and emulators are booted: ${simulators.map(g => g.tool).join(', ')}`, 'Shut down the ones no chat is using');

  for (const key of Object.keys(memory.since)) if (!holding.has(key)) delete memory.since[key];
  for (const [key, kept] of Object.entries(memory.episodes)) if (now - kept.last > OVER) delete memory.episodes[key];
  return found;
};

/**
 * What the runaway guard did. It acts by itself; this only says so, once for each program. Its log holds the start of the
 * command, which may carry passwords, so only the process number, the size and the tool's name are taken from a line.
 * `critical` is whether memory or disk is critically short now.
 */
export const guardKills = (log, memory, now, critical = false) => {
  // Kills from before anyone was watching are old news.
  memory.guardSince ||= now - HOUR;
  const lines = log.split('\n').flatMap(line => {
    const [, time, did, pid, how, command] = line.match(/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) (Killed|Could not stop) (\d+) (using [\d.]+[KMGT]|with \d+ child processes): (.*)$/) ?? [];
    const at = time && Date.parse(time.replace(' ', 'T'));
    return at && at >= memory.guardSince && now - at < 24 * HOUR ? [{at, did, pid, how, tool: toolOf(command)}] : [];
  });
  // One it could not stop was not stopped, whatever an older version of the guard wrote about it.
  const alive = new Set(lines.filter(l => l.did !== 'Killed').map(l => `${l.pid} ${l.tool}`));
  const kills = lines.filter(l => l.did === 'Killed' && !alive.has(`${l.pid} ${l.tool}`));
  // It says so every hour for as long as it is so.
  const stuck = Object.values(Object.fromEntries(lines.filter(l => l.did !== 'Killed' && now - l.at < 2 * HOUR).map(l => [l.tool, l])))
    .map(l => ({key: `machine:guard:stuck:${l.tool}`, text: `The runaway guard cannot stop ${l.tool}, process ${l.pid} ${l.how}`, urgent: critical,
      ...(l.tool === 'fseventsd' ? {action: 'Huskyline restarts it by itself', who: 'self', does: 'Huskyline restarts it when nothing heavy runs'}
        : {action: `It may belong to the system: only ${OWNER} can restart such a one`, who: 'you', does: 'Only you can end it: restart the Mac when it suits you.'})}));
  return stuck.concat(Object.entries(Object.groupBy(kills, k => k.tool)).map(([tool, same]) => {
    const last = same.at(-1);
    return {key: `machine:guard:${tool}`, text: `The runaway guard stopped ${tool}${same.length > 1 ? ` ${same.length} times` : ''}, last process ${last.pid} ${last.how}`, action: 'Find out what was running it and why it ran away', urgent: critical, who: 'lead'};
  }));
};

/** Programs that follow files, by the sort that is counted while `fseventsd` grows. */
const LISTENERS = [
  ['watchman', /(^|\/)watchman(\s|$)/], ['Metro', /expo start|react-native start|\bmetro\b/], ['other dev servers and watchers', /next-server|next dev|\bvite\b|nodemon|\s--watch\b|\btsc\b.* -w\b/],
  ['Tern', /Tern\.app\/Contents\/MacOS\/|^tern /], ['omp', /(^|\/)omp(\s|$)|\/omp\/versions\//], ['editors', /\/(Cursor|Visual Studio Code|Zed|Xcode)\.app\/Contents\/MacOS\/[^/]*$/],
  ['Docker', /com\.docker\.backend services|Virtualization\.VirtualMachine/], ['Google Drive', /\/Google Drive\.app\/Contents\/MacOS\/Google Drive/], ['Grok Bot', /\/Grok Bot\.app\/Contents\/MacOS\//],
];

/** How many of each run, and which of them are suspended and so read nothing. */
export const listeners = processes => {
  const count = {};
  const suspended = [];
  for (const p of processes) {
    const sort = LISTENERS.find(([, pattern]) => pattern.test(p.command))?.[0];
    if (!sort) continue;
    count[sort] = (count[sort] ?? 0) + 1;
    if (p.state.startsWith('T')) suspended.push(`${sort} (${p.pid})`);
  }
  return {count, suspended};
};

/** What one more task of each sort is taken to need, and what is always left free for the owner. */
const COSTS = {
  heavy: {cores: 8, memory: 14, keep: 2, what: 'heavy tasks (a build or a test suite)'},
  // An agent waits for its model most of the time, so a busy processor does not stop more of them as it does builds.
  light: {cores: 0.1, memory: 0.3, keep: 1, what: 'light tasks (an agent that reads and edits)'},
  simulator: {cores: 2, memory: 8, keep: 3, what: 'simulator tasks'},
};
/** On a Mac with 128 GB, and as much less as another one has. */
const KEEP_MEMORY = 10;

/** How many more of each sort fit now, and why not more. `samples` are the last few minutes, newest last. */
export const roomFor = ({samples, groups, findings, ncpu, memoryTotal}) => {
  if (!samples.length) return {fits: {heavy: 0, light: 0, simulator: 0}, why: ['The Mac has not been measured yet']};
  const middle = key => samples.map(s => s[key]).toSorted((a, b) => a - b)[Math.floor(samples.length / 2)];
  const now = samples.at(-1);
  const idleCores = (middle('cpuIdle') / 100) * ncpu;
  // macOS' own percentage also counts what programs use, so it said 60% while everything was being swapped out.
  const freeMemory = now.free === undefined ? (middle('available') / 100) * (memoryTotal / GB) : middle('free') / GB;
  const running = {
    heavy: groups.filter(g => (g.kind === 'build' || g.kind === 'test') && g.cpu > 20).length,
    light: groups.filter(g => g.kind === 'chat').length,
    simulator: groups.filter(g => g.kind === 'simulator' || g.kind === 'emulator').length,
  };
  const stop = [
    now.pressure >= 2 && 'memory is under pressure',
    findings.some(f => f.key.startsWith('machine:memory:')) && 'memory is short',
    // As the queue counts it: what macOS can free is room, as long as enough is free this second.
    ((now.diskRoom ?? now.diskFree) < KEEP_DISK * GB || now.diskFree < LEAST_DISK * GB) && `only ${size(now.diskFree)} of disk is free`,
    findings.some(f => f.key === 'machine:wait') && 'the disk is overloaded',
  ].filter(Boolean);
  const fits = {};
  const why = [];
  const share = Math.min(1, memoryTotal / GB / 128);
  for (const [sort, usual] of Object.entries(COSTS)) {
    // A build is let in by the queue, which takes a smaller Mac's share for it as well.
    const cost = sort === 'heavy' ? {...usual, cores: Math.max(1, usual.cores * Math.min(1, ncpu / 18)), memory: Math.max(4, usual.memory * share)} : usual;
    const byCpu = Math.floor((idleCores - cost.keep) / cost.cores);
    const byMemory = Math.floor((freeMemory - KEEP_MEMORY * share) / cost.memory);
    // How many there are already is never a reason, only what is free.
    const n = stop.length ? 0 : Math.max(0, Math.min(byCpu, byMemory));
    fits[sort] = n;
    const limit = stop.length ? stop.join(' and ') : byCpu <= byMemory ? `${idleCores.toFixed(0)} of ${ncpu} cores are idle` : `${freeMemory.toFixed(0)} GB of memory is free`;
    why.push(`${n} more ${cost.what}: ${limit}`);
  }
  return {fits, why, measured: {idleCores: Math.round(idleCores), freeMemoryGB: Math.round(freeMemory), running}};
};
