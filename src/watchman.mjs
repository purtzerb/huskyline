import {existsSync} from 'node:fs';
import {readFile, rm} from 'node:fs/promises';
import {join, sep} from 'node:path';
import {busyFolders} from './copies.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {listQueue} from './heavy.mjs';
import {runningReleases} from './release.mjs';
import {DATA_DIR, HOME, inBatches, namesOf, program, run, usualName, WORK_MOUNT} from './util.mjs';

/**
 * Watchman keeps every folder it was ever asked to watch in memory, also the code copies that are finished. Their
 * watches are dropped here. A watch that is still wanted is made again by the next program that asks for it, so the
 * folder is left as it is. Dropping a watch gives no memory back: for that watchman is shut down once it holds much,
 * and it starts again when a program asks for it.
 */

const WATCHMAN = program('watchman');
const SIMDECK = join(HOME, '.local/state/simdeck/status.json');
/** Only copies and scratch folders. Nothing of the owner's own, such as what is under Documents. */
const UNDER = [join(HOME, '.cache'), '/private/tmp', ...(WORK_MOUNT ? [WORK_MOUNT] : [])];
const IDLE_MINUTES = 120;

const commandLines = () => run('ps', ['-Aww', '-o', 'command='], {timeout: 30_000});
/** The projects whose devices SimDeck holds. None when it does not run. */
const simdeckFolders = async () => {
  const text = await readFile(SIMDECK, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}';
    throw error;
  });
  return (JSON.parse(text).devices ?? []).flatMap(d => d.owner?.cwd ?? []);
};

