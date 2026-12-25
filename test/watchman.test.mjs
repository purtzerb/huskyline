import './setup.mjs';
import assert from 'node:assert/strict';
import {chmod, mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {dropIdleWatches, freeWatchman} from '../src/watchman.mjs';
import {createMachine} from '../src/machine-probe.mjs';

/** A watchman that only answers from what it is given, and notes every command. */
const world = async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'watchman-')));
  t.after(() => rm(home, {recursive: true, force: true}));
  const cache = join(home, '.cache');
  const bin = join(home, 'watchman');
  const asked = join(home, 'asked');
  await writeFile(asked, '');
  /** A watched folder with one file in it, last changed so many hours ago. */
  const folder = async (path, hours = 3) => {
    const file = join(path, 'a.js');
    await mkdir(path, {recursive: true});
    await writeFile(file, '');
    const then = new Date(Date.now() - hours * 3_600_000);
    await utimes(file, then, then);
    await utimes(path, then, then);
    return path;
  };
  const watch = async (roots, {subscribed = [], unreadable = [], stuck = [], ...options} = {}) => {
    await writeFile(bin, `#!${process.execPath}
const {appendFileSync} = require('node:fs');
const [, command, root] = process.argv.slice(2);
appendFileSync(${JSON.stringify(asked)}, process.argv.slice(2).join(' ') + '\\n');
if (command === 'watch-del' && ${JSON.stringify(stuck)}.includes(root)) process.exit(1);
const subscribers = ${JSON.stringify(subscribed)}.includes(root) ? [{}] : [];
console.log(JSON.stringify(command === 'watch-list' ? {roots: ${JSON.stringify(roots)}} : ${JSON.stringify(unreadable)}.includes(root) ? {error: 'no'} : {subscribers, subscriptions: []}));
`);
    await chmod(bin, 0o700);
    const dropped = await dropIdleWatches({bin, under: [cache], busy: async () => new Set(), commands: async () => '', simdeck: async () => [], ...options});
    return dropped.toSorted();
  };
  const commands = async () => (await readFile(asked, 'utf8')).trim().split('\n');
  return {home, cache, folder, watch, commands};
};

test('a finished copy and a folder that is gone lose their watch, and watchman is left running', async t => {
  const w = await world(t);
  const done = await w.folder(join(w.cache, 'done'));
  const gone = join(w.cache, 'gone');
  assert.deepEqual(await w.watch([done, gone]), [done, gone]);
  const asked = await w.commands();
  assert.ok(asked.every(line => /^--no-spawn (watch-list|debug-get-subscriptions|watch-del)/.test(line)));
  assert.ok(asked.includes(`--no-spawn watch-del ${done}`));
});

test('nothing outside the copies and scratch folders is touched, even when it is gone', async t => {
  const w = await world(t);
  const mine = await w.folder(join(w.home, 'Documents', 'app'), 99);
  assert.deepEqual(await w.watch([mine, join(w.home, 'Documents', 'gone'), w.cache]), []);
});

test('a folder in use or lately changed keeps its watch', async t => {
  const w = await world(t);
  const names = ['worked-in', 'metro', 'subscribed', 'simdeck', 'changed', 'idle', 'idle-too'];
  const [workedIn, metro, subscribed, simdeck, changed, idle, idleToo] = await Promise.all(names.map(n => w.folder(join(w.cache, n), n === 'changed' ? 1 : 3)));
  // What watchman itself writes to keep up is not a change.
  await writeFile(join(idle, '.watchman-cookie-mac-1'), '');
  const dropped = await w.watch([workedIn, metro, subscribed, simdeck, changed, idle, idleToo], {
    subscribed: [subscribed],
    busy: async () => new Set([join(workedIn, 'app'), w.cache]),
    commands: async () => `node metro start --projectRoot ${metro}/app\nnode jest --rootDir ${idle}-not-this\n`,
    simdeck: async () => [simdeck],
  });
  assert.deepEqual(dropped, [idle, idleToo].toSorted());
});

test('a folder named in a command keeps its watch in any form; an answer that cannot be read keeps it too', async t => {
  const w = await world(t);
  const [quoted, ported, unread, other] = await Promise.all(['quoted', 'ported', 'unread', 'other'].map(n => w.folder(join(w.cache, n))));
  const dropped = await w.watch([quoted, ported, unread, other], {
    unreadable: [unread],
    commands: async () => `node jest --config={"rootDir":"${quoted}"}\nserve ${ported}:3000\nnode x ${other}.bak ${other}-2\n`,
  });
  assert.deepEqual(dropped, [other]);
});

test('one watch that will not be dropped does not stop the rest', async t => {
  const w = await world(t);
  const [a, b, c] = await Promise.all(['a', 'b', 'c'].map(n => w.folder(join(w.cache, n))));
  t.mock.method(console, 'error', () => {});
  assert.deepEqual(await w.watch([a, b, c], {stuck: [b]}), [a, c]);
});

test('when the running programs cannot be listed, nothing is dropped', async t => {
  const w = await world(t);
  const done = await w.folder(join(w.cache, 'done'));
  await assert.rejects(w.watch([done], {busy: async () => {
    throw new Error('lsof did not list the programs that are running');
  }}));
  assert.ok(!(await w.commands()).some(line => line.includes('watch-del')));
});

