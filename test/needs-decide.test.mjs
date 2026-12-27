import './setup.mjs';
// Accept, Reject, batches and Undo on the Needs page: what stays away, what the lead hears, and what is never a yes.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {takeBack} from '../src/handover.mjs';
import {createNeeds, START_HOLD, UNDO_HOLD} from '../src/needs.mjs';

/** A list with its own clock and a lead chat that keeps what it is sent. */
const setup = t => {
  const folder = mkdtempSync(join(tmpdir(), 'decide-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const clock = {now: Date.parse('2027-01-05T10:00:00')};
  const sent = [];
  const needs = createNeeds({folder, now: () => clock.now, lead: {send: async text => sent.push(text), check: async () => 'taken'}, notify: async () => {}});
  const later = async () => {
    clock.now += START_HOLD + 1;
    await needs.tick();
  };
  return {needs, clock, sent, later};
};

const QUESTION = {project: 'Walnut', question: 'Should new tours start with sound on?', background: 'Asked 3 times.', choices: ['On', 'Off'], recommended: 'Off'};
const APPROVAL = {project: 'Walnut', key: 'deploy', kind: 'approval', question: 'May the API go to production?', background: 'Reviewed.', covers: {commit: 'abc1', changes: 'x', risk: 'y', tested: 'z'}};
const TODO = {project: 'ORB', kind: 'todo', question: 'Tidy the old export script', background: 'It is no longer called. Remove it and its test.'};
const ids = list => list.map(i => i.id);

test('a rejected question does not come back by being asked again, only when it really changes', async t => {
  const {needs, later, sent} = setup(t);
  const {id} = await needs.add(QUESTION);
  await needs.answer({id, version: 1, reject: true, words: 'old, not needed', submission: 'r1'});
  await later();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /rejected as not required 1 item\.[\s\S]*With the comment:\n> old, not needed/);

  assert.equal((await needs.add({...QUESTION, background: 'Asked 4 times.', again: true})).rejected, true);
  assert.deepEqual((await needs.list()).open, []);
  assert.deepEqual(ids((await needs.list()).rejected), [id]);
  await needs.add({...QUESTION, key: 'should new tours start with sound on', question: 'Should new tours start muted after 9 pm?'});
  assert.deepEqual(ids((await needs.list()).open), [id]);
});

test('rejecting an approval is never a yes, and another commit is asked again', async t => {
  const {needs, later, sent} = setup(t);
  const {id} = await needs.add(APPROVAL);
  await needs.answer({id, version: 1, reject: true, submission: 'r1'});
  await later();
  assert.deepEqual([(await needs.list()).ready, sent[0].includes('permission'), sent[0].includes('Chosen: "Yes"')], [[], true, false]);
  assert.equal((await needs.add(APPROVAL)).rejected, true);
  await needs.add({...APPROVAL, covers: {...APPROVAL.covers, commit: 'def2'}});
  assert.deepEqual(ids((await needs.list()).open), [id]);
});

test('Undo within its time puts everything one tap did back and the lead hears nothing; afterwards it is too late', async t => {
  const {needs, later, sent} = setup(t);
  const a = await needs.add(QUESTION);
  const b = await needs.add(TODO);
  const items = [{id: a.id, version: 1}, {id: b.id, version: 1}];
  await needs.batch({items, action: 'accept', words: 'ok', submission: 'b1'});
  assert.deepEqual((await needs.batch({items, action: 'accept', words: 'ok', submission: 'b1'})).done, [a.id, b.id], 'a retry after a lost reply hears what was done');
  await needs.tick();
  await needs.undo({submission: 'b1'});
  await later();
  assert.deepEqual([(await needs.list()).count, sent.length], [2, 0]);

  await needs.batch({items, action: 'reject', submission: 'b2'});
  await later();
  await assert.rejects(needs.undo({submission: 'b2'}), /too late/);
  // A rejected one can always be brought back, and the lead is told since it already heard of the rejection.
  await needs.undo({id: a.id});
  await later();
  assert.deepEqual(ids((await needs.list()).open), [a.id]);
  assert.match(sent.at(-1), /brought back 1 item/);
});

test('a yes to an approval can be taken back at any time; the lead hears of it only when it heard the yes', async t => {
  const {needs, later, sent} = setup(t);
  const {id} = await needs.add(APPROVAL);
  await needs.answer({id, version: 1, choice: 'Yes', submission: 'y1', undoable: true});
  await needs.undo({id});
  await later();
  assert.deepEqual([(await needs.list()).ready.length, ids((await needs.list()).open), sent.length], [0, [id], 0]);
  await needs.answer({id, version: 1, choice: 'Yes', submission: 'y2', undoable: true});
  await later();
  assert.equal(sent.length, 1);
  await needs.undo({id});
  await later();
  assert.match(sent.at(-1), /no longer counts/);
  // An answer to anything else is an order that may be under way.
  const other = await needs.add(QUESTION);
  await needs.answer({id: other.id, version: 1, choice: QUESTION.choices[0], submission: 'q1'});
  await assert.rejects(needs.undo({id: other.id}), /holds no Yes/);
});

test('a batch is one message; an approval in it only means ready, and what needs its own answer is left', async t => {
  const {needs, later, sent} = setup(t);
  const approval = await needs.add(APPROVAL);
  const sound = await needs.add(QUESTION);
  const own = await needs.add({...QUESTION, question: 'Which colour?', choices: ['Red', 'Blue'], recommended: undefined});
  const moved = await needs.add({...QUESTION, question: 'Changed since?'});
  await needs.add({...QUESTION, question: 'Changed since?', choices: ['Yes', 'No'], recommended: undefined});
  const result = await needs.batch({items: [approval, sound, own, moved].map(({id}) => ({id, version: 1})), action: 'accept', words: 'go on', submission: 'b1'});
  assert.deepEqual([result.done, ids(result.failed)], [[approval.id, sound.id], [own.id, moved.id]]);
  await needs.tick();
  assert.equal(sent.length, 0, 'held while Undo works');
  await later();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /accepted 2 items\./);
  assert.match(sent[0], /Chosen: "Off"\./);
  assert.match(sent[0], /This is not permission to deploy\. Ask Kim to confirm in this chat\./);
});

