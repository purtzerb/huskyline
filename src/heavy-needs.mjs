import {createHash} from 'node:crypto';
import {mkdir, readdir, statfs} from 'node:fs/promises';
import {cpus, totalmem} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {releaseIn} from './release.mjs';
import {git, HOME, run} from './util.mjs';

/**
 * What heavy jobs really take. While one runs, the memory, processor time and disk of everything it started is followed; what it
 * took at most is kept under what it is, and the next one like it is let in by that. Commands may hold passwords, so only
 * a hash of one is kept.
 */

const GB = 1024 ** 3;
const DAY = 24 * 60 * 60_000;
const KEPT = 5;
/** A little more than was ever seen, as two runs are never the same. */
const MARGIN = 1.1;
/** Times what is usual for its kind. */
const MOST_DISK = 4;

/**
 * Taken for a job that has not run before, in GB and cores. Measured on a Mac with 18 cores: an app's server gate and the
 * test runs, an Android and an iPhone build, a few test files. The disk is a careful guess until a job has run.
 */
const LARGE = {
  release: {memory: 36, cores: 16, disk: 15},
  build: {memory: 16, cores: 8, disk: 10},
  suite: {memory: 14, cores: 8, disk: 3},
  server: {memory: 4, cores: 1, disk: 1},
  apiGate: {memory: 27, cores: 12, disk: 3},
  appGate: {memory: 8, cores: 5, disk: 2},
  phones: {memory: 20, cores: 6, disk: 5},
  chats: {memory: 2, cores: 3, disk: 1},
  tests: {memory: 5, cores: 4, disk: 1},
  upkeep: {memory: 0, cores: 0, disk: 0},
};

/** The numbers of the queue were found on a Mac with 128 GB and 18 cores. A smaller one gets its share of them, but no job
 * that can wait for its turn is taken for less than 4 GB. A server cannot wait: it is refused. */
const [memoryHere, coresHere] = process.env.HUSKYLINE_MAC?.split('x').map(Number) ?? [totalmem() / GB, cpus().length];
export const share = amount => Math.max(1, Math.round(amount * Math.min(1, memoryHere / 128)));
const shareOfCores = amount => Math.max(1, Math.round(amount * Math.min(1, coresHere / 18)));
export const USUAL = Object.fromEntries(Object.entries(LARGE).map(([kind, u]) => [kind, {...u, memory: u.memory && Math.max(kind === 'server' ? 1 : 4, share(u.memory)), cores: u.cores && shareOfCores(u.cores)}]));

/** In GB, where the owner's work lies; null when it cannot be told. */
export const diskFree = () => statfs(HOME).then(s => (s.bavail * s.bsize) / GB, () => null);

const CAN_FREE = `ObjC.import('Foundation'); ObjC.import('stdlib'); const r = $(); $.NSURL.fileURLWithPath($.getenv('WB_DISK')).getResourceValueForKeyError(r, 'NSURLVolumeAvailableCapacityForImportantUsageKey', null); ObjC.unwrap(r)`;
const askMac = () => run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', CAN_FREE], {timeout: 10_000, env: {WB_DISK: HOME}});
const ASK_MAC = 2 * 60_000;
/** In GB: always left on the disk. */
export const KEEP_DISK = 25;
/** So much has to be free this second: macOS clears its snapshots only as it needs the room, and may be slower than a build writes. */
export const LEAST_DISK = 12;

/**
 * The disk in GB: `now` is free this second, and `room` is what macOS can free when a job needs it. What was deleted stays in the
 * hourly snapshots of Time Machine for a day, and macOS clears those only as it needs the room. That is asked for beside everything
 * else; when it cannot be told, `room` is what is free now.
 */
export const createDiskRoom = ({free = diskFree, ask = askMac, clock = Date.now} = {}) => {
  let known = null;
  let asking = null;
  let askedAt = -Infinity;
  return async () => {
    if (!asking && clock() - askedAt >= ASK_MAC) {
      askedAt = clock();
      asking = Promise.resolve().then(ask).then(text => (known = Number(String(text).trim() || NaN) / GB), () => (known = null)).finally(() => (asking = null));
      // Only the first time there is nothing to go by yet.
      if (known === null) await asking;
    }
    const now = await free();
    return {now, room: now !== null && known > now ? known : now};
  };
};
export const diskRoom = createDiskRoom();

