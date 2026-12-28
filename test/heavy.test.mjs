import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createDateNight} from '../src/date-night.mjs';
import {parseDisks, restartDue, restartFsevents} from '../src/fsevents.mjs';
import {heavyRefusal} from '../src/heavy-guard.mjs';
import {followJob, keepRun, needOf, parseFree, USUAL} from '../src/heavy-needs.mjs';
import {heavyIn, onlySomeTests} from '../src/heavy-words.mjs';
import {listQueue, runHeavy} from '../src/heavy.mjs';
import {endLeftovers, leadsOut, slotsOf} from '../src/leftovers.mjs';

const GB = 1024 ** 3;
const MINUTE = 60_000;
const temp = t => {
  const dir = mkdtempSync(join(tmpdir(), 'huskyline-heavy-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
};
const isUp = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('free memory is what nobody would have to give up for it', () => {
  const text = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                 1000000.\nPages active:   5000000.\nFile-backed pages:  500000.\nPages occupied by compressor:  9.\n';
  assert.equal(parseFree(text), 1_500_000 * 16384);
  assert.ok(Number.isNaN(parseFree('')));
});

test('a job never seen is taken like most of its sort on this Mac, never above the start value', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-needs-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  for (const [i, memory] of [1, 2, 3, 4, 90].entries()) {
    assert.deepEqual(await needOf(folder, 'suite-new', 'suite'), {...USUAL.suite, measured: false});
    await keepRun(folder, `suite-${i}`, {kind: 'suite', what: `s${i}`}, {memory, cores: 1, seconds: 60});
  }
  assert.deepEqual(await needOf(folder, 'suite-new', 'suite'), {memory: 5, cores: 4, disk: USUAL.suite.disk, measured: false});
});

test('a script that starts several chats at once goes through the queue; one chat, or a script that starts none, does not', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'huskyline-chats-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  writeFileSync(join(cwd, 'bench'), '#!/usr/bin/env python3\nwith cf.ThreadPoolExecutor(4) as ex:\n  subprocess.run(["omp", "-p", "--no-session", text])\n');
  writeFileSync(join(cwd, 'one.py'), 'subprocess.run(["omp", "-p", text])\n');
  writeFileSync(join(cwd, 'usage.py'), 'with cf.ThreadPoolExecutor(4) as ex: subprocess.run(["omp", "usage", "-p", name])\n');
  const refuse = (command, more = {}) => heavyRefusal(command, {tickets: async () => [], releases: async () => [], env: {}, cwd, ...more});
  for (const command of ['python3 bench run x', './bench run x', `cd ${cwd} && python3 bench run x`, "bash -c 'python3 bench run'", 'for i in 1 2 3; do claude -p "$i" & done; wait', 'omp -p a & omp --print b & wait', 'seq 9 | xargs -P 3 -I{} omp -p {}']) {
    assert.match(await refuse(command) ?? '', /several chats at once.*"kind":"chats","chats":3/, command);
  }
  for (const command of ['python3 one.py', 'python3 usage.py', 'omp -p hello', 'omp -p hello > out 2>&1 &', 'HUSKYLINE_CHATS=0 python3 bench board', `node cli.mjs heavy '{"kind":"chats","chats":3,"what":"x"}' -- python3 bench run`, 'python3 missing.py', 'rg "omp -p" src | head', "cat > notes.md <<'E'\nomp -p a & omp -p b &\nE"]) {
    assert.equal(await refuse(command), null, command);
  }
  assert.equal(await refuse('python3 bench run', {tickets: async () => [{name: '1-1.json', startedAt: 1}], env: {HUSKYLINE_HEAVY_SLOT: '1-1'}}), null, 'its slot has the room already');
});

test('a job is followed with all it starts, also what goes on without its parent, and a number used again is not it', async () => {
  let at = 0;
  let rows = [{pid: 1, ppid: 0, used: 0, resident: 1}, {pid: 2, ppid: 1, used: 10, resident: 1}, {pid: 9, ppid: 0, used: 900, resident: 50}];
  const held = new Map([[1, 1], [2, 12]]);
  let disk = 100;
  const job = followJob(1, {rows: async () => rows, footprints: async () => held, disk: async () => disk, now: () => at});
  at = 10_000;
  disk = 93;
  assert.deepEqual(await job.look(), {at, grew: 0, memory: 13, cores: 1, disk: 7});
  // 2 lost its parent and worked on; 3 is not seen by `top`, so its resident size counts.
  rows = [{pid: 1, ppid: 0, used: 0, resident: 1}, {pid: 2, ppid: 77, used: 40, resident: 1}, {pid: 3, ppid: 2, used: 0, resident: 4}];
  at = 20_000;
  disk = 98;
  assert.deepEqual(await job.look(), {at, grew: 4, memory: 17, cores: 3, disk: 2});
  rows = [{pid: 1, ppid: 0, used: 0, resident: 1}, {pid: 2, ppid: 88, used: 1, resident: 30}];
  at = 40_000;
  assert.equal((await job.look()).memory, 1);
  assert.deepEqual(job.taken(), {memory: 17, cores: 1, disk: 7, seconds: 40});
});