/** Fake `watchman` and `footprint`: the first notes what it is asked, the second says it holds so many GB. */
const bloated = async (t, gb, {followed = false, ports = 100} = {}) => {
  const w = await world(t);
  const bin = join(w.home, 'watchman');
  const footprint = join(w.home, 'footprint');
  const asked = join(w.home, 'asked');
  await writeFile(bin, `#!/bin/sh
echo "$*" >> '${asked}'
case "$2" in
  watch-list) echo '{"roots": ["/a"]}' ;;
  debug-get-subscriptions) echo '{"subscribers": [${followed ? '{}' : ''}]}' ;;
esac
`, {mode: 0o700});
  await writeFile(footprint, `#!/bin/sh\necho "    phys_footprint: ${gb * 1024 ** 3} B"\necho "    phys_footprint_peak: 99 B"\n`, {mode: 0o700});
  t.mock.method(console, 'log', () => {});
  const free = (options = {}) => freeWatchman({bin, footprint, folder: w.home, pids: async () => [7], ports: async () => ports, queue: async () => [], commands: async () => '', releases: async () => [], ...options});
  const shutDowns = async () => (await readFile(asked, 'utf8')).split('\n').filter(line => line === '--no-spawn shutdown-server').length;
  const stuck = () => readFile(join(w.home, 'watchman.json'), 'utf8').then(JSON.parse, () => null);
  return {...w, free, shutDowns, stuck};
};
const job = (kind, more) => ({kind, what: `${kind} job`, pid: 100, startedAt: 1, ...more});

test('a watchman holding over 4 GB that no heavy work needs is shut down once', async t => {
  const small = await bloated(t, 4);
  await small.free();
  assert.equal(await small.shutDowns(), 0);
  const big = await bloated(t, 14);
  // A Metro of nobody's heavy job, a job that is only waiting, and heavy work without Jest or Metro.
  await big.free({queue: async () => [job('suite'), job('server', {pid: 200, startedAt: undefined})], commands: async () => '  100 1 node cli.mjs heavy -- rspec\n  200 1 huskyline heavy\n  201 200 node jest\n  300 1 node metro\n'});
  assert.equal(await big.shutDowns(), 1);
  assert.equal(await big.stuck(), null);
});

test('a release, Jest or Metro of heavy work keeps it running, and over 10 GB the lead is told', async t => {
  const busy = [
    {queue: async () => [job('release')]},
    {releases: async () => [{kind: 'ota'}]},
    {queue: async () => [job('suite')], commands: async () => '  102 101 node /a/node_modules/.bin/jest --ci\n  101 100 npm test\n'},
    {queue: async () => [job('server')], commands: async () => '  101 100 node node_modules/.bin/expo start\n'},
    {queue: async () => [job('server')], commands: async () => '  101 100 node /a/node_modules/@expo/cli/build/bin/cli start\n'},
    {queue: async () => [job('server')], commands: async () => '  101 100 node /a/node_modules/react-native/cli.js start\n'},
  ];
  for (const options of busy) {
    const w = await bloated(t, 8);
    await w.free(options);
    assert.equal(await w.shutDowns(), 0);
    assert.equal(await w.stuck(), null, 'under 10 GB waits for the next hour');
  }
  const w = await bloated(t, 14);
  await w.free({...busy[0], now: () => 5000});
  await w.free({...busy[0], now: () => 9000});
  assert.deepEqual(await w.stuck(), {since: 5000, at: 9000, gb: 14, why: 'the release release job is using it'});
  const probe = async () => ({at: 10_000, processes: [], ports: {}, simulators: {}, chats: [], cwds: {}, system: {cpuIdle: 90, pressure: 1, available: 80, swapUsed: 0, load: 1, writeRate: 0, diskFree: 500e9, waiting: 0}});
  const machine = createMachine({areas: () => [], probe, folder: w.home});
  await machine.look();
  assert.match((await machine.view()).findings.map(f => f.text).join(), /Watchman holds 14 GB/);
  await w.free();
  assert.equal(await w.shutDowns(), 1);
  assert.equal(await w.stuck(), null);
});

test('a program following files, queued or not, keeps it up to 10 GB only', async t => {
  const some = await bloated(t, 8, {followed: true});
  await some.free();
  assert.equal(await some.shutDowns(), 0);
  const much = await bloated(t, 14, {followed: true});
  await much.free();
  assert.equal(await much.shutDowns(), 1);
});

test('many old folders are a reason as well, while nobody follows files', async t => {
  const old = await bloated(t, 1, {ports: 1499});
  await old.free({queue: async () => [job('release')]});
  assert.equal(await old.shutDowns(), 0);
  await old.free();
  assert.equal(await old.shutDowns(), 1);
  const used = await bloated(t, 1, {ports: 1499, followed: true});
  await used.free();
  assert.equal(await used.shutDowns(), 0);
  const few = await bloated(t, 1, {ports: 200});
  await few.free();
  assert.equal(await few.shutDowns(), 0);
});

test('when the running work cannot be listed, it is left running', async t => {
  const w = await bloated(t, 14);
  await w.free({commands: async () => {
    throw new Error('ps failed');
  }});
  assert.equal(await w.shutDowns(), 0);
  assert.match((await w.stuck()).why, /ps failed/);
});