test('an accepted to-do reaches the lead with its full text, shows as being worked on, then done', async t => {
  const {needs, later, sent} = setup(t);
  const {id} = await needs.add(TODO);
  const only = await needs.add({...TODO, question: 'Sign in to the bank', onlyYou: 'needs your password'});
  assert.deepEqual((await needs.list()).open.map(i => i.accepts).sort(), ['Accept', 'Done']);
  await needs.answer({id, version: 1, choice: 'Accept', submission: 's1', undoable: true});
  await later();
  assert.match(sent[0], new RegExp(`accepted this to-do[\\s\\S]*Item ${id} [\\s\\S]*Tidy the old export script[\\s\\S]*Remove it and its test\\.[\\s\\S]*needClose`));
  assert.deepEqual((await needs.list()).doing.map(i => [i.id, i.stand.says]), [[id, 'The lead has it']]);
  await needs.close({id, reason: 'Removed'}, 'ORB chat');
  assert.deepEqual((await needs.list()).doneToday.map(i => i.stand.note), ['Removed']);
  await needs.answer({id: only.id, version: 1, choice: 'Done', submission: 's2'});
  assert.equal((await needs.list()).doing.length, 0, 'what only he can do is not an order');
});

test('the lead is told what he saw: what was changed after he accepted it is no order and no approval', async t => {
  const {needs, later, sent} = setup(t);
  const todo = await needs.add({...TODO, key: 'cleanup', question: 'Remove the OLD script'});
  const approval = await needs.add(APPROVAL);
  await needs.answer({id: todo.id, version: 1, choice: 'Accept', submission: 's1', undoable: true});
  await needs.batch({items: [{id: approval.id, version: 1}], action: 'accept', submission: 'b1'});
  await needs.add({...TODO, key: 'cleanup', question: 'Delete the NEW folder', again: true});
  await needs.add({...APPROVAL, covers: {...APPROVAL.covers, commit: 'NEW2'}});
  await later();
  const all = sent.join('\n---\n');
  assert.equal(sent.length, 2);
  assert.doesNotMatch(all, /Do it now|covers exactly this|NEW/);
  assert.match(all, /changed/);
});

