import './setup.mjs';
import assert from 'node:assert/strict';
import {appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {damagedIn, makeBackup} from '../src/backup.mjs';
import {createJobWatch, failingJobsIn} from '../src/job-watch.mjs';
import {createMachine} from '../src/machine-probe.mjs';
import {backupThen, createThen, plainLine, restoreThen} from '../src/then.mjs';
import {thenParts} from '../src/then-parts.mjs';
import {momentOf} from '../src/when.mjs';

const HOUR = 3_600_000;
const START = new Date(2027, 0, 4, 9, 10).getTime();
const world = (t, parts = {}) => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-then-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const w = {folder, time: START, n: 0, files: () => readdirSync(join(folder, 'then')).sort()};
  w.make = () => createThen({folder, now: () => w.time, patience: 50, parts: {work: async () => [{n: ++w.n}], ...parts}});
  return w;
};

test('one picture an hour, also over a restart, and each day packed once it is over', async t => {
  const w = world(t);
  assert.ok(await w.make().look());
  w.time += 20 * 60_000;
  assert.equal(await w.make().look(), null, 'a restart within the hour takes no second one');
  for (let i = 0; i < 20; i++) {
    w.time += HOUR;
    await w.make().look();
  }
  assert.deepEqual(w.files(), ['2027-01-04.jsonl.br', '2027-01-05.jsonl']);
  for (const file of w.files()) assert.equal(statSync(join(w.folder, 'then', file)).mode & 0o777, 0o600);
  const then = w.make();
  const show = async at => (await then.show({at}));
  assert.equal((await show('2027-01-04T11:45')).work[0].n, 3);
  assert.equal((await show('2027-01-04')).work[0].n, 15, 'a day means its end');
  assert.equal((await show('yesterday')).work[0].n, 15);
  assert.equal((await show('2030-01-01')).work[0].n, 21, 'nobody knows more than the last one');
  await assert.rejects(show('2027-01-03'), /begins 2027-01-04/);
  await assert.rejects(show('when it rained'), /Say when/);
});

test('a source that fails or hangs costs only itself, and a time without pictures is told as a gap', async t => {
  const w = world(t, {limits: async () => { throw new Error('no answer'); }, errors: () => new Promise(() => {})});
  await w.make().look();
  w.time += 9 * HOUR;
  const seen = await w.make().show({at: '2027-01-04T17:30'});
  assert.deepEqual([seen.missing, seen.work, 'limits' in seen], [['errors', 'limits'], [{n: 1}], false]);
  assert.match(seen.gap, /8 hours before/);
});

test('a line cut off by a crash loses only itself, and a crash while packing loses nothing', async t => {
  const w = world(t);
  await w.make().look();
  const file = join(w.folder, 'then/2027-01-04.jsonl');
  appendFileSync(file, '{"at":17990');
  w.time += HOUR;
  await w.make().look();
  const open = readFileSync(file);
  w.time += 24 * HOUR;
  await w.make().look();
  // Packed, but the open file is still there, with one more line than was packed.
  writeFileSync(file, `${open}${JSON.stringify({at: START + 2 * HOUR, work: [{n: 99}]})}\n`);
  w.time += HOUR;
  await w.make().look();
  assert.deepEqual(w.files(), ['2027-01-04.jsonl.br', '2027-01-05.jsonl']);
  const then = w.make();
  assert.deepEqual([(await then.show({at: '2027-01-04T09:30'})).work[0].n, (await then.show({at: '2027-01-04T10:30'})).work[0].n, (await then.show({at: '2027-01-04T12:00'})).work[0].n], [1, 2, 99]);
});

test('it is in the daily backup, and coming back adds what is missing or damaged without losing what came later', async t => {
  const w = world(t);
  for (let i = 0; i < 30; i++, w.time += HOUR) await w.make().look();
  const copy = join(w.folder, 'backups/2027-01-05');
  assert.equal(await backupThen(w.folder, '2027-01-05'), false, 'only beside the rest of that day');
  mkdirSync(copy, {recursive: true});
  writeFileSync(join(copy, 'needs.json'), '{}');
  assert.equal(await backupThen(w.folder, '2027-01-05'), true);
  assert.deepEqual(readdirSync(join(copy, 'then')).sort(), w.files());
  const before = await w.make().show({at: '2027-01-04T20:00'});
  await w.make().look();
  const day = join(w.folder, 'then/2027-01-04.jsonl.br');
  // One wrong byte, which Brotli itself may not notice.
  const wrong = readFileSync(day);
  wrong[wrong.length >> 1] ^= 1;
  writeFileSync(day, wrong);
  await assert.rejects(w.make().show({at: '2027-01-04T20:00'}), /2027-01-04 is damaged/);
  assert.equal((await restoreThen('2027-01-05', w.folder, w.time)).pictures, 15);
  assert.deepEqual(await w.make().show({at: '2027-01-04T20:00'}), before);
  assert.equal((await w.make().show({at: '2027-01-06'})).work[0].n, 31, 'what came after the copy is still there');
});

