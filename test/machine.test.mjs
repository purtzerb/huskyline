import './setup.mjs';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createDiskRoom} from '../src/heavy-needs.mjs';
import {listQueue, runHeavy, SLOT_LIMIT, turnFor, whatItTouches} from '../src/heavy.mjs';
import {createMachine, limitRates, parseLimits, parsePorts, parseProcesses, parseSystem, parseTop, sessionsOf, topPorts} from '../src/machine-probe.mjs';
import {expectedWork} from '../src/expected.mjs';
import {describeGroups, emptyMemory, findProblems, guardKills, listeners, roomFor} from '../src/machine.mjs';
import {machineCheck} from '../src/routine-checks.mjs';
import {createRoutines} from '../src/routines.mjs';
import {loadConfig, ROOT} from '../src/util.mjs';

const GB = 1024 ** 3;
const MINUTE = 60_000;
const HOME = '/Users/x';
const AREAS = [{name: 'Walnut', tasks: `${HOME}/.cache/walnut-tasks`, folders: [`${HOME}/Documents/coding/walnut`]}];
const NOW = Date.parse('2027-01-04T10:00:00');

const temp = t => {
  const dir = mkdtempSync(join(tmpdir(), 'huskyline-machine-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
};

const calm = {cpuIdle: 70, pressure: 1, available: 60, swapUsed: GB, load: 4, writeRate: 0, waiting: 0, diskFree: 400 * GB};
const proc = (pid, ppid, command, more = {}) => ({pid, ppid, command, cpu: 0, memory: 0.1 * GB, age: 60 * MINUTE, state: 'S', ...more});
const APP = `${HOME}/Documents/coding/walnut/app`;
const UDID = '7f829099-6DD9-de57-9812-1e8fA462D6e8';

const sample = (minute, processes, more = {}) => ({at: NOW + minute * MINUTE, processes, system: {...calm, ...more.system}, cwds: {}, chats: [], simulators: {}, ports: {}, simdeck: null, ...more, system: {...calm, ...more.system}});

/** Feeds one sample a minute to the finder and gives what was found at the last. */
const watch = (minutes, make, memory = emptyMemory()) => {
  let found = [];
  for (let m = 0; m <= minutes; m++) {
    const s = make(m);
    found = findProblems(s, describeGroups(s, AREAS, HOME), memory);
  }
  return found;
};
const keys = found => found.map(f => f.key.split(':')[1]);

test('processes are gathered into things with a project and an owner', () => {
  const s = sample(0, [
    proc(10, 1, '/Users/x/.local/bin/omp --resume abc'),
    proc(11, 10, 'node /x/.bin/next dev', {memory: GB}),
    proc(12, 11, 'node /x/next/dist/server/lib/worker.js', {memory: 2 * GB, cpu: 50}),
    proc(20, 1, `launchd_sim /Users/x/Library/Developer/CoreSimulator/Devices/${UDID}/data/var/run/launchd_bootstrap.plist`),
    proc(21, 20, '/Library/Developer/CoreSimulator/x/SpringBoard', {memory: GB}),
    proc(30, 1, 'node /x/expo start', {memory: GB}),
  ], {cwds: {10: APP, 11: APP, 30: `${HOME}/.cache/walnut-tasks/batch-3/app`}, chats: [{id: 1, title: 'Fix login', command: 'omp --resume abc', cwd: APP}], simulators: {[UDID]: 'iPhone 17'}});
  const groups = describeGroups(s, AREAS, HOME);
  const dev = groups.find(g => g.pid === 11);
  assert.deepEqual([dev.kind, dev.project, dev.owner, dev.count, dev.cpu, Math.round(dev.memory / GB)], ['dev', 'Walnut', 'chat “Fix login”', 2, 50, 3]);
  assert.equal(groups.find(g => g.kind === 'simulator').name, 'iOS simulator iPhone 17');
  const stray = groups.find(g => g.pid === 30);
  assert.deepEqual([stray.batch, stray.owner, stray.proven], ['batch-3', 'unknown owner', false]);
});

test('a spike is not a problem; a lasting one is, once, and critical memory is urgent', () => {
  const short = m => sample(m, [], {system: {pressure: 2, available: 8}});
  assert.deepEqual(watch(3, short), []);
  const found = watch(6, short);
  assert.deepEqual([keys(found), found[0].urgent], [['memory'], false]);
  const memory = emptyMemory();
  watch(3, short, memory);
  findProblems(sample(4, []), [], memory);
  assert.deepEqual(watch(2, m => short(m + 5), memory), [], 'it starts counting again');
  assert.equal(watch(6, m => sample(m, [], {system: {pressure: 4, available: 3}}))[0].urgent, true);
  assert.equal(watch(3, m => sample(m, [], {system: {diskFree: 5 * GB}}))[0].urgent, true);
});

test('expected heavy work is one calm line; what is beyond its measure, or belongs to no job, is told', () => {
  const need = {memory: 30, cores: 16, seconds: 20 * 60, measured: true};
  const ticket = {name: '1-7.json', kind: 'release', what: 'Walnut release', pid: 7, startedAt: NOW, need, now: {at: NOW, memory: 28, cores: 15}};
  const run = (minute, job, others = []) => {
    const memory = emptyMemory();
    let result;
    for (let m = 0; m <= minute; m++) {
      const s = sample(m, [proc(7, 1, 'node /x/.bin/jest', {memory: 28 * GB, cpu: 1500}), ...others], {cwds: {7: APP}, system: {cpuIdle: 0}});
      const groups = describeGroups(s, AREAS, HOME).map(g => ({...g, ...(g.pid === 7 && {queued: job.name})}));
      const work = expectedWork([job], groups, s.at);
      result = {lines: work.lines, found: [...findProblems(s, groups, memory, {within: work.within, ncpu: 18}), ...work.findings]};
    }
    return result;
  };
  assert.deepEqual(run(17, ticket), {lines: ['Walnut release: tests, 17 of about 20 min, normal'], found: []});
  assert.match(run(17, {...ticket, need: {memory: 15, cores: 8, measured: false}}).lines[0], /17 min so far, its first run here, normal/);
  assert.deepEqual(keys(run(40, ticket).found).sort(), ['cpu', 'job']);
  const slow = {...ticket, name: '2-8.json', kind: 'suite', what: 'app gate', need: {...need, seconds: 15 * 60}};
  const beside = expectedWork([slow, {...ticket, name: '3-9.json', startedAt: NOW + MINUTE}], [], NOW + 33 * MINUTE);
  assert.deepEqual([beside.lines[0], beside.findings], ['app gate, 33 of about 15 min, slower because 1 other heavy job runs beside it', []]);
  const large = run(5, {...ticket, now: {memory: 41}});
  assert.deepEqual([large.lines, large.found.map(f => f.text)], [[], ['“Walnut release” holds 41 GB; before, it needed 30 GB at most']]);
  const [other] = run(17, ticket, [proc(90, 1, 'node /y/.bin/vitest', {cpu: 700})]).found;
  assert.match(other.text, /Using it: Tests \(vitest\)/);
  assert.doesNotMatch(other.text, /jest/);
  const [stranger] = run(17, ticket, [proc(91, 1, '/usr/libexec/something', {cpu: 900})]).found;
  assert.match(stranger.text, /Using it: something \(900% CPU/, 'also a program nobody knows');
  const firstRun = memory => run(3, {...ticket, kind: 'suite', what: 'store check, own emulator', need: {memory: 3, cores: 4, measured: false}, now: {memory}});
  assert.deepEqual([firstRun(6.3).found, firstRun(28).found], [[], []], 'an emulator is no news, however small the guess was');
  assert.deepEqual(keys(firstRun(28.5).found), ['job'], 'twice what a suite usually takes is');
});

test('a hundred agents with their helpers are not a problem', () => {
  const many = Array.from({length: 100}, (_, i) => [proc(1000 + i, 1, 'omp', {memory: 0.3 * GB}), proc(2000 + i, 1000 + i, 'node /x/some-mcp', {memory: 0.1 * GB})]).flat();
  assert.deepEqual(watch(60, m => sample(m, many)), []);
});

test('a dev server that keeps growing is named with its owner and numbers', () => {
  const found = watch(12, m => sample(m, [proc(11, 1, 'node next dev', {memory: (5 + m) * GB})], {cwds: {11: APP}}));
  assert.deepEqual(keys(found), ['big']);
  assert.match(found[0].text, /Dev server \(next dev\) for Walnut reached 17\.0 GB/);
  const slow = watch(12, m => sample(m, [proc(11, 1, 'node next dev', {memory: (2 + m * 0.5) * GB})], {cwds: {11: APP}}));
  assert.match(slow[0].text, /keeps growing: 8\.0 GB, up 6\.0 GB in 12 min/);
  assert.equal(slow[0].urgent, false);
  assert.deepEqual(watch(12, m => sample(m, [proc(11, 1, 'node next dev', {memory: (m === 6 ? 7 : 5) * GB})], {cwds: {11: APP}})), []);
});

test('a server restarting in a loop is found, and two of the same kind side by side are not a loop', () => {
  const chat = [proc(10, 1, 'omp')];
  const looping = m => sample(m, [...chat, proc(100 + m, 10, 'node next dev', {memory: 9 * GB})], {cwds: {[100 + m]: APP}});
  assert.ok(keys(watch(6, looping)).includes('runaway'));
  const steady = m => sample(m, [...chat, proc(50, 10, 'sh build --watch'), proc(51, 10, 'sh build --watch')], {cwds: {50: APP, 51: APP}});
  assert.ok(!keys(watch(20, steady)).includes('runaway'));
  assert.deepEqual(keys(watch(20, m => sample(m, [...chat, proc(60, 10, 'iostat -w 1')]))), []);
  assert.deepEqual(keys(watch(20, m => sample(m, [...chat, proc(300 + m, 10, 'x --watch')], {cwds: {[300 + m]: APP}}))), [], 'commands that come and go');
});

test('only what a closed chat left is suggested for ending; with no proof of the owner nothing is', () => {
  const cwds = {30: `${HOME}/.cache/walnut-tasks/batch-3/app`};
  const gone = watch(16, m => sample(m, [proc(30, 1, 'node expo start')], {cwds, sessions: {30: {chat: 'c1'}}, known: {c1: {title: 'Booking', open: false}}}));
  assert.deepEqual(keys(gone), ['left']);
  assert.match(gone[0].text, /was left running \(chat “Booking”, which is closed\)/);
  assert.match(gone[0].action, /kill 30/);
  const found = watch(16, m => sample(m, [proc(30, 1, 'node expo start')], {cwds}));
  assert.deepEqual(keys(found), ['left']);
  assert.match(found[0].text, /seems to be left running \(unknown owner\)/);
  assert.doesNotMatch(found[0].action, /kill/);
  const live = m => sample(m, [proc(30, 1, 'node expo start')], {cwds, sessions: {30: {chat: 'c1'}}, known: {c1: {title: 'Booking', open: true}}});
  assert.ok(!keys(watch(16, live)).includes('left'), 'the detached build of a live agent is not left over');
  const open = m => sample(m, [proc(10, 1, 'omp'), proc(30, 1, 'node expo start')], {cwds: {10: APP, 30: APP}});
  assert.ok(!keys(watch(16, open)).includes('left'), 'a chat open in that folder may be using it');
});

test('the same project served twice, and idle simulators, one that may be Kims', () => {
  const two = m => sample(m, [proc(10, 1, 'omp'), proc(11, 10, 'node next dev'), proc(12, 10, 'node next dev')], {cwds: {10: APP, 11: APP, 12: APP}});
  assert.ok(keys(watch(11, two)).includes('twice'));
  const device = startedBy => m => sample(m, [proc(20, 1, `launchd_sim /x/CoreSimulator/Devices/${UDID}/data/x`, {memory: 5 * GB})], {
    simulators: {[UDID]: 'iPhone 17'}, simdeck: {devices: [{platform: 'ios', id: UDID, startedBy, state: 'idle', owner: null, lastUsedAt: NOW - 90 * MINUTE}]},
  });
  assert.deepEqual(watch(1, device('unknown')), [], 'he is not asked before half a day');
  const [idle] = watch(1, m => ({...device('unknown')(m), at: NOW + (11 * 60 + m) * MINUTE}));
  assert.match(idle.text, /idle for 1[23] h/);
  assert.deepEqual([idle.who, idle.stop], ['you', `sim:${UDID}`]);
  assert.match(watch(1, device('agent'))[0].action, /Shut it down/);
  const busy = m => ({...device('agent')(m), simdeck: {devices: [{platform: 'ios', id: UDID, startedBy: 'agent', state: 'in use'}]}});
  assert.deepEqual(watch(90, busy), []);
});

test('copies are waste only when no chat holds them', () => {
  const tools = ppid => Array.from({length: 9}, (_, i) => proc(100 + i, ppid, 'node tsc --watch', {memory: GB}));
  const cwds = Object.fromEntries(Array.from({length: 9}, (_, i) => [100 + i, `/tmp/x${i}`]));
  assert.ok(keys(watch(11, m => sample(m, tools(1), {cwds}))).includes('copies'));
  assert.ok(!keys(watch(11, m => sample(m, [proc(10, 1, 'omp'), ...tools(10)], {cwds}))).includes('copies'));
});

test('a guard kill is told by tool, size and process only, once for each program, urgent only when critical', () => {
  const memory = emptyMemory();
  const line = (time, pid, command) => `2027-01-04 ${time} Killed ${pid} using 40G: ${command}\n`;
  const log = line('05:00:00', 5, 'old') + line('09:30:00', 6170, 'next-server (v16) --token sk-SECRET1 --password hunter2') + line('09:50:00', 6300, 'next-server (v16)')
    + line('09:59:00', 7000, 'PGPASSWORD=hunter2 psql postgres://owner:hunter2@db/x');
  const found = guardKills(log, memory, NOW);
  assert.doesNotMatch(JSON.stringify(found), /SECRET1|hunter2|postgres:\/\//);
  assert.deepEqual(found.map(f => f.key).sort(), ['machine:guard:next dev', 'machine:guard:postgres']);
  assert.match(found.find(f => f.key.includes('next')).text, /stopped next dev 2 times, last process 6300 using 40G/);
  assert.ok(found.every(f => f.urgent === false));
  assert.ok(guardKills(log, memory, NOW, true).every(f => f.urgent));
});

test('what the guard could not stop is said as such, and not as stopped', () => {
  const memory = emptyMemory();
  const line = (time, did) => `2027-01-04 ${time} ${did} 332 using 40G: /System/Library/x/Support/fseventsd\n`;
  const log = line('09:20:00', 'Killed') + line('09:20:10', 'Killed') + line('09:30:00', 'Could not stop');
  const [only, ...rest] = guardKills(log, memory, NOW);
  assert.deepEqual([only.key, rest], ['machine:guard:stuck:fseventsd', []]);
  assert.match(only.text, /cannot stop fseventsd, process 332 using 40G/);
  assert.deepEqual(guardKills(log, memory, NOW + 3 * 60 * MINUTE), [], 'no longer said once the guard stops saying it');
});

test('fseventsd is noted every quarter of an hour, with who follows files', async t => {
  const listing = '  332    40G    549\n  332*   1G+    50+\n';
  assert.equal(parseTop(listing).get(332), GB);
  assert.equal(topPorts(listing, 332), 549);
  assert.deepEqual(listeners([proc(1, 0, '/opt/homebrew/bin/watchman'), proc(2, 0, 'node x/.bin/expo start', {state: 'T'}), proc(3, 0, 'sleep 1', {state: 'T'})]),
    {count: {watchman: 1, Metro: 1}, suspended: ['Metro (2)']});
  let at = NOW;
  const fsevents = {pid: 332, memory: 40 * GB, ports: 549, count: {watchman: 1}, suspended: []};
  const probe = async () => ({at, processes: [], ports: {}, simulators: {}, chats: [], cwds: {}, system: calm, fsevents});
  const folder = temp(t);
  const machine = createMachine({areas: () => AREAS, probe, folder});
  for (const minutes of [0, 5, 10, 15, 20, 30]) {
    at = NOW + minutes * MINUTE;
    await machine.look();
  }
  const view = await createMachine({areas: () => AREAS, probe, folder}).view();
  assert.deepEqual(view.fsevents.map(f => (f.at - NOW) / MINUTE), [0, 15, 30]);
  assert.equal(view.fsevents[0].memory, 40 * GB);
});

test('turning critical, or coming back after it was over, is news again', () => {
  const memory = emptyMemory();
  const run = (from, to, system) => {
    let found;
    for (let m = from; m <= to; m++) found = findProblems(sample(m, [], {system}), [], memory);
    return found.map(f => f.key);
  };
  const [short] = run(0, 10, {pressure: 2, available: 8});
  const [critical] = run(11, 20, {pressure: 4, available: 3});
  assert.match(critical, /^machine:memory:critical:/);
  assert.notEqual(short, critical);
  assert.deepEqual(run(21, 23, {}), []);
  assert.deepEqual(run(24, 28, {pressure: 4, available: 3}), [critical], 'a short lull does not make it new');
  run(29, 70, {});
  const [again] = run(71, 76, {pressure: 4, available: 3});
  assert.notEqual(again, critical);
  const disk = emptyMemory();
  const keyAt = (m, free) => findProblems(sample(m, [], {system: {diskFree: free * GB}}), [], disk)[0]?.key;
  keyAt(0, 20);
  const low = keyAt(3, 20);
  keyAt(4, 5);
  assert.notEqual(keyAt(7, 5), low);
});

test('tonight\'s case: a dev server at 20 GB within minutes, restarted at 32 GB, its cache wiped', () => {
  const sizes = [2, 10, 20, 32, 1, 8, 20, 30, 1.5, 9, 21, 32, 2, 8, 18, 28];
  const memory = emptyMemory();
  const found = [];
  for (let m = 0; m < sizes.length; m++) {
    // The head stays; its worker is replaced each time the memory falls back, and the cache is written out anew.
    const worker = 600 + sizes.slice(0, m + 1).filter((size, i) => i && size < sizes[i - 1]).length;
    const s = sample(m, [proc(500, 1, 'node /x/.bin/next dev'), proc(worker, 500, 'next-server (v16.2.12)', {memory: sizes[m] * GB, cpu: 120})],
      {cwds: {500: APP}, system: {writeRate: m >= 4 ? 450 * 1024 ** 2 : 0}});
    found.push(findProblems(s, describeGroups(s, AREAS, HOME), memory));
  }
  const at = found.findIndex(list => list.some(f => /reached 20\.\d GB/.test(f.text)));
  assert.equal(at, 2, 'told at the first look that sees 20 GB');
  const last = found.at(-1);
  const bloat = last.find(f => f.key.startsWith('machine:runaway:'));
  assert.match(bloat.text, /reached 32\.\d GB .*restarted 3 times in 30 min/);
  assert.match(bloat.action, /Find out who runs it/);
  assert.equal(bloat.key, found[at].find(f => f.key.startsWith('machine:runaway:')).key, 'told once');
  assert.deepEqual([bloat.runaway, bloat.urgent], [true, false]);
  assert.ok(last.some(f => f.key === 'machine:wait'), 'the cache being rewritten');
});

test('the whole server being restarted is followed by folder, not by process', () => {
  const memory = emptyMemory();
  let found;
  for (let m = 0; m < 25; m++) {
    const round = Math.floor(m / 8);
    const s = sample(m, [proc(700 + round, 1, 'node next dev', {memory: (4 + (m % 8) * 2) * GB})], {cwds: {[700 + round]: APP}});
    found = findProblems(s, describeGroups(s, AREAS, HOME), memory);
  }
  assert.ok(found.some(f => /reached 18\.0 GB .*restarted 3 times/.test(f.text)), JSON.stringify(found.map(f => f.text)));
});

test('a session id says whose a detached process is; several chats in one folder are not told apart by the folder', () => {
  const s = sample(0, [
    proc(1, 0, 'launchd'), proc(10, 1, 'omp'), proc(11, 1, 'omp'),
    proc(79, 1, 'omp __omp_worker_daemon'), proc(80, 79, 'omp __omp_worker_shell_process'), proc(81, 80, 'node next dev'),
  ], {cwds: {10: APP, 11: APP, 81: APP}, chats: [{title: 'Only the shown one', cwd: APP}], sessions: {80: {chat: 'c9', agent: 'Payments'}}, known: {c9: {title: 'Booking', open: true}}});
  const groups = describeGroups(s, AREAS, HOME);
  assert.deepEqual(groups.filter(g => g.kind === 'chat').map(g => g.name), ['Chat “unknown, in app”', 'Chat “unknown, in app”']);
  const dev = groups.find(g => g.kind === 'dev');
  assert.deepEqual([dev.owner, dev.proven], ['agent Payments of chat “Booking”', true]);
});

test('ORB\'s own task folder counts as ORB', () => {
  const areas = loadConfig();
  const s = sample(0, [proc(30, 1, 'gradle assembleRelease')], {cwds: {30: `${process.env.HOME}/.cache/orb-tasks/builds/app`}});
  assert.equal(describeGroups(s, areas, process.env.HOME)[0].project, 'ORB');
});

test('a test run that grows as its workers start is not a server that keeps growing', () => {
  assert.deepEqual(watch(12, m => sample(m, [proc(40, 1, 'node /x/.bin/jest', {memory: (3 + m * 0.4) * GB})], {cwds: {40: APP}, sessions: {40: {chat: 'c'}}, known: {c: {open: true}}})), []);
});

test('time asleep counts towards nothing', () => {
  const memory = emptyMemory();
  findProblems(sample(0, [], {system: {cpuIdle: 2}}), [], memory);
  assert.deepEqual(findProblems(sample(480, [], {system: {cpuIdle: 2}}), [], memory), []);
});

test('room: light agents go on while heavy work is limited, and nothing when memory is short', () => {
  const chats = Array.from({length: 100}, () => ({kind: 'chat', cpu: 0}));
  const input = {samples: [{...calm, cpuIdle: 50, available: 60}], groups: chats, findings: [], ncpu: 18, memoryTotal: 128 * GB};
  const {fits} = roomFor(input);
  // Of 18 cores, 9 are idle and some stay free.
  assert.deepEqual([fits.heavy, fits.simulator], [0, 3]);
  const free = roomFor({...input, samples: [{...calm, cpuIdle: 90, available: 60, free: 22 * GB}]});
  assert.equal(free.fits.heavy, 0, 'what programs hold is not free, whatever macOS calls available');
  assert.ok(fits.light > 40, 'no ceiling on the number of agents');
  const disk = more => roomFor({...input, samples: [{...calm, ...more}]});
  assert.ok(disk({diskFree: 17 * GB, diskRoom: 233 * GB}).fits.heavy > 0, 'what macOS can free is room, as in the queue');
  assert.match(disk({diskFree: 11 * GB, diskRoom: 233 * GB}).why[0], /only 11\.0 GB of disk is free/);
  assert.match(disk({diskFree: 17 * GB}).why[0], /only 17\.0 GB of disk is free/);
  const short = roomFor({...input, samples: [{...calm, pressure: 2}]});
  assert.deepEqual(short.fits, {heavy: 0, light: 0, simulator: 0});
  assert.match(short.why[0], /memory is under pressure/);
});

/** Stands in for `ps`, giving this text. */
const printing = (text, error = null) => (file, args, options, done) => done(error, text, '');
const recorded = name => readFileSync(join(ROOT, 'test/fixtures/machine', `${name}.txt`), 'utf8');

test('reads what the tools on this Mac really print', async () => {
  const processes = parseProcesses(recorded('ps'));
  assert.equal(processes.length, recorded('ps').trim().split('\n').length);
  const emulator = processes.find(p => p.pid === 82105);
  assert.deepEqual([emulator.ppid, emulator.memory, emulator.age], [82083, 11613584 * 1024, 218_000]);
  const system = parseSystem({sysctl: recorded('sysctl'), iostat: recorded('iostat'), ioreg: recorded('ioreg'), disk: {bavail: 10, bsize: GB}, processes});
  // The last three columns are the processor's; the ones before them are the disk's.
  assert.equal(system.cpuIdle, 48);
  assert.deepEqual([system.pressure, system.available, system.load], [1, 81, 25.12]);
  assert.equal(system.swapUsed, 16717.25 * 1024 ** 2);
  assert.ok(system.written > 1e13);
  assert.equal(system.waiting, processes.filter(p => p.state.startsWith('U')).length);
  const top = parseTop(recorded('top'));
  assert.equal(top.get(99704), 13 * GB);
  assert.equal(top.get(99715), 3425 * 1024);
  const ports = parsePorts(recorded('lsof'), recorded('netstat'));
  assert.deepEqual(ports[766], {listening: true, connected: false});
  const sessions = await sessionsOf([1], printing(recorded('ps-env')));
  const lead = '5bda6a31-7873-a59e-01b2-9a0a9a4d296e';
  assert.ok(Object.values(sessions).some(x => x.chat === lead && !x.agent));
  assert.ok(Object.values(sessions).some(x => x.chat === lead && x.agent === 'LongTestAndroid'));
  assert.ok(!JSON.stringify(sessions).includes('TERN'), 'nothing else of the environment is kept');
});

test('processor share since the last look, ports in use, and how fast the limits go', () => {
  const [a] = parseProcesses('   11     1 S     1000   0:30.00   01:00 node next dev', new Map([[11, 24]]), MINUTE);
  assert.deepEqual([a.cpu, a.age], [10, 60_000]);
  assert.deepEqual(parsePorts('p11\nf1\nn*:3000', 'tcp4 0 0 127.0.0.1.3000 127.0.0.1.5 ESTABLISHED'), {11: {listening: true, connected: true}});
  const usage = used => parseLimits(JSON.stringify({reports: [{provider: 'anthropic', metadata: {email: 'kim@x.com'}, limits: [{amount: {used}, window: {label: '5 Hour', resetsAt: NOW + 4 * 60 * MINUTE}, id: 'anthropic:5h'}]}]}));
  const [rate] = limitRates([{at: NOW - 60 * MINUTE, limits: usage(20)}, {at: NOW, limits: usage(50)}], NOW);
  assert.deepEqual([rate.name, rate.used, rate.perHour, rate.runsOutAt], ['kim 5 Hour', 50, 30, NOW + 100 * MINUTE]);
});

test('the monitor keeps what it found, calls once for something urgent and never passes old numbers off as now', async t => {
  const folder = temp(t);
  let minute = -10;
  let calls = 0;
  const base = Date.now();
  const probe = async () => ({...sample(0, [], {system: {diskFree: 5 * GB}}), at: base + minute++ * MINUTE});
  const machine = createMachine({areas: () => AREAS, probe, folder, home: HOME, ncpu: 18, memoryTotal: 128 * GB, onUrgent: async () => void calls++});
  await assert.rejects(machine.findings(), /not been measured/);
  assert.equal((await machine.room()).fits.heavy, 0);
  for (let i = 0; i <= 10; i++) await machine.look();
  assert.equal(calls, 1);
  assert.equal((await machine.findings()).length, 1);
  const view = await machine.view();
  assert.deepEqual([view.title, view.lately.length, view.forYou, view.handled[0].who], ['Something urgent is being handled.', 1, [], 'The lead hears of it at its next look']);
  assert.equal((await machine.view({told: {[(await machine.findings())[0].key]: 1}})).handled[0].who, 'The lead is on it');
  const later = createMachine({areas: () => AREAS, probe, folder, home: HOME});
  assert.equal((await later.view()).handled.length, 1, 'kept over a restart');
});

test('a simulator an agent started is shut down after 20 idle minutes; one in use, or that may be the owner\'s, is not', async t => {
  const start = Date.now() - MINUTE;
  const shutDown = async ({startedBy = 'agent', state = 'idle', idle = 25, later = {}, silent = false}) => {
    const ran = [];
    const device = {platform: 'ios', id: UDID, startedBy, state, owner: null, lastUsedAt: start - idle * MINUTE};
    const probe = async () => ({
      ...sample(0, [proc(20, 1, `launchd_sim /x/CoreSimulator/Devices/${UDID}/data/x`, {memory: 5 * GB})], {
        simulators: {[UDID]: 'garden-x'}, simdeck: {devices: [device]},
      }), at: start,
    });
    const machine = createMachine({areas: () => AREAS, probe, folder: temp(t), home: HOME, simdeck: async () => (silent ? null : {devices: [{...device, ...later}]}), shutdown: async (...args) => void ran.push(args.flat().at(-1))});
    await machine.look();
    return [(await machine.endIdleDevices()).length, ran];
  };
  assert.deepEqual(await shutDown({}), [1, [UDID]]);
  for (const other of [{idle: 10}, {state: 'in use'}, {startedBy: 'unknown'}, {silent: true}, {later: {state: 'in use'}}, {later: {lastUsedAt: start}}, {later: {startedBy: 'owner'}}]) assert.deepEqual(await shutDown(other), [0, []], JSON.stringify(other));
});

test('the watch routine wakes the lead once for a lasting problem, at once when it is urgent', async t => {
  let found = [{key: 'machine:memory', text: 'Memory is critically short', action: 'Start nothing heavy', urgent: true}];
  const sent = [];
  let time = new Date(2027, 0, 4, 23, 0).getTime();
  const routines = createRoutines({
    folder: temp(t), now: () => time, checks: {machine: {run: machineCheck(async () => found)}},
    lead: {listening: async () => ({id: 'l'}), openButDeaf: async () => false, open: async () => {}, send: async (c, text) => (sent.push(text), {chat: 'l', file: 'f'}), check: async () => 'taken', busy: async () => false, turn: async () => null},
    notify: async () => {}, needs: {add: async () => {}}, releases: async () => [], outcome: async () => ({}), online: async () => true,
  });
  await routines.tick();
  await routines.soon('machine');
  assert.equal(sent.length, 1, 'in the quiet hours and before the next half hour');
  assert.match(sent[0], /Machine: “Memory is critically short”\. Suggested: Start nothing heavy/);
  for (let i = 0; i < 90; i += 2) {
    time += 2 * MINUTE;
    await routines.tick();
  }
  await routines.soon('machine');
  assert.equal(sent.length, 1);
});

/** What the Mac has: 60 GB and 16 cores free, unless said otherwise. */
const ROOM = {free: 60, ncpu: 18, busy: 0, critical: false, outside: [], biggest: 'Docker 13 GB', keep: 20};
const queued = (name, more = {}) => ({name, pid: 1, kind: 'suite', what: name, cwd: `/${name}`, at: NOW, need: {memory: 10, cores: 6}, ...more});
const turn = (mine, others, room = {}, now = NOW, releasing) => turnFor(mine, [...others, mine], {...ROOM, ...room}, now, releasing);

test('a job starts only when its measured need fits in free memory', () => {
  const big = queued('2', {need: {memory: 30, cores: 6}});
  assert.deepEqual(turn(big, [], {free: 39}), {go: true}, 'by itself it may go further');
  const starved = turn(big, [], {free: 37});
  assert.match(starved.wait, /needs about 30 GB of memory and 29 GB can be given out \(37 GB free, 8 GB always stay free\)\. Most used by: Docker 13 GB/);
  assert.equal(starved.short, true, 'nothing else runs, so somebody has to hear of it');
  assert.ok(turn({...big, short: NOW}, [], {free: 5}, NOW + 14 * MINUTE).wait);
  assert.deepEqual(turn({...big, short: NOW}, [], {free: 5}, NOW + 15 * MINUTE), {go: true}, 'never without an end');
  const running = queued('1', {startedAt: NOW, need: {memory: 25, cores: 4}});
  assert.match(turn(big, [running], {free: 60}).wait, /25 GB of it still to be used by what runs/, 'what it has not taken yet is not free');
  assert.deepEqual(turn(big, [{...running, now: {at: NOW, memory: 25, cores: 4}}], {free: 60, busy: 4}), {go: true}, 'what it has taken is out of the free memory already');
  assert.match(turn(queued('3'), [running, queued('2', {need: {memory: 20, cores: 1}})], {free: 60}).wait, /1 ahead/);
  assert.ok(turn(queued('1'), [], {critical: true}).wait);
});

test('jobs together never ask for more cores than there are', () => {
  const running = queued('1', {startedAt: NOW, need: {memory: 5, cores: 8}, now: {at: NOW, memory: 5, cores: 7}});
  assert.deepEqual(turn(queued('2', {need: {memory: 5, cores: 8}}), [running], {busy: 7}), {go: true});
  assert.match(turn(queued('2', {kind: 'build', need: {memory: 5, cores: 9}}), [running], {busy: 7}).wait, /needs about 9 cores and 8 of 18 are free, with 1 before it/);
  assert.ok(turn(queued('2', {kind: 'build', need: {memory: 5, cores: 8}}), [running], {busy: 12}).wait, 'what runs outside the queue counts');
  assert.deepEqual(turn(queued('2', {need: {memory: 5, cores: 18}}), [], {busy: 18}), {go: true}, 'the only one goes on a busy Mac');
});

test('a few test files pass a large job that waits, but not for ever', () => {
  const large = queued('1', {need: {memory: 45, cores: 16}});
  const running = queued('0', {startedAt: NOW, need: {memory: 5, cores: 8}, now: {at: NOW, memory: 5, cores: 8}});
  const few = queued('2', {need: {memory: 3, cores: 2}});
  assert.deepEqual(turn(few, [running, large], {busy: 8}), {go: true});
  assert.ok(turn(few, [running, large], {busy: 8}, NOW + 11 * MINUTE).wait);
});

test('a gate starts beside a small job that was only guessed, and the rest follows in order', () => {
  const guess = {memory: 14, cores: 8, measured: false};
  const shots = queued('0', {what: 'screenshots of two screens', startedAt: NOW - 3 * MINUTE, need: guess, now: {at: NOW, memory: 0.4, cores: 0, grew: 0}});
  const passport = queued('1', {what: 'ticket crash', need: guess});
  const bench = [2, 3].map(n => queued(String(n), {what: 'comparing models', cwd: '/x/comparing', need: guess}));
  const forOwner = queued('4', {what: 'what Kim asked', forOwner: true, need: guess});
  const gate = queued('5', {what: 'Walnut bundle: the full API gate', need: {memory: 27, cores: 12, measured: false}});
  const line = [shots, passport, ...bench, forOwner, gate];
  const room = {...ROOM, free: 46, busy: 18, keep: 10};
  const go = t => turnFor(t, line, room, NOW).go;
  assert.deepEqual(line.filter(t => !t.startedAt && go(t)).map(t => t.what), ['Walnut bundle: the full API gate']);
  assert.ok(turnFor(gate, line.map(t => (t === shots ? {...shots, startedAt: NOW - MINUTE} : t)), room, NOW).wait, 'the guess counts until it has settled');
  assert.ok(turnFor(gate, line, {...room, keep: 20}, NOW).go === undefined, 'more is kept free when the Mac swaps');
  const later = {...room, free: 100, busy: 0};
  assert.ok(turnFor(bench[0], [{...bench[1], startedAt: NOW}, bench[0]], later, NOW).wait.includes('one of these at a time'));
});

test('the numbers in the reason add up, and what a release waits for goes first', () => {
  const running = queued('0', {startedAt: NOW, need: {memory: 26, cores: 1}});
  const bundles = queued('1', {what: 'bundles for the phone checks', need: {memory: 20, cores: 4}, at: NOW - 11 * MINUTE});
  const small = queued('2', {what: 'label tests', need: {memory: 5, cores: 2}});
  const room = {free: 58, keep: 10};
  assert.match(turn(small, [running, bundles], room).wait, /5 GB of memory and 2 GB can be given out \(58 GB free, 26 GB of it still to be used by what runs, 20 GB kept for 1 ahead: bundles for the phone checks, 10 GB always stay free\)/);
  assert.deepEqual(turn({...small, what: 'Walnut bundle release: the last date suites of the API'}, [running, bundles], room), {go: true});
});

test('beside a release go only small jobs, one larger in its phone pack, and never what uses phones or staging', async () => {
  const release = queued('1', {kind: 'release', startedAt: NOW - 30 * MINUTE, need: {memory: 36, cores: 16, measured: false}, now: {at: NOW, memory: 4, cores: 1, grew: 0}});
  const small = (name, more = {}) => queued(name, {apart: true, need: {memory: 3, cores: 2}, ...more});
  const room = {free: 60, keep: 10, packs: ['1']};
  const started = {go: true, beside: true};
  assert.deepEqual(turn(small('3'), [release], room), started);
  assert.ok(turn(small('3', {apart: undefined}), [release], room).wait, 'one that did not say what it touches');
  const next = queued('2', {kind: 'release', need: {memory: 36, cores: 16}});
  assert.deepEqual(turn(small('3'), [release, next], room), started, 'also while the next release waits');
  const beside = small('4', {beside: true, startedAt: NOW});
  assert.ok(turn(small('3'), [release, beside], room).wait, 'together they stay under 5 GB');
  assert.deepEqual(turn(small('3'), [release, {...beside, startedAt: NOW - 3 * MINUTE, need: {memory: 5, cores: 4, measured: false}, now: {at: NOW, memory: 1, cores: 1, grew: 0}}], room), started, 'by what they really hold');
  const larger = small('5', {need: {memory: 9, cores: 5}});
  assert.deepEqual(turn(larger, [release, beside], room), started);
  assert.ok(turn(larger, [release], {...room, packs: []}).wait, 'only in the phone pack');
  assert.ok(turn(larger, [{...release, now: {...release.now, cores: 3}}], room).wait);
  assert.ok(turn(larger, [release, {...larger, name: '6', beside: true, startedAt: NOW}], room).wait, 'one of them');
  assert.ok(turn(small('3'), [release], {...room, free: 12}).wait, 'memory is never overbooked');
  assert.deepEqual(turn(next, [beside], room), {go: true}, 'a release does not wait for them');
  const apart = async (what, line) => (await whatItTouches({what, line, command: line.split(' '), cwd: '/tmp'})).apart;
  assert.deepEqual(await Promise.all([apart('api tests', 'npx jest a.test.ts'), apart('pictures of a page', 'node x'), apart('seed', 'npm run seed:world -- --target staging'), apart('pack', 'bash scripts/maestro/run.sh ios')]), [true, false, false, false]);
});

test('a small job that waits for a release really starts beside it', async t => {
  const folder = temp(t);
  mkdirSync(join(folder, 'heavy'));
  const release = {pid: 999, kind: 'release', what: 'App update', at: Date.now(), startedAt: Date.now(), need: {memory: 36, cores: 16}, now: {at: Date.now(), memory: 30, cores: 4}};
  writeFileSync(join(folder, 'heavy/1-999.json'), JSON.stringify(release));
  let kept;
  const start = () => {
    const child = new EventEmitter();
    child.kill = () => {};
    [kept] = readdirSync(join(folder, 'heavy')).filter(n => !n.startsWith('1-')).map(n => JSON.parse(readFileSync(join(folder, 'heavy', n), 'utf8')));
    setImmediate(() => child.emit('exit', 0, null));
    return child;
  };
  assert.equal(await runHeavy({kind: 'suite', what: 'api tests', command: ['npx', 'jest', 'a.test.ts'], releases: async () => [], folder, env: {}, pid: 4242, owner: 77, isAlive: () => true, every: 5, room: async () => ROOM, say: () => {}, start}), 0);
  assert.equal(kept.beside, true);
});

test('a deploy to staging started outside the queue holds back only releases and what may use staging', async () => {
  const deploy = [{kind: 'deploy', minutes: 28}];
  const job = (name, what, more = {}) => queued(name, {what, steps: true, need: {memory: 5, cores: 3}, ...more});
  const go = (mine, others = [], releasing = deploy) => turn(mine, others, {free: 90, keep: 10}, NOW, releasing);
  // As they stood, queued before anybody asked what they touch.
  for (const what of ['gift card page unit tests and types (app)', 'Front page fix, lint, typecheck and tests', 'Walnut bundle: the full API gate', 'Walnut release: live update check on Android, store build 96', "Walnut's server tests with another clock"]) {
    assert.deepEqual(go(job('3', what, {steps: undefined})), {go: true}, what);
  }
  const phones = job('1', 'Walnut phone pack: both phones side by side', {need: {memory: 80, cores: 6}});
  assert.match(go(phones).wait, /may use staging, and the website and API deploy is writing there/);
  assert.match(go(job('1', 'Walnut gallery pictures, one simulator')).wait, /may use staging/);
  assert.deepEqual(go(job('3', 'api tests'), [phones]), {go: true}, 'what is held back keeps no room');
  const release = job('2', 'App update', {kind: 'release'});
  assert.ok(go(release).wait, 'another release waits');
  assert.deepEqual(go(job('3', 'api tests'), [release]), {go: true, past: true}, 'and does not hold back the rest meanwhile');
  assert.ok(go(job('3', 'api tests', {steps: undefined}), [release]).wait, 'one with the older code would step back again and again');
  assert.ok(go(job('3', 'api tests'), [{...release, startedAt: NOW}]).wait);
  assert.ok(go(job('3', 'api tests'), [], [{kind: 'promote', minutes: 5}]).wait, 'a production release still runs alone');
  const staging = async (what, line) => (await whatItTouches({what, line, command: line.split(' '), cwd: '/tmp'})).staging;
  assert.deepEqual(await Promise.all([staging('api tests', 'npx jest a.test.ts'), staging('seed', 'npm run seed:world -- --target staging'), staging('pictures', 'bash scripts/gallery/run.sh'), staging('check on Android, store build 96', 'bash /nowhere/check.sh')]), [false, true, true, false]);
});

test('small jobs do not overtake a release pack for ever that only lacks cores', () => {
  // A gate runs, so nothing is overbooked: 18 cores less 2 kept, 12 for the gate, leave 4, and pictures take 2 of them.
  const gate = queued('0', {what: 'Walnut bundle: the full API gate', startedAt: NOW - 20 * MINUTE, need: {memory: 10, cores: 12}, now: {at: NOW, memory: 10, cores: 12, grew: 0}});
  const shots = queued('1', {what: 'pictures', startedAt: NOW - 5 * MINUTE, need: {memory: 3, cores: 2}, now: {at: NOW, memory: 3, cores: 2, grew: 0}});
  const pack = minutes => queued('2', {what: 'Walnut bundle release: phone pack', need: {memory: 20, cores: 6}, at: NOW - minutes * MINUTE});
  const small = queued('3', {what: 'comparing models', cwd: '/x/comparing', need: {memory: 2, cores: 1}});
  const room = {free: 70, busy: 14, keep: 10};
  assert.match(turn(pack(4), [gate, shots], room).wait, /needs about 6 cores and 2 of 18 are free/);
  assert.deepEqual(turn(small, [gate, shots, pack(2)], room), {go: true}, 'at first it may pass');
  assert.match(turn(small, [gate, shots, pack(4)], room).wait, /with .*Walnut bundle release: phone pack before it/);
  const light = {...gate, need: {memory: 10, cores: 6}, now: {...gate.now, cores: 6}};
  assert.deepEqual(turn(pack(4), [light, shots], {...room, busy: 8}), {go: true}, 'it starts as soon as its six are free');
  const wide = {...room, busy: 6};
  assert.deepEqual(turn(small, [{...light, need: {memory: 10, cores: 4}, now: {...light.now, cores: 4}}, shots, pack(4)], wide), {go: true}, 'what leaves its room free still starts');
  assert.deepEqual(turn(small, [gate, shots, {...pack(4), need: {memory: 65, cores: 6}}], room), {go: true}, 'one that lacks memory as well keeps the longer patience');
});

test('several chats at once take a core each until measured, few of them hold up no release', async t => {
  const chats = (name, n, more = {}) => queued(name, {kind: 'chats', apart: true, need: {memory: n * 0.6, cores: n, measured: false}, ...more});
  assert.deepEqual(turn(chats('1', 3), []), {go: true, beside: true});
  assert.deepEqual(turn(chats('1', 12), []), {go: true}, 'many may run, but a release waits for them');
  assert.match(turn(chats('2', 6), [chats('1', 12, {startedAt: NOW})]).wait, /needs about 6 cores and 4 of 18 are free/);
  const release = queued('3', {kind: 'release', need: {memory: 36, cores: 16}});
  assert.deepEqual(turn(release, [chats('1', 3, {startedAt: NOW, beside: true})]), {go: true});
  assert.match(turn(release, [chats('1', 12, {startedAt: NOW})]).wait, /alone, after 1/);
  const folder = temp(t);
  const ask = more => runHeavy({kind: 'chats', what: 'bench', command: ['python3', 'x.py'], folder, env: {}, releases: async () => [], room: async () => ROOM, say: () => {}, ...more});
  await assert.rejects(ask({}), /how many chats run at the same time/);
  let ticket;
  const start = () => {
    ticket = JSON.parse(readFileSync(join(folder, 'heavy', readdirSync(join(folder, 'heavy')).find(n => n.endsWith('.json'))), 'utf8'));
    const child = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => child.emit('exit', 0, null));
    return child;
  };
  assert.equal(await ask({chats: 4, start}), 0);
  assert.deepEqual([ticket.chats, ticket.need.cores, ticket.need.memory, ticket.beside], [4, 4, 3, true]);
});

test('chats that use more than 4 cores for 10 minutes are named with whoever started them', () => {
  const sessions = {90: {chat: 'c1', agent: 'Builder'}};
  const known = {c1: {title: 'Status', open: true}};
  // The script goes on; its chats are new ones every few minutes.
  const bench = cpu => m => sample(m, [proc(90, 1, 'python3 bench run'), ...[0, 1].map(i => proc(1000 + 10 * Math.floor(m / 4) + i, 90, 'omp -p --model x', {cpu}))], {sessions, known});
  const [found, ...rest] = watch(11, bench(750));
  assert.deepEqual(rest, []);
  assert.match(found.text, /2 chats started by agent Builder of chat “Status” use 15 cores for 1\d min/);
  assert.equal(found.owner, 'agent Builder of chat “Status”');
  assert.deepEqual(watch(9, bench(750)), [], 'not for a short time');
  assert.deepEqual(watch(30, bench(150)), [], 'nor for what a few chats need');
  const [own] = watch(11, m => sample(m, [proc(10, 1, 'omp', {cpu: 500})], {cwds: {10: APP}}));
  assert.match(own.text, /^Chat “unknown, in app” uses 5 cores/);
  const many = Array.from({length: 100}, (_, i) => proc(1000 + i, 1, 'omp', {cpu: 10}));
  assert.deepEqual(watch(30, m => sample(m, many)), [], 'a hundred thinking agents are nobody\'s problem');
});

test('without measurements one runs at a time', () => {
  const unmeasured = {free: null, busy: null};
  assert.deepEqual(turn(queued('1'), [], unmeasured), {go: true});
  assert.match(turn(queued('2'), [queued('1', {startedAt: NOW})], unmeasured).wait, /not being measured/);
});

test('one that hangs stops counting; one that works past its limit does not', () => {
  const late = more => queued('1', {startedAt: NOW - SLOT_LIMIT - 1, need: {memory: 10, cores: 16}, ...more});
  assert.deepEqual(turn(queued('2'), [late({now: {at: NOW, memory: 10, cores: 0}})]), {go: true});
  assert.ok(turn(queued('2', {kind: 'build'}), [late({now: {at: NOW, memory: 10, cores: 9}})], {busy: 9}).wait);
  assert.match(turn(queued('2', {kind: 'release'}), [late({now: {at: NOW, memory: 10, cores: 9}})], {busy: 9}).wait, /alone, after 1/, 'as when a release began beside a long device test');
  assert.deepEqual(turn(queued('2', {kind: 'release'}), [late({now: {at: NOW - 6 * MINUTE, memory: 10, cores: 9}})]), {go: true}, 'an old measurement is no sign of life');
});

test('a smaller job passes a larger one that cannot start yet; one that is about to start keeps its room', () => {
  const large = queued('1', {need: {memory: 45, cores: 8}});
  const running = queued('0', {startedAt: NOW, need: {memory: 20, cores: 4}, now: {at: NOW, memory: 20, cores: 4}});
  const middle = queued('2', {need: {memory: 14, cores: 6}});
  assert.deepEqual(turn(middle, [running, large], {busy: 4}), {go: true}, 'also one that is not tiny');
  assert.match(turn(middle, [running, large], {busy: 4}, NOW + 11 * MINUTE).wait, /1 ahead/, 'after a while the room is kept for the large one');
  assert.ok(turn(middle, [running, large], {free: 70, busy: 4}).wait, 'both together would be too much');
});

test('the queue counts the disk that macOS can free, but begins nothing when little is free this second', async () => {
  const build = queued('2', {need: {memory: 10, cores: 6, disk: 30}});
  assert.deepEqual(turn(build, [], {disk: 233, diskNow: 21}), {go: true}, 'what only snapshots hold is room');
  assert.match(turn(build, [], {disk: 233, diskNow: 11}).wait, /only 11 GB of disk is really free, and it begins at 12 GB/);
  let clock = 0;
  let asked = 0;
  let answer = () => `${233 * GB}\n`;
  const room = createDiskRoom({free: async () => 21, clock: () => clock, ask: () => (asked++, answer())});
  assert.deepEqual([await room(), await room(), asked], [{now: 21, room: 233}, {now: 21, room: 233}, 1], 'asked once, and not again at once');
  clock += 2 * MINUTE;
  answer = () => Promise.reject(new Error('no answer'));
  assert.deepEqual(await room(), {now: 21, room: 233}, 'nobody waits for the next answer');
  await new Promise(done => setImmediate(done));
  assert.deepEqual([await room(), asked], [{now: 21, room: 21}, 2], 'cannot be told: what is free now');
  assert.match(turn(build, [], {disk: 21, diskNow: 21}).wait, /needs about 30 GB of disk and 0 GB can be given out \(21 GB free\)/);
});

test('a job waits for room on the disk as well', () => {
  const build = queued('2', {need: {memory: 10, cores: 6, disk: 30}});
  assert.match(turn(build, [], {disk: 50}).wait, /needs about 30 GB of disk and 25 GB can be given out \(50 GB free\)/);
  assert.match(turn(build, [queued('1', {startedAt: NOW, need: {memory: 5, cores: 2, disk: 20}, now: {at: NOW, memory: 5, cores: 2, disk: 5}})], {disk: 65}).wait, /25 GB can be given out/, 'what a running one will still write is not free');
  assert.deepEqual(turn(build, [], {disk: 60}), {go: true});
  const small = queued('3', {need: {memory: 1, cores: 1, disk: 1}});
  assert.deepEqual(turn(small, [queued('1', {need: {memory: 1, cores: 1, disk: 240}})], {disk: 200}, NOW + 60 * MINUTE), {go: true}, 'one that waits for the disk holds back nobody');
  assert.deepEqual(turn(small, [queued('1', {kind: 'release', need: {memory: 1, cores: 1, disk: 66}})], {disk: 60}), {go: true}, 'not even a release');
});

test('large and small jobs for a day: the memory is never overbooked and everybody gets a turn', () => {
  // A generator with a fixed start, so that a failure can be seen again.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const TOTAL = 100;
  const jobs = Array.from({length: 160}, (_, i) => {
    const large = random() < 0.2;
    const need = large ? {memory: 40 + Math.floor(random() * 30), cores: 10} : {memory: 1 + Math.floor(random() * 14), cores: 1 + Math.floor(random() * 6)};
    return {...queued(String(1000 + i), {need, cwd: `/${i}`}), at: NOW + i * 7 * MINUTE + Math.floor(random() * MINUTE), runs: (5 + random() * 25) * MINUTE, large};
  });
  let longest = 0;
  for (let now = NOW; jobs.some(j => !j.endedAt); now += MINUTE / 2) {
    assert.ok(now < NOW + 72 * 60 * MINUTE, `never started: ${jobs.filter(j => !j.startedAt).map(j => `${j.name} (${j.need.memory} GB)`)}`);
    // Each takes its memory only bit by bit, which is what makes overbooking easy.
    for (const j of jobs.filter(j => j.startedAt && !j.endedAt)) {
      const part = Math.min(1, (now - j.startedAt) / (j.runs / 2));
      j.now = {at: now, memory: j.need.memory * part, cores: j.need.cores * part};
      if (now - j.startedAt >= j.runs) j.endedAt = now;
    }
    const queue = () => jobs.filter(j => j.at <= now && !j.endedAt);
    const active = () => queue().filter(j => j.startedAt);
    for (const mine of queue().filter(j => !j.startedAt)) {
      const room = {...ROOM, free: TOTAL - active().reduce((s, j) => s + (j.now?.memory ?? 0), 0), busy: active().reduce((s, j) => s + (j.now?.cores ?? 0), 0)};
      const turned = turnFor(mine, queue(), room, now);
      mine.short = turned.short ? mine.short ?? now : undefined;
      if (!turned.go) continue;
      mine.startedAt = now;
      if (mine.large) longest = Math.max(longest, now - mine.at);
    }
    const most = active().reduce((s, j) => s + j.need.memory, 0);
    assert.ok(most <= TOTAL - (active().length > 1 ? 20 : 8), `${most} GB of ${TOTAL} given out`);
    assert.ok(active().length < 2 || active().reduce((s, j) => s + j.need.cores, 0) <= 25, 'more cores than there are');
  }
  assert.ok(longest < 2 * 60 * MINUTE, `a large one waited ${longest / MINUTE} min`);
});

test('one server per folder, and as many as there is room for', () => {
  const server = (name, more) => queued(name, {kind: 'server', cwd: '/a', ...more});
  const at = (mine, others) => turn(mine, others);
  assert.throws(() => at(server('2'), [server('1', {startedAt: NOW})]), /already running from this folder/);
  assert.throws(() => at(server('2'), [server('1')]), /already running from this folder/, 'started at the same moment');
  assert.deepEqual(at(server('2', {cwd: '/b'}), [server('1', {startedAt: NOW})]), {go: true});
  const others = [server('1', {startedAt: NOW, need: {memory: 4, cores: 1}}), server('2', {cwd: '/b', startedAt: NOW, need: {memory: 4, cores: 1}})];
  const third = server('3', {cwd: '/c', need: {memory: 4, cores: 1}});
  assert.deepEqual(at(third, others), {go: true});
  assert.throws(() => turn(third, others, {free: 30}), /needs about 4 GB of memory and 2 GB can be given out/, 'what the others will still take is not free');
});

test('a release runs alone: it waits for heavy work, and none starts while it waits or runs', () => {
  const release = more => queued('2', {kind: 'release', ...more});
  assert.match(turn(release(), [queued('1', {startedAt: NOW})]).wait, /alone, after 1/);
  assert.match(turn(queued('3'), [queued('1', {startedAt: NOW}), release()]).wait, /release runs alone: 2\. This starts by itself afterwards/);
  assert.ok(turn(queued('0'), [release()]).wait, 'also not one that queued first');
  assert.deepEqual(turn(release({need: {memory: 36, cores: 16}}), [queued('0')], {free: 53}), {go: true}, 'which the release then keeps no room for, or both wait for ever');
  assert.deepEqual(turn(release(), [queued('3'), queued('s', {kind: 'server', startedAt: NOW})]), {go: true});
  const running = release({startedAt: NOW});
  assert.ok(turn(queued('3'), [running], {}, NOW + 90 * MINUTE).wait, 'a release may take over an hour');
  assert.ok(turn(queued('4', {kind: 'release'}), [running]).wait, 'one release at a time');
  assert.throws(() => turn(queued('5', {kind: 'server'}), [running]), /release runs alone/);
  const direct = [{kind: 'ota', minutes: 70}];
  assert.match(turn(queued('3'), [], {}, NOW, direct).wait, /app update/, 'a script started without the queue');
  assert.ok(turn(release(), [], {}, NOW, direct).wait);
  assert.throws(() => turn(queued('5', {kind: 'server'}), [], {}, NOW, direct), /app update/);
  const beside = {outside: ['Tests (jest) for x']};
  assert.match(turn(release(), [], beside).wait, /outside the queue: Tests \(jest\) for x/);
  assert.deepEqual(turn(release(), [], beside, NOW + 16 * MINUTE), {go: true}, 'it does not wait for ever for those');
});

test('nobody waits in a circle: with nothing running, whose turn it is may always start', () => {
  let seed = 7;
  const any = n => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
  for (let round = 0; round < 3000; round++) {
    const line = Array.from({length: 1 + any(6)}, (_, i) => queued(String(i), {kind: ['suite', 'suite', 'build', 'release', 'upkeep'][any(5)], need: {memory: 1 + any(44), cores: 1 + any(16), disk: any(20)}, at: NOW - any(30) * MINUTE}));
    const free = {...ROOM, free: 53, disk: 100};
    assert.ok(line.some(t => turnFor(t, line, free, NOW).go), JSON.stringify(line));
  }
});

test('a queue that stands still with nothing running is told to the lead at once', async t => {
  const folder = temp(t);
  mkdirSync(join(folder, 'heavy'));
  writeFileSync(join(folder, 'heavy/1-2.json'), JSON.stringify({pid: process.pid, kind: 'release', what: 'Jobs worker', at: Date.now(), waiting: 'something odd'}));
  let at = NOW;
  const machine = createMachine({areas: () => AREAS, probe: async () => ({...sample(0, []), at}), folder, home: HOME});
  for (const minute of [0, 2, 4]) {
    at = Date.now() + (minute - 4) * MINUTE;
    await machine.look();
    assert.equal((await machine.findings()).length, minute === 4 ? 1 : 0);
  }
  const [found] = await machine.findings();
  assert.match(found.text, /stands still: nothing runs, and “Jobs worker”.*for 4 min: something odd/);
  assert.equal(found.urgent, true);
});

test('upkeep has the Mac alone as well, but lets a release go first', () => {
  const upkeep = queued('1', {kind: 'upkeep', need: {memory: 0, cores: 0}});
  const release = queued('2', {kind: 'release'});
  assert.ok(turn(upkeep, [release]).wait);
  assert.deepEqual(turn(release, [upkeep]), {go: true});
  assert.deepEqual(turn(upkeep, [], {free: 3, critical: true}), {go: true}, 'it gives back the memory it would wait for');
  assert.match(turn(release, [{...upkeep, startedAt: NOW}]).wait, /held for upkeep/);
  assert.ok(turn(upkeep, [queued('0', {startedAt: NOW})]).wait);
  assert.ok(turn(queued('0'), [upkeep]).wait);
});

test('a release command queues as a release whatever it was called', async t => {
  const folder = temp(t);
  let kinds;
  const child = new EventEmitter();
  child.kill = () => {};
  const start = () => {
    setImmediate(async () => {
      kinds = (await listQueue(folder)).map(q => q.kind);
      child.emit('exit', 0, null);
    });
    return child;
  };
  await runHeavy({kind: 'server', what: 'app update', command: ['npm', 'run', 'release:ota', '--', 'production', '--message', "it's; done"], folder, env: {}, releases: async () => [], room: async () => ROOM, start});
  assert.deepEqual(kinds, ['release']);
  const [end] = readdirSync(join(folder, 'heavy-ended'));
  assert.equal(JSON.parse(readFileSync(join(folder, 'heavy-ended', end), 'utf8')).code, 0, 'the work list reads how it ended');
});

test('a release steps back when another one has already started', async t => {
  const folder = temp(t);
  mkdirSync(join(folder, 'heavy'));
  const later = {pid: process.pid, kind: 'release', what: 'other', at: Date.now() + MINUTE, startedAt: Date.now()};
  let looks = 0;
  // It joins and starts between this one's reading of the queue and its starting.
  const otherJoins = async () => (looks++ === 0 && writeFileSync(join(folder, 'heavy/9999999999999-1.json'), JSON.stringify(later)), []);
  const room = async () => ROOM;
  const run = runHeavy({kind: 'release', what: 'mine', command: ['x'], folder, env: {}, releases: async () => [], every: 5, room: async () => (await otherJoins(), room()), say: () => rmSync(join(folder, 'heavy/9999999999999-1.json')), start: () => {
    assert.ok(!readdirSync(join(folder, 'heavy')).includes('9999999999999-1.json'), 'started beside another release');
    const child = new EventEmitter();
    setImmediate(() => child.emit('exit', 0, null));
    return child;
  }});
  assert.equal(await run, 0);
});

test('a heavy command runs when it is its turn and gives the slot back when it ends or its owner dies', async t => {
  const folder = temp(t);
  mkdirSync(join(folder, 'heavy'));
  writeFileSync(join(folder, 'heavy/1-999.json'), JSON.stringify({pid: 999, kind: 'build', what: 'other', at: Date.now(), startedAt: Date.now()}));
  const gone = new Set();
  const isAlive = pid => !gone.has(pid);
  const child = new EventEmitter();
  child.kill = () => {};
  let started = 0;
  const said = [];
  const run = runHeavy({
    kind: 'suite', what: 'api tests', command: ['npm', 'test'], releases: async () => [], folder, env: {}, pid: 4242, owner: 77, isAlive, every: 5,
    room: async () => ({...ROOM, free: gone.has(999) ? 60 : 10}), say: text => said.push(text), start: () => (started++, child),
  });
  const until = async done => {
    for (let i = 0; i < 400 && !done(); i++) await new Promise(r => setTimeout(r, 5));
  };
  await until(() => said.length);
  assert.equal(started, 0);
  gone.add(999);
  await until(() => started);
  assert.equal(started, 1);
  for (let i = 0; i < 400 && !(await listQueue(folder, {isAlive}))[0]?.startedAt; i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual((await listQueue(folder, {isAlive})).map(q => [q.what, Boolean(q.startedAt)]), [['api tests', true]]);
  child.emit('exit', 3, null);
  assert.equal(await run, 3);
  assert.deepEqual(await listQueue(folder, {isAlive}), []);

  writeFileSync(join(folder, 'heavy/1-5.json'), JSON.stringify({pid: 5, kind: 'build', what: 'x', at: Date.now(), startedAt: Date.now()}));
  const waiting = runHeavy({kind: 'build', what: 'mine', command: ['x'], releases: async () => [], folder, env: {}, pid: 4243, owner: 77, isAlive, every: 5, room: async () => ({...ROOM, free: 10}), say: () => {}, start: () => assert.fail('started')});
  await new Promise(r => setTimeout(r, 20));
  gone.add(77);
  await assert.rejects(waiting, /has gone/);
  assert.deepEqual((await listQueue(folder, {isAlive})).map(q => q.pid), [5]);
  await assert.rejects(runHeavy({kind: 'party', what: 'x', command: ['x'], folder}), /"kind" is one of/);
});

test('asking again inside a slot runs at once, settings before a command are taken, and a killed command gives 128 and its signal', async t => {
  const folder = temp(t);
  mkdirSync(join(folder, 'heavy'));
  writeFileSync(join(folder, 'heavy/1-1.json'), JSON.stringify({pid: process.pid, kind: 'suite', what: 'outer', at: Date.now(), startedAt: Date.now()}));
  const calls = [];
  const start = (program, args, options) => {
    const child = new EventEmitter();
    child.kill = () => {};
    calls.push([program, args, options.env]);
    setImmediate(() => child.emit('exit', null, 'SIGKILL'));
    return child;
  };
  const room = async () => ({...ROOM, busy: 18});
  const code = await runHeavy({kind: 'suite', what: 'inner', command: ['FOO=1', 'npm', 'test'], releases: async () => [], folder, env: {HUSKYLINE_HEAVY_SLOT: '1-1'}, room, start});
  assert.equal(code, 137);
  assert.deepEqual([calls[0][0], calls[0][1], calls[0][2].FOO, calls[0][2].HUSKYLINE_HEAVY_SLOT], ['npm', ['test'], '1', '1-1']);
});

test('a command that outlives the one who queued for it keeps its slot', async t => {
  const folder = temp(t);
  mkdirSync(join(folder, 'heavy'));
  writeFileSync(join(folder, 'heavy/1-5.json'), JSON.stringify({pid: 5, child: 6, kind: 'build', what: 'x', at: Date.now(), startedAt: Date.now()}));
  assert.equal((await listQueue(folder, {isAlive: pid => pid === 6})).length, 1);
  assert.equal((await listQueue(folder, {isAlive: () => false})).length, 0);
});

test('a slot held past its limit is reported', async t => {
  const folder = temp(t);
  mkdirSync(join(folder, 'heavy'));
  writeFileSync(join(folder, 'heavy/1-1.json'), JSON.stringify({pid: process.pid, kind: 'suite', what: 'api tests', at: Date.now(), startedAt: Date.now() - SLOT_LIMIT - MINUTE}));
  const machine = createMachine({areas: () => AREAS, probe: async () => ({...sample(0, []), at: Date.now()}), folder, home: HOME});
  await machine.look();
  assert.match((await machine.findings())[0].text, /“api tests” has held a heavy-work slot for 46 min/);
});

test('proven runaway waste wakes the lead at the next look in the quiet hours, once, without telling Kim', async t => {
  let found = [{key: 'machine:big:x:1', text: 'A large server', action: 'a', urgent: false}];
  const sent = [];
  const notified = [];
  let time = new Date(2027, 0, 4, 23, 0).getTime();
  const routines = createRoutines({
    folder: temp(t), now: () => time, checks: {machine: {run: machineCheck(async () => found)}},
    lead: {listening: async () => ({id: 'l'}), openButDeaf: async () => false, open: async () => {}, send: async (c, text) => (sent.push(text), {chat: 'l', file: 'f'}), check: async () => 'taken', busy: async () => false, turn: async () => null},
    notify: async text => void notified.push(text), needs: {add: async () => {}}, releases: async () => [], outcome: async () => ({}), online: async () => true,
  });
  const run = async minutes => {
    for (let i = 0; i < minutes; i += 2) {
      await routines.tick();
      time += 2 * MINUTE;
    }
  };
  await run(40);
  assert.equal(sent.length, 0, 'a large one that is not running away waits for the morning');
  found = [...found, {key: 'machine:runaway:x:2', text: 'A server reached 20 GB', action: 'a', urgent: false, runaway: true}];
  await run(32);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /reached 20 GB/);
  await run(90);
  assert.equal(sent.length, 1, 'once for the episode');
  assert.deepEqual(notified, []);
});

test('a loop of restarts is runaway waste too', () => {
  const chat = [proc(10, 1, 'omp')];
  const found = watch(6, m => sample(m, [...chat, proc(100 + m, 10, 'node next dev', {memory: 9 * GB})], {cwds: {[100 + m]: APP}}));
  const loop = found.find(f => f.key.startsWith('machine:runaway:'));
  assert.match(loop.text, /restarted \d times in 30 min/);
  assert.equal(loop.urgent, false);
});

test('the environment of a process never leaves the function that reads it', async t => {
  const id = '5bda6a31-7873-a59e-01b2-9a0a9a4d296e';
  const text = `  7 node x AWS_SECRET_ACCESS_KEY=SECRETVALUE PI_SESSION_ID=${id} PGPASSWORD=hunter2 PI_SESSION_FILE=/s/w_${id}/Payments.jsonl\n  8 node y TOKEN=SECRETVALUE PI_SESSION_ID=hunter2\n`;
  const said = [];
  for (const name of ['log', 'error', 'warn']) t.mock.method(console, name, (...args) => said.push(args.join(' ')));
  for (const name of ['stdout', 'stderr']) {
    const write = process[name].write.bind(process[name]);
    t.mock.method(process[name], 'write', (chunk, ...rest) => {
      if (/SECRETVALUE|hunter2/.test(String(chunk))) said.push(String(chunk));
      return write(chunk, ...rest);
    });
  }
  const failed = Object.assign(new Error(`Command failed: ${text}`), {stdout: text});
  const throwing = () => {
    throw failed;
  };
  const results = [await sessionsOf([7], printing(text)), await sessionsOf([7], printing(text, failed)), await sessionsOf([7], throwing), await sessionsOf([7], printing(null, failed))];
  assert.deepEqual(results[0], {7: {chat: id, agent: 'Payments'}});
  assert.deepEqual(results[1], results[0], 'a process that went meanwhile does not lose the others');
  assert.deepEqual(results.slice(2), [{}, {}]);
  assert.doesNotMatch(JSON.stringify(results) + said.join(), /SECRETVALUE|hunter2/);
});

test('the recorded samples hold no environment value but the session ones', () => {
  const SESSION = ['PI_SESSION_ID', 'PI_SESSION_FILE', 'CLAUDE_CODE_SESSION_ID'];
  for (const name of ['iostat', 'sysctl', 'ioreg', 'top', 'netstat', 'lsof', 'ps', 'ps-env']) {
    for (const [, variable, value] of recorded(name).matchAll(/(?<![\w"(])([A-Z_][A-Z0-9_]*)=(\S*)/g)) assert.ok(SESSION.includes(variable) || value === 'x', `${name}: ${variable}`);
  }
  // Past the command, every word of an environment is a name with its value replaced, so no value spilled over a space.
  for (const line of recorded('ps-env').trim().split('\n')) {
    const words = line.split(' ');
    const rest = words.slice(words.findIndex(w => /^[A-Z_][A-Z0-9_]*=/.test(w)));
    assert.deepEqual(rest.filter(w => !/^[A-Za-z_]\w*=x$/.test(w) && !SESSION.some(n => w.startsWith(`${n}=`))), []);
  }
});

test('much swap left over while memory is free is not critical', () => {
  const [...found] = watch(6, m => sample(m, [], {system: {swapUsed: 41 * GB, available: 80}}));
  assert.deepEqual(found, []);
  const short = watch(6, m => sample(m, [], {system: {swapUsed: 41 * GB, available: 8}}));
  assert.equal(short[0].urgent, true);
});

test('a small server restarted a few times, or a small helper ending regularly, is not running away', () => {
  const restarted = size => watch(20, m => {
    const round = Math.floor(m / 4);
    return sample(m, [proc(10, 1, 'omp'), proc(500 + round, 10, 'node next dev', {memory: size * GB})], {cwds: {[500 + round]: APP}});
  });
  assert.deepEqual(restarted(1.2).filter(f => f.runaway), []);
  assert.ok(restarted(1.2).some(f => /has restarted \d times/.test(f.text)), 'still said, in its turn');
  const helper = watch(30, m => sample(m, [proc(10, 1, 'omp'), proc(60, 10, 'node next dev'), proc(600 + Math.floor(m / 6), 60, 'node helper', {memory: 1.2 * GB})], {cwds: {60: APP}}));
  assert.deepEqual(helper.filter(f => f.runaway), []);
  assert.ok(restarted(9).some(f => f.runaway));
});

test('an owner that cannot be named is never a reason to shut something down', () => {
  const device = proc(20, 1, `qemu-system-aarch64 -avd mine`, {memory: 5 * GB});
  const gone = {sessions: {20: {chat: 'c'}, 30: {chat: 'c'}}, known: {c: {open: false}}, cwds: {30: APP}};
  const found = watch(12 * 60 + 1, m => sample(m, [device, proc(30, 1, 'node expo start')], gone));
  assert.equal(found.find(f => f.key.startsWith('machine:idle:')).who, 'you');
  assert.doesNotMatch(found.map(f => f.action).join(' '), /kill|Shut it down|to stop it/);
});

test('a mistyped command is answered in words and leaves nothing behind', async t => {
  const folder = temp(t);
  await assert.rejects(runHeavy({kind: 'suite', what: 'typo', command: ['nosuchcommand-zz'], folder, env: {PATH: '/usr/bin'}, releases: async () => [], room: async () => ROOM}),
    /Could not run "nosuchcommand-zz": there is no such program here/);
  assert.deepEqual(readdirSync(join(folder, 'heavy')), []);
});

test('a small Mac that is idle has room for a build', () => {
  const GB = 1024 ** 3;
  const {fits} = roomFor({samples: [{cpuIdle: 90, available: 70, free: 11 * GB, diskFree: 200 * GB, pressure: 1}], groups: [], findings: [], ncpu: 8, memoryTotal: 16 * GB});
  assert.ok(fits.heavy >= 1);
});
