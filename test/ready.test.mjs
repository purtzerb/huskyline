import './setup.mjs';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createMemory} from '../src/memory.mjs';
import {createReady} from '../src/ready.mjs';

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const NOW = Date.parse('2027-01-05T17:00:00Z');
const at = minutes => new Date(NOW + minutes * MINUTE).toISOString();

const world = async (t, given = {}) => {
  const folder = mkdtempSync(join(tmpdir(), 'ready-'));
  const key = randomBytes(32);
  const w = {time: NOW, missing: [], meetings: [], crashes: [], work: [], questions: [], folder, ...given};
  const memory = createMemory({folder, keyOf: async () => key, now: () => w.time});
  t.after(() => {
    memory.close();
    rmSync(folder, {recursive: true, force: true});
  });
  const dana = [{name: 'Dana Lee', kind: 'person', address: 'dana@clinic.test'}];
  const fact = (days, type, text, more = {}) => ({about: dana, at: NOW - days * DAY, type, text, place: 'mail orbitworks.com', source: `mail:${text}`, ...more});
  await memory.store().absorb([
    fact(9, 'said', 'Dana Lee liked the new price list.'), fact(5, 'promised', 'Kim will send Dana Lee the export.', {by: 'Kim', toward: 'Dana Lee'}),
    fact(3, 'promised', 'Dana Lee will name a second shop to Rosa Kim.', {by: 'Dana Lee', toward: 'Rosa Kim'}), fact(4, 'asked', 'Dana Lee asked Kim what it costs a year.', {by: 'Dana Lee', toward: 'Kim'}),
    fact(1, 'said', 'Release notes name Dana Lee.', {place: 'report X.md'}), fact(2, 'said', 'Kim pays Dana Lee SECRETWORD for rent.', {private: 'contract'}),
  ]);
  const ready = createReady({folder, now: () => w.time, store: () => memory.store(), meetings: async () => ({list: w.meetings}), crashes: async () => ({list: w.crashes, missing: w.missing}), naming: async id => w.work.filter(x => x.names.includes(id)), questions: async () => w.questions});
  const post = async (action, body = {}, headers = {}) => {
    let answer;
    const json = (status, value) => (answer = {status, value});
    const page = readKey();
    const handled = await ready.handle({method: 'POST', headers: {origin: 'http://127.0.0.1', 'content-type': 'application/json', 'x-needs-key': page, ...headers}}, {}, `/ready/${action}`, {json, readBody: async () => body});
    return handled ? answer : null;
  };
  const readKey = () => {
    try {
      return readFileSync(join(folder, 'needs-page-key'), 'utf8');
    } catch {
      return '';
    }
  };
  await post('list'); // Makes the key.
  return Object.assign(w, {ready, post});
};

test('before a meeting: who it is, the last talk, promises by whom, what is open; nothing private without a tap', async t => {
  const w = await world(t);
  w.meetings = [{start: at(19), what: 'Weekly call', who: 'dana@clinic.test, Nobody Known', join: 'https://meet.google.com/abc', url: 'https://c.test/1'}, {start: at(30), what: 'Dentist'}, {start: at(180), what: 'Later', who: 'Dana Lee'}];
  w.time += 10 * MINUTE + 1; // The calendar is read again.
  const {value} = await w.post('list');
  const [call] = value.items;
  assert.equal(value.items.length, 1, 'nothing is shown for a meeting nothing is known about, or one that is far off');
  assert.equal(call.title, 'Weekly call');
  const [dana] = call.people;
  assert.equal(dana.last.text, 'Dana Lee liked the new price list.');
  assert.deepEqual(dana.promised.map(f => [f.by, f.text]), [['Kim', 'Kim will send Dana Lee the export.'], ['Dana Lee', 'Dana Lee will name a second shop to Rosa Kim.']], 'his own come first');
  assert.deepEqual(dana.asked.map(f => f.text), ['Dana Lee asked Kim what it costs a year.']);
  assert.equal(dana.private, 1);
  assert.doesNotMatch(JSON.stringify(value), /SECRETWORD/);

  assert.equal((await w.post('private', {key: call.key}, {'x-needs-key': 'f'.repeat(48)})).status, 403);
  const opened = await w.post('private', {key: call.key});
  assert.match(opened.value.facts[0].text, /SECRETWORD/);
  assert.equal((await w.post('private', {key: 'call:somebody else'})).status, 400);
  assert.doesNotMatch(readFileSync(join(w.folder, 'needs-page-key'), 'utf8'), /SECRETWORD/);
});