test('a damaged day is seen, keeps the old copies, and never stands in for a good one', async t => {
  const w = world(t);
  for (let i = 0; i < 24; i++, w.time += HOUR) await w.make().look();
  writeFileSync(join(w.folder, 'needs.json'), '{}');
  const backUp = async () => {
    const day = await makeBackup(w.folder, w.time);
    await backupThen(w.folder, day);
  };
  await backUp();
  const [good] = readdirSync(join(w.folder, 'backups'));
  assert.deepEqual(await damagedIn(w.folder), []);
  const file = join(w.folder, 'then/2027-01-04.jsonl.br');
  const wrong = readFileSync(file);
  wrong[wrong.length >> 1] ^= 1;
  writeFileSync(file, wrong);
  assert.deepEqual(await damagedIn(w.folder), ['then/2027-01-04.jsonl.br']);
  for (let i = 0; i < 20; i++) {
    w.time += 24 * HOUR;
    await w.make().look();
    await backUp();
  }
  const copies = readdirSync(join(w.folder, 'backups'));
  assert.equal(copies.length, 21, 'none is thrown away');
  assert.ok(!readdirSync(join(w.folder, 'backups', copies.at(-1), 'then')).includes('2027-01-04.jsonl.br'));
  assert.equal((await restoreThen(good, w.folder, w.time)).pictures, 15);
  assert.deepEqual(await damagedIn(w.folder), []);
});

test('the picture of the Mac is taken from what the Mac is really measured with', async t => {
  const now = Date.now();
  const machine = createMachine({areas: () => [], folder: world(t).folder, probe: async () => ({at: now, processes: [], cwds: {}, chats: [], simulators: {}, ports: {}, simdeck: null, system: {cpuIdle: 70, pressure: 1, available: 60, swapUsed: 1e9, load: 4, writeRate: 0, waiting: 0, diskFree: 4e11}})});
  const {machine: read} = thenParts({now: () => now, machine, queue: async () => [{startedAt: now}, {}]});
  await assert.rejects(read(), /not been measured/);
  await machine.look();
  const seen = await read();
  assert.deepEqual([seen.at, seen.problems, seen.heavy], [now, 0, {running: 1, waiting: 1}]);
});

test('a job of the clock that fails twice in a row stands in the health findings until it works again', async t => {
  let broken = true;
  const w = world(t, {machine: async () => {
    if (broken) throw new Error('Cannot read properties of undefined');
    return {};
  }});
  t.mock.method(console, 'error', () => {});
  const problems = () => failingJobsIn(w.folder, w.time);
  await w.make().look();
  assert.deepEqual(await problems(), []);
  w.time += HOUR;
  // Also over a restart of the server.
  await w.make().look();
  const [found, ...others] = await problems();
  assert.match(found.text, /“Hourly picture, machine” has failed 2 times in a row since .*: Cannot read properties/);
  assert.deepEqual([found.who, others], ['lead', []]);
  broken = false;
  w.time += HOUR;
  await w.make().look();
  assert.deepEqual(await problems(), []);

  // One that runs every minute may stumble; only what lasts is told.
  const watch = createJobWatch({folder: w.folder, now: () => w.time});
  const job = watch.watched('Work list', () => Promise.reject(new Error('offline')));
  for (let i = 0; i < 10; i++, w.time += 60_000) await job();
  assert.deepEqual(await problems(), []);
  for (let i = 0; i < 40; i++, w.time += 60_000) await job();
  assert.equal((await problems()).length, 1);
});

test('a clock that was once ahead does not take a picture at every look', async t => {
  const w = world(t);
  w.time += 72 * HOUR;
  await w.make().look();
  w.time = START;
  assert.ok(await w.make().look());
  assert.equal(await w.make().look(), null);
});