test('the next job like it is let in by the most it took, one never seen by what is usual', async t => {
  const folder = temp(t);
  assert.deepEqual(await needOf(folder, 'suite-x', 'suite'), {...USUAL.suite, measured: false});
  await keepRun(folder, 'suite-x', {kind: 'suite', what: 'x'}, {memory: 20, cores: 7.2, seconds: 60});
  await keepRun(folder, 'suite-x', {kind: 'suite', what: 'x'}, {memory: 10, cores: 3, disk: 10, seconds: 600});
  assert.deepEqual(await needOf(folder, 'suite-x', 'suite'), {memory: 22, cores: 8, disk: 11, seconds: 600, measured: true});
  for (let i = 0; i < 5; i++) await keepRun(folder, 'suite-x', {kind: 'suite', what: 'x'}, {memory: 5, cores: 1, seconds: 60});
  assert.equal((await needOf(folder, 'suite-x', 'suite')).memory, 5.5, 'old runs are forgotten');
  await keepRun(folder, 'suite-x', {kind: 'suite', what: 'x'}, {memory: 5, cores: 1, disk: 220, seconds: 60});
  assert.ok((await needOf(folder, 'suite-x', 'suite')).disk < 15, 'somebody else wrote that');
});

test('a real job is measured, and what it leaves running ends with it while other programs stay', {timeout: 60_000}, async t => {
  const folder = temp(t);
  // A program named like a test database, started in the background by a job that then ends. Not a shell script: macOS
  // does not show the environment of its own programs.
  const database = join(folder, 'mongod');
  writeFileSync(database, `#!${process.execPath}\nsetTimeout(() => {}, 50_000);\n`, {mode: 0o700});
  const other = spawn(database, ['--dbpath', 'x'], {env: {...process.env, HUSKYLINE_HEAVY_SLOT: '1-1'}, stdio: 'ignore'});
  t.after(() => other.kill('SIGKILL'));
  const said = [];
  const started = join(folder, 'pid');
  const code = await runHeavy({
    kind: 'suite', what: 'leaves a database', command: ['/bin/sh', '-c', `${database} --dbpath y >/dev/null 2>&1 & echo $! > ${started}; sleep 2`],
    folder, cwd: folder, env: {PATH: '/usr/bin:/bin'}, releases: async () => [], say: text => said.push(text), every: 5, measureEvery: 300,
    room: async () => ({free: 60, ncpu: 18, busy: 0, critical: false, outside: [], biggest: ''}),
    leftovers: slot => endLeftovers(slot, {wait: 300}),
  });
  assert.equal(code, 0);
  assert.match(said.join('\n'), /Ended what this left running: a test database/);
  assert.equal(isUp(Number(readFileSync(started, 'utf8'))), false);
  assert.equal(isUp(other.pid), true);
  assert.deepEqual(await listQueue(folder), []);
});

test('a release leaves what it was and on which commit, the same for another message or commit, another for another place', async t => {
  const folder = temp(t);
  const git = (...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {encoding: 'utf8'}).trim();
  git('init', '-qb', 'main');
  git('commit', '-qm', 'one', '--allow-empty');
  mkdirSync(join(folder, 'scripts/release'), {recursive: true});
  writeFileSync(join(folder, 'scripts/release/deploy.sh'), 'exit 0\n');
  const runOf = async (...args) => {
    await runHeavy({
      kind: 'release', what: 'ship', command: ['/bin/sh', 'scripts/release/deploy.sh', ...args], folder: join(folder, 'data'), cwd: folder, env: {PATH: '/usr/bin:/bin'},
      releases: async () => [], say: () => {}, every: 5, room: async () => ({free: 60, ncpu: 18, busy: 0, critical: false, outside: [], biggest: ''}), leftovers: async () => ({ended: [], kept: []}),
    });
    const ends = join(folder, 'data/heavy-ended');
    const [last] = readdirSync(ends).sort().reverse();
    return JSON.parse(readFileSync(join(ends, last), 'utf8')).run;
  };
  const first = await runOf('staging', '--message', 'one thing');
  assert.equal(first.commit, git('rev-parse', 'HEAD'));
  git('commit', '-qm', 'two', '--allow-empty');
  const second = await runOf('staging', '--message', 'another thing');
  assert.deepEqual([second.same, second.commit], [first.same, git('rev-parse', 'HEAD')]);
  assert.notEqual((await runOf('prod')).same, first.same);
});

