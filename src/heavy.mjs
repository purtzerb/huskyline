import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import {constants, cpus, uptime} from 'node:os';
import {join, resolve} from 'node:path';
import {readJsonFile} from './files.mjs';
import {diskRoom, followJob, jobKey, KEEP_DISK, keepRun, LEAST_DISK, nameKey, needOf, parseFree, share, USUAL} from './heavy-needs.mjs';
import {heavyIn, onlySomeTests} from './heavy-words.mjs';
import {endLeftovers, SLOT} from './leftovers.mjs';
import {NAMES, releaseIn, runningReleases} from './release.mjs';
import {DATA_DIR, expand, git, run as execute, SETTINGS} from './util.mjs';
import {workTemp} from './work-disk.mjs';

/**
 * A queue for heavy work that any agent can use, whatever program it is. `huskyline heavy` waits for its turn, runs the command
 * and gives the slot back when it ends. Each place in the queue is one small file named for the waiting process, so no
 * server has to be up, and one whose process has gone counts for nothing. It holds work back; it never stops any.
 * A job starts when what it took in earlier runs fits in the memory, disk and cores that are free. How many run does not
 * matter, only what they take. A release runs alone: it
 * waits for the builds and suites that run, and nothing new starts while it waits or runs. Release scripts count
 * as one however they were started. Servers already up are left alone.
 */

