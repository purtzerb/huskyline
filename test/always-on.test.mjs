import './setup.mjs';
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {createServer as createHttpServer} from 'node:http';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {backupDays, damagedIn, makeBackup, restoreBackup, writeWhole} from '../src/backup.mjs';
import {lastInTimeMachine, problemsIn} from '../src/health.mjs';
import {ensure} from '../src/service.mjs';
import {ROOT} from '../src/util.mjs';

const temp = t => {
  const dir = mkdtempSync(join(tmpdir(), 'huskyline-on-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
};
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

test('one file written by several at once is whole, and a write that fails leaves nothing behind', async t => {
  const folder = temp(t);
  const file = join(folder, 'a.json');
  const texts = Array.from({length: 20}, (_, i) => String(i).repeat(50_000));
  await Promise.all(texts.map(text => writeWhole(file, text)));
  assert.ok(texts.includes(readFileSync(file, 'utf8')));
  mkdirSync(join(folder, 'taken', 'inside'), {recursive: true});
  await assert.rejects(writeWhole(join(folder, 'taken'), 'x'));
  assert.deepEqual(readdirSync(folder).sort(), ['a.json', 'taken']);
});

test('a server that keeps crashing is restarted ever more slowly, and at once after it stayed up', async t => {
  const folder = temp(t);
  let starts = 0;
  const look = (now, state = 'down') => ensure({folder, now, state: () => state, start: () => starts++});
  const at = 1_000_000_000;
  assert.equal(await look(at), 'started');
  assert.equal(await look(at + 29 * SECOND), 'waiting');
  assert.equal(await look(at + 30 * SECOND), 'started');
  assert.equal(await look(at + 89 * SECOND), 'waiting');
  assert.equal(await look(at + 90 * SECOND), 'started');
  // A whole day of crashing, looked at every half minute, never starts more often than every 15 minutes.
  starts = 0;
  for (let now = at + 90 * SECOND; now < at + DAY; now += 30 * SECOND) await look(now);
  assert.ok(starts < 110, `${starts} starts`);
  const later = at + 2 * DAY;
  assert.equal(await look(later), 'started');
  assert.equal(await look(later + 11 * MINUTE, 'up'), 'up');
  assert.equal(await look(later + 11 * MINUTE + SECOND), 'started');
});

test('nothing is started while something holds the port, answering or not', async t => {
  const folder = temp(t);
  for (const state of ['up', 'stuck']) assert.equal(await ensure({folder, state: () => state, start: () => assert.fail('started')}), state);
});

const dataIn = folder => {
  mkdirSync(join(folder, 'sync'), {recursive: true});
  writeFileSync(join(folder, 'needs.json'), '{"items":[],"outbox":[],"note":"first"}');
  writeFileSync(join(folder, 'sync/marks.json'), '{}');
  writeFileSync(join(folder, 'removed-copies.jsonl'), '{"a":1}\n{"a":2}\n');
  writeFileSync(join(folder, 'server.log'), 'not data');
};
const NOON = Date.parse('2027-01-01T12:00:00');

test('one private copy a day, fourteen kept, and none thrown away while something is damaged', async t => {
  const folder = temp(t);
  dataIn(folder);
  for (let day = 0; day < 16; day++) await makeBackup(folder, NOON + day * DAY);
  assert.equal(await makeBackup(folder, NOON + 15 * DAY), null);
  const days = await backupDays(folder);
  assert.deepEqual([days.length, days[0], days.at(-1)], [14, '2027-01-03', '2027-01-16']);
  assert.equal(statSync(join(folder, 'backups/2027-01-16/needs.json')).mode & 0o777, 0o600);
  assert.ok(!existsSync(join(folder, 'backups/2027-01-16/server.log')));

  writeFileSync(join(folder, 'needs.json'), '{"items":[');
  await makeBackup(folder, NOON + 16 * DAY);
  assert.ok(!existsSync(join(folder, 'backups/2027-01-17/needs.json')));
  assert.equal((await backupDays(folder))[0], '2027-01-03');
});

test('a restore brings back the copy and keeps what it replaced', async t => {
  const folder = temp(t);
  dataIn(folder);
  await makeBackup(folder, NOON);
  writeFileSync(join(folder, 'needs.json'), 'broken');
  writeFileSync(join(folder, 'needs.json.damaged-1'), 'broken earlier');
  assert.deepEqual(await damagedIn(folder), ['needs.json.damaged-1', 'needs.json']);
  const {before} = await restoreBackup('2027-01-01', folder);
  assert.equal(readFileSync(join(folder, 'needs.json'), 'utf8'), '{"items":[],"outbox":[],"note":"first"}');
  assert.deepEqual(await damagedIn(folder), []);
  assert.equal(readFileSync(join(folder, 'backups', before, 'needs.json'), 'utf8'), 'broken');
  assert.equal(readFileSync(join(folder, 'backups', before, 'needs.json.damaged-1'), 'utf8'), 'broken earlier');
});

test('a copy that is damaged or does not exist changes nothing', async t => {
  const folder = temp(t);
  dataIn(folder);
  await makeBackup(folder, NOON);
  writeFileSync(join(folder, 'backups/2027-01-01/sync/marks.json'), '{');
  writeFileSync(join(folder, 'needs.json'), '{"items":["now"]}');
  for (const name of ['2027-01-01', '2026-01-01', '../..']) await assert.rejects(restoreBackup(name, folder));
  assert.equal(readFileSync(join(folder, 'needs.json'), 'utf8'), '{"items":["now"]}');
  assert.deepEqual(readdirSync(join(folder, 'backups')), ['2027-01-01']);
});

test('undoing a restore skips and names the file that was damaged, and brings back the rest', async t => {
  const folder = temp(t);
  dataIn(folder);
  await makeBackup(folder, NOON);
  writeFileSync(join(folder, 'needs.json'), 'broken');
  writeFileSync(join(folder, 'removed-copies.jsonl'), '{"a":3}\n');
  const {before} = await restoreBackup('2027-01-01', folder);
  const undone = await restoreBackup(before, folder, {now: Date.now() + 1000});
  assert.deepEqual(undone.skippedAsDamaged, ['needs.json']);
  assert.equal(readFileSync(join(folder, 'removed-copies.jsonl'), 'utf8'), '{"a":3}\n');
  assert.equal(JSON.parse(readFileSync(join(folder, 'needs.json'), 'utf8')).note, 'first');
});

test('one file can be brought back alone, and newer healthy ones stay', async t => {
  const folder = temp(t);
  dataIn(folder);
  await makeBackup(folder, NOON);
  writeFileSync(join(folder, 'backups/2027-01-01/sync/marks.json'), '{');
  writeFileSync(join(folder, 'needs.json'), 'broken');
  writeFileSync(join(folder, 'removed-copies.jsonl'), '{"a":3}\n');
  await assert.rejects(restoreBackup('2027-01-01', folder, {file: '../needs.json'}), /has no/);
  assert.deepEqual((await restoreBackup('2027-01-01', folder, {file: 'needs.json'})).files, ['needs.json']);
  assert.equal(JSON.parse(readFileSync(join(folder, 'needs.json'), 'utf8')).note, 'first');
  assert.equal(readFileSync(join(folder, 'removed-copies.jsonl'), 'utf8'), '{"a":3}\n');
});

test('another program on the port is told apart from a server of ours', async t => {
  const other = createHttpServer((req, res) => res.writeHead(404).end());
  await new Promise(done => other.listen(0, '127.0.0.1', done));
  t.after(() => other.close());
  const script = `import(${JSON.stringify(join(ROOT, 'src/health.mjs'))}).then(m => m.askServer()).then(s => console.log(JSON.stringify(s)))`;
  const env = {...process.env, HUSKYLINE_PORT: String(other.address().port)};
  const out = await new Promise((done, fail) => execFile(process.execPath, ['-e', script], {env}, (error, stdout) => (error ? fail(error) : done(stdout))));
  assert.deepEqual(JSON.parse(out), {state: 'taken', pid: process.pid});
  const [{text: problem}] = problemsIn({...WELL, server: JSON.parse(out)}, NOON);
  assert.match(problem, /Another program/);
});

test('the listener lasts exactly as long as whoever started it holds it open', {timeout: 20_000}, async t => {
  const folder = temp(t);
  const fake = join(folder, 'tern');
  writeFileSync(fake, `#!/bin/sh\necho $$ > '${folder}/pid'\necho "$@"\nexec sleep 60\n`, {mode: 0o700});
  const alive = pid => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const listener = async () => {
    const wrapper = spawn('/bin/sh', [join(ROOT, 'tern-server/hold.sh'), fake], {stdio: ['pipe', 'pipe', 'ignore']});
    wrapper.stdout.once('data', line => assert.equal(String(line), 'events --filter client_connected\n', 'what it says is passed on'));
    const ended = new Promise(done => wrapper.on('exit', done));
    while (!existsSync(join(folder, 'pid')) || !readFileSync(join(folder, 'pid'), 'utf8').endsWith('\n')) await new Promise(r => setTimeout(r, 20));
    const pid = Number(readFileSync(join(folder, 'pid'), 'utf8'));
    rmSync(join(folder, 'pid'));
    return {wrapper, ended, pid};
  };
  const dropped = await listener();
  dropped.wrapper.stdin.end();
  await dropped.ended;
  assert.ok(!alive(dropped.pid));
  // And when the listener stops by itself the wrapper ends too, so a new one gets started.
  const stopped = await listener();
  process.kill(stopped.pid);
  await stopped.ended;
});

const freePort = () => new Promise(done => {
  const server = createServer();
  server.listen(0, '127.0.0.1', () => {
    const {port} = server.address();
    server.close(() => done(port));
  });
});

test('the restore command stops the server, restores, and starts it again', async t => {
  const home = temp(t);
  const data = join(home, 'data');
  dataIn(data);
  await makeBackup(data, NOON);
  writeFileSync(join(data, 'needs.json'), '{"items":[],"outbox":[]}');
  writeFileSync(join(home, 'config.json'), '{"areas":[]}');
  const env = {...process.env, HOME: home, HUSKYLINE_DATA: data, HUSKYLINE_PORT: String(await freePort()), HUSKYLINE_CONFIG: join(home, 'config.json'), TERN_CONFIG_DIR: home};
  const cli = (...args) => new Promise((done, fail) => execFile(process.execPath, [join(ROOT, 'src/cli.mjs'), ...args], {env}, (error, out, err) => (error ? fail(new Error(err)) : done(out))));
  const pid = async () => JSON.parse(await cli('version')).pid;
  let running;
  t.after(() => running && process.kill(running));
  running = await pid();
  await cli('restore', '{"name":"2027-01-01"}');
  const after = await pid();
  assert.notEqual(after, running);
  running = after;
  assert.equal(JSON.parse(readFileSync(join(data, 'needs.json'), 'utf8')).note, 'first');
  await assert.rejects(cli('restore', '{"name":"2020-01-01"}'), /no copy/);
  // Looked at without a `huskyline` command, which would start the server itself.
  assert.equal((await fetch(`http://127.0.0.1:${env.HUSKYLINE_PORT}/`)).status, 200);
  running = await pid();
});

const WELL = {
  server: {state: 'up', version: 'a', onDisk: 'a'}, service: {on: true, atLogin: true, starts: 0}, cleanup: NOON, sync: null,
  damaged: [], leadOpen: true, freeBytes: 100e9, timeMachine: NOON, copy: {has: true, last: '2027-01-01'},
};

test('a healthy Huskyline has no problems, and each thing that is wrong is one', () => {
  assert.deepEqual(problemsIn(WELL, NOON), []);
  const wrong = [
    {server: {state: 'down'}}, {server: {state: 'up', version: 'a', onDisk: 'b'}}, {service: {on: false, atLogin: true, starts: 0}},
    {service: {on: true, atLogin: true, starts: 4}}, {cleanup: NOON - 3 * DAY}, {damaged: ['needs.json']}, {leadOpen: false}, {freeBytes: 5e9},
    {timeMachine: null}, {timeMachine: NOON - 30 * DAY}, {copy: {has: true, last: '2026-12-01'}},
    {sync: {lastRun: NOON, sources: [{key: 'mail', okAt: NOON - 2 * DAY, problem: 'signed out'}]}},
  ];
  for (const change of wrong) {
    const found = problemsIn({...WELL, ...change}, NOON);
    assert.equal(found.length, 1, JSON.stringify(change));
    assert.ok(['lead', 'self', 'you'].includes(found[0].who) && found[0].does, `somebody acts on ${found[0].text}`);
  }
  const sources = ['mail:a@x.com', 'calendar:a@x.com', 'mail:b@x.com'].map(key => ({key, okAt: null, problem: 'signed out', steps: ['Sign in']}));
  assert.deepEqual(problemsIn({...WELL, sync: {lastRun: NOON, sources}}, NOON).map(p => [p.who, p.fix.what]), [['you', 'google:a@x.com'], ['you', 'google:b@x.com']], 'one for each sign-in');
});

test('Time Machine is judged by the last backup that finished, not the last one tried', () => {
  const xml = `<key>AttemptDates</key><array><date>2026-10-02T18:46:39Z</date></array>
    <key>SnapshotDates</key>\n<array>\n<date>2026-03-21T17:31:01Z</date>\n<date>2026-03-21T15:43:09Z</date>\n</array>`;
  assert.equal(lastInTimeMachine(xml), Date.parse('2026-03-21T17:31:01Z'));
  assert.equal(lastInTimeMachine('<dict/>'), null);
});