const inside = (folder, root) => usualName(folder) === usualName(root) || usualName(folder).startsWith(usualName(root) + sep);
/** Whether a command names the folder, however it is quoted or followed, also by the short name of /private/tmp. */
const named = (commands, root) => [...namesOf(root), ...(root.startsWith('/private/tmp/') ? [root.slice('/private'.length)] : [])]
  // What only starts the same is another folder.
  .some(name => new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`).test(commands));

/** Drops the watches nothing uses; gives their folders. Throws, having dropped nothing, when it cannot tell what runs. */
export const dropIdleWatches = async ({bin = WATCHMAN, under = UNDER, busy = busyFolders, commands = commandLines, simdeck = simdeckFolders} = {}) => {
  if (!existsSync(bin)) return [];
  // Never starts a watchman that is not running: that one watches nothing.
  const watchman = async (...args) => JSON.parse(await run(bin, ['--no-spawn', ...args], {timeout: 30_000}));
  const {roots} = await watchman('watch-list');
  const ours = roots.filter(root => under.some(folder => root.startsWith(folder + sep)));
  if (!ours.length) return [];
  const [cwds, lines, devices] = await Promise.all([busy(), commands(), simdeck()]);
  const folders = [...cwds, ...devices];

  const used = async root => {
    if (folders.some(folder => inside(folder, root)) || named(lines, root)) return true;
    // Metro and others that follow changes hold a subscription, wherever they were started.
    const {subscribers, subscriptions} = await watchman('debug-get-subscriptions', root);
    if (!Array.isArray(subscribers) || !Array.isArray(subscriptions)) throw new Error('watchman gave an answer that cannot be read');
    if (subscribers.length || subscriptions.length) return true;
    // Asked of the disk, as a watch that fell behind cannot answer. The files watchman makes to keep up do not count.
    const recent = await run('/usr/bin/find', [root, '-mindepth', '1', '-name', '.git', '-prune', '-o', '!', '-name', '.watchman-cookie*', '-mmin', `-${IDLE_MINUTES}`, '-print', '-quit']);
    return Boolean(recent);
  };

  const dropped = [];
  await inBatches(ours, 4, async root => {
    // What cannot be looked into keeps its watch until a later time.
    if (existsSync(root) && (await used(root).catch(() => true))) return;
    // One that will not go, such as one that is already gone, holds up none of the others.
    await watchman('watch-del', root).then(
      () => dropped.push(root),
      error => console.error(`Watchman: could not drop the watch on ${root}: ${error.message}`),
    );
  });
  return dropped;
};

const GB = 1024 ** 3;
/**
 * Past this it is shut down when nothing needs it. Past the second, only heavy work keeps it, somebody following files
 * does not, and the lead hears that it is still running.
 */
const BLOATED = 4 * GB;
const TOLD = 10 * GB;
/**
 * Each folder it ever watched keeps about 13 of its ports, and some at `fseventsd`, also once the watch is dropped; only
 * its end gives them back. From about 40 folders it is shut down too, unless somebody follows files through it.
 */
const MANY_PORTS = 500;
/** Where the machine's findings read that it could not be shut down. */
export const WATCHMAN_STUCK = 'watchman.json';
const FOOTPRINT = '/usr/bin/footprint';
/** Programs that follow files through watchman, as a heavy job runs them. */
const FOLLOWS = /(?:^|[\s/])(?:jest|metro)(?=$|[\s/.-])|(?:react-native|expo)\S* (?:start|run:)/;

const watchmanPids = async () => (await run('/usr/bin/pgrep', ['-x', 'watchman'], {allowFailure: true})).split('\n').filter(Boolean).map(Number);
const processList = () => run('ps', ['-Aww', '-o', 'pid=,ppid=,command='], {timeout: 30_000});

/** `phys_footprint`, which counts what is compressed or swapped out; `ps` does not. */
const footprintOf = async (bin, pid) => {
  const out = await run(bin, ['-p', String(pid), '--noCategories', '-f', 'bytes'], {timeout: 30_000});
  const found = out.match(/phys_footprint: (\d+) B/);
  if (!found) throw new Error('`footprint` did not say what watchman holds');
  return Number(found[1]);
};

const portsOf = async pid => Number((await run('/usr/bin/top', ['-l', '1', '-pid', String(pid), '-stats', 'pid,ports'], {allowFailure: true})).match(new RegExp(`^\\s*${pid}\\*?\\s+(\\d+)`, 'm'))?.[1] ?? 0);

/** Whether any program follows the files of a watch, however it was started. One that does not answer is stuck. */
const followed = async bin => {
  const ask = async (...args) => JSON.parse(await run(bin, ['--no-spawn', ...args], {timeout: 30_000}));
  try {
    const {roots} = await ask('watch-list');
    const found = await Promise.all(roots.map(root => ask('debug-get-subscriptions', root)));
    return found.some(({subscribers}) => subscribers?.length);
  } catch {
    return false;
  }
};

/** What of the running heavy work needs watchman, in words, or null. */
const neededBy = (tickets, ps, releases) => {
  const release = tickets.find(t => t.kind === 'release')?.what ?? releases[0]?.kind;
  if (release) return `the release ${release}`;
  const rows = [...ps.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm)].map(([, pid, ppid, command]) => ({pid: Number(pid), ppid: Number(ppid), command}));
  return tickets.find(ticket => {
    const own = new Set([ticket.pid, ticket.child]);
    // Until no more are found below them, whatever order the list is in.
    for (let size = 0; size !== own.size;) {
      size = own.size;
      for (const row of rows) if (own.has(row.ppid)) own.add(row.pid);
    }
    return rows.some(row => own.has(row.pid) && FOLLOWS.test(row.command));
  })?.what ?? null;
};

/**
 * Shuts watchman down when it holds too much, or too many old folders, and nothing needs it (see above). Gives what it held
 * when it did. What it cannot shut down and is very big is noted for the lead.
 */
export const freeWatchman = async ({
  bin = WATCHMAN, footprint = FOOTPRINT, folder = DATA_DIR, pids = watchmanPids, ports = portsOf, commands = processList,
  queue = () => listQueue(folder), releases = () => runningReleases({strict: true}), now = Date.now,
} = {}) => {
  const file = join(folder, WATCHMAN_STUCK);
  // One that has just ended has no size to tell.
  const running = await pids();
  const sizes = await Promise.all(running.map(pid => footprintOf(footprint, pid).catch(error => error)));
  const held = Math.max(0, ...sizes.filter(Number.isFinite));
  if (!held && sizes.length) throw sizes[0];
  const many = held <= BLOATED && Math.max(0, ...(await Promise.all(running.map(ports)))) > MANY_PORTS;
  if (held <= BLOATED && !many) return void (await rm(file, {force: true}));
  let why;
  try {
    const [tickets, ps, shipping] = await Promise.all([queue(), commands(), releases()]);
    const needed = neededBy(tickets.filter(t => t.startedAt), ps, shipping);
    if (needed) why = `${needed} is using it`;
    else if (held <= TOLD && (await followed(bin))) why = 'a program is following files through it';
    else {
      await run(bin, ['--no-spawn', 'shutdown-server'], {timeout: 60_000});
      await rm(file, {force: true});
      console.log(`Watchman: shut down, as it held ${many ? 'many old folders' : `${(held / GB).toFixed(1)} GB`}. It starts again when needed`);
      return held;
    }
  } catch (error) {
    why = `it could not be shut down: ${error.message.split('\n')[0]}`;
  }
  console.log(`Watchman holds ${(held / GB).toFixed(1)} GB and was left running: ${why}`);
  if (held <= TOLD) return void (await rm(file, {force: true}));
  const since = (await readJsonFile(file, null).catch(() => null))?.since ?? now();
  await writePrivate(file, {since, at: now(), gb: Math.round(held / GB), why});
};
