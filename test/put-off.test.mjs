import './setup.mjs';
// What Kim put off stays away as a whole until its time. The first test has the order of events of a week-end on which it failed.
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createFocus} from '../src/focus.mjs';
import {createNeeds, UNDO_HOLD} from '../src/needs.mjs';
import {nextWeek, realChange, sameMatter} from '../src/put-off.mjs';
import {needsCheck} from '../src/routine-checks.mjs';
import {createRoutines} from '../src/routines.mjs';

const at = text => Date.parse(`2026-12-${text}`);
const WEEKDAYS = [1, 2, 3, 4, 5];
const LEAD = 'The lead chat';

const setup = (t, start) => {
  const folder = mkdtempSync(join(tmpdir(), 'put-off-'));
  t.after(() => rmSync(folder, {recursive: true, force: true, maxRetries: 10, retryDelay: 50}));
  const w = {now: at(start), told: [], rang: []};
  w.needs = createNeeds({
    folder, now: () => w.now, projects: () => [{name: 'ORB', workDays: WEEKDAYS}, {name: 'Walnut'}],
    lead: {send: async text => w.told.push(text), check: async () => 'taken'}, notify: async i => w.rang.push(i.question),
  });
  w.routines = createRoutines({
    folder, now: () => w.now, checks: {}, needs: w.needs, notify: async text => w.rang.push(text), releases: async () => [], outcome: async () => ({}), online: async () => true,
    lead: {listening: async () => null, openButDeaf: async () => false, open: async () => {}, send: async () => null, check: async () => 'taken', busy: async () => false, turn: async () => null},
  });
  w.open = async () => (await w.needs.list()).open.map(i => i.id);
  w.file = join(folder, 'needs.json');
  return w;
};
const INVOICE = {about: 'ask-1', type: 'unsure', project: 'ORB', kind: 'question', question: 'Is this yours to do? “Send Milo Hart the spring price list, sorted by the size of the pots”', background: 'This is about Milo Hart. Found in Email.', choices: ['ORB', 'Walnut', 'Not mine'], due: '2026-12-26'};
const KEY = {project: 'ORB', kind: 'todo', question: 'Replace the ORB hosting key', background: 'The steps are ready.'};
const LABELS = {project: 'ORB', key: 'labels', kind: 'approval', question: 'May the new price tags go live?', background: 'It is reviewed.', due: '2026-12-30', covers: {commit: 'abc1234', changes: 'Prices show the size of the pot', risk: 'A price could be missing', tested: 'On staging'}};

test('the week-end it failed: neither the lead, a look, a due day, a reminder nor a small change brings it back before Monday', async t => {
  const w = setup(t, '24T00:21');
  const {id} = await w.needs.fromInbox(INVOICE);
  w.now = at('25T00:02');
  await w.routines.remindMe({text: 'Kim: Milo Hart gets the spring price list today, as promised.', at: '2026-12-26T10:15'}, LEAD);
  await w.routines.remindMe({text: 'Look over your ORB price list (planned for the end of the week).', at: '2026-12-26T10:00'}, LEAD);
  await w.routines.remindMe({text: 'Lead: an agent gets the spring price list for Milo Hart ready.', at: '2026-12-26T09:00'}, LEAD);

  // "ORB can wait until Monday", and seconds later the lead found that this one is due tomorrow.
  w.now = at('25T13:57');
  await w.needs.snooze({id, until: '2026-12-28'}, LEAD);
  w.now += 8_000;
  await assert.rejects(w.needs.snooze({id, until: '2026-12-26'}, LEAD), /Kim put this off until Mon, Dec 28, 8:00 AM\. Only their own word/);
  await assert.rejects(w.needs.snooze({id}, LEAD), /Only their own word/);

  w.now = at('25T16:00');
  await w.needs.checked([{about: 'ask-1', at: w.now, to: 'later', until: at('26T08:00')}]);
  w.now = at('26T08:01');
  await w.needs.checked([{about: 'ask-1', at: w.now, to: 'show'}]);
  assert.deepEqual(await w.open(), []);
  await w.needs.fromInbox({...INVOICE, background: 'Found in Email. Milo wrote on Dec 23.', due: '2026-12-25'});

  for (const time of ['26T09:01', '26T10:01', '26T10:16']) {
    w.now = at(time);
    await w.routines.tick();
    await w.needs.tick();
  }
  const list = await w.needs.list();
  assert.deepEqual([list.count, list.checking.length, list.snoozed.length, w.rang], [0, 0, 3, []]);
  assert.ok(list.snoozed.every(i => i.snoozedUntil === at('28T08:00')));
  const wakes = await needsCheck(w.needs.list)({now: w.now, settings: {urgentAfter: 60}});
  assert.doesNotMatch(JSON.stringify(wakes), /price list/);

  w.now = at('28T08:00');
  await w.needs.checked([{about: 'ask-1', at: w.now, to: 'show'}]);
  await w.routines.tick();
  assert.equal((await w.needs.list()).count, 3);
  assert.deepEqual(w.rang, ['Lead: an agent gets the spring price list for Milo Hart ready.']);
});