test('bringing back a rejected item drops what was not yet told, and never holds up later answers', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'decide-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const clock = {now: Date.parse('2027-01-05T10:00:00')};
  let closed = true;
  const sent = [];
  const needs = createNeeds({folder, now: () => clock.now, lead: {send: async text => !closed && sent.push(text), check: async () => 'taken'}, notify: async () => {}});
  const {id} = await needs.add(APPROVAL);
  const accept = submission => needs.batch({items: [{id, version: 1}], action: 'accept', submission});
  await needs.answer({id, version: 1, choice: 'Yes', submission: 's1'});
  await needs.answer({id, version: 1, reject: true, submission: 'r1'});
  await needs.undo({id});
  await accept('b1');
  await needs.answer({id, version: 1, reject: true, submission: 'r2'});
  await needs.undo({id});
  closed = false;
  clock.now += START_HOLD + 1;
  await needs.tick();
  assert.deepEqual(sent, [], 'nothing was told before, so nothing needs taking back');
  await accept('b2');
  clock.now += START_HOLD + 1;
  await needs.tick();
  await needs.tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /accepted 1 item/);
  assert.equal((await needs.list()).undelivered, 0);
});

test('a rejection does not silence a later event worded the same: a new print problem, a batch that stopped again', async t => {
  const {needs, clock} = setup(t);
  const print = {project: '3D printer', kind: 'todo', question: 'The 3D print needs you', background: 'Jam.', key: 'printer:error', again: true};
  const {id} = await needs.add(print, {anew: true});
  await needs.answer({id, version: 1, reject: true, submission: 'r1'});
  await needs.add({...print, background: 'Out of filament.'}, {anew: true});
  assert.deepEqual(ids((await needs.list()).open), [id]);
  await needs.answer({id, version: 2, reject: true, submission: 'r2'});

  const task = {folder: '/nowhere', name: 'b1', area: 'Walnut', stage: 'waiting on Kim', question: 'Which icon?', items: [{text: 'x'}]};
  await needs.syncBatches([task]);
  const [batch] = (await needs.list()).open;
  await needs.answer({id: batch.id, version: 1, reject: true, submission: 'r3'});
  await needs.syncBatches([task]);
  assert.equal((await needs.list()).count, 0, 'the same stop stays rejected');
  await needs.syncBatches([{...task, stage: 'working'}]);
  clock.now += UNDO_HOLD + 1;
  await needs.syncBatches([task]);
  assert.deepEqual(ids((await needs.list()).open), [batch.id]);
});

test('a rejected item from a message counts as "Not mine" for the inbox, once Undo has run out, and can return', async t => {
  const {needs, clock} = setup(t);
  const {id} = await needs.fromInbox({about: 'i1', type: 'unsure', kind: 'question', project: 'Inbox', question: 'Is this yours to do?', background: 'A message.', choices: ['Walnut', 'Not mine']});
  const state = {items: [{id: 'i1'}]};
  const back = async () => takeBack({state, items: await needs.inInbox(), projects: ['Walnut'], put: async () => assert.fail('nothing goes on a list')});
  // `takeBack` reads the real clock for the Undo time, so this list uses it too.
  clock.now = Date.now();
  await needs.answer({id, version: 1, reject: true, submission: 'r1'});
  await back();
  assert.equal(state.items[0].closed, undefined);
  clock.now = Date.now() - UNDO_HOLD - 1;
  await needs.undo({id});
  await needs.answer({id, version: 1, reject: true, submission: 'r2'});
  await back();
  assert.ok(state.items[0].closed);
  await needs.undo({id});
  await back();
  assert.equal(state.items[0].closed, undefined);
});

test('a yes confirmed on the Mac is told once, as his yes, and is no longer waiting; one not confirmed stays ready', async t => {
  for (const confirmed of [true, false]) {
    const {needs, sent, clock} = setup(t);
    const {id} = await needs.add(APPROVAL);
    await needs.answer({id, version: 1, choice: 'Yes', submission: 's1', undoable: true});
    assert.equal(await needs.confirming({id, submission: 'other', most: 100_000}), null);
    assert.equal((await needs.confirming({id, submission: 's1', most: 100_000})).id, id);
    clock.now += START_HOLD + 1000;
    await needs.tick();
    assert.equal(sent.length, 0, 'the sheet still stands there');
    await needs.confirming({id, submission: 's1', confirmed});
    await needs.tick();
    assert.equal(sent.length, 1);
    assert.match(sent[0], confirmed ? /this is their yes, for exactly this and once/ : /not permission to deploy/);
    assert.equal((await needs.list()).ready.length, confirmed ? 0 : 1);
  }
});