test('tests and builds put their temporary files on the volume for work, a release does not, and a setting of their own wins', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'heavy-temp-'));
  const tempOf = async (kind, ...own) => {
    const out = join(folder, 'out');
    await runHeavy({
      kind, what: 'where', command: [...own, '/bin/sh', '-c', `printf %s "$TMPDIR" > ${out}`], folder, cwd: folder, env: {PATH: '/usr/bin:/bin', TMPDIR: '/usual'},
      releases: async () => [], say: () => {}, every: 5, temp: async () => '/volume/tmp', room: async () => ({free: 60, ncpu: 18, busy: 0, critical: false, outside: [], biggest: ''}),
    });
    return readFileSync(out, 'utf8');
  };
  assert.deepEqual([await tempOf('suite'), await tempOf('build'), await tempOf('release'), await tempOf('suite', 'TMPDIR=/mine')], ['/volume/tmp', '/volume/tmp', '/usual', '/mine']);

  // A build that a release starts belongs to the release.
  mkdirSync(join(folder, 'heavy'), {recursive: true});
  writeFileSync(join(folder, 'heavy/5-5.json'), JSON.stringify({name: '5-5.json', pid: process.pid, kind: 'release', what: 'release', at: Date.now(), startedAt: Date.now()}));
  const out = join(folder, 'nested');
  await runHeavy({kind: 'build', what: 'part', command: ['/bin/sh', '-c', `printf %s "$TMPDIR" > ${out}`], folder, cwd: folder, env: {PATH: '/usr/bin:/bin', TMPDIR: '/usual', HUSKYLINE_HEAVY_SLOT: '5-5'}, temp: async () => '/volume/tmp'});
  assert.equal(readFileSync(out, 'utf8'), '/usual');
});

test('a daemon another build may use, and a server an app is connected to, are left', async () => {
  const killed = [];
  const processes = [
    {pid: 1, ppid: 1, command: 'java org.gradle.launcher.daemon.bootstrap.GradleDaemon 9'}, {pid: 2, ppid: 1, command: 'node /x/.bin/expo start'},
    {pid: 3, ppid: 1, command: 'node /x/.bin/next dev'}, {pid: 4, ppid: 1, command: 'java org.gradle.wrapper.GradleWrapperMain assemble'}, {pid: 5, ppid: 1, command: 'qemu-system-aarch64 -avd x'},
  ];
  const result = await endLeftovers('7-7', {list: async () => processes, slots: async pids => Object.fromEntries(pids.map(p => [p, '7-7'])), connected: async pid => pid === 2, used: async () => false, kill: (pid, signal) => killed.push([pid, signal]), wait: 1});
  assert.deepEqual(killed, [[3, 'SIGTERM'], [3, 'SIGKILL']]);
  assert.deepEqual(result, {ended: ['next dev'], kept: ['Gradle', 'Metro']});
});

test('Gradle goes with its job, unless something other than its own Kotlin is connected to it', async () => {
  const processes = [{pid: 1, ppid: 1, command: 'java org.gradle.launcher.daemon.bootstrap.GradleDaemon 9'}, {pid: 2, ppid: 1, command: 'java org.jetbrains.kotlin.daemon.KotlinCompileDaemon x'}];
  const end = async used => {
    const killed = [];
    const {kept} = await endLeftovers('7-7', {list: async () => processes, slots: async () => ({1: '7-7', 2: '7-7'}), used: async () => used, kill: (pid, signal) => killed.push([pid, signal]), wait: 1});
    return [killed, kept];
  };
  assert.deepEqual(await end(false), [[[1, 'SIGTERM'], [2, 'SIGTERM']], []], 'asked to end, never forced');
  assert.deepEqual(await end(true), [[], ['Gradle', 'Kotlin']]);
  const each = 'p1\nn127.0.0.1:50->127.0.0.1:60\np2\nn127.0.0.1:60->127.0.0.1:50\n';
  assert.equal(leadsOut(each), false);
  assert.equal(leadsOut(`${each}n192.0.2.2:70->198.51.100.7:443\n`), false, 'a download is not somebody using it');
  assert.equal(leadsOut(`${each}n[::1]:50->[::1]:99\n`), true);
});