test('a new crash comes with its cause and how far its fix is, or not at all', async t => {
  const w = await world(t);
  const crash = (id, more = '') => ({key: `sentry:Walnut:production:${id}:1`, tone: 'bad', text: `Null in ${id}`, meta: `New · ${id} · 1 time in a day${more}`, url: `https://s.test/${id}`});
  w.crashes = [crash('WALNUT-APP-1'), crash('WALNUT-APP-2'), crash('WALNUT-APP-3'), crash('WALNUT-APP-4', ' · likely cause: the app update (production)'), crash('WALNUT-APP-5'), crash('WALNUT-APP-7'), {...crash('WALNUT-APP-6'), quiet: true}];
  w.work = [
    {id: 'w-1', names: ['WALNUT-APP-1', 'WALNUT-APP-2', 'WALNUT-APP-6'], what: 'Fixing the map crash.', state: 'review', why: 'Finished, but not checked and merged yet', titled: true, words: 'WALNUT-APP-1 is fixed. WALNUT-APP-1 came from a map that was gone already. WALNUT-APP-2 has no known cause. It is not because of memory.', review: false},
    {id: 'w-3', names: ['WALNUT-APP-7'], what: 'Looking at the list.', state: 'running', why: '', words: 'WALNUT-APP-7: here is all I know. It comes from an old phone.', titled: false, review: false},
    {id: 'w-2', names: ['WALNUT-APP-5'], what: 'An older look.', state: 'done', why: 'It is merged into the version that is out', words: 'All good.', review: false},
  ];
  w.time += 3 * MINUTE;
  const {items} = await w.ready.list();
  assert.deepEqual(items.map(i => [i.title, i.cause, i.fix, i.others?.length]), [
    ['Null in WALNUT-APP-1', 'WALNUT-APP-1 came from a map that was gone already.', 'An agent came back with it, and it is being checked', 1],
    ['Null in WALNUT-APP-4', 'Most likely the app update (production), as it began right after', undefined, undefined],
    ['Null in WALNUT-APP-7', 'It comes from an old phone.', 'A fix is being worked on', undefined],
  ]);
  w.crashes = [crash('WALNUT-APP-2')];
  w.missing = ['Sentry is down'];
  w.time += 3 * MINUTE;
  const second = await w.ready.list();
  assert.equal(second.items[0].cause, undefined, 'the cause of another crash is not its own');
  assert.deepEqual(second.notChecked, [{kind: 'crash', why: 'Sentry is down'}]);
});

test('a question shows what was made ready for it, and a kind he never opens steps back until he does', async t => {
  const w = await world(t);
  const ask = n => ({id: `need-${n}`, version: 1, question: `Ship ${n}?`, recommended: 'Yes'});
  w.questions = [{id: 'need-plain', version: 1, question: 'Which day?'}, {...ask('mail'), source: {type: 'inbox'}}, ask(0)];
  for (let n = 0; n < 8; n++) {
    w.questions = [...w.questions.slice(0, 2), ask(n)];
    const {items, less} = await w.ready.list();
    assert.deepEqual([items.map(i => i.need), less], [[`need-${n}`], []]);
    await w.post('seen', {keys: items.map(i => i.key)});
  }
  const {items, less} = await w.ready.list();
  assert.deepEqual([items, less.map(i => i.need)], [[], ['need-7']]);
  await w.post('opened', {key: less[0].key});
  assert.equal((await w.ready.list()).items.length, 1);
  assert.equal((await w.post('seen', {keys: ['other:1']})).status, 400);
});

test('what cannot be read is named and hides none of the rest', async t => {
  const w = await world(t, {questions: [{id: 'need-1', version: 1, question: 'Ship?', recommended: 'Yes'}]});
  const ready = createReady({folder: w.folder, now: () => NOW, store: () => ({}), meetings: async () => Promise.reject(new Error('Google ended the sign-in')), crashes: async () => ({list: []}), naming: async () => [], questions: async () => w.questions});
  const {items, notChecked} = await ready.list();
  assert.deepEqual([items.length, notChecked], [1, [{kind: 'call', why: 'Google ended the sign-in'}]]);
  assert.deepEqual((await ready.list()).notChecked, notChecked, 'who asks right after hears it too');
});

test('Today gets all meetings of the day that are not over, and the lead\'s sentence for half a day', async t => {
  const w = await world(t);
  w.meetings = [{start: at(-90), end: at(-30), what: 'Over'}, {start: at(180), what: 'Dentist', join: 'https://meet.google.com/x'}, {start: at(30), what: 'Call'}, {start: at(40), what: 'Birthday', allDay: true}];
  w.time += 10 * MINUTE + 1;
  const list = async () => (await w.post('list')).value;
  assert.deepEqual((await list()).day.map(m => [m.title, m.join]), [['Call', undefined], ['Dentist', 'https://meet.google.com/x']]);
  assert.equal((await list()).said, undefined);
  await w.ready.say({text: ' The film\nis ready. '});
  assert.equal((await list()).said.text, 'The film is ready.');
  assert.throws(() => w.ready.say({text: 'x'.repeat(161)}), /one sentence/);
  w.time += 12 * 60 * MINUTE;
  assert.equal((await list()).said, undefined, 'a sentence of the morning is not said at night');
});
