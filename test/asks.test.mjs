import './setup.mjs';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createRequests} from '../src/requests.mjs';
import {createShows} from '../src/shows.mjs';

const DAY = 86_400_000;
const PARTS = [{title: 'Water at night', line: 'It dries out by day.'}, {title: 'Mend the fence', line: 'A plank is loose.'}, {title: 'Lock the gate', line: 'Anybody can walk in.'}];
const REVIEW = {title: 'The garden, looked at', ask: 'Get three repairs ready?', go: 'It is built and tried out.', parts: PARTS};
const world = t => {
  const dir = mkdtempSync(join(tmpdir(), 'huskyline-asks-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const w = {dir, time: Date.now()};
  const decided = new Map();
  Object.assign(w, {decided, shows: createShows({folder: join(dir, 'data'), folders: () => [], now: () => w.time, mustAsk: true, decided: () => decided})});
  w.file = (name, text = 'All of it.') => (writeFileSync(join(dir, name), text), join(dir, name));
  w.one = async id => (await w.shows.list()).shows.find(s => s.id === id);
  return w;
};

test('whatever is shown says what it asks, and a report that waits for a yes cannot be put aside as only to look at', async t => {
  const w = world(t);
  const file = w.file('a.md', 'Seven faults. Each is mended and waits for your yes.');
  await assert.rejects(w.shows.show({file, title: 'x'}), /Say what it asks/);
  await assert.rejects(w.shows.show({file, title: 'x', nothing: 'only a report'}), /says “waits for your yes”/);
  await assert.rejects(w.shows.show({file, title: 'x', ask: 'Mend them?'}), /Write "go"/);
  await assert.rejects(w.shows.show({file, title: 'x', ask: 'Mend them?', go: 'y', parts: [PARTS[0]]}), /2 to 12 findings/);
  assert.deepEqual((await w.shows.list()).shows, [], 'nothing stands there after a refusal');
  const {id} = await w.shows.show({file, ...REVIEW});
  assert.deepEqual((({ask, stand, gone}) => ({ask, stand, gone}))(await w.one(id)), {ask: REVIEW.ask, stand: {state: 'asks', open: ['1', '2', '3']}, gone: undefined});
});

test('a review waits until each line is answered, however old it gets, and what is held comes back by itself', async t => {
  const w = world(t);
  const {id} = await w.shows.show({file: w.file('a.md'), ...REVIEW});
  await w.shows.answer({id, parts: ['1'], how: 'go', message: 'm1'});
  await w.shows.answer({id, parts: ['1'], how: 'go', message: 'm1'});
  assert.equal((await w.one(id)).turn, 1, 'the same tap twice is one');
  await assert.rejects(w.shows.answer({id, parts: ['1'], how: 'no', message: 'm9', turn: 0}), /answered elsewhere/, 'phone and Mac at once: the second one looks again');
  await w.shows.answer({id, parts: ['2'], how: 'hold', until: w.time + 7 * DAY, message: 'm2'});
  await assert.rejects(w.shows.answer({id, how: 'no', message: 'm3'}), /own answer/);
  w.decided.set(`show:${id}`, w.time + 1);
  w.time += 40 * DAY;
  await w.shows.clean();
  assert.ok(existsSync(join(w.dir, 'data/shows', id)), 'neither age nor a word about all of it takes away an open line');
  let show = await w.one(id);
  assert.deepEqual([show.gone, show.stand.open, show.parts[1].back], [undefined, ['2', '3'], true]);
  await w.shows.answer({id, parts: ['2', '3'], how: 'hold', message: 'm4'});
  show = await w.one(id);
  assert.deepEqual([show.gone, show.stand.until - w.time], ['held', 30 * DAY], 'without a day it asks again after 30');
  await w.shows.wake({id});
  assert.equal((await w.one(id)).gone, undefined);
  await w.shows.answer({id, parts: ['2', '3'], how: 'no', message: 'm5'});
  assert.equal((await w.one(id)).gone, 'answered');
  await w.shows.unanswer({id, message: 'm5'});
  assert.deepEqual((await w.one(id)).stand.open, ['2', '3'], 'Undo');
});

test('a newer version cannot take unanswered questions away with it, and one shown before can be given its lines later', async t => {
  const w = world(t);
  const file = w.file('a.md');
  const {id} = await w.shows.show({file, ...REVIEW, request: 'r-1'});
  await assert.rejects(w.shows.show({file: w.file('b.md'), title: 'Newer', nothing: 'for the record', replaces: id}), /still waits for an answer/);
  await w.shows.show({file, title: 'The same file', nothing: 'for the record', request: 'r-1'});
  await w.shows.show({file, title: 'The same file', ask: 'Use it?', go: 'It is used.', request: 'r-1'});
  assert.equal((await w.one(id)).gone, undefined, 'nor by itself, whatever the newer one asks');
  const film = await w.shows.show({file, title: 'Newer', ask: 'Use it?', go: 'It is used now.', request: 'r-1'});
  assert.deepEqual((await w.shows.list()).shows.filter(s => s.ask === 'Use it?' && !s.gone).map(s => s.id), [film.id], 'the same question about the newer one is one');
  const [first, second] = [await w.shows.show({file: w.file('d.md'), title: 'One', nothing: 'to see'}), await w.shows.show({file: w.file('e.md'), title: 'Two', nothing: 'to see'})];
  await w.shows.show({id: second.id, replaces: first.id});
  await assert.rejects(w.shows.show({id: first.id, ask: 'x?', go: 'y'}), new RegExp(`newer one, ${second.id}`), 'nobody would ever see it');
  const old = await w.shows.show({file: w.file('c.md'), title: 'Old', nothing: 'to see'});
  await w.shows.judge({id: old.id, how: 'good'});
  assert.equal((await w.one(old.id)).gone, 'good');
  await w.shows.show({id: old.id, ask: REVIEW.ask, go: REVIEW.go, parts: PARTS});
  assert.deepEqual((await w.one(old.id)).stand.state, 'asks', 'it is back, with its lines');
});

test('what a tap owes is done once and in order, also after a server that ended in between, and an undo below a later tap brings nothing back', async t => {
  const w = world(t);
  const {id} = await w.shows.show({file: w.file('a.md'), ...REVIEW});
  await w.shows.answer({id, parts: ['1', '2'], how: 'go', message: 'm1'});
  await assert.rejects(w.shows.follow(id, async () => { throw new Error('ended'); }), /ended/);
  await w.shows.answer({id, parts: ['1'], how: 'no', message: 'm2'});
  const did = [];
  const work = async ({goes, owed}) => did.push([goes.map(g => g.part), owed.map(o => o.back ?? `${o.how} ${o.message}${o.went ? ' after a Go' : ''}`)]);
  await Promise.all([w.shows.follow(undefined, work), w.shows.follow(id, work)]);
  assert.deepEqual(did.at(0), [['2'], ['go m1', 'no m2 after a Go']]);
  did.length = 0;
  await w.shows.follow(undefined, work);
  assert.deepEqual(did, [], 'once');
  await w.shows.unanswer({id, message: 'm1'});
  await w.shows.unanswer({id, message: 'm2'});
  assert.deepEqual((await w.one(id)).stand.open, ['1', '2', '3']);
  await w.shows.follow(id, work);
  assert.deepEqual(did, [[[], ['m1', 'm2']]]);
});

test('a question ends without an answer only when the lead says why, and never by asking nothing in its place', async t => {
  const w = world(t);
  const {id} = await w.shows.show({file: w.file('a.md'), ...REVIEW});
  await assert.rejects(w.shows.show({id, nothing: 'only to see'}), /still waits/);
  const done = await w.shows.show({file: w.file('b.md'), title: 'Done', nothing: 'only to see'});
  await assert.rejects(w.shows.show({id: done.id, replaces: id}), /still waits/);
  await w.shows.show({id, settled: 'The garden was sold today.'});
  const {gone, settled} = await w.one(id);
  assert.deepEqual([gone, settled.why], ['settled', 'The garden was sold today.']);
});

test('Go makes one request for a review and joins the one a film was made for; what he takes back leaves no trace', () => {
  const state = {};
  let time = 1000;
  const requests = createRequests({state: () => state, items: () => ({}), asks: () => [], projects: () => ['Walnut'], leadFor: () => ({id: 'main'}), send: async () => true, now: () => (time += 1000)});
  const line = (part, message) => ({part, text: `${part}. ${PARTS[part - 1]?.title}`, message, at: 1});
  const go = (lines, more) => requests.fromShow({show: 'show-1', title: 'Three repairs', project: 'Walnut', lines, ...more});
  const one = go([line(1, 'm1')]);
  assert.equal(go([line(1, 'm1'), line(2, 'm2'), line(3, 'm2')]).id, one.id);
  go([line(1, 'm1'), line(2, 'm2'), line(3, 'm2')]);
  assert.deepEqual(requests.view().open.map(r => [r.title, r.words.map(w => w.text)]), [['Three repairs', ['Go: 1. Water at night', 'Go: 2. Mend the fence', 'Go: 3. Lock the gate']]]);
  go([line(1, 'm1')]);
  assert.equal(state.requests[one.id].words.length, 1, 'changed to No');
  assert.equal(go([]), null);
  assert.deepEqual(state.requests, {});
  const film = requests.add({text: 'A film of the garden', project: 'Walnut'});
  Object.assign(film, {result: {text: 'Here it is', at: 1}, finishedAt: 5, seenAt: 6});
  const use = (...lines) => requests.fromShow({show: 'show-2', title: 'Use it', project: 'Nowhere', join: film.id, lines});
  const said = message => ({part: '0', text: 'Use it', message, at: 1});
  assert.equal(use(said('m3')).id, film.id);
  assert.equal(film.result, undefined, 'it is open again');
  use();
  assert.deepEqual([film.result.text, film.finishedAt, film.seenAt, film.words.length], ['Here it is', 5, 6, 1]);
});