test('only the slot is read from an environment', async () => {
  const text = '  7 node x TOKEN=SECRET HUSKYLINE_HEAVY_SLOT=12-34 PGPASSWORD=hunter2\n  8 node HUSKYLINE_HEAVY_SLOT=hunter2\n';
  assert.deepEqual(await slotsOf([7, 8], (file, args, options, done) => done(new Error(text), text)), {7: '12-34'});
});

test('whole suites, gates and builds are told from a few tests and from words about them', () => {
  const size = command => heavyIn(command).map(f => f.size).join();
  for (const command of ['npm run gate > /tmp/x 2>&1; echo $?', 'cd a && npx jest', 'npx jest src --ci', 'npm test', 'node --test "test/*.test.mjs"', './gradlew assembleRelease', 'bash -c "npm run build"', '(timeout 60 npx next build | tail)', 'bash scripts/e2e.sh ios', 'cargo test', 'swift test', 'maestro test .maestro']) assert.equal(size(command), 'whole', command);
  for (const command of ['npx jest tests/unit/a.test.ts', 'npx jest -w 1 -t "one"', 'npm test -- a.test.js', 'node --test test/a.test.mjs', 'npx tsc --noEmit', 'npx jest --testPathPattern=a', 'npx jest --testPathPatterns a', 'swift test --filter Foo', 'cargo test one_name', 'maestro test flow.yaml']) assert.equal(size(command), 'some', command);
  for (const command of ['rg jest src', 'git commit -m "npm test"', 'cat <<E > x\nnpm test\nE', 'npx jest --listTests', 'xcodebuild -list', 'node ~/w/src/cli.mjs heavy \'{"kind":"suite","what":"x"}\' -- npm run gate', 'scripts/e2e.sh ios --stop', 'hl heavy \'{"kind":"suite","what":"x"}\' -- npm test', 'npm run release:prod', 'ls', 'bash -n scripts/gate.sh', 'command -v jest', './gradlew -v', './gradlew help', './gradlew :app:tasks']) assert.equal(size(command), '', command);
  assert.equal(onlySomeTests('npx jest a.test.ts'), true);
  assert.equal(onlySomeTests('npx jest a.test.ts && npm run gate'), false);
});