/** Memory that can be given out without pushing anything to disk: free pages, and those that only cache files. */
export const parseFree = text => {
  const page = Number(text.match(/page size of (\d+)/)?.[1]);
  const pages = name => Number(text.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm'))?.[1]);
  return page * (pages('Pages free') + pages('File-backed pages'));
};

/** The same command in another copy of the same repo is the same job. */
export const jobKey = async ({kind, command, cwd}) => {
  const release = releaseIn(command.join(' '));
  if (release) return `release-${release}`;
  const common = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => '');
  const repo = common ? basename(dirname(resolve(common.trim()))) : basename(cwd);
  return `${kind}-${createHash('sha256').update(JSON.stringify([repo, command.map(word => word.replaceAll(cwd, '.'))])).digest('hex').slice(0, 16)}`;
};

/** What is called the same is taken to be alike when the command is a new one: another file, another branch. */
export const nameKey = (kind, what) => `named-${kind}-${createHash('sha256').update(what.toLowerCase().replace(/\b[0-9a-f]{7,}\b|\d+/g, '#').trim()).digest('hex').slice(0, 16)}`;

const folderOf = data => join(data, 'heavy-needs');

/** Enough different jobs of one sort to say what the next one will be like. */
const ENOUGH = 5;
const GUESSED = new Set(['suite', 'build', 'tests']);
/** For a job never seen: what most of its sort took on this Mac, or the careful start value while too few are known. */
const guessOf = async (data, usual) => {
  if (!GUESSED.has(usual)) return USUAL[usual];
  const names = (await readdir(folderOf(data)).catch(() => [])).filter(n => n.endsWith('.json') && !n.startsWith('named-'));
  const all = (await Promise.all(names.map(n => readJsonFile(join(folderOf(data), n), null).catch(() => null)))).filter(k => k?.runs.length && (k.usual ?? k.kind) === usual);
  if (all.length < ENOUGH) return USUAL[usual];
  /** Four of five took no more. */
  const most = name => all.map(k => Math.max(...k.runs.map(r => r[name] ?? 0))).toSorted((a, b) => a - b)[Math.ceil(all.length * 0.8) - 1];
  const within = name => Math.min(USUAL[usual][name], Math.max(1, Math.ceil(most(name) * MARGIN)));
  // Many short jobs hide how many cores a real suite takes, and too many at once cost tests their time limits.
  return {memory: within('memory'), cores: Math.max(USUAL[usual].cores / 2, within('cores')), disk: USUAL[usual].disk};
};

/** What a job is taken to need: what it took in its last runs, or what is usual for its kind. */
export const needOf = async (data, key, usual, byName) => {
  const read = name => readJsonFile(join(folderOf(data), `${name}.json`), null).catch(() => null);
  const kept = await read(key) ?? (byName ? await read(byName) : null);
  if (!kept?.runs.length) return {...await guessOf(data, usual), measured: false};
  const most = name => Math.max(...kept.runs.map(r => r[name]));
  // Runs from before the disk was followed do not say.
  // What others wrote meanwhile is in it, so it counts only up to a limit: one odd run must not keep a job from ever starting again.
  const disk = Math.min(USUAL[usual].disk * MOST_DISK, Math.max(...kept.runs.map(r => r.disk ?? USUAL[usual].disk)));
  const least = usual === 'phones' ? USUAL.phones : {memory: 0, cores: 0};
  return {memory: Math.max(least.memory, Math.ceil(most('memory') * MARGIN * 10) / 10), cores: Math.max(least.cores, Math.ceil(most('cores'))), disk: Math.ceil(disk * MARGIN * 10) / 10, seconds: most('seconds'), measured: true};
};

export const keepRun = async (data, key, {kind, what, usual = kind}, taken) => {
  const file = join(folderOf(data), `${key}.json`);
  await mkdir(folderOf(data), {recursive: true, mode: 0o700});
  const before = await readJsonFile(file, null).catch(() => null);
  await writePrivate(file, {kind, what, usual, runs: [...(before?.runs ?? []), {at: Date.now(), ...taken}].slice(-KEPT)});
};

