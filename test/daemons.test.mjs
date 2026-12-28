import './setup.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createDaemonSweep} from '../src/daemons.mjs';
import {endLeftovers} from '../src/leftovers.mjs';

const MINUTE = 60_000;
const gradle = (pid, used = 100) => ({pid, used, memory: 7 * 1024 ** 3, command: '/x/Android Studio.app/Contents/jbr/Contents/Home/bin/java org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.3.1'});
const kotlin = (pid, used = 50) => ({pid, used, memory: 1024 ** 3, command: 'java -cp k.jar org.jetbrains.kotlin.daemon.KotlinCompileDaemon --daemon-runFilesPath x'});

/** `mine` are the processes an agent started; the others are Android Studio's or Kim's. */
const world = (processes, mine) => {
  const w = {time: 0, processes, killed: []};
  const sweep = createDaemonSweep({
    now: () => w.time,
    list: async () => w.processes,
    sessions: async pids => Object.fromEntries(pids.filter(p => mine.includes(p)).map(p => [p, {chat: 'c'}])),
    slots: async () => w.slots ?? {},
    queue: async () => w.queue ?? [],
    connected: async pid => pid === w.connected,
    kill: pid => w.killed.push(pid),
  });
  /** One look every five minutes, up to this one. */
  w.until = async minutes => {
    let ended = [];
    for (; w.time <= minutes * MINUTE; w.time += 5 * MINUTE) ended.push(...(await sweep()));
    return ended;
  };
  return w;
};

test('a daemon of an agent is ended after 20 idle minutes, Android Studio\'s never', async () => {
  const w = world([gradle(1), kotlin(2), gradle(3)], [1, 2]);
  assert.deepEqual(await w.until(15), []);
  const ended = await w.until(20);
  assert.deepEqual(ended.map(d => [d.name, d.pid]), [['Gradle', 1], ['Kotlin', 2]]);
  assert.deepEqual(w.killed, [1, 2]);
});

test('one that works, or any while a build runs, is left', async () => {
  const w = world([gradle(1)], [1]);
  for (const [minutes, used] of [[0, 100], [5, 101], [10, 190], [15, 190], [20, 190], [25, 191]]) {
    w.processes = [gradle(1, used)];
    await w.until(minutes);
  }
  assert.deepEqual(w.killed, [], 'it worked until minute 10');
  w.processes = [gradle(1, 191), {pid: 9, used: 1, memory: 1, command: 'java -classpath gradle/wrapper/gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain assembleRelease'}];
  await w.until(60);
  assert.deepEqual(w.killed, []);
  w.processes = [gradle(1, 191)];
  await w.until(65);
  assert.deepEqual(w.killed.slice(0, 1), [1]);
});

test('after a sleep the 20 minutes start anew', async () => {
  const w = world([gradle(1)], [1]);
  await w.until(15);
  w.time = 8 * 60 * MINUTE;
  w.processes = [gradle(1, 340)];
  assert.deepEqual(await w.until(8 * 60 + 15), []);
  assert.equal((await w.until(8 * 60 + 20)).length, 1);
});

test('what a job of the queue left is ended once nothing uses it, and not while the job runs', async () => {
  const metro = pid => ({pid, ppid: 1, used: 5, memory: 1, command: 'node /x/node_modules/.bin/expo start --port 8110'});
  const w = world([metro(1), metro(2), metro(3), metro(4)], []);
  Object.assign(w, {slots: {1: '10-1', 2: '10-1', 3: '20-2'}, queue: [{name: '20-2.json'}], connected: 2});
  await w.until(30);
  assert.deepEqual([...new Set(w.killed)], [1], 'not one an app is connected to, one whose job runs, or one nobody queued');
});

test('test workers and test databases that lost their run are ended at the second look, others never', async () => {
  const db = (pid, ppid, path) => ({pid, ppid, used: 5, memory: 1, command: `/x/mongodb-binaries/mongod-arm64-darwin-7.0.24 --dbpath ${path}`});
  const w = world([
    db(1, 1, '/Volumes/walnut-test-ram/walnut-mongo-7-a'), db(2, 50, '/tmp/mongo-mem-x'), db(3, 1, '/Users/x/data'),
    {pid: 4, ppid: 1, used: 5, memory: 1, command: 'node /x/node_modules/jest-worker/build/workers/processChild.js'},
  ], []);
  await w.until(0);
  assert.deepEqual(w.killed, []);
  await w.until(5);
  assert.deepEqual(w.killed, [1, 4]);
});

test('a windowless browser of an agent ends when its driver is gone; a driven one, a connected one and the owner\'s stay', async () => {
  const browser = (pid, ppid, flags = '--headless=new --remote-debugging-port=0') => ({pid, ppid, used: 1, memory: 1, command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome ${flags}`});
  const w = world([browser(1, 1), browser(2, 50), browser(3, 1), browser(4, 1), browser(5, 1, '--profile-directory=Default'), browser(6, 1, '--type=renderer --headless')], [1, 2, 3, 5, 6]);
  w.connected = 3;
  await w.until(60);
  assert.deepEqual([...new Set(w.killed)], [1]);
});

test('a windowless browser somebody is connected to outlives the job that started it', async () => {
  const browser = pid => ({pid, ppid: 1, command: '/x/chrome-headless-shell --headless --remote-debugging-port=0'});
  const killed = [];
  const slots = async pids => Object.fromEntries(pids.map(p => [p, '7-7']));
  const {kept} = await endLeftovers('7-7', {list: async () => [browser(1), browser(2)], slots, connected: async pid => pid === 2, kill: pid => killed.push(pid), wait: 1});
  assert.deepEqual([[...new Set(killed)], kept], [[1], ['a windowless browser']]);
});