export const KINDS = ['build', 'suite', 'server', 'release', 'chats'];
/** Until measured: a chat started with its prompt works through without a pause, and holds little. */
const PER_CHAT = {memory: 0.6, cores: 1};
const MOST_CHATS = 50;
/** Like a release it has the Mac alone, but it lets releases go first. Only Huskyline itself asks for it. */
const UPKEEP = 'upkeep';
const ALONE = new Set(['release', UPKEEP]);
const GB = 1024 ** 3;
const MINUTE = 60_000;
const STALE = 5 * MINUTE;
/** In GB: always left for the owner, their programs and the agents, more once the Mac is short. A job that runs by itself may go further. */
const KEEP = share(10);
const KEEP_SHORT = share(20);
/** In pages a second, to and from the disk: this much is felt. How much lies in swap says nothing, as it stays there for days. */
const SWAPPING = 1000;
const KEEP_ALONE = share(8);
const KEEP_CORES = 2;
/** Tests wait for databases and clocks a good part of the time, so more of them than cores still gets more done. */
const OVERBOOK = 1.5;
/** Running this long, a job that was only guessed counts with what it holds and how it grows. */
const SETTLED = 2 * MINUTE;
/** A smaller job may pass a larger one that waits, but only for so long; then the room it needs is kept free for it. */
const PATIENCE = 10 * MINUTE;
/** The one whose turn it is waits only this long for cores alone: small jobs that follow each other would take each one that gets free. */
const PATIENCE_CORES = 3 * MINUTE;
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
export const limitOf = kind => (kind === 'release' || kind === 'chats' ? RELEASE_LIMIT : SLOT_LIMIT);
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
  // What the owner moved to the front on their Requests page, by the chat of the agent that asks.
  const first = names.length ? await readFile(join(folder, 'heavy-first.json'), 'utf8').then(JSON.parse).catch(() => ({})) : {};
  for (const name of names) {
    const ticket = await readFile(join(queue, name), 'utf8').then(JSON.parse).catch(() => null);
    if (!ticket) continue;
    // After a restart of the Mac a number can belong to another program.
    // The command may outlive the one that queued for it, and then still takes its room.
    if (ticket.at < booted || (!isAlive(ticket.pid) && !(ticket.child && isAlive(ticket.child)))) await rm(join(queue, name), {force: true});
    else tickets.push({...ticket, name, ...(first[ticket.chat] && {first: first[ticket.chat]})});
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
  const [text, state, disk] = await Promise.all([readMemory().catch(() => ''), readFile(join(folder, 'machine.json'), 'utf8').then(JSON.parse).catch(() => null), diskRoom()]);
  const free = parseFree(text) / GB;
  if (!Number.isFinite(free) || !state?.at || now - state.at > STALE) return {free: null, busy: null, critical: false, outside: [], biggest: ''};
  const heavy = state.groups.filter(g => (g.kind === 'build' || g.kind === 'test') && g.cpu > 50 && !g.queued);
  return {
    free,
    keep: state.samples.at(-1)?.pressure >= 2 || state.samples.at(-1)?.swapRate > SWAPPING ? KEEP_SHORT : KEEP,
    disk: disk.room,
    diskNow: disk.now,
    // Metro runs in a release only while its phone pack does.
    packs: state.groups.filter(g => g.queued && g.kind === 'dev' && !state.groups.some(o => o.queued === g.queued && (o.kind === 'test' || o.kind === 'build') && o.cpu > 50)).map(g => g.queued),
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
const GATE = 2;
/** What a running job counts with: its measure, or once it has settled, what it holds instead of the guess it came with. */
const claim = (t, now) => {
  const has = taken(t, now);
  return t.now && t.need?.measured === false && now - t.startedAt >= SETTLED && has.memory > 0 ? {memory: has.memory + (has.grew ?? 0), cores: rank(t) === GATE ? Math.max(needed(t).cores, has.cores) : has.cores} : needed(t);
};
/** What a running job has not taken yet is still to come, so it is not free. */
const stillToCome = (running, now) => sum(running, t => Math.max(0, claim(t, now).memory - taken(t, now).memory));
/** Why it does not fit on the disk, or null. */
const diskShort = (mine, before, {disk, diskNow = disk}, now) => {
  const need = needed(mine).disk ?? 0;
  if (!need || !Number.isFinite(disk)) return null;
  if (diskNow < LEAST_DISK) return `only ${gb(diskNow)} of disk is really free, and it begins at ${gb(LEAST_DISK)}. macOS can free more, but does so only little by little`;
  const left = disk - KEEP_DISK - sum(before, t => Math.max(0, (needed(t).disk ?? 0) - (t.startedAt ? taken(t, now).disk ?? 0 : 0)));
  return need > left ? `it needs about ${gb(need)} of disk and ${gb(left)} can be given out (${gb(disk)} free)` : null;
};

/** Comparing models can always wait, and one of it at a time is enough. */
const BENCH = SETTINGS.modelBench && expand(SETTINGS.modelBench);
const isLast = t => Boolean(BENCH && t.cwd && (t.cwd === BENCH || t.cwd.startsWith(`${BENCH}/`)));
/** Production first, then the checks a release waits for, then what the owner made urgent, asked for just now or moved up, then the rest. */
const rank = t => (t.kind === 'release' ? 0 : t.kind === UPKEEP ? 1 : (/\bgate\b/i.test(t.what) && /release|bundle|update/i.test(t.what)) || /\brelease:/i.test(t.what) ? GATE : t.first?.urgent ? 3 : t.forOwner ? 4 : t.first ? 5 : isLast(t) ? 7 : 6);
const inOrder = (a, b) => rank(a) - rank(b) || (rank(a) === 5 || rank(a) === 3 ? a.first.place - b.first.place : 0) || (a.name < b.name ? -1 : 1);
/** Of those that wait, the one whose turn it is. A server never waits. */
export const nextIn = tickets => tickets.filter(t => !t.startedAt && t.kind !== 'server').toSorted(inOrder)[0];

/** Together, what may run beside a release; and one larger job while the release only drives its phones. */
const BESIDE = {memory: 5, cores: 4};
const BESIDE_PACK = {memory: 10, cores: 6, idle: 2};
/** What drives phones or writes to staging could disturb the release's own flows, however small it is. */
const TOUCHES = /\b(?:maestro|simctl|adb|emulator|simulators?|xcodebuild|gradlew?|i?phones?|android|screenshots?|pictures?|gallery|staging|stg|seed)\b|(?:maestro|sim|gallery)\/run\.sh|run:(?:ios|android)|seed:/i;
const STAGING = /\b(?:staging|stg)\b|(?:maestro|gallery)\/run\.sh|seed:/i;
/** What says of itself that it needs no staging, whatever a script it runs mentions. */
const NO_STAGING = /\b(?:store build|production app|no staging|local|unit tests|server tests)\b/i;
/** Whether it may use staging. What drives phones is taken to, as the app on them talks to it, unless its name says otherwise. */
const usesStaging = ({what, line = '', text = ''}) => STAGING.test(`${what} ${line}`) || (!NO_STAGING.test(what) && (TOUCHES.test(`${what} ${line} ${text}`) || STAGING.test(text)));
/** One that queued before this was asked goes by its name. */
const onStaging = t => t.staging ?? (t.apart !== true && usesStaging(t));
/** Read from the command, and from the script it runs, when it queues: whether it leaves phones and staging alone, and whether it uses staging. */
export const whatItTouches = async ({what, line, command, cwd}) => {
  const script = command.find(word => /\.(?:sh|bash|m?js|py)$/.test(word));
  const text = script ? await readFile(resolve(cwd, script), 'utf8').catch(() => '') : '';
  return {apart: !TOUCHES.test(`${what} ${line} ${text}`), staging: usesStaging({what, line, text})};
};
/** Whether `t` may start beside the running `release`, by what those beside it really hold. */
const fitsBeside = (t, release, tickets, room, now) => {
  if (!t.apart || !['suite', 'build', 'chats'].includes(t.kind) || release.kind !== 'release' || !release.startedAt) return false;
  const beside = tickets.filter(o => o.beside && o.startedAt && o.name !== t.name);
  const need = needed(t);
  const large = one => one.memory > BESIDE.memory || one.cores > BESIDE.cores;
  if (large(need)) {
    return need.memory <= BESIDE_PACK.memory && need.cores <= BESIDE_PACK.cores && Boolean(room.packs?.includes(release.name)) && Boolean(release.now) && now - release.now.at < FRESH && release.now.cores < BESIDE_PACK.idle && !beside.some(o => large(needed(o)));
  }
  const small = beside.filter(o => !large(needed(o))).map(o => claim(o, now));
  return need.memory + sum(small, c => c.memory) <= BESIDE.memory && need.cores + sum(small, c => c.cores) <= BESIDE.cores;
};

/**
 * Whether the one holding `mine` may start now: {go} or {wait: why}. Throws when it never should. A server holds its slot
 * for as long as it runs, so one that cannot have it is told at once instead of waiting with no end.
 */
export const turnFor = (mine, tickets, room, now = Date.now(), releasing = []) => {
  const {free, busy, ncpu, critical, keep = KEEP} = room;
  const takes = t => taken(t, now);
  const server = mine.kind === 'server';
  // Release scripts started without the queue hold the Mac all the same.
  const started = releasing.filter(r => r.minutes * MINUTE < RELEASE_LIMIT);
  // A deploy to staging builds elsewhere and takes next to nothing here, so it holds back only what uses staging, and releases.
  const deploying = started.some(r => r.kind === 'deploy');
  const held = t => deploying && (ALONE.has(t.kind) || (t.kind !== 'server' && onStaging(t)));
  const outside = started.find(r => r.kind !== 'deploy' || held(mine));
  const others = tickets.filter(t => t.name !== mine.name && (t.kind === 'server') === server);
  const running = others.filter(t => t.startedAt && (server || counts(t, now)));
  const ahead = others.filter(t => !t.startedAt && (server ? t.name < mine.name : inOrder(t, mine) < 0 && !held(t)));
  if (server) {
    const gate = outside ? NAMES[outside.kind] : tickets.find(t => ALONE.has(t.kind) && (t.startedAt || !held(t)))?.what;
    if (gate) throw new Error(`Not started: a release runs alone on this Mac (${gate}). Start the server once it has finished`);
    // Those still on their way count too: two started at once must not both get in.
    const twin = [...running, ...ahead].find(t => t.cwd === mine.cwd);
    if (twin) throw new Error(`A server is already running from this folder (${twin.what}, process ${twin.pid}): use it instead of starting another`);
    if (critical) throw new Error('Not started: memory or disk is critically short');
    if (free !== null) {
      const before = tickets.filter(t => t.name !== mine.name && (t.startedAt ? t.kind === 'server' || counts(t, now) : t.name < mine.name));
      const left = free - stillToCome(before, now) - keep;
      const short = needed(mine).memory > left ? `it needs about ${gb(needed(mine).memory)} of memory and ${gb(left)} can be given out (${gb(free)} free). Most used by: ${room.biggest}` : diskShort(mine, before, room, now);
      if (short) throw new Error(`Not started: ${short}. Use a server that runs already, or try again later`);
    }
    return {go: true};
  }
  // Upkeep gives memory back, so it must not wait for any.
  if (critical && mine.kind !== UPKEEP) return {wait: 'memory or disk is critically short'};
  // Those that run alone go in turn, a release before upkeep, and before all builds and suites, those already waiting included.
  const before = t => (mine.kind === t.kind ? t.name < mine.name : t.kind === 'release' || !ALONE.has(mine.kind));
  const gate = others.find(t => ALONE.has(t.kind) && (t.startedAt ? running.includes(t) : before(t) && !diskShort(t, running, room, now) && !(held(t) && mine.steps)));
  // The one that runs matters here, not the next release: that one does not wait for what is beside.
  const release = running.find(t => t.kind === 'release');
  if (release && !outside && free !== null && fitsBeside(mine, release, tickets, room, now)) {
    const turn = tickets.filter(t => !t.startedAt && fitsBeside(t, release, tickets, room, now)).toSorted(inOrder)[0];
    const left = free - stillToCome(running, now) - keep;
    if (turn?.name === mine.name && needed(mine).memory <= left && !diskShort(mine, running, room, now)) return {go: true, beside: true};
  }
  if (!gate && outside?.kind === 'deploy' && !ALONE.has(mine.kind)) return {wait: `it may use staging, and the ${NAMES.deploy} is writing there. This starts by itself afterwards`};
  if (gate || outside) return {wait: `${gate?.kind === UPKEEP ? 'the Mac is held for upkeep' : 'a release runs alone'}: ${gate?.what ?? NAMES[outside.kind]}. This starts by itself afterwards`};
  if (ALONE.has(mine.kind)) {
    const others = running.filter(t => !t.beside);
    if (others.length) return {wait: `a release runs alone, after ${others.map(t => t.what).join(' and ')}`};
    // New ones are held back by the guard, so these end soon.
    if (room.outside?.length && now - mine.at < OUTSIDE) return {wait: `a release runs alone, after what runs outside the queue: ${room.outside.join(' and ')}`};
  }
  if (mine.kind === UPKEEP) return {go: true};
  const same = isLast(mine) && running.find(isLast);
  if (same) return {wait: `one of these at a time: ${same.what} is running`};
  const need = needed(mine);
  const coming = stillToCome([...running, ...tickets.filter(t => t.kind === 'server' && t.startedAt)], now);
  // What runs beside the queue, a new simulator for one, may hold back half of the cores and no more.
  const rest = Math.min(ncpu / 2, Math.max(0, busy - sum(running, t => takes(t).cores)));
  // Beside a release's gate nothing is overbooked: one once took 43 minutes that way instead of 16, and lost two tests.
  const idle = (mine.kind === 'suite' && !running.some(t => rank(t) === GATE) ? ncpu * OVERBOOK : ncpu) - KEEP_CORES - rest - sum(running, t => Math.max(claim(t, now).cores, takes(t).cores));
  /** One that fits now is about to start, so its room is gone already. */
  const starting = t => needed(t).memory <= free - coming - (running.length ? keep : KEEP_ALONE) && (!running.length || needed(t).cores <= idle);
  // What waits for the disk takes no room from anybody: waiting for others does not make its own.
  // Whose turn it is waits for nobody that waits, so no two can ever wait for each other.
  const next = nextIn(tickets.filter(t => !held(t) && !diskShort(t, running, room, now)));
  const onlyCores = t => t.name === next?.name && needed(t).memory <= free - coming - keep;
  const passes = t => need.memory < needed(t).memory && need.cores <= needed(t).cores && now - t.at < (onlyCores(t) ? PATIENCE_CORES : PATIENCE) && !starting(t);
  const first = next?.name === mine.name ? [] : ahead.filter(t => !passes(t) && !diskShort(t, running, room, now));
  const alone = !running.some(t => !ALONE.has(mine.kind) || !t.beside) && !first.length;
  if (free === null) return alone ? {go: true} : {wait: `${running.length} running, ${first.length} ahead: the Mac is not being measured, so one runs at a time`};
  const left = free - coming - sum(first, t => needed(t).memory) - (alone ? KEEP_ALONE : keep);
  if (need.memory > left && !(alone && mine.short && now - mine.short >= STARVED)) {
    return {wait: `it needs about ${gb(need.memory)} of memory and ${gb(left)} can be given out (${gb(free)} free${coming >= 1 ? `, ${gb(coming)} of it still to be used by what runs` : ''}${first.length ? `, ${gb(sum(first, t => needed(t).memory))} kept for ${first.length} ahead: ${first.map(t => t.what).join(', ')}` : ''}, ${alone ? KEEP_ALONE : keep} GB always stay free). Most used by: ${room.biggest}`, ...(alone && {short: true})};
  }
  // Unlike memory it is not given back by waiting for others alone, so a job by itself has to fit as well.
  const full = diskShort(mine, [...running, ...first], room, now);
  if (full) return {wait: full};
  const past = deploying && tickets.some(t => !t.startedAt && ALONE.has(t.kind));
  // They may go on for hours, so a release starts beside a few of them.
  const beside = mine.kind === 'chats' && mine.apart && need.memory <= BESIDE.memory && need.cores <= BESIDE.cores;
  const go = {go: true, ...(past && {past}), ...(beside && {beside})};
  if (alone) return go;
  // More jobs than cores does not get more done, and runs tests into their time limits.
  const cores = idle - sum(first, t => needed(t).cores);
  return need.cores <= cores ? go : {wait: `it needs about ${need.cores} cores and ${Math.max(0, Math.floor(cores))} of ${ncpu} are free, with ${[...running, ...first].map(t => t.what).join(' and ')} before it`};
};

const endsOf = folder => join(folder, 'heavy-ended');
/** How a release ended, for the work list: one that left no word was cut off. */
const keepEnd = async (folder, name, code, run) => {
  const ends = endsOf(folder);
  await mkdir(ends, {recursive: true, mode: 0o700});
  for (const old of await readdir(ends)) if (Date.now() - Number(old.split('-')[0]) > 30 * 24 * 60 * MINUTE) await rm(join(ends, old), {force: true});
  await writeFile(join(ends, `${name}.json`), JSON.stringify({code, at: Date.now(), ...(run && {run})}), {mode: 0o600});
};
export const endOf = (folder, ticket) => readFile(join(endsOf(folder), ticket), 'utf8').then(JSON.parse).catch(() => null);

const HERE = new URL(import.meta.url.split('?')[0]);
const changedAt = () => stat(HERE).then(s => s.mtimeMs, () => 0);
const loaded = await changedAt();
/** The rules as they are now: a job may wait for an hour, and a better rule must reach it without queueing again. */
const turnNow = async (...given) => {
  const now = await changedAt();
  const rules = now === loaded ? null : await import(`${HERE}?v=${now}`).catch(() => null);
  return (rules?.turnFor ?? turnFor)(...given);
};

/** What differs between two runs of the same release or gate: what is said about it, and which commit it names. */
const OWN_WORDS = /(^|\s)(?:--message|-m|--sha|--ref)(?:=|\s+)(?:'[^']*'|"[^"]*"|[^\s'";&|<>]+)/g;
const COMMIT = /\b(?=[a-f]*\d)[0-9a-f]{7,40}\b/g;
/**
 * What a release or gate was, so that the work list can tell that a later one made up for a failed one: {same, repo, commit}. `same` stands for
 * what it does, to where and for which version. Commands may hold passwords, so only a hash is kept. Null outside git.
 */
const releaseRun = async (command, line, cwd) => {
  const [repo, head] = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir', 'HEAD']).catch(() => '')).split('\n');
  if (!head) return null;
  const script = line.match(/scripts\/release\/\w+\.sh\b[^;&|<>\n'"]*(?:(?:'[^']*'|"[^"]*")[^;&|<>\n'"]*)*/)?.[0];
  const what = (script ?? command.join(' ').replaceAll(cwd, '.')).replace(OWN_WORDS, '$1').replace(COMMIT, '#').replace(/\s+/g, ' ').trim();
  const named = line.match(COMMIT)?.[0];
  const commit = named && (await git(cwd, ['rev-parse', '--verify', '-q', `${named}^{commit}`]).then(t => t.trim(), () => ''));
  const {version = ''} = await readJsonFile(join(cwd, 'package.json'), {}).catch(() => ({}));
  return {same: createHash('sha256').update(JSON.stringify([what, version])).digest('hex').slice(0, 16), repo, commit: commit || head};
};

/**
 * Waits for a turn, runs `command` and gives the slot back. Resolves to the command's exit code. `say` tells the caller
 * why it waits. It gives up waiting when the process that asked for it has gone. While the command runs, what it takes is
 * measured for the next time; what it leaves running is ended after it.
 */
export const runHeavy = async ({kind, what, forOwner = false, chats, command, folder = DATA_DIR, cwd = process.cwd(), env = process.env, pid = process.pid, owner = process.ppid, say = text => console.error(text), every = 5000, isAlive = alive, temp = workTemp, room = () => capacity(folder), start = spawn, interactive = process.stdin.isTTY, releases = () => runningReleases({notAbove: pid}), follow = followJob, measureEvery = 20_000, leftovers = endLeftovers}) => {
  if (!KINDS.includes(kind) && kind !== UPKEEP) throw new Error(`"kind" is one of: ${KINDS.join(', ')}`);
  if (kind === 'chats' && !(Number.isInteger(chats) && chats > 0 && chats <= MOST_CHATS)) throw new Error(`Say how many chats run at the same time, in "chats": 1 to ${MOST_CHATS}`);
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
  // Asked as it starts, as it may have waited for hours.
  const run = async () => {
    const TMPDIR = kind === 'suite' || kind === 'build' ? await temp().catch(() => null) : null;
    return start(program, args, {stdio: 'inherit', cwd, env: {...env, ...(TMPDIR && {TMPDIR}), ...settings, [SLOT]: name}});
  };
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
  const queued = await listQueue(folder, {isAlive});
  if (isSlot(env[SLOT], queued)) {
    name = env[SLOT];
    // A release clones packages from the main volume into its temporary folder, which only works on that one. So do its parts.
    if (queued.some(t => t.name === `${name}.json` && t.kind === 'release')) kind = 'release';
    return ended(await run());
  }
  await mkdir(queue, {recursive: true, mode: 0o700});
  const at = Date.now();
  name = `${at}-${pid}`;
  const each = kind === 'chats' ? `-${chats}` : '';
  const key = `${await jobKey({kind, command: [program, ...args], cwd})}${each}`;
  const byName = `${nameKey(kind, what)}${each}`;
  const gate = kind === 'suite' && heavyIn(line).some(f => /\bgate\b/.test(f.words));
  // Its phones run beside it, so what is measured below it is only a part.
  const phones = /scripts\/(?:maestro|sim|gallery)\/run\.sh/.test(line);
  const usual = phones ? 'phones' : gate ? (/\bapi\b/i.test(`${what} ${cwd.replaceAll('-', ' ')}`) ? 'apiGate' : 'appGate') : kind === 'suite' && onlySomeTests(line) ? 'tests' : kind;
  const needNow = async () => {
    const need = await needOf(folder, key, usual, byName);
    return each && !need.measured ? {...need, memory: Math.ceil(PER_CHAT.memory * chats), cores: PER_CHAT.cores * chats} : need;
  };
  // The chat or agent that asked, so that its waiting shows where its work is listed.
  const chat = env.CLAUDE_CODE_SESSION_ID || env.PI_SESSION_ID;
  const mine = {name: `${name}.json`, pid, kind, what: what.trim().slice(0, 200), ...(each && {chats}), cwd, at, ...(chat && {chat}), ...(forOwner && {forOwner: true}), steps: true, ...await whatItTouches({what, line, command, cwd}), need: await needNow()};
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
      // One like it may have been measured meanwhile.
      const need = await needNow();
      if (JSON.stringify(need) !== JSON.stringify(mine.need)) {
        mine.need = need;
        await write();
      }
      const turn = await turnNow(mine, await listQueue(folder, {isAlive}), await room(), Date.now(), await releases());
      if (turn.go) {
        mine.startedAt = Date.now();
        // Read as it starts, as the checkout may have moved while it waited.
        if (kind === 'release') mine.run = await releaseRun([program, ...args], line, cwd) ?? undefined;
        if (turn.beside) mine.beside = true;
        delete mine.waiting;
        delete mine.short;
        await write();
        // A release may have joined since the queue was read. It reads after joining, so one of the two sees the other.
        const passed = kind !== 'server' && !turn.beside && (await listQueue(folder, {isAlive})).some(t => ALONE.has(t.kind) && t.name !== mine.name && (t.startedAt || (!ALONE.has(kind) && !turn.past)));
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
    const child = await run();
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
      if (kind === 'release') await keepEnd(folder, name, code, mine.run).catch(error => say(`How this ended could not be kept: ${error.message}`));
      const taken = job.taken();
      // One too short to be seen says nothing about the next, nor does one that failed early.
      if (mine.now && (code === 0 || taken.memory > mine.need.memory)) await Promise.all([key, byName].map(k => keepRun(folder, k, {...mine, usual}, taken))).catch(error => say(`What this took could not be kept: ${error.message}`));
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
