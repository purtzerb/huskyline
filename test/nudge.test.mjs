import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createNudges} from '../src/nudge.mjs';
import {agentsCheck, watchStuck} from '../src/routine-checks.mjs';

const MINUTE = 60_000;

/** Agents of the chat "main-1" that began to stand still at minute 0. */
const world = (t, ...rows) => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-nudge-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const start = Date.parse('2027-01-04T03:00:00');
  const w = {time: start, waiting: new Set(), woken: 0};
  w.agents = rows.map(row => ({id: 'a', ref: 'Panes', name: 'Panes', kind: 'agent', chat: 'main-1', project: 'P', goal: 'g', state: 'working', stuck: true, doing: 'Looking at all\npages', lastAt: start, ...row}));
  w.make = () => createNudges({folder, agents: async () => w.agents, waits: a => w.waiting.has(a.ref), now: () => w.time});
  w.nudges = w.make();
  const list = async () => ({agents: w.agents});
  const look = watchStuck(list, () => void w.woken++, a => w.nudges.handled(a));
  w.at = async minute => {
    w.time = start + minute * MINUTE;
    await look();
  };
  w.events = async () => (await agentsCheck(list, a => w.nudges.handled(a))({now: w.time})).events;
  w.say = async (ok = true) => {
    const due = await w.nudges.due('main-1');
    for (const d of due) await w.nudges.sent({id: d.id, ok});
    return due;
  };
  return w;
};

test('an agent that stands still is told once to go on, and the lead is woken only when that did not help', async t => {
  const w = world(t, {});
  await w.at(3);
  assert.deepEqual(await w.say(), [], 'too early');
  await w.at(4);
  assert.deepEqual(await w.nudges.due('other-chat'), [], 'only its own lead can write to it');
  assert.deepEqual(await w.say(), [{id: 'a', to: 'Panes', text: 'You stand still, check your files and go on. You were at: “Looking at all pages”.'}]);
  // Also after a restart of the server it is not told twice.
  w.nudges = w.make();
  await w.at(8);
  assert.deepEqual(await w.say(), []);
  assert.deepEqual([w.woken, await w.events()], [0, []]);
  await w.at(9);
  assert.equal(w.woken, 1);
  assert.match((await w.events())[0].text, /Agent “Panes” is stuck/);
  assert.deepEqual(await w.say(), []);
});

test('one that went on wakes nobody, and falls to the lead when it soon stands still again', async t => {
  const w = world(t, {});
  await w.at(4);
  await w.say();
  w.agents[0].stuck = false;
  w.agents[0].lastAt = w.time + MINUTE;
  await w.at(20);
  assert.equal(w.woken, 0);
  w.agents[0].stuck = true;
  await w.at(25);
  assert.deepEqual([w.woken, await w.say()], [1, []]);
});

test('one that waits for the lead, the owner or its turn is left in peace', async t => {
  const w = world(t, {id: 'q', ref: 'Asks', state: 'asked', question: 'Merge?'}, {id: 's', ref: 'Queued'}, {id: 'd', ref: 'Done', state: 'finished', stuck: undefined}, {id: 'b', ref: 'Moves', stuck: false});
  w.waiting.add('Queued');
  await w.at(6);
  assert.deepEqual(await w.say(), []);
  await w.at(30);
  assert.deepEqual((await w.events()).filter(e => /Queued/.test(e.text)), []);
});

test('when nobody can tell it, the lead is woken as before', async t => {
  const unasked = world(t, {});
  await unasked.at(6);
  assert.equal(unasked.woken, 0);
  await unasked.at(7);
  assert.equal(unasked.woken, 1, 'a chat opened before this was added never asks');
  const failed = world(t, {});
  await failed.at(4);
  await failed.say(false);
  await failed.at(5);
  assert.equal(failed.woken, 1);
  const batch = world(t, {kind: 'batch', ref: undefined});
  await batch.at(1);
  assert.equal(batch.woken, 1);
});