/** What was measured in the last days, the largest first. */
export const listNeeds = async (data, now = Date.now()) => {
  const names = (await readdir(folderOf(data)).catch(() => [])).filter(n => n.endsWith('.json') && !n.startsWith('named-'));
  const all = await Promise.all(names.map(n => readJsonFile(join(folderOf(data), n), null).catch(() => null)));
  return all.filter(k => k?.runs.length && now - k.runs.at(-1).at < 7 * DAY).map(({kind, what, runs}) => ({
    kind, what, runs: runs.length, memory: Math.max(...runs.map(r => r.memory)), cores: Math.max(...runs.map(r => r.cores)), seconds: runs.at(-1).seconds,
  })).toSorted((a, b) => b.memory - a.memory);
};

const seconds = time => time.split(/[-:]/).reduce((sum, part) => sum * 60 + Number(part), 0);
const readRows = async () => (await run('/bin/ps', ['-Ao', 'pid=,ppid=,time=,rss='], {env: {LC_ALL: 'C'}})).split('\n').flatMap(line => {
  const [pid, ppid, time, rss] = line.trim().split(/\s+/);
  return rss ? [{pid: Number(pid), ppid: Number(ppid), used: seconds(time), resident: Number(rss) / 1024 ** 2}] : [];
});
/** In GB, with what is compressed or swapped out, which `ps` leaves out. */
const readFootprints = async () => new Map((await run('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem'], {env: {LC_ALL: 'C'}, allowFailure: true})).split('\n').flatMap(line => {
  const [, pid, number, unit] = line.match(/^\s*(\d+)\*?\s+([\d.]+)([KMG])/) ?? [];
  return pid ? [[Number(pid), Number(number) * {K: 1024, M: 1024 ** 2, G: GB}[unit] / GB]] : [];
}));

/** Follows a job and everything below it. `look` takes one measurement; `taken` says what it took so far. */
export const followJob = (root, {rows = readRows, footprints = readFootprints, disk = diskFree, now = Date.now} = {}) => {
  const started = now();
  // What has once been below the job stays its own, also when it goes on without its parent, as Gradle's daemon does.
  const own = new Map([[root, 0]]);
  let total = 0;
  let last = {at: started, total: 0};
  let peak = 0;
  let lately = [];
  /** How much less disk is free than before it began. What others write meanwhile is in it: too much is the safe side. */
  let written = 0;
  const before = disk();
  const look = async () => {
    const [list, held, was, is] = await Promise.all([rows(), footprints(), before, disk()]);
    const writes = Number.isFinite(was) && Number.isFinite(is) ? Math.max(0, was - is) : 0;
    written = Math.max(written, writes);
    const byPid = new Map(list.map(p => [p.pid, p]));
    // A number that has done less than before belongs to another program by now.
    for (const [pid, used] of own) if (pid !== root && !(byPid.get(pid)?.used >= used)) own.delete(pid);
    for (let size = 0; size !== own.size;) {
      size = own.size;
      for (const p of list) if (own.has(p.ppid) && !own.has(p.pid)) own.set(p.pid, 0);
    }
    let memory = 0;
    for (const [pid, before] of own) {
      const p = byPid.get(pid);
      if (!p) continue;
      total += Math.max(0, p.used - before);
      own.set(pid, p.used);
      memory += held.get(pid) ?? p.resident;
    }
    const at = now();
    const cores = (total - last.total) / Math.max(1, (at - last.at) / 1000);
    last = {at, total};
    peak = Math.max(peak, memory);
    lately = [...lately.filter(l => at - l.at <= 2 * 60_000), {at, memory}];
    const grew = memory - Math.min(...lately.map(l => l.memory));
    return {at, grew: Math.round(grew * 10) / 10, memory: Math.round(memory * 10) / 10, cores: Math.round(cores * 10) / 10, disk: Math.round(writes * 10) / 10};
  };
  return {
    look,
    taken: () => {
      const seconds = Math.max(1, Math.round((now() - started) / 1000));
      return {memory: Math.round(peak * 10) / 10, cores: Math.round((total / seconds) * 10) / 10, disk: Math.round(written * 10) / 10, seconds};
    },
  };
};
