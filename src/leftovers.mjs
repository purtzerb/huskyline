import {execFile} from 'node:child_process';
import {run, runWhole} from './util.mjs';

/**
 * What a heavy job started and left running when it ended: Gradle, a dev server, test workers, test databases. Everything
 * a job starts carries its slot in its environment, so nothing of the owner's and nothing of another job is ever taken for it.
 * Simulators, emulators and `adb` are left: others use them too.
 */

/** Set for the command that runs in a slot, and by it for all it starts. */
export const SLOT = 'HUSKYLINE_HEAVY_SLOT';
const SORTS = [
  ['Gradle', /org\.gradle\.launcher\.daemon\.bootstrap\.GradleDaemon/],
  ['Kotlin', /org\.jetbrains\.kotlin\.daemon\.KotlinCompileDaemon/],
  ['Metro', /(^|[\s/])(expo start|react-native start)(\s|$)|[\s/]metro\/src\//],
  ['next dev', /(^|[\s/])next dev(\s|$)|^next-server/],
  ['a test worker', /jest-worker\/build\/workers\/|[\s/](jest|vitest)(\.js|\.mjs)?(\s|$)/],
  ['a test database', /(^|\/)mongod\S*\s/],
  // The browser itself; its helpers carry a type and end with it.
  ['a windowless browser', /^(?!.*\s--type=)\S.*(?:chrome|chromium|msedge)\S*(?:\s.*)?\s--headless(?:[=\s]|$)/i],
];
export const leftoverSort = command => SORTS.find(([, pattern]) => pattern.test(command))?.[0] ?? null;
/** The program that asks a daemon for a build, and stays as long as the build does. */
export const BUILDING = /org\.gradle\.wrapper\.GradleWrapperMain|gradle-wrapper\.jar|org\.gradle\.launcher\.GradleMain|gradle-cli-main/;

/**
 * The slot each process carries. An environment holds secrets, so its text never leaves this function, and a failure
 * says nothing.
 */
export const slotsOf = (pids, exec = execFile) => new Promise(done => {
  if (!pids.length) return done({});
  exec('/bin/ps', ['-Eww', '-o', 'pid=,command=', '-p', pids.join()], {env: {LC_ALL: 'C'}, maxBuffer: 16 * 1024 * 1024}, (error, stdout) => {
    done(Object.fromEntries(String(stdout ?? '').split('\n').flatMap(line => {
      const [, pid, slot] = line.match(new RegExp(`^\\s*(\\d+)\\s.* ${SLOT}=(\\d+-\\d+)(?= |$)`)) ?? [];
      return pid ? [[pid, slot]] : [];
    })));
  });
});

const listProcesses = async () => (await run('/bin/ps', ['-Aww', '-o', 'pid=,ppid=,command='], {env: {LC_ALL: 'C'}})).split('\n').flatMap(line => {
  const [, pid, ppid, command] = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/) ?? [];
  return pid ? [{pid: Number(pid), ppid: Number(ppid), command}] : [];
});
/** An app on a simulator or phone, or a browser, still uses it. */
export const connectedTo = async (pid, ask = runWhole) => {
  const {code, out, err} = await ask('/usr/sbin/lsof', ['-nP', '-w', '-a', '-p', String(pid), '-iTCP', '-sTCP:ESTABLISHED', '-t']).catch(() => ({}));
  // It answers 1 without a word when there is none. Whatever else it says is no answer, and then it counts as used.
  return !(code === 1 && !out.trim() && !err.trim());
};
/** Of a listing of some programs' connections, whether one leads to another program on this Mac. */
export const leadsOut = listing => {
  const all = new Set([...listing.matchAll(/^n(\S+)->(\S+)$/gm)].map(([, from, to]) => `${from} ${to}`));
  return [...all].some(pair => {
    const [from, to] = pair.split(' ');
    return /^(?:127\.|\[::1\]|\[::ffff:127\.)/.test(to) && !all.has(`${to} ${from}`);
  });
};
/** Android Studio can take over a daemon that a job started. Gradle's and Kotlin's own talk with each other is not use. */
const readUsed = async pids => leadsOut(await run('/usr/sbin/lsof', ['-nP', '-a', '-p', pids.join(), '-iTCP', '-sTCP:ESTABLISHED', '-Fn'], {allowFailure: true}));
const DAEMON = /^(?:Gradle|Kotlin)$/;

/** Ends what the job in `slot` left behind. Gives what was ended, and what still serves something, by sort. */
export const endLeftovers = async (slot, {list = listProcesses, slots = slotsOf, connected = connectedTo, used = readUsed, kill = process.kill, wait = 5000} = {}) => {
  const processes = await list();
  const mine = processes.map(p => ({...p, sort: leftoverSort(p.command)})).filter(p => p.sort);
  const carried = await slots(mine.map(p => p.pid));
  const ended = [];
  const kept = [];
  const left = mine.filter(m => carried[m.pid] === slot);
  const daemons = left.filter(p => DAEMON.test(p.sort)).map(p => p.pid);
  // Another build, or Android Studio, may be using the same daemon. Then it goes once it has long done nothing.
  const building = daemons.length > 0 && (processes.some(p => BUILDING.test(p.command)) || await used(daemons));
  for (const p of left) {
    if (DAEMON.test(p.sort) ? building : /Metro|next dev|browser/.test(p.sort) && await connected(p.pid)) {
      kept.push(p);
      continue;
    }
    try {
      kill(p.pid, 'SIGTERM');
      ended.push(p);
    } catch {} // gone by itself
  }
  if (ended.length) {
    await new Promise(done => setTimeout(done, wait));
    // Asked again, as the number may be another program's by now.
    const still = await slots(ended.map(p => p.pid));
    for (const p of ended) {
      // A daemon ends by itself once it has put its caches away.
      if (still[p.pid] !== slot || DAEMON.test(p.sort)) continue;
      try {
        kill(p.pid, 'SIGKILL');
      } catch {}
    }
  }
  const names = found => [...new Set(found.map(p => p.sort))];
  return {ended: names(ended), kept: names(kept)};
};
