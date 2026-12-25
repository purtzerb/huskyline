import {spawn} from 'node:child_process';
import {saved, save} from './store.mjs';
import {eachLine, run} from './util.mjs';

const TAIL_LINES = 60;

const startedAt = pid => run('ps', ['-o', 'lstart=', '-p', String(pid)]).then(out => out.trim(), () => '');

const killGroup = pid => {
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // It ended on its own.
  }
};

/** Notes a detached child, so it can be ended later even if Simdeck is killed before it can do so. */
export const track = async child => {
  if (!child.pid) return;
  child.once('exit', () => {
    delete saved.running[child.pid];
    save();
  });
  const since = await startedAt(child.pid);
  if (child.exitCode !== null || child.signalCode !== null) return;
  saved.running[child.pid] = since;
  save();
};

/** Starts a long-running command. Dev servers start children of their own, so `stop` ends the whole group. */
export const startProcess = async (command, args, {cwd, env, onLine = () => {}, onExit = () => {}}) => {
  const child = spawn(command, args, {cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
  const tail = [];
  const running = {ended: null, output: () => tail.join('\n'), stop: () => {}};
  const listen = line => {
    tail.push(line);
    if (tail.length > TAIL_LINES) tail.shift();
    onLine(line);
  };
  eachLine(child.stdout, listen);
  eachLine(child.stderr, listen);
  let stopping = false;
  child.once('error', error => (running.ended = error.message));
  child.once('exit', code => {
    running.ended = `it exited with code ${code}`;
    if (!stopping) onExit(running);
  });
  if (!child.pid) return running;
  running.stop = () => {
    stopping = true;
    if (!running.ended) killGroup(child.pid);
  };
  await track(child);
  return running;
};

/** Ends servers left behind if Simdeck itself was killed. The start time proves a process id was not reused. */
export const stopLeftovers = async () => {
  for (const [pid, since] of Object.entries(saved.running)) {
    if (since && (await startedAt(pid)) === since) killGroup(Number(pid));
    delete saved.running[pid];
  }
  save();
};
