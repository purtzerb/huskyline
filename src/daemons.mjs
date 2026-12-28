import {connectedTo, leftoverSort, slotsOf, BUILDING} from './leftovers.mjs';
import {listQueue} from './heavy.mjs';
import {parseProcesses, sessionsOf} from './machine-probe.mjs';
import {run, SETTINGS} from './util.mjs';

/**
 * Work that agents left running is ended once it has done nothing for a while: Gradle's and Kotlin's daemons, which keep
 * several GB after a build, and what a job of the heavy queue left behind because something still used it then. Test
 * workers and test databases whose own test run is gone have nobody to work for and go sooner; so does, after the same
 * while, a windowless browser whose driver is gone. Android Studio's daemons,
 * and the owner's own, are left alone: only one that carries an agent's chat or a slot in its environment counts.
 */

const MINUTE = 60_000;
const IDLE = 20 * MINUTE;
/** An idle daemon still looks after itself now and then; more than this share of a core is work. */
const WORKING = 0.01;
/** After a longer gap, as when the Mac slept, work done cannot be told from the time that passed. */
const UNSEEN = 10 * MINUTE;
const DAEMON = /^(?:Gradle|Kotlin)$/;
const BROWSER = 'a windowless browser';
/** A test run starts these itself and waits for them, so one that belongs to nobody has lost its run. */
const ORPHAN = new RegExp(String.raw`jest-worker/build/workers/|mongod\S*\s.*(?:${['mongo-mem-', ...(SETTINGS.testDatabases ?? [])].join('|')})`);

const listProcesses = async () => parseProcesses(await run('/bin/ps', ['-Aww', '-o', 'pid=,ppid=,state=,rss=,time=,etime=,command='], {env: {LC_ALL: 'C'}}));

/** Gives a look, to be called every few minutes; it gives what it ended. */
export const createDaemonSweep = ({list = listProcesses, sessions = sessionsOf, slots = slotsOf, queue = listQueue, connected = connectedTo, kill = pid => process.kill(pid, 'SIGTERM'), now = Date.now} = {}) => {
  /** By pid: the processor time at the last look, and since when nothing was done. */
  let known = new Map();
  return async () => {
    const processes = await list();
    const at = now();
    const found = processes.map(p => ({...p, name: leftoverSort(p.command)})).filter(p => p.name);
    const seen = new Set(known.keys());
    known = new Map(found.map(p => {
      const before = known.get(p.pid);
      const idle = before && at - before.at <= UNSEEN && p.used >= before.used && (p.used - before.used) * 1000 <= (at - before.at) * WORKING;
      return [p.pid, {used: p.used, at, since: idle ? before.since : at}];
    }));
    const lost = found.filter(p => p.ppid === 1 && seen.has(p.pid) && ORPHAN.test(p.command));
    const building = processes.some(p => BUILDING.test(p.command));
    const idle = found.filter(p => !lost.includes(p) && at - known.get(p.pid).since >= IDLE && !(DAEMON.test(p.name) && building));
    const over = [];
    if (idle.length) {
      const pids = idle.map(p => p.pid);
      const [started, carried, tickets] = await Promise.all([sessions(pids), slots(pids), queue()]);
      const running = new Set(tickets.map(t => t.name.replace(/\.json$/, '')));
      for (const p of idle) {
        const left = carried[p.pid] && !running.has(carried[p.pid]);
        // Whoever drives a browser is its parent, or connected to it.
        const ours = p.name === BROWSER ? p.ppid === 1 && (started[p.pid]?.chat || left) : left;
        if (DAEMON.test(p.name) ? started[p.pid]?.chat || left : ours && !(await connected(p.pid))) over.push(p);
      }
    }
    return [...lost, ...over].flatMap(p => {
      try {
        kill(p.pid);
      } catch {
        return []; // gone by itself
      }
      return [{pid: p.pid, memory: p.memory, name: p.name}];
    });
  };
};
