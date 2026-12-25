import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import test from 'node:test';
import {ownerService} from '../src/owner-server.mjs';
import {pageKey} from '../src/needs-server.mjs';

const ID = 'a'.repeat(12);
const setUp = async (t, {sent = {chat: 'lead', file: '/x'}, became = 'taken', memory} = {}) => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-owner-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const told = [];
  const service = ownerService({
    folder, now: () => 1_000_000,
    todos: async () => [{area: 'Walnut', items: [{number: 1, text: 'Slow map on Android', done: false, notes: []}, {number: 2, text: 'Old map', done: true, notes: []}, {number: 3, text: 'Weekend reminders', done: false, notes: []}]}],
    needs: async () => ({open: [{id: 'n1', project: 'Walnut', question: 'Which map?', background: ''}]}),
    work: async () => ({now: [], waiting: [], done: []}),
    chats: async () => [{id: 'c1', title: 'Map', agent: 'omp', at: 1, folderGone: false}, {id: 'c2', title: 'Map, gone', agent: 'omp', at: 1, folderGone: true}],
    memory: memory ?? (async () => { throw new Error('Your memory has not been read in yet.'); }),
    decisions: async () => ({decisions: []}),
    senderOf: async from => ({isLead: from === 'lead'}),
    lead: {send: async text => (told.push(text), sent), check: async () => became},
  });
  const key = await pageKey(folder);
  const ask = async (name, body = {}, headers = {origin: 'x', 'x-needs-key': key, 'content-type': 'application/json'}) => {
    let answer;
    const handled = await service.handle(Object.assign(Readable.from([]), {method: 'POST', headers}), {}, `/owner/${name}`, {json: (status, value) => (answer = {status, value}), readBody: async () => body});
    return handled ? answer : null;
  };
  return {ask, told, folder, key, service};
};

test('without the key of his pane nothing is searched, shown or told', async t => {
  const {ask, told, key} = await setUp(t);
  const json = {'content-type': 'application/json'};
  for (const headers of [{...json}, {...json, origin: 'x'}, {...json, 'x-needs-key': key}, {...json, origin: 'x', 'x-needs-key': 'f'.repeat(48)}]) {
    for (const name of ['search', 'tell', 'state', 'away', 'seen', 'memory-list', 'memory-page', 'memory-reveal', 'memory-topics', 'memory-move', 'memory-split', 'sources', 'source', 'decisions']) assert.equal((await ask(name, {id: ID, text: 'x'}, headers)).status, 403, name);
  }
  assert.deepEqual(told, []);
});

test('a search finds what is open in all of his things, also while the memory cannot be read', async t => {
  const {ask} = await setUp(t);
  const {value} = await ask('search', {text: 'the map'});
  assert.deepEqual([value.todos.map(i => i.number), value.needs.map(n => n.id), value.chats.map(c => c.id)], [[1], ['n1'], ['c1']]);
  assert.match(value.memory.problem, /not been read in/);
});

test('one tap is one message to the lead; only the lead answers, and he can put it away', async t => {
  const {ask, told, service} = await setUp(t);
  assert.equal((await ask('tell', {id: ID, text: 'Is the map fast now?'})).status, 200);
  assert.equal((await ask('tell', {id: ID, text: 'Is the map fast now?'})).status, 200);
  assert.equal(told.length, 1);
  assert.match(told[0], /Is the map fast now\?/);
  assert.match(told[0], /permits no release/);
  await assert.rejects(service.methods.lineAnswer({id: ID, text: 'Yes', from: 'other'}), /Only the lead/);
  await service.methods.lineAnswer({id: ID, text: 'Yes', from: 'lead'});
  assert.equal((await ask('state')).value.asks[0].answer, 'Yes');
  await ask('away', {id: ID});
  assert.deepEqual((await ask('state')).value.asks, []);
});

test('what no lead chat took is not shown as sent, and what one lost says so', async t => {
  const closed = await setUp(t, {sent: null});
  assert.match((await closed.ask('tell', {id: ID, text: 'x'})).value.error, /No lead chat is open/);
  assert.deepEqual((await closed.ask('state')).value.asks, []);
  const lost = await setUp(t, {became: 'lost'});
  await lost.ask('tell', {id: ID, text: 'x'});
  assert.equal((await lost.ask('state')).value.asks[0].lost, true);
});

test('last seen is one time for all devices and never goes back', async t => {
  const {ask} = await setUp(t);
  await ask('seen', {at: 900_000, problems: ['A']});
  await ask('seen', {at: 800_000, problems: ['A', 'B']});
  assert.deepEqual((await ask('state')).value.seen, {at: 900_000, problems: ['A', 'B']});
  await ask('seen', {at: 9_000_000, problems: []});
  assert.equal((await ask('state')).value.seen.at, 1_000_000);
});

test('the words of a private fact are kept nowhere', async t => {
  const {ask, folder} = await setUp(t, {memory: async () => ({reveal: async () => ({id: 'f', text: 'the private words'})})});
  assert.equal((await ask('memory-reveal', {fact: 'f'})).value.text, 'the private words');
  await ask('seen', {at: 1});
  assert.ok(!readFileSync(join(folder, 'pane-line.json'), 'utf8').includes('private words'));
});