test('the guard sends whole suites to the queue, and small checks only while a release has the Mac', async () => {
  const ask = (command, {tickets = [], releases = [], env = {}} = {}) => heavyRefusal(command, {tickets: async () => tickets, releases: async () => releases, env});
  assert.equal(await ask('npx jest a.test.ts'), null);
  assert.match(await ask('npm run gate'), /whole suite or a build.*heavy '\{"kind":"suite"/);
  assert.match(await ask('./gradlew assembleRelease'), /"kind":"build"/);
  const release = {kind: 'release', what: 'Walnut server', startedAt: Date.now()};
  assert.equal(await ask('npx jest a.test.ts', {tickets: [{...release, startedAt: Date.now() - 200 * MINUTE}]}), null, 'one that is long dead');
  assert.match(await ask('npx jest a.test.ts', {tickets: [release]}), /“Walnut server” runs alone.*starts by itself once that is over/);
  assert.match(await ask('npx jest a.test.ts', {releases: [{kind: 'ota', minutes: 1}]}), /app update/);
  assert.equal(await ask('git status', {tickets: [release]}), null);
  assert.equal(await ask('npm run release:prod', {tickets: [release]}), null, 'the release guard answers for those');
  assert.equal(await ask('npm test', {tickets: [release], env: {HUSKYLINE_HEAVY_SLOT: '1-1'}}).then(Boolean), true, 'that slot is over');
  assert.equal(await ask('npm test', {tickets: [{...release, name: '1-1.json'}], env: {HUSKYLINE_HEAVY_SLOT: '1-1'}}), null);
});

test('fseventsd is restarted only when nothing heavy runs, never beside a release, and not again and again', () => {
  const due = more => Boolean(restartDue({memory: 10 * GB, tickets: [], releases: [], groups: [], last: null, now: 10 ** 12, ...more}));
  assert.equal(due(), true);
  assert.equal(due({memory: 7 * GB}), false);
  assert.equal(due({memory: undefined}), false);
  for (const memory of [10 * GB, 60 * GB]) {
    assert.equal(due({memory, releases: [{kind: 'promote'}]}), false);
    assert.equal(due({memory, tickets: [{kind: 'release'}]}), false);
    assert.equal(due({memory, groups: [{kind: 'emulator', inUse: true}]}), false);
    assert.equal(due({memory, last: {at: 10 ** 12 - 60 * MINUTE}}), false);
  }
  assert.equal(due({tickets: [{kind: 'suite'}]}), false);
  assert.equal(due({groups: [{kind: 'test', cpu: 90}]}), false);
  assert.equal(due({memory: 60 * GB, tickets: [{kind: 'suite', startedAt: 1}]}), true, 'then it takes its turn in the queue');
  assert.equal(due({tickets: [{kind: 'server'}], groups: [{kind: 'emulator', cpu: 5}]}), true);
});

/** A Mac whose RAM disks go away with the restart, and whose file events come back after a while. */
const mac = ({answersAfter = 0, mounts = true, disks = ['disk7s1', 'disk13s1'], releases = []} = {}) => {
  let time = 0;
  const did = [];
  let there = new Set(disks);
  return {did, options: {
    releases: async () => releases, now: () => time, say: () => {},
    sleep: async ms => void (time += ms),
    kill: async () => {
      did.push('kill');
      there = new Set();
    },
    arrive: async () => time >= answersAfter,
    disks: async () => [...there].map(device => ({device, path: `/Volumes/${device}`})),
    mount: async name => {
      did.push(`mount ${name} at ${time / 1000}`);
      if (mounts) there.add(name);
    },
  }};
};

test('after a restart of fseventsd the RAM disks are mounted again before anything goes on', async () => {
  const quick = mac();
  await restartFsevents(quick.options);
  assert.deepEqual(quick.did, ['kill', 'mount disk7s1 at 120', 'mount disk13s1 at 120'], 'not before the two minutes are over');
  const slow = mac({answersAfter: 200_000, disks: ['disk7s1']});
  await restartFsevents(slow.options);
  assert.deepEqual(slow.did, ['kill', 'mount disk7s1 at 210'], 'it waits for file events, and makes no disk that was not there');
});

test('a restart of fseventsd that goes wrong says so, and beside a release it does nothing', async () => {
  await assert.rejects(restartFsevents(mac({mounts: false}).options), /Volumes\/disk7s1 and \/Volumes\/disk13s1 could not be mounted again/);
  assert.deepEqual(parseDisks('/dev/disk3s5 on /System/Volumes/Data (apfs, local)\n/dev/disk7s1 on /Volumes/walnut-test-ram (apfs, local)\n/dev/disk9 on /Volumes/My App 2 (hfs)\n/dev/disk5s1 on /Library/Developer/CoreSimulator/Volumes/iOS_1 (apfs)\n'),
    [{device: 'disk7s1', path: '/Volumes/walnut-test-ram'}, {device: 'disk9', path: '/Volumes/My App 2'}]);
  await assert.rejects(restartFsevents(mac({answersAfter: 10 ** 9}).options), /no file events/);
  const busy = mac({releases: [{kind: 'promote'}]});
  await assert.rejects(restartFsevents(busy.options), /a release is running/);
  assert.deepEqual(busy.did, []);
});

test('the nightly tests run once a night, and the lead hears of a red one until it has been told', async t => {
  const folder = temp(t);
  const told = [];
  let hour = 0;
  let runs = 0;
  let reachable = false;
  const night = createDateNight({
    repo: folder, tests: {branch: 'staging', what: 'the server tests, 30 days from now'}, folder, now: () => new Date(2027, 0, 4, hour), work: async () => (runs++, {code: 1, text: 'PASS a\nFAIL tests/b.test.ts (3 s)\nFAIL tests/b.test.ts\n'}),
    tell: async text => {
      if (!reachable) throw new Error('no lead');
      told.push(text);
    },
  });
  await night.tick();
  assert.equal(runs, 0, 'not in the evening');
  hour = 2;
  await assert.rejects(night.tick(), /no lead/);
  reachable = true;
  await night.tick();
  await night.tick();
  assert.equal(runs, 1);
  assert.equal(told.length, 1);
  assert.match(told[0], /red: the server tests, 30 days from now: tests\/b\.test\.ts\. /);
});

test('a smaller Mac keeps less free and expects less of a job', () => {
  const read = mac => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `const {USUAL} = await import('${new URL('../src/heavy-needs.mjs', import.meta.url)}'); const {RULES} = await import('${new URL('../src/heavy.mjs', import.meta.url)}'); console.log(JSON.stringify([USUAL.suite, RULES.keepMemory, USUAL.server.memory]))`], {env: {...process.env, HUSKYLINE_MAC: mac}, encoding: 'utf8'}));
  assert.deepEqual(read('128x18'), [{memory: 14, cores: 8, disk: 3}, 10, 4]);
  assert.deepEqual(read('32x10'), [{memory: 4, cores: 4, disk: 3}, 3, 1]);
});
