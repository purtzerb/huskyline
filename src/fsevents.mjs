import {watch} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {runningReleases} from './release.mjs';
import {DATA_DIR, run} from './util.mjs';
import {openWorkDisk} from './work-disk.mjs';

/**
 * macOS' `fseventsd` tells programs which files changed. It keeps something of every watch that ever was, so it grows by
 * gigabytes a day on a Mac with many agents, and only a restart gives that back. It needs `sudo` to allow exactly that one command
 * without a password, and is off until the settings turn it on.
 *
 * The restart is not harmless. Once the new one took three minutes to answer; the network service `configd` hung on
 * it, macOS ended that after 60 seconds, took everybody for logged out and unmounted every disk image, the RAM disks of
 * a running production release's tests included. So it runs only as upkeep in the heavy queue, with the Mac to itself,
 * and the queue goes on only when file events arrive again and the RAM disks are back.
 */

const GB = 1024 ** 3;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Worth a restart when the Mac is quiet anyway, and worth making others wait for it. */
export const WORTH = 8;
export const PRESSING = 24;
/** Not again so soon: then it grows faster than a restart helps, and somebody has to look. */
const AGAIN = 2 * HOUR;
/** `configd` was ended after 60 seconds, so whatever follows from the restart has happened by then. */
const SETTLES = 2 * MINUTE;
const ANSWERS = 10 * MINUTE;
/** What the last restart did, for the machine's findings. */
export const FSEVENTS_FILE = 'fsevents-restart.json';

/** Whether to ask for a restart now: null, or why. `groups` is what the machine watch found. */
export const restartDue = ({memory, tickets, releases, groups, last, now = Date.now()}) => {
  if (!memory || memory < WORTH * GB || releases.length || (last && now - last.at < AGAIN)) return null;
  if (tickets.some(t => t.kind === 'release' || t.kind === 'upkeep')) return null;
  // A simulator somebody works with is not held by the queue.
  if (groups.some(g => (g.kind === 'simulator' || g.kind === 'emulator') && (g.inUse || g.cpu >= 50))) return null;
  const quiet = !tickets.some(t => t.kind !== 'server') && !groups.some(g => (g.kind === 'build' || g.kind === 'test') && g.cpu > 20);
  return quiet || memory >= PRESSING * GB ? `it holds ${Math.round(memory / GB)} GB` : null;
};

/**
 * The disks macOS takes away when it thinks nobody is logged in: by device, with where they show. The simulators' own
 * lie elsewhere, and their service mounts them itself when one starts.
 */
export const parseDisks = text => [...text.matchAll(/^\/dev\/(\S+) on (\/Volumes\/.+) \(/gm)].map(([, device, path]) => ({device, path}));
const readDisks = async () => parseDisks(await run('/sbin/mount', []));

/** Whether a change of a file is told, as proof that the new one works. */
const eventsArrive = async (limit = 5000) => {
  const folder = await mkdtemp(join(tmpdir(), 'fsevents-'));
  let watcher;
  try {
    return await new Promise(done => {
      const timer = setTimeout(done, limit, false);
      // Only a recursive watch asks `fseventsd` and never falls back to something else.
      watcher = watch(folder, {recursive: true}, () => {
        clearTimeout(timer);
        done(true);
      });
      watcher.on('error', () => done(false));
      setTimeout(() => writeFile(join(folder, 'changed'), '').catch(() => {}), Math.min(500, limit / 2));
    });
  } finally {
    watcher?.close();
    await rm(folder, {recursive: true, force: true});
  }
};

/** Restarts it and waits until all is as before. Throws, saying what is wrong, when it is not. */
export const restartFsevents = async ({
  kill = () => run('/usr/bin/sudo', ['-n', '/usr/bin/killall', 'fseventsd']), releases = () => runningReleases({strict: true}),
  disks = readDisks, // One that is encrypted closes as it goes, and needs its password.
  mount = device => run('/usr/sbin/diskutil', ['mount', device]).catch(error => openWorkDisk().catch(() => Promise.reject(error))), arrive = eventsArrive,
  sleep = ms => new Promise(done => setTimeout(done, ms)), now = Date.now, say = console.log,
} = {}) => {
  if ((await releases()).length) throw new Error('Not restarted: a release is running');
  const before = await disks();
  const isThere = async ({path}) => (await disks()).some(d => d.path === path);
  await kill();
  const started = now();
  say('fseventsd restarted; waiting until file events arrive again');
  await sleep(SETTLES);
  let answers = await arrive();
  while (!answers && now() - started < ANSWERS) {
    await sleep(MINUTE / 4);
    answers = await arrive();
  }
  const lost = [];
  for (const disk of before) {
    for (let tries = 0; tries < 3 && !(await isThere(disk)); tries++) {
      say(`${disk.path} was unmounted; mounting it again`);
      await mount(disk.device).catch(error => say(error.message));
      if (!(await isThere(disk))) await sleep(5000);
    }
    if (!(await isThere(disk))) lost.push(disk);
  }
  if (lost.length) throw new Error(`After a restart of fseventsd ${lost.map(d => d.path).join(' and ')} could not be mounted again. Try \`diskutil mount ${lost[0].device}\`; a test run makes its RAM disk anew`);
  if (!answers) throw new Error('fseventsd was restarted, but no file events have arrived for 10 minutes. Programs that follow files may see no changes');
  say(`fseventsd works again after ${Math.round((now() - started) / 1000)} seconds, and the disks are there`);
};

export const lastRestart = (folder = DATA_DIR) => readJsonFile(join(folder, FSEVENTS_FILE), null).catch(() => null);

if (process.argv[1] === import.meta.filename) {
  const at = Date.now();
  const problem = await restartFsevents().then(() => null, error => error.message);
  await writePrivate(join(DATA_DIR, FSEVENTS_FILE), {at, problem});
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  }
}