test('nothing private is kept: words of others, his own answers, codes, passwords, health', async t => {
  const now = START;
  const lately = now - 60_000;
  const none = async () => [];
  const parts = thenParts({
    now: () => now,
    jobs: {items: async () => [{id: 'w-1', project: 'Walnut', what: 'The door code is 4821', state: 'running', why: 'Waits for your answer: Dana writes SECRETWORD', result: 'password: hunter22x', since: now}, {id: 'w-2', what: 'Old', state: 'done', since: now - 5 * HOUR}, {id: 'w-3', project: 'Walnut', what: 'Pay Dana the $4,200 balance', state: 'waiting', since: now}]},
    needs: {list: async () => ({open: [{id: 'n1', question: 'Dana wants SECRETWORD', fromMessage: 'x', kind: 'todo'}], snoozed: [], ready: [], lead: [], rejected: [],
      history: [{id: 'n2', question: 'Print 100 or 500?', updatedAt: lately, status: 'answered', answer: {choice: '500', words: 'SECRETWORD please'}}, {id: 'n3', question: 'Old', updatedAt: now - 9 * HOUR, answer: {choice: 'Yes'}}]})},
    todos: async () => [{area: 'Walnut', items: [{number: 1, text: 'Answer the vet'}, {number: 2, text: 'SECRETWORD (from a message: Eve)', fromMessage: true}, {number: 3, text: 'x', done: true}]}],
    areas: () => [], releases: none, queue: none, errors: async () => [{area: 'ORB', what: 'errors', items: [{text: 'SECRETWORD'}]}, {area: 'Walnut', what: 'errors', items: [], failed: 'SECRETWORD'}],
    machine: {findings: async () => [{text: 'Chat “SECRETWORD”', urgent: true}], view: async () => ({now: {cpuIdle: 60}, limits: []})},
    routines: {view: async () => ({routines: [{name: 'morning', on: true, check: ['inbox'], lastRun: {at: now, ok: true, result: 'SECRETWORD'}}, {name: 'watch', on: true, check: ['agents'], lastRun: {at: now, ok: true, result: 'Agent Map waits for an answer: “SECRETWORD”'}}]})},
    agents: {list: async () => ({agents: [{kind: 'lead', name: 'SECRETWORD', state: 'working'}, {kind: 'agent', ref: 'MapSpeed', project: 'Walnut', goal: 'SECRETWORD', doing: 'SECRETWORD', state: 'working', lastAt: now}, {kind: 'batch', name: 'refund-SECRETWORD', project: 'ORB', state: 'waiting', lastAt: now}]})},
  });
  const w = world(t, parts);
  const seen = await w.make().look();
  assert.equal(seen.missing, undefined);
  assert.doesNotMatch(readFileSync(join(w.folder, 'then/2027-01-04.jsonl'), 'utf8'), /SECRETWORD|hunter22x|4821/);
  assert.deepEqual(seen.work.map(i => [i.id, i.what]), [['w-1', '(left out)'], ['w-3', '(left out)']]);
  assert.deepEqual(seen.needs.map(n => [n.id, n.question, n.choice, n.state]), [['n1', undefined, undefined, 'open'], ['n2', 'Print 100 or 500?', '500', 'answered']]);
  assert.deepEqual([seen.todos[0].open, seen.todos[0].done, seen.todos[0].items[1]], [2, 1, {number: 2, fromMessage: true}]);
  assert.deepEqual(seen.errors, [{project: 'ORB', what: 'errors', count: 1}, {project: 'Walnut', what: 'errors', notChecked: true}]);
  assert.deepEqual(seen.routines.map(r => [r.name, r.ok, 'result' in r]), [['morning', true, false], ['watch', true, false]]);
  assert.deepEqual(seen.agents, [{name: 'MapSpeed', project: 'Walnut', state: 'working'}, {batch: true, project: 'ORB', state: 'waiting'}]);
  assert.equal(plainLine('a '.repeat(200)).length, 160);
});

test('a moment is told as the memory tells it', () => {
  const now = START;
  assert.equal(momentOf('2027-01-04T00:30'), new Date(2027, 0, 4, 0, 30).getTime());
  assert.equal(momentOf('2027-01-04T00:30Z'), Date.UTC(2027, 0, 4, 0, 30));
  assert.equal(momentOf('2027-01-04'), new Date(2027, 0, 4).getTime());
  assert.equal(momentOf('2027-01-04', {end: true}), new Date(2027, 0, 5).getTime() - 1);
  assert.equal(momentOf('last month', {end: true, now}), new Date(2027, 0, 1).getTime() - 1);
  for (const wrong of ['', undefined, 'soon', '2027-02-30', '2027-02-30T10:00', 'the 2027-01-04 release', '2027-01-04T99:99']) assert.throws(() => momentOf(wrong, {now}), /Say when/, String(wrong));
});
