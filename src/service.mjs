#!/usr/bin/env node
import './node.mjs';
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, openSync, closeSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {askTern, BASE_URL, DATA_DIR, HOME, PORT, ROOT, run} from './util.mjs';

/**
 * Keeps the server running. The Tern plugin in `tern-server/` calls `ensure` every half minute, and `huskyline` uses the same
 * start and stop. It imports next to nothing, so it still works when the rest of the code is broken.
 */

const PLUGIN = 'huskyline-server';
const MINUTE = 60_000;
/** A server that lived this long was fine, so the next crash is restarted at once. */
const STABLE = 10 * MINUTE;
const LONGEST_WAIT = 15 * MINUTE;
const MOST_LOG = 1 << 20;

/** 'down' only when nothing holds the port; 'stuck' when something does and does not answer. */
export const serverState = () =>
  fetch(BASE_URL, {signal: AbortSignal.timeout(3000)}).then(
    r => (r.ok ? 'up' : 'stuck'),
    error => (error.cause?.code === 'ECONNREFUSED' ? 'down' : 'stuck'),
  );

/** Starts the server on its own, so it outlives whoever asked. The port lets only one of them stay. */
export const spawnServer = () => {
  mkdirSync(DATA_DIR, {recursive: true});
  const file = join(DATA_DIR, 'server.log');
  // Added to, not replaced: why the last one crashed is in here.
  if (existsSync(file) && statSync(file).size > MOST_LOG) renameSync(file, `${file}.old`);
  const log = openSync(file, 'a');
  spawn(process.execPath, [join(ROOT, 'src/server.mjs')], {cwd: HOME, detached: true, stdio: ['ignore', log, log]}).unref();
  closeSync(log);
};

export const readService = (folder = DATA_DIR) => {
  try {
    const {starts, lastStart} = JSON.parse(readFileSync(join(folder, 'service.json'), 'utf8'));
    if (Number.isFinite(starts) && Number.isFinite(lastStart)) return {starts, lastStart};
  } catch {} // Missing or damaged: start counting again
  return {starts: 0, lastStart: 0};
};

const writeService = (folder, value) => {
  mkdirSync(folder, {recursive: true, mode: 0o700});
  const file = join(folder, 'service.json');
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(value), {mode: 0o600});
  renameSync(`${file}.${process.pid}`, file);
};

/** A person has looked after it, so what happened before no longer counts. */
export const forgetCrashes = (folder = DATA_DIR) => writeService(folder, {starts: 0, lastStart: 0});

/** How long after the last start the next one has to wait: nothing, then 30 s, doubling up to 15 minutes. */
export const waitAfter = starts => (starts ? Math.min(LONGEST_WAIT, 30_000 * 2 ** (starts - 1)) : 0);

/** One look: starts the server when nothing is there, ever more slowly while it keeps stopping. */
export const ensure = async ({folder = DATA_DIR, state = serverState, start = spawnServer, now = Date.now()} = {}) => {
  const is = await state();
  const {starts, lastStart} = readService(folder);
  if (is === 'up' && starts && now - lastStart >= STABLE) writeService(folder, {starts: 0, lastStart});
  if (is !== 'down') return is;
  if (now - lastStart < waitAfter(starts)) return 'waiting';
  writeService(folder, {starts: starts + 1, lastStart: now});
  start();
  return 'started';
};

const until = async (wanted, what) => {
  // By the clock: one look alone can take three seconds, and by number the command once hung for minutes.
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    if ((await serverState()) === wanted) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(what);
};

export const untilUp = what => until('up', what);

/** For a person who asks: starts it now, whatever happened before. */
export const startServer = async () => {
  if ((await serverState()) === 'up') {
    const {data} = await fetch(`${BASE_URL}/api/version`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}', signal: AbortSignal.timeout(3000)}).then(r => r.json()).catch(() => ({}));
    // The made-up projects answer in its place for as long as they are there (sample.mjs).
    if (data === join(DATA_DIR, 'sample')) return;
    if (data && data !== DATA_DIR) throw new Error(`Port ${PORT} belongs to another Huskyline, perhaps one of another user of this Mac. Stop that one first, or set HUSKYLINE_PORT to another number`);
    return;
  }
  spawnServer();
  await until('up', `Huskyline did not start. See ${join(DATA_DIR, 'server.log')}`);
};

/** Who listens on the server's port, and whether each is a server of ours. */
export const portHolders = async () => {
  const held = await run('/usr/sbin/lsof', ['-nP', `-iTCP@127.0.0.1:${PORT}`, '-sTCP:LISTEN', '-t'], {allowFailure: true});
  return Promise.all(held.split('\n').filter(Boolean).map(Number).map(async pid => {
    const command = await run('/bin/ps', ['-o', 'command=', '-p', String(pid)], {allowFailure: true});
    return {pid, ours: command.includes('src/server.mjs')};
  }));
};

/** Stops whatever server of ours holds the port, including one that no longer answers. */
export const stopServer = async () => {
  for (const {pid, ours} of await portHolders()) {
    if (!ours) throw new Error(`Port ${PORT} is held by another program (${pid}), which was left alone`);
    process.kill(pid);
  }
  await until('down', 'The server did not stop');
};

/** Does `work` with the server stopped and its port taken, so that none can start and write meanwhile. */
export const whileStopped = async work => {
  for (let tries = 1; ; tries++) {
    await stopServer();
    const hold = createServer(socket => socket.destroy());
    const taken = await new Promise(done => {
      hold.once('error', done);
      hold.listen(PORT, '127.0.0.1', () => done(null));
    });
    if (taken) {
      // Somebody started one in between.
      if (tries < 3) continue;
      throw taken;
    }
    try {
      return await work();
    } finally {
      await new Promise(done => hold.close(done));
    }
  }
};

const linkFile = () => join(process.env.TERN_CONFIG_DIR ?? join(HOME, 'Library/Application Support/Tern'), 'plugins', `${PLUGIN}.path`);

/** Where the plugin that keeps the server up is linked from, or null when that is off. */
export const linkedFrom = () => {
  try {
    return readFileSync(linkFile(), 'utf8').trim();
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
};

/** Whether Tern's "Start at login" is on: macOS then holds its daemon as a login item. */
export const startsAtLogin = async () =>
  (await run('/bin/launchctl', ['print', `gui/${process.getuid()}/so.stencil.tern.daemon`], {allowFailure: true})).includes('com.apple.xpc.ServiceManagement');

export const serviceStatus = async () => {
  const from = linkedFrom();
  const {starts, lastStart} = readService();
  return {
    on: Boolean(from),
    ...(from && {from}),
    ternStartsAtLogin: await startsAtLogin(),
    server: await serverState(),
    startsSinceItLastStayedUp: starts,
    ...(lastStart && {lastAutomaticStart: new Date(lastStart).toISOString()}),
  };
};

export const serviceOn = async () => {
  await askTern(['plugin', 'link', join(ROOT, 'tern-server')]);
  forgetCrashes();
  const status = await serviceStatus();
  return {
    ...status,
    ...(!status.ternStartsAtLogin && {todo: "Turn on Tern's Settings > Sessions > Daemon > Start at login, or nothing starts until Tern is opened"}),
  };
};

export const serviceOff = async () => {
  if (linkedFrom()) await askTern(['plugin', 'unlink', PLUGIN]);
  return {on: false, note: 'The server that is running was left running; it is no longer started or restarted by itself'};
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === 'ensure') await ensure();