test('his own words, passed on by the lead, do bring it back or set a reminder for earlier', async t => {
  const w = setup(t, '25T14:00');
  const {id} = await w.needs.add(KEY);
  await w.needs.snooze({id, until: '2026-12-28'});
  assert.match((await w.routines.remindMe({text: 'Replace the ORB hosting key', at: '2026-12-26T10:00'}, LEAD)).note, /waits until then too/);
  assert.equal((await w.routines.remindMe({text: 'Kim: replace the ORB hosting key now', at: '2026-12-26T11:00', words: 'remind me of the key at 11 tomorrow'}, LEAD)).note, undefined);
  w.now = at('26T10:01');
  await w.routines.tick();
  assert.deepEqual([(await w.open()).length, w.rang.length], [0, 0]);
  w.now = at('26T11:01');
  await w.routines.tick();
  assert.deepEqual([(await w.open()).length, w.rang.length], [1, 1]);
  await w.needs.snooze({id, words: 'show me the key thing now'}, LEAD);
  assert.ok((await w.open()).includes(id));
});

test('a look hides what others put off, but not what he brought back or put off himself', async t => {
  const w = setup(t, '24T10:00');
  const {id} = await w.needs.fromInbox(INVOICE);
  const look = {about: 'ask-1', at: w.now, to: 'later', until: at('31T08:00')};
  await w.needs.checked([look]);
  assert.deepEqual(await w.open(), []);
  await w.needs.snooze({id});
  await w.needs.checked([look]);
  assert.deepEqual(await w.open(), [id]);
  await w.needs.snooze({id, until: '2026-12-29'});
  await w.needs.checked([{...look, until: at('26T08:00')}]);
  assert.equal((await w.needs.list()).snoozed[0].snoozedUntil, at('29T08:00'));
});

test('closed and asked again meanwhile it still waits; another question comes back and says why', async t => {
  const w = setup(t, '25T14:00');
  const {id} = await w.needs.add({...KEY, key: 'key'});
  await w.needs.snooze({id, until: '2026-12-28'});
  await w.needs.close({id, reason: 'Listed twice'}, LEAD);
  await w.needs.add({...KEY, key: 'key', question: 'Replace the ORB hosting key, please', due: '2026-12-26', urgency: 'urgent'});
  assert.deepEqual(await w.open(), []);
  await w.needs.add({...KEY, key: 'key', question: 'Which of two companies should host the shop?', kind: 'question'});
  const [item] = (await w.needs.list()).open;
  assert.equal(item.back, 'You put this off until Monday. Something else is asked of you now.');
  w.now = at('28T09:00');
  assert.equal((await w.needs.list()).open[0].back, undefined);
});

