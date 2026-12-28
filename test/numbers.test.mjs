import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createNumbers} from '../src/numbers.mjs';

const MINUTE = 60_000;
const SELECT = {from: 'posthog-garden', project: 1, query: 'SELECT toDate(timestamp) AS day, uniq(person_id) AS people FROM events GROUP BY day ORDER BY day'};
const table = (...lines) => JSON.stringify({results: lines.join('\n')});

const setUp = t => {
  const folder = mkdtempSync(join(tmpdir(), 'numbers-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const w = {folder, time: Date.parse('2027-03-05T18:00:00'), asked: [], answer: async () => table('<warnings>', 'No event is called flyer|', '</warnings>', 'day|people', '2027-03-02|4', '2027-03-04|11')};
  w.start = () => (w.numbers = createNumbers({folder, now: () => w.time, connectors: () => ['posthog-garden', 'ads'], folders: () => [folder], asking: async question => (w.asked.push(question), w.answer(question))}));
  w.start();
  return w;
};
const LINE = {ask: {new: SELECT}, line: '{new.yesterday.people|person|people} yesterday, {new.today.people|person|people} today[, {new.today.people} of them new][, {new.last.people} at last]', figures: [{label: 'All', value: '{new.sum.people}'}], days: {from: 'new', value: 'people', label: 'New people'}};

test('numbers are asked by the clock and never by a page, and stay with their age when the source fails, also after a restart', async t => {
  const w = setUp(t);
  const block = w.numbers.check(LINE);
  assert.deepEqual((await w.numbers.draw(block)).at, null);
  assert.equal(w.asked.length, 0, 'a page asks nobody');
  await w.numbers.look([block]);
  const drawn = await w.numbers.draw(block);
  assert.equal(drawn.line, '11 people yesterday, 0 people today, 11 at last', 'what says nothing is not said');
  assert.deepEqual(drawn.figures, [{label: 'All', value: '15'}]);
  assert.deepEqual(drawn.days.points.map(p => p.value), [4, 0, 11, 0]);
  const first = w.time;
  w.time += 59 * MINUTE;
  await w.numbers.look([block]);
  assert.equal(w.asked.length, 1);
  w.time += MINUTE;
  w.answer = async () => {
    throw new Error('Error: 401 unauthorized for kim@example.com');
  };
  await w.numbers.look([block]);
  w.start();
  const old = await w.numbers.draw(block);
  assert.deepEqual([w.asked.length, old.at, old.problems], [2, first, [{text: 'PostHog gave no answer: omp is no longer signed in to it', since: first}]]);
  assert.match(old.line, /^11 people yesterday/);
});

test('a question that could name somebody or write is refused, and what comes all the same is not kept', async t => {
  const w = setUp(t);
  const asks = source => () => w.numbers.check({ask: {a: source}, line: 'x'});
  for (const query of ['SELECT person.properties.email FROM events', 'SELECT properties.$ip FROM events', 'DROP TABLE events', 'SELECT 1; DELETE FROM events']) assert.throws(asks({...SELECT, query}), query);
  assert.throws(asks({from: 'customers', tool: 'query'}), /asks "from" one of: posthog-garden, ads/);
  assert.throws(() => w.numbers.check({ask: {a: SELECT}, line: '{b.last.people}'}), /nothing in "ask" is called that/);
  assert.throws(() => w.numbers.check({ask: {a: SELECT}, line: 'x', figures: Array(6).fill({label: 'a', value: '1'})}), /to 5/);
  w.answer = async () => table('who|people', 'kim@example.com|1', '0190a1b2-0000-7000-8000-000000000000|2', 'Oregon|3');
  const block = w.numbers.check({ask: {a: SELECT}, line: 'x', figures: {from: 'a', label: 'who', value: 'people'}});
  await w.numbers.look([block]);
  assert.deepEqual((await w.numbers.draw(block)).figures, [{label: 'Oregon', value: '3'}]);
  assert.doesNotMatch(readFileSync(join(w.folder, 'subject-numbers.json'), 'utf8'), /example\.com|0190a1b2/);
});

test('a reading of another connector and a file an agent writes stand in one sentence, as old as the older one', async t => {
  const w = setUp(t);
  const file = join(w.folder, 'flyers.json');
  const written = (at, handed) => writeFileSync(file, JSON.stringify({at, handed, days: [{day: '2027-03-04', handed}]}));
  written('2027-03-05T12:00:00', 40);
  w.answer = async () => JSON.stringify({rows: JSON.stringify([{name: 'Spring', spent: {value: '17.50', formatted: '$17.50'}}])});
  const block = w.numbers.check({ask: {ad: {from: 'ads', tool: 'read_ads', with: {days: 7}, rows: 'rows'}, flyers: {file}}, line: '{ad.Spring.spent.formatted} spent, {flyers.handed} flyers, {flyers.days.today.handed} today, {flyers.sold?none} sold', days: {from: 'flyers', value: 'handed', label: 'Flyers a day'}});
  await w.numbers.look([block]);
  assert.deepEqual(w.asked, [{server: 'ads', called: 'Ads', tool: 'read_ads', input: {days: 7}}]);
  const drawn = await w.numbers.draw(block);
  assert.equal(drawn.line, '$17.50 spent, 40 flyers, – today, none sold', 'a day not written yet is not zero');
  assert.equal(drawn.at, Date.parse('2027-03-05T12:00:00'));
  assert.deepEqual(drawn.days.points, [{day: '2027-03-04', value: 40}]);
  written('2027-03-05T17:00:00', 55);
  await w.numbers.look([block]);
  assert.match((await w.numbers.draw(block)).line, /55 flyers/, 'a file that changed is read at the next look');
  assert.equal(w.asked.length, 1);
  rmSync(file);
  await w.numbers.look([block]);
  const gone = await w.numbers.draw(block);
  assert.deepEqual([gone.problems[0].text, /55 flyers/.test(gone.line)], ['flyers.json gave no answer: it is not there', true]);
});
