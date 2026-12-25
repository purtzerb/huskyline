import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {appleMailboxes} from '../src/apple-mail.mjs';
import {createFirstMemory} from '../src/first-memory.mjs';
import {createMemory} from '../src/memory.mjs';
import {createReader} from '../src/memory-read.mjs';
import {openStore} from '../src/memory-store.mjs';
import {HOMES} from './helpers/made-up-homes.mjs';

const usage = {runs: 1, input: 10, output: 10, dollars: 0.001};
/** The mail of somebody made up, and a model that writes one note about each talk. */
const world = (t, {model} = {}) => {
  const home = mkdtempSync(join(tmpdir(), 'first-memory-'));
  const folder = join(home, 'data');
  mkdirSync(folder);
  HOMES.office(home);
  const memory = createMemory({folder, reports: join(home, 'reports'), root: home, agents: async () => [], keyOf: async () => Buffer.alloc(32, 7)});
  t.after(() => {
    memory.close();
    rmSync(home, {recursive: true, force: true});
  });
  const w = {on: {mail: {way: 'apple'}}, asked: [], turnedOn: 0, later: 0, memory, folder};
  const answer = async question => {
    w.asked.push(question);
    await model?.(w);
    const talks = question.prompt.split('\n').flatMap(l => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    }).filter(l => l.talk !== undefined);
    return {usage, text: JSON.stringify({facts: talks.map(({talk}) => ({t: talk, m: [0], about: [{name: 'Vera Lund', kind: 'person'}], type: 'said', by: 'Vera Lund', text: `Vera Lund wrote about talk ${talk} of part ${w.asked.length}.`})), pages: [], pairs: [], lines: []})};
  };
  w.first = createFirstMemory({
    memory, folder, clear: async () => {}, now: () => Date.now() + w.later, allowed: async () => w.on, turnOn: async () => w.turnedOn++, boxes: appleMailboxes, inMail: work => work(join(home, 'Library/Mail')), make: given => createReader({...given, model: answer}),
  });
  return w;
};
const over = async first => {
  for (let i = 0; i < 1000; i++) {
    const seen = await first.view();
    if (seen.step !== 'reading') return seen;
    await new Promise(done => setTimeout(done, 5));
  }
  throw new Error('It never ended');
};

test('counting asks no model and switches nothing on; reading begins on a yes and goes on in the background', async t => {
  const w = world(t);
  const counted = await w.first.act({do: 'count'});
  assert.equal(counted.step, 'counted');
  assert.ok(counted.talks > 5, 'the talks of people, not the advert');
  assert.deepEqual([w.asked.length, w.turnedOn, await w.first.isOwn()], [0, 0, false]);
  assert.equal((await w.first.act({do: 'read'})).step, 'reading', 'it does not wait for the end');
  const done = await over(w.first);
  assert.deepEqual([done.step, done.more, done.trouble], ['done', false, []]);
  assert.ok(done.facts > 0);
  assert.deepEqual([w.turnedOn, await w.first.isOwn()], [1, true], 'from now on nothing else reads for it');
  assert.match(w.asked[0].prompt, /Club 0\b/, 'the newest is read first');
  assert.doesNotMatch(w.asked.map(a => a.prompt).join(), /Buy now/);
});

test('nothing is read without a source, and one that is switched off is not read', async t => {
  const w = world(t);
  w.on = {};
  await assert.rejects(w.first.act({do: 'count'}), /Nothing it could read is switched on/);
  await assert.rejects(w.first.act({do: 'forget', source: 'everything'}), /must be one of/);
});

test('a yes covers what was counted and nothing that is switched on later, also when it looks by itself', async t => {
  const w = world(t);
  await assert.rejects(w.first.act({do: 'read'}), /Count first/);
  const mail = w.on.mail;
  w.on = {chats: {}};
  await w.first.act({do: 'count'});
  w.on = {chats: {}, mail};
  await assert.rejects(w.first.act({do: 'read'}), /has changed since/);
  assert.equal((await w.first.view()).step, 'off', 'so it is offered to be counted again');
  w.on = {chats: {}};
  await w.first.act({do: 'read'});
  await over(w.first);
  w.on = {chats: {}, mail};
  w.later = 7 * 3_600_000;
  await w.first.tick();
  assert.equal(w.asked.length, 0, 'the mail was read by nobody');
});

test('ended early it keeps what it has and goes on from there', async t => {
  let release;
  const held = new Promise(done => (release = done));
  const w = world(t, {model: () => held});
  await w.first.act({do: 'count'});
  await w.first.act({do: 'read'});
  while (!w.asked.length) await new Promise(done => setTimeout(done, 5));
  const stopping = w.first.act({do: 'stop'});
  release();
  assert.equal((await stopping).step, 'stopped');
  const before = w.asked.length;
  await w.first.act({do: 'read'});
  assert.equal((await over(w.first)).step, 'done');
  assert.ok(w.asked.length > before);
});

test('switching a source off ends the reading of it', async t => {
  let release;
  const held = new Promise(done => (release = done));
  const w = world(t, {model: () => held});
  await w.first.act({do: 'count'});
  await w.first.act({do: 'read'});
  while (!w.asked.length) await new Promise(done => setTimeout(done, 5));
  await w.first.halt('calendar');
  await w.first.halt('mail');
  const asked = w.asked.length;
  release();
  await over(w.first);
  assert.equal(w.asked.length, asked, 'no further part goes to the model');
});

test('forgetting a source takes every note from it, also a private one, and what was written from them', async t => {
  const w = world(t);
  const note = (source, text, more = {}) => ({about: [{name: 'Vera Lund', kind: 'person'}], at: Date.now(), type: 'said', place: 'mail', source, text, ...more});
  const store = w.memory.store();
  await store.absorb([note('mail:1', 'Vera Lund sends three menus.'), note('mail:2', 'Vera Lund was in hospital.', {private: 'health'}), note('chat:x#1', 'Vera Lund cooks for forty people.', {place: 'chat'}), note('chat:x#2', 'Vera Lund has two ovens.', {place: 'chat', grounds: ['chat:x#2', 'mail:9']}), note('mail:3', 'Otto Quist keeps the hall.', {about: [{name: 'Otto Quist', kind: 'person'}]})]);
  const [vera] = store.pagesNamed('Vera Lund');
  store.describe(vera.id, {now: 'She sends three menus.'});
  store.setState('mail:rolf@example.net', {at: 5});
  const cooks = (await store.factsOf(vera.id)).find(f => f.place === 'chat');
  store.doubt(cooks.id, 'another talk says thirty');
  const copy = join(w.folder, 'backups/2027-01-01/memory/facts.db');
  await store.copyTo(copy);
  assert.equal((await w.first.act({do: 'forget', source: 'mail'})).forgotten, 3);
  const old = openStore({file: copy, keyOf: async () => Buffer.alloc(32, 7)});
  assert.equal(old.counts().facts, 2, 'the daily copies forget it too');
  old.close();
  assert.deepEqual(store.pages().map(p => [p.name, p.now]), [['Vera Lund', '']]);
  assert.deepEqual((await store.factsOf(vera.id)).map(f => [f.text, f.doubt]), [['Vera Lund cooks for forty people.', 'another talk says thirty'], ['Vera Lund has two ovens.', null]]);
  assert.equal(store.state('mail:rolf@example.net'), null, 'read from the beginning, should it be switched on again');
});