test('one tap on a matter takes what is about the same with it, and Undo brings back both', async t => {
  const w = setup(t, '26T10:20');
  const {id} = await w.needs.fromInbox(INVOICE);
  const other = await w.needs.add({project: 'Reminder', kind: 'todo', question: 'Look over your ORB price list', background: 'Set earlier.', due: '2026-12-26'}, {source: {type: 'reminder', key: 'reminder:1'}});
  const yes = await w.needs.add(LABELS);
  const done = await w.needs.snooze({id, version: 1, until: '2026-12-28T08:00', submission: 's1'});
  assert.deepEqual([done.said, done.also], ['Until Monday', ['Look over your ORB price list']]);
  assert.deepEqual(await w.open(), [yes.id]);
  assert.equal((await w.needs.snooze({id, version: 1, until: '2026-12-28T08:00', submission: 's1'})).already, true);
  await w.needs.undo({submission: 's1'});
  assert.deepEqual((await w.open()).sort(), [id, other.id, yes.id].sort());
});

test('a whole project until Monday: what is there, what comes in and its reminders wait, only a fault in production goes through', async t => {
  const w = setup(t, '25T15:00');
  const ids = [(await w.needs.add(KEY)).id, (await w.needs.add(LABELS)).id, (await w.needs.add({...KEY, question: 'Sign in at the bank', urgency: 'urgent'})).id];
  const walnut = await w.needs.add({...KEY, project: 'Walnut', question: 'Choose a picture for the door'});
  const {work: [work]} = await w.needs.list();
  assert.deepEqual([work.project, work.label, work.direct, work.open, Date.parse(work.until)], ['ORB', 'Monday', true, 3, at('28T08:00')]);
  await assert.rejects(w.needs.putOff({project: 'ORB', until: work.until}, LEAD), /exact words/);
  assert.deepEqual((await w.needs.putOff({project: 'ORB', until: work.until, submission: 'p1'})).said, 'All ORB until Monday');
  assert.deepEqual(await w.open(), [walnut.id]);

  w.now += 60_000;
  const added = await w.needs.add({...KEY, question: 'Call the new customer back', urgency: 'urgent'});
  assert.match(added.putOff.note, /Kim put ORB off until Mon, Dec 28, 8:00 AM/);
  await w.routines.remindMe({text: 'Look at the ORB contract', at: '2026-12-26T10:00', words: ''}, LEAD);
  await assert.rejects(w.needs.add({...KEY, question: 'x', production: true}), /urgency is "urgent"/);
  const fault = await w.needs.add({...KEY, question: 'Nobody can pay in the shop', urgency: 'urgent', production: true});
  w.now = at('26T10:01');
  await w.routines.tick();
  await w.needs.add({...LABELS, covers: {...LABELS.covers, changes: 'Something else entirely'}});
  const list = await w.needs.list();
  assert.deepEqual(list.open.map(i => i.id).sort(), [walnut.id, fault.id].sort());
  assert.deepEqual([list.putOff[0].things, list.putOff[0].day, list.snoozed.every(i => i.heldBy === 'ORB'), w.rang], [5, 'Monday', true, []]);

  // One of them is wanted all the same, and can then be put off for an hour alone.
  await w.needs.snooze({id: ids[0]});
  assert.ok((await w.open()).includes(ids[0]));
  await w.needs.snooze({id: ids[0], until: '2026-12-26T11:00'});
  w.now = at('26T11:00');
  assert.ok((await w.open()).includes(ids[0]));

  w.now = at('28T08:00');
  const back = await w.needs.list();
  assert.deepEqual([back.count, back.snoozed.length, back.putOff], [7, 0, []]);
});

test('Undo of a whole project, and ending it by hand', async t => {
  const w = setup(t, '26T10:00');
  const {id} = await w.needs.add(KEY);
  const {id: loose} = await w.needs.add({project: 'Reminder', kind: 'todo', question: 'Replace the hosting key today', background: 'Set earlier.'});
  await w.needs.putOff({project: 'ORB', until: '2026-12-28', submission: 'p1'});
  assert.deepEqual(await w.open(), []);
  await w.needs.undo({submission: 'p1'});
  assert.deepEqual((await w.open()).sort(), [id, loose].sort());
  await w.needs.putOff({project: 'ORB', until: '2026-12-28', submission: 'p2'});
  w.now += UNDO_HOLD + 1;
  await assert.rejects(w.needs.undo({submission: 'p2'}), /too late/);
  await w.needs.putOff({project: 'ORB'});
  assert.deepEqual((await w.open()).sort(), [id, loose].sort());
});

