import './setup.mjs';
// What Kim answered: it leaves what needs him at once, can be undone for a minute, and stands under "Being done" until it is over.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createNeeds, START_HOLD, UNDO_HOLD} from '../src/needs.mjs';
import {asksInChat} from '../src/yes-in-chat.mjs';

const HOUR = 3_600_000;
const TERN = {from: 'phone', sure: true};
const setup = (t, more = {}) => {
  const folder = mkdtempSync(join(tmpdir(), 'being-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const clock = {now: Date.parse('2027-01-05T13:44:00')};
  const sent = [];
  const work = {};
  const needs = createNeeds({folder, now: () => clock.now, lead: {send: async text => sent.push(text), check: async () => 'taken'}, notify: async () => {}, workOf: id => work[id] ?? null, yesCounts: () => true, ...more});
  const pass = async ms => {
    clock.now += ms;
    await needs.tick();
  };
  const stands = async () => {
    const {count, open, doing, doneToday, history} = await needs.list();
    return {count, open: open.length, doing: doing.map(i => i.stand.says), done: doneToday.map(i => i.stand.note), history: history.length};
  };
  return {needs, clock, sent, work, pass, stands};
};

const GUIDE = {
  project: 'Walnut', key: 'guide', kind: 'approval', question: 'May I take the wrong opening hours off the live app, and put the corrected ones in after the next server update?', background: 'It says that the shop opens at 7 on Sundays.',
  covers: {commit: 'one record, later the new text (checksum abcd1234)', changes: 'First no hours show, then the corrected ones.', risk: 'Very small.', tested: 'On staging.'},
};
const QUESTION = {project: 'Walnut', question: 'Reminders on weekends?', background: 'Three vets asked.', choices: ['On', 'Off']};
const TODO = {project: 'Walnut', kind: 'todo', question: 'Tidy the old script', background: 'Nobody calls it.'};

test('the opening hours: asked in five versions, yes on the page, yes in the chat, half done, waits for a release, closed', async t => {
  const {needs, sent, pass, stands} = setup(t, {yesCounts: () => false});
  const {id} = await needs.add(GUIDE);
  for (const risk of ['Small.', 'One record.', 'One line, the old hours are kept.', 'One command puts it back.']) await needs.add({...GUIDE, covers: {...GUIDE.covers, risk}});
  assert.deepEqual([(await needs.list()).open[0].version, (await stands()).count], [5, 1]);

  await needs.answer({id, version: 5, choice: 'Yes', submission: 's1'}, TERN);
  assert.deepEqual(await stands(), {count: 0, open: 0, doing: ['Waits for your word in the chat'], done: [], history: 0}, 'gone from what needs him with the tap');
  await pass(START_HOLD);
  assert.match(sent[0], /not permission to deploy\. Ask Kim to confirm in this chat\.$/);
  await assert.rejects(needs.set({id, working: true}), /word in the chat is still missing/);

  await needs.record({id, version: 5, choice: 'Yes', words: 'yes'}, 'Lead');
  assert.deepEqual((await stands()).doing, ['The lead has it']);
  await needs.set({id, working: true});
  assert.deepEqual((await stands()).doing, ['Working on it since 1:45 PM']);
  await pass(3 * 60_000);
  await needs.set({id, waits: 'the next server update.'});
  assert.deepEqual(await stands(), {count: 0, open: 0, doing: ['Waits for the next server update'], done: [], history: 0});

  // The lead closed it when half was done. It can say so and has it back.
  await needs.close({id, reason: 'The wrong hours are off'}, 'Lead', {isLead: true});
  assert.deepEqual(await stands(), {count: 0, open: 0, doing: [], done: ['The wrong hours are off'], history: 0});
  assert.ok((await needs.set({id, waits: 'waits for the next server update'})).again);
  assert.deepEqual((await stands()).doing, ['Waits for the next server update']);

  await needs.close({id, reason: 'The corrected guide is live'}, 'Lead', {isLead: true});
  assert.deepEqual((await stands()).done, ['The corrected guide is live']);
  await pass(11 * HOUR);
  assert.deepEqual(await stands(), {count: 0, open: 0, doing: [], done: [], history: 1}, 'the next day it is history');
});

test('a yes tapped in Tern is his yes: the lead hears of it after a minute, with exactly what it covers', async t => {
  const {needs, sent, pass, stands} = setup(t);
  const {id, yes} = await needs.add(GUIDE);
  assert.match(yes, /counts/);
  assert.deepEqual(await needs.answer({id, version: 1, choice: 'Yes', submission: 's1'}, TERN), {id, hold: START_HOLD, counts: true});
  const [{stand}] = (await needs.list()).doing;
  assert.deepEqual([stand.says, stand.hold.submission], ['The lead has it', 's1']);
  await pass(START_HOLD - 1000);
  // Whoever asks for the lead meanwhile sees a question that is still open, and nothing of an answer.
  const {open: [untold], doing} = await needs.list({untold: true});
  assert.deepEqual([untold.id, untold.status, untold.answer, untold.stand, doing.length, sent.length], [id, 'open', undefined, undefined, 0, 0]);
  assert.equal((await needs.add(GUIDE)).alreadyAnswered, undefined);
  await assert.rejects(needs.set({id, working: true}), /not answered this yet/);
  await pass(1000);
  assert.equal(sent.length, 1);
  for (const part of [/^Kim's yes, given on the Needs page, undo time over\. It covers exactly this:\n/, new RegExp(`Item ${id} \\(Walnut, approval, version 1\\)`), /- risk: Very small\./, /Tapped on the phone at 1\/5\/2027/, /needs a new yes/]) assert.match(sent[0], part);
  assert.doesNotMatch(sent[0], /not permission/);
  await needs.set({id, working: true});
  assert.deepEqual((await stands()).doing, ['Working on it since 1:45 PM']);
});

test('undone within the minute it leaves no trace with the lead; afterwards he can still take it back, and it is told to stop', async t => {
  const {needs, sent, pass, stands} = setup(t);
  const {id} = await needs.add(GUIDE);
  await needs.answer({id, version: 1, choice: 'Yes', submission: 's1'}, TERN);
  await pass(START_HOLD - 1000);
  await needs.undo({submission: 's1', id});
  await pass(2 * START_HOLD);
  const [item] = (await needs.list()).open;
  assert.deepEqual([sent, item.id, item.answer, item.earlier, item.version], [[], id, undefined, [], 1]);
  await needs.answer({id, version: 1, choice: 'Yes', submission: 's2'}, TERN);
  await pass(START_HOLD);
  await assert.rejects(needs.undo({submission: 's2', id}), /too late/);
  await needs.undo({id});
  await pass(1);
  assert.match(sent.at(-1), /brought back 1 item[\s\S]*stop there/);
  assert.equal((await stands()).count, 1);
});

test('one of several accepted at once can be undone alone', async t => {
  const {needs, sent, pass, stands} = setup(t);
  const [a, b] = [await needs.add(GUIDE), await needs.add(TODO)];
  const {hold} = await needs.batch({items: [a, b].map(({id}) => ({id, version: 1})), action: 'accept', submission: 'b1'}, TERN);
  assert.equal(hold, START_HOLD);
  await needs.undo({submission: 'b1', id: b.id});
  await pass(START_HOLD);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^Kim's yes, given on the Needs page, undo time over/);
  assert.doesNotMatch(sent[0], /old script/);
  assert.equal((await stands()).count, 1);
});

test('what changes in that minute makes the yes void, and the card says why', async t => {
  const {needs, sent, pass} = setup(t);
  const {id} = await needs.add(GUIDE);
  await needs.answer({id, version: 1, choice: 'Yes', submission: 's1'}, TERN);
  await needs.add({...GUIDE, covers: {...GUIDE.covers, changes: 'All guides are replaced.', risk: 'Larger.'}});
  const {open: [item], doing} = await needs.list();
  assert.deepEqual([item.version, doing.length, item.back], [2, 0, 'Your answer did not go out: it was written anew (what changes, the risk) while you could still undo it. Read it again.']);
  await pass(START_HOLD);
  assert.doesNotMatch(sent.join(), /undo time over|covers exactly/);
  await needs.answer({id, version: 2, choice: 'Yes', submission: 's2'}, TERN);
  await pass(START_HOLD);
  assert.match(sent.at(-1), /undo time over[\s\S]*All guides are replaced/);
});

test('it stays with the word in the chat: what the lead marks, what the words show, a project whose releases ask there, and a tap from anywhere else', async t => {
  const {needs, sent, pass} = setup(t, {projects: () => [{name: 'ORB', releases: 'chat'}, {name: 'Walnut'}]});
  const cases = [
    [{...GUIDE, key: 'a', confirm: 'chat'}, TERN], [{...GUIDE, key: 'b', question: 'May I delete the old accounts?'}, TERN], [{...GUIDE, key: 'c', project: 'ORB', question: 'May this go to staging?'}, TERN],
    [{...GUIDE, key: 'd'}, {}], [{...GUIDE, key: 'e'}, {from: 'Mac', sure: false}],
  ];
  for (const [i, [ask, tap]] of cases.entries()) {
    const {id} = await needs.add(ask);
    assert.equal((await needs.answer({id, version: 1, choice: 'Yes', submission: `s${i}`}, tap)).counts, undefined, ask.key);
    // Said by whoever sends it, it counts for nothing.
    assert.equal((await needs.answer({id, version: 1, choice: 'Yes', submission: `x${i}`, counts: true, sure: true}).catch(() => ({}))).counts, undefined);
  }
  await pass(START_HOLD);
  assert.equal((await needs.list()).ready.length, cases.length);
  assert.ok(sent.length === cases.length && sent.every(text => /not permission to deploy/.test(text)));
  await assert.rejects(needs.add({...QUESTION, confirm: 'chat'}), /only for an approval/);
  await assert.rejects(needs.add({...GUIDE, confirm: 'page'}), /"confirm" is "chat"/);
});

test('the net for what the lead forgot to mark', () => {
  const asks = (question, changes = 'x', project) => asksInChat({question, covers: {changes, commit: 'a1b2c3d'}}, project);
  for (const words of ['Buy the domain?', 'May I refund order 7?', 'Wipe the test phones?', 'Remove the old branch?', 'Throw away the unsaved work?', 'Send an email to the shelters?', 'Notify all users?', 'Change the password of the server?']) assert.ok(asks(words), words);
  assert.ok(asks('All right?', 'It costs $40 a month.'));
  for (const words of ['Release the booking fix?', GUIDE.question, 'May the map open faster?', 'Remove the second button?']) assert.ok(!asks(words), words);
  assert.ok(asks('May 1a2b3c4 go to production?', 'x', {releases: 'chat'}));
});

test('a question, an order and what he ticks off: only what starts work waits a minute and stands there', async t => {
  const {needs, sent, work, pass, stands} = setup(t);
  const [question, order, own] = [await needs.add(QUESTION), await needs.add(TODO), await needs.add({...TODO, question: 'Sign the contract', onlyYou: 'your signature'})];
  const answer = (id, choice) => needs.answer({id, version: 1, choice, submission: id}, TERN).then(r => r.hold);
  assert.deepEqual([await answer(question.id, 'Off'), await answer(order.id, 'Accept'), await answer(own.id, 'Done')], [START_HOLD, START_HOLD, UNDO_HOLD]);
  await pass(UNDO_HOLD);
  assert.equal(sent.length, 1, 'only what is done already');
  await pass(START_HOLD);
  assert.deepEqual((await stands()).doing, ['The lead has it', 'The lead has it']);
  await assert.rejects(needs.set({id: order.id, work: 'w-000001'}), /Nothing on the work list/);
  work['w-000001'] = {state: 'running', agent: 'Tidier'};
  await needs.set({id: order.id, work: 'w-000001'});
  const row = async () => (({says, who}) => [says, who])((await needs.list()).doing.find(i => i.id === order.id).stand);
  assert.deepEqual(await row(), ['Working on it since 1:45 PM', 'Tidier']);
  work['w-000001'].state = 'review';
  assert.deepEqual(await row(), ['Finished, and the lead checks it', 'Tidier']);
  await needs.close({id: question.id, reason: 'It stays off'}, 'Lead');
  assert.deepEqual((await stands()).done, ['It stays off']);
});

test('after a day without a change the lead is woken, once a day, and he never is', async t => {
  const {needs, sent, pass} = setup(t);
  const {id} = await needs.add(TODO);
  await needs.answer({id, version: 1, choice: 'Accept', submission: 's1'}, TERN);
  await pass(START_HOLD);
  await pass(23 * HOUR);
  assert.equal(sent.length, 1);
  await pass(HOUR);
  assert.match(sent[1], new RegExp(`nothing has changed for a day[\\s\\S]*${id}[\\s\\S]*The lead has it[\\s\\S]*needSet`));
  await pass(HOUR);
  assert.equal(sent.length, 2);
  await needs.set({id, waits: 'the parts'});
  await pass(23 * HOUR);
  assert.equal(sent.length, 2, 'a word from the lead counts as a change');
  await pass(HOUR);
  assert.match(sent[2], /Waits for the parts/);
});
