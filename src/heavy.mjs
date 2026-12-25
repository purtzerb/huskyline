import {spawn} from 'node:child_process';
import {mkdir, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {constants, cpus, uptime} from 'node:os';
import {join} from 'node:path';
import {diskFree, followJob, jobKey, keepRun, needOf, parseFree, share, USUAL} from './heavy-needs.mjs';
import {onlySomeTests} from './heavy-words.mjs';
import {endLeftovers, SLOT} from './leftovers.mjs';
import {NAMES, releaseIn, runningReleases} from './release.mjs';
import {DATA_DIR, run as execute} from './util.mjs';

/**
 * A queue for heavy work that any agent can use, whatever program it is. `huskyline heavy` waits for its turn, runs the command
 * and gives the slot back when it ends. Each place in the queue is one small file named for the waiting process, so no
 * server has to be up, and one whose process has gone counts for nothing. It holds work back; it never stops any.
 * A job starts when what it took in earlier runs fits in the memory, disk and cores that are free. How many run does not
 * matter, only what they take. A release runs alone: it
 * waits for the builds and suites that run, and nothing new starts while it waits or runs. Release scripts count
 * as one however they were started. Servers already up are left alone.
 */

export const KINDS = ['build', 'suite', 'server', 'release'];
/** Like a release it has the Mac alone, but it lets releases go first. Only Huskyline itself asks for it. */
const UPKEEP = 'upkeep';
const ALONE = new Set(['release', UPKEEP]);
const GB = 1024 ** 3;
const MINUTE = 60_000;
const STALE = 5 * MINUTE;
/** In GB: always left for the owner, their programs and the agents. A job that runs by itself may go further. */
const KEEP = share(20);
const KEEP_ALONE = share(8);
const KEEP_DISK = 25;
const KEEP_CORES = 2;
/** A smaller job may pass a larger one that waits, but only for so long; then the room it needs is kept free for it. */
const PATIENCE = 10 * MINUTE;
/** How long a release waits for tests and builds that run outside the queue. */
const OUTSIDE = 15 * MINUTE;
/** With nothing before it, a job starts after waiting this long for memory: a high estimate must never stop all work. */
const STARVED = 15 * MINUTE;
/** A measurement older than this is from a job whose `huskyline heavy` is gone, and says nothing any more. */
const FRESH = 5 * MINUTE;
/** In cores: past its limit and below this, a job does nothing any more. */
const HANGING = 0.2;
export const RULES = {keepMemory: KEEP, keepCores: KEEP_CORES, patience: PATIENCE / MINUTE, outside: OUTSIDE / MINUTE, starved: STARVED / MINUTE};
/** A build or suite running longer than this is reported, and stops counting once it does nothing any more. */
export const SLOT_LIMIT = 45 * MINUTE;
/** A full app release takes over an hour. */
const RELEASE_LIMIT = 180 * MINUTE;
export const limitOf = kind => (kind === 'release' ? RELEASE_LIMIT : SLOT_LIMIT);
const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/** What waits and runs now, oldest first. Places left by processes that are gone are cleared away. */
export const listQueue = async (folder = DATA_DIR, {isAlive = alive, booted = Date.now() - uptime() * 1000} = {}) => {
  const queue = join(folder, 'heavy');
  const names = (await readdir(queue).catch(() => [])).filter(n => n.endsWith('.json')).sort();
  const tickets = [];
  for (const name of names) {
    const ticket = await readFile(join(queue, name), 'utf8').then(JSON.parse).catch(() => null);
    if (!ticket) continue;
    // After a restart of the Mac a number can belong to another program.
    // The command may outlive the one that queued for it, and then still takes its room.
    if (ticket.at < booted || (!isAlive(ticket.pid) && !(ticket.child && isAlive(ticket.child)))) await rm(join(queue, name), {force: true});
    else tickets.push({...ticket, name});
  }
  return tickets;
};

const taken = (t, now) => (t.now && now - t.now.at < FRESH ? t.now : {memory: 0, cores: 0});
/** Whether a started job still counts: within its limit, or measured at work lately. */
const counts = (t, now) => now - t.startedAt < limitOf(t.kind) || taken(t, now).cores >= HANGING;
/** The release or upkeep that has the Mac alone or waits for it, if any. */
export const aloneIn = (tickets, now = Date.now()) => tickets.find(t => ALONE.has(t.kind) && (!t.startedAt || counts(t, now)));

/** Whether a slot named in an environment is held now. What a job left running still carries the name of one that is over. */
export const isSlot = (name, tickets) => Boolean(name) && tickets.some(t => t.name === `${name}.json` && t.startedAt);

const middle = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

/**
 * What is free now: `free` in GB, `busy` in cores, `outside` the builds and test runs nobody queued for, and who holds
 * the most memory. What cannot be measured is null, and then one job runs at a time.
 */
export const capacity = async (folder = DATA_DIR, now = Date.now(), readMemory = () => execute('/usr/bin/vm_stat', [])) => {
  const [text, state, disk] = await Promise.all([readMemory().catch(() => ''), readFile(join(folder, 'machine.json'), 'utf8').then(JSON.parse).catch(() => null), diskFree()]);
  const free = parseFree(text) / GB;
  if (!Number.isFinite(free) || !state?.at || now - state.at > STALE) return {free: null, busy: null, critical: false, outside: [], biggest: ''};
  const heavy = state.groups.filter(g => (g.kind === 'build' || g.kind === 'test') && g.cpu > 50 && !g.queued);
  return {
    free,
    disk,
    ncpu: cpus().length,
    busy: ((100 - middle(state.samples.slice(-3).map(s => s.cpuIdle))) / 100) * cpus().length,
    critical: state.findings.some(f => /^machine:(memory|disk):critical:/.test(f.key)),
    outside: heavy.map(g => g.name),
    biggest: state.groups.toSorted((a, b) => b.memory - a.memory).slice(0, 3).map(g => `${g.name} ${Math.round(g.memory / GB)} GB`).join(', '),
  };
};

const sum = (list, of) => list.reduce((total, one) => total + of(one), 0);
const needed = ticket => ticket.need ?? USUAL[ticket.kind];
const gb = amount => `${Math.max(0, Math.round(amount))} GB`;
/** What a running job has not taken yet is still to come, so it is not free. */
const stillToCome = (running, now) => sum(running, t => Math.max(0, needed(t).memory - taken(t, now).memory));
/** Why it does not fit on the disk, or null. */
const diskShort = (mine, before, disk, now) => {
  const need = needed(mine).disk ?? 0;
  if (!need || !Number.isFinite(disk)) return null;
  const left = disk - KEEP_DISK - sum(before, t => Math.max(0, (needed(t).disk ?? 0) - (t.startedAt ? taken(t, now).disk ?? 0 : 0)));
  return need > left ? `it needs about ${gb(need)} of disk and ${gb(left)} can be given out (${gb(disk)} free)` : null;
};

/**
 * Whether the one holding `mine` may start now: {go} or {wait: why}. Throws when it never should. A server holds its slot
 * for as long as it runs, so one that cannot have it is told at once instead of waiting with no end.
 */
export const turnFor = (mine, tickets, room, now = Date.now(), releasing = []) => {
  const {free, busy, ncpu, critical} = room;
  const takes = t => taken(t, now);
  const server = mine.kind === 'server';
  // Release scripts started without the queue hold the Mac all the same.
  const outside = releasing.find(r => r.minutes * MINUTE < RELEASE_LIMIT);
  const others = tickets.filter(t => t.name !== mine.name && (t.kind === 'server') === server);
  const running = others.filter(t => t.startedAt && (server || counts(t, now)));
  const ahead = others.filter(t => !t.startedAt && t.name < mine.name);
  if (server) {
    const gate = outside ? NAMES[outside.kind] : tickets.find(t => ALONE.has(t.kind))?.what;
    if (gate) throw new Error(`Not started: a release runs alone on this Mac (${gate}). Start the server once it has finished`);
    // Those still on their way count too: two started at once must not both get in.
    const twin = [...running, ...ahead].find(t => t.cwd === mine.cwd);
    if (twin) throw new Error(`A server is already running from this folder (${twin.what}, process ${twin.pid}): use it instead of starting another`);
    if (critical) throw new Error('Not started: memory or disk is critically short');
    if (free !== null) {
      const before = tickets.filter(t => t.name !== mine.name && (t.startedAt ? t.kind === 'server' || counts(t, now) : t.name < mine.name));
      const left = free - stillToCome(before, now) - KEEP;
      const short = needed(mine).memory > left ? `it needs about ${gb(needed(mine).memory)} of memory and ${gb(left)} can be given out (${gb(free)} free). Most used by: ${room.biggest}` : diskShort(mine, before, room.disk, now);
      if (short) throw new Error(`Not started: ${short}. Use a server that runs already, or try again later`);
    }
    return {go: true};
  }
  // Upkeep gives memory back, so it must not wait for any.
  if (critical && mine.kind !== UPKEEP) return {wait: 'memory or disk is critically short'};
  // Those that run alone go in turn, a release before upkeep, and before all builds and suites, those already waiting included.
  const before = t => (mine.kind === t.kind ? t.name < mine.name : t.kind === 'release' || !ALONE.has(mine.kind));
  const gate = others.find(t => ALONE.has(t.kind) && (t.startedAt ? running.includes(t) : before(t) && !diskShort(t, running, room.disk, now)));
  if (gate || outside) return {wait: `${gate?.kind === UPKEEP ? 'the Mac is held for upkeep' : 'a release runs alone'}: ${gate?.what ?? NAMES[outside.kind]}. This starts by itself afterwards`};
  if (ALONE.has(mine.kind)) {
    if (running.length) return {wait: `a release runs alone, after ${running.map(t => t.what).join(' and ')}`};
    // New ones are held back by the guard, so these end soon.
    if (room.outside?.length && now - mine.at < OUTSIDE) return {wait: `a release runs alone, after what runs outside the queue: ${room.outside.join(' and ')}`};
  }
  if (mine.kind === UPKEEP) return {go: true};
  const need = needed(mine);
  const coming = stillToCome([...running, ...tickets.filter(t => t.kind === 'server' && t.startedAt)], now);
  const rest = Math.max(0, busy - sum(running, t => takes(t).cores));
  const idle = ncpu - KEEP_CORES - rest - sum(running, t => Math.max(needed(t).cores, takes(t).cores));
  /** One that fits now is about to start, so its room is gone already. */
  const starting = t => needed(t).memory <= free - coming - (running.length ? KEEP : KEEP_ALONE) && (!running.length || needed(t).cores <= idle);
  const passes = t => need.memory < needed(t).memory && need.cores <= needed(t).cores && now - t.at < PATIENCE && !starting(t);
  // What waits for the disk takes no room from anybody: waiting for others does not make its own.
  const first = ahead.filter(t => !passes(t) && !diskShort(t, running, room.disk, now));
  const alone = !running.length && !first.length;
  if (free === null) return alone ? {go: true} : {wait: `${running.length} running, ${first.length} ahead: the Mac is not being measured, so one runs at a time`};
  const left = free - coming - sum(first, t => needed(t).memory) - (alone ? KEEP_ALONE : KEEP);
  if (need.memory > left && !(alone && mine.short && now - mine.short >= STARVED)) {
    return {wait: `it needs about ${gb(need.memory)} of memory and ${gb(left)} can be given out (${gb(free)} free${coming >= 1 ? `, ${gb(coming)} of it still to be used by what runs` : ''}${first.length ? `, ${first.length} ahead` : ''}). Most used by: ${room.biggest}`, ...(alone && {short: true})};
  }
  // Unlike memory it is not given back by waiting for others alone, so a job by itself has to fit as well.
  const full = diskShort(mine, [...running, ...first], room.disk, now);
  if (full) return {wait: full};
  if (alone) return {go: true};
  // More jobs than cores does not get more done, and runs tests into their time limits.
  const cores = idle - sum(first, t => needed(t).cores);
  return need.cores <= cores ? {go: true} : {wait: `it needs about ${need.cores} cores and ${Math.max(0, Math.floor(cores))} of ${ncpu} are free, with ${[...running, ...first].map(t => t.what).join(' and ')} before it`};
};

const endsOf = folder => join(folder, 'heavy-ended');
/** How a release ended, for the work list: one that left no word was cut off. */
const keepEnd = async (folder, name, code) => {
  const ends = endsOf(folder);
  await mkdir(ends, {recursive: true, mode: 0o700});
  for (const old of await readdir(ends)) if (Date.now() - Number(old.split('-')[0]) > 30 * 24 * 60 * MINUTE) await rm(join(ends, old), {force: true});
  await writeFile(join(ends, `${name}.json`), JSON.stringify({code, at: Date.now()}), {mode: 0o600});
};
export const endOf = (folder, ticket) => readFile(join(endsOf(folder), ticket), 'utf8').then(JSON.parse).catch(() => null);

/**
 * Waits for a turn, runs `command` and gives the slot back. Resolves to the command's exit code. `say` tells the caller
 * why it waits. It gives up waiting when the process that asked for it has gone. While the command runs, what it takes is
 * measured for the next time; what it leaves running is ended after it.
 */
export const runHeavy = async ({kind, what, command, folder = DATA_DIR, cwd = process.cwd(), env = process.env, pid = process.pid, owner = process.ppid, say = text => console.error(text), every = 5000, isAlive = alive, room = () => capacity(folder), start = spawn, interactive = process.stdin.isTTY, releases = () => runningReleases({notAbove: pid}), follow = followJob, measureEvery = 20_000, leftovers = endLeftovers}) => {
  if (!KINDS.includes(kind) && kind !== UPKEEP) throw new Error(`"kind" is one of: ${KINDS.join(', ')}`);
  if (!what?.trim()) throw new Error('Say what it is, in "what"');
  if (!command?.length) throw new Error('Give the command after --, like: heavy \'{"kind":"suite","what":"api tests"}\' -- npm test');
  // Leading `NAME=value` words are settings for the command, as a shell would take them.
  const at0 = command.findIndex(word => !/^[A-Za-z_]\w*=/.test(word));
  const [program, ...args] = command.slice(at0);
  const settings = Object.fromEntries(command.slice(0, at0).map(word => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]));
  // A release command is one whatever it was called, so that it runs alone.
  const line = command.map(word => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)).join(' ');
  if (releaseIn(line)) kind = 'release';
  let name;
  const run = () => start(program, args, {stdio: 'inherit', cwd, env: {...env, ...settings, [SLOT]: name}});
  const ended = child => {
    const done = new Promise((done, fail) => {
      child.on('error', error => fail(new Error(`Could not run "${program}": ${error.code === 'ENOENT' ? 'there is no such program here' : error.message}`)));
      child.on('exit', (code, signal) => done(code ?? 128 + (constants.signals[signal] ?? 0)));
    });
    // It may fail before anyone waits for it, which must not bring this down halfway through writing its place.
    done.catch(() => {});
    return done;
  };
  const queue = join(folder, 'heavy');
  // Already inside a slot: waiting for another would be waiting for itself. One that is over opens nothing.
  if (isSlot(env[SLOT], await listQueue(folder, {isAlive}))) {
    name = env[SLOT];
    return ended(run());
  }
  await mkdir(queue, {recursive: true, mode: 0o700});
  const at = Date.now();
  name = `${at}-${pid}`;
  const key = await jobKey({kind, command: [program, ...args], cwd});
  const usual = kind === 'suite' && onlySomeTests(line) ? 'tests' : kind;
  // The chat or agent that asked, so that its waiting shows where its work is listed.
  const chat = env.CLAUDE_CODE_SESSION_ID || env.PI_SESSION_ID;
  const mine = {name: `${name}.json`, pid, kind, what: what.trim().slice(0, 200), cwd, at, ...(chat && {chat}), need: await needOf(folder, key, usual)};
  const file = join(queue, mine.name);
  const write = async () => {
    await writeFile(`${file}.tmp`, JSON.stringify(mine), {mode: 0o600});
    await rename(`${file}.tmp`, file);
  };
  const release = () => rm(file, {force: true});
  await write();
  try {
    let told = '';
    for (;;) {
      const turn = turnFor(mine, await listQueue(folder, {isAlive}), await room(), Date.now(), await releases());
      if (turn.go) {
        mine.startedAt = Date.now();
        delete mine.waiting;
        delete mine.short;
        await write();
        // A release may have joined since the queue was read. It reads after joining, so one of the two sees the other.
        const passed = kind !== 'server' && (await listQueue(folder, {isAlive})).some(t => ALONE.has(t.kind) && t.name !== mine.name && (!ALONE.has(kind) || t.startedAt));
        if (!passed) break;
        delete mine.startedAt;
        await write();
        continue;
      }
      // The numbers in it change all the time; only another reason is news.
      const reason = turn.wait.replace(/\d+/g, '#').split(' Most used by')[0];
      if (reason !== told) say(`Waiting for a slot for ${mine.what}: ${turn.wait}`);
      told = reason;
      const short = turn.short ? mine.short ?? Date.now() : undefined;
      if (mine.waiting !== turn.wait || mine.short !== short) {
        Object.assign(mine, {waiting: turn.wait, short});
        await write();
      }
      await new Promise(done => setTimeout(done, every));
      if (owner > 1 && !isAlive(owner)) throw new Error('Whoever asked for this slot has gone, so it was given up');
    }
    const child = run();
    const done = ended(child);
    // A terminal sends Ctrl-C to the command itself, and passing it on again would make some take it as "force quit".
    const signals = interactive ? ['SIGTERM', 'SIGHUP'] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const forward = signal => child.kill(signal);
    const stay = () => {};
    for (const signal of signals) process.on(signal, forward);
    if (interactive) process.on('SIGINT', stay);
    let watch;
    let looking = null;
    try {
      mine.child = child.pid;
      await write();
      const job = follow(child.pid);
      // One look at a time, however long it takes on a busy Mac.
      const look = () => (looking ??= job.look().then(async taken => {
        mine.now = taken;
        await write();
      }).catch(() => {}).finally(() => (looking = null)));
      watch = setInterval(look, measureEvery);
      const code = await done;
      clearInterval(watch);
      if (kind === 'release') await keepEnd(folder, name, code).catch(error => say(`How this ended could not be kept: ${error.message}`));
      const taken = job.taken();
      // One too short to be seen says nothing about the next.
      if (mine.now) await keepRun(folder, key, mine, taken).catch(error => say(`What this took could not be kept: ${error.message}`));
      return code;
    } finally {
      clearInterval(watch);
      // Its last writing must not bring the place back once it is given up.
      await looking;
      for (const signal of signals) process.off(signal, forward);
      process.off('SIGINT', stay);
      const {ended: stopped, kept} = await leftovers(name).catch(() => ({ended: [], kept: []}));
      if (stopped.length) say(`Ended what this left running: ${stopped.join(', ')}`);
      if (kept.length) say(`Left running, as something still uses it: ${kept.join(', ')}. It is ended once nothing does`);
    }
  } finally {
    await release();
  }
};