test('each lead reads that its project is put off, and only of its own', async t => {
  const w = setup(t, '26T10:00');
  await w.needs.add(KEY);
  await w.needs.putOff({project: 'ORB', until: '2026-12-28', words: 'ORB on Monday'}, LEAD);
  const focus = createFocus({areas: () => [], needs: w.needs.list, chats: async () => []});
  const run = async () => ({waiting: [], tasks: [], starting: [], chats: []});
  const now = async projects => (await focus.call({id: 'l', name: 'L', projects, folder: '/l'}, 'now', run, {})).needsOwner;
  assert.match((await now(['ORB'])).putOff[0], /Kim put ORB off until Mon, Dec 28, 8:00 AM: do not mention any of it before/);
  assert.equal((await now(['Walnut'])).putOff, undefined);
  const {sections} = await needsCheck(w.needs.list)({now: w.now, settings: {urgentAfter: 60}});
  assert.match(sections[0].lines[0], /do not mention any of it before/);
});

test('a list from before, with times but nobody named, keeps them', async t => {
  const w = setup(t, '26T10:00');
  const {id} = await w.needs.fromInbox(INVOICE);
  const data = JSON.parse(readFileSync(w.file, 'utf8'));
  data.items[0].snoozedUntil = at('28T08:00');
  writeFileSync(w.file, JSON.stringify(data));
  await w.needs.checked([{about: 'ask-1', at: w.now, to: 'later', until: at('27T08:00')}]);
  await assert.rejects(w.needs.snooze({id, until: '2026-12-27'}, LEAD), /Only their own word/);
  assert.equal((await w.needs.list()).snoozed[0].snoozedUntil, at('28T08:00'));
});

test('the next working week: from Friday noon it stands there directly, and at night it is still the day before', () => {
  const next = (time, days = WEEKDAYS) => {
    const found = nextWeek(days, at(time));
    return found && [found.label, new Date(found.until).getDate(), found.direct];
  };
  assert.deepEqual(next('23T10:00'), ['Monday', 28, false]);
  assert.deepEqual(next('25T11:59'), ['Monday', 28, false]);
  assert.deepEqual(next('25T12:00'), ['Monday', 28, true]);
  assert.deepEqual(next('27T23:00'), ['Monday', 28, true]);
  assert.deepEqual(next('28T01:00'), ['Monday', 28, true]);
  assert.deepEqual(next('28T09:00').slice(0, 2), ['Monday', 4]);
  assert.deepEqual(next('27T10:00', [2, 3, 4, 5, 6]), ['Tuesday', 29, true]);
  assert.equal(next('23T10:00', [0, 1, 2, 3, 4, 5, 6]), null);
});

test('what is the same matter, and what is a real change', () => {
  const same = (a, b, more = {}) => sameMatter({project: 'ORB', question: a, ...more}, {project: 'ORB', question: b, ...more});
  assert.ok(same('Poke Milo Hart: send the seed catalog', 'Has Milo Hart sent the seed catalog?'));
  assert.ok(!same('Release the update to production', 'Release the app update'), 'only words that fit anything');
  assert.ok(!same('Refund the double charge of order 51234', 'Refund the double charge of order 51235'));
  assert.ok(!same('Submit the invoice', 'Pay the invoice for hosting', {due: '2026-12-26'}));
  const change = (question, other) => realChange({kind: 'todo', question}, {kind: 'todo', question: other});
  assert.equal(change('May the new price tags go live?', 'May the new price tags go live, before December 29?'), null);
  assert.match(change('Put the new price tags on staging?', 'Put the new price tags on production?'), /The question changed/);
});
