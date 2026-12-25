import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createAvailability, fromEvents} from '../src/availability.mjs';
import {createLessons} from '../src/lessons.mjs';
import {awayIn} from '../src/memory-read.mjs';
import {readEvents} from '../src/sync-sources.mjs';

const NOW = Date.parse('2027-06-15T10:00:00');
const DAY = 86_400_000;
const world = t => {
  const folder = mkdtempSync(join(tmpdir(), 'lessons-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  let at = NOW;
  const given = {folder, now: () => at, projects: () => [{name: 'Kites'}, {name: 'Fences'}]};
  return {folder, ...createLessons(given), availability: createAvailability(given), later: ms => (at += ms)};
};
const said = {rule: 'Copy the data before a test writes to it.', happened: 'A test emptied the list of orders.', source: 'chat', for: ['tests']};

test('a lesson of one project reaches every lead once, with the question whether the fault is there too', async t => {
  const w = world(t);
  const {id} = await w.lesson({...said, where: 'All'});
  await w.lesson({rule: 'Paint gates twice.', happened: 'Rust.', source: 'chat', where: 'Fences'});
  const kites = await w.update({lead: true, projects: ['Kites']});
  assert.match(kites, /Copy the data[\s\S]*Not looked at yet: les-/);
  assert.doesNotMatch(kites, /Paint gates/);
  assert.match(await w.update({lead: true, projects: null}), /Fences: Paint gates/);
  assert.equal(await w.update({lead: true, projects: ['Kites'], told: kites}), '');
  w.later(1000);
  await w.lesson({rule: 'Name the branch after the ticket.', happened: 'Nobody found it.', source: 'chat'});
  const news = await w.update({lead: true, projects: ['Kites'], told: kites});
  assert.match(news, /new since you began[\s\S]*Name the branch/);
  assert.doesNotMatch(news, /Copy the data/);
  assert.deepEqual((await w.lesson({id, project: 'Kites', found: 'Same fault in two tests, fixed.'})).stillToLook, ['Fences']);
  assert.doesNotMatch((await w.update({lead: true, projects: ['Kites']})).match(/Is the same[^\n]*/)?.[0] ?? '', new RegExp(id));
});

test('an agent gets only what fits its work', async t => {
  const w = world(t);
  await w.lesson(said);
  assert.match(await w.update({prompt: 'Fix the flaky test of the gate'}), /Copy the data/);
  assert.equal(await w.update({prompt: 'Draw a kite'}), '');
});

test('the same rule said again counts as the mistake coming back, and a better one takes its place', async t => {
  const w = world(t);
  const {id} = await w.lesson(said);
  const again = await w.lesson({...said, rule: 'Copy the data before a test writes to it', happened: 'It happened with gates.', where: 'Fences'});
  assert.deepEqual([again.id, again.cameBack], [id, 1]);
  assert.deepEqual((await w.week()).cameBack.length, 1);
  const better = await w.lesson({...said, rule: 'Tests get a database of their own.', replaces: id});
  assert.deepEqual((await w.lessons()).lessons.map(l => l.id), [better.id]);
  await assert.rejects(w.lesson({...said, rule: 'Ask for the results of his blood test first.'}), /private/);
});

test('how Kim wants things is replaced by what he says later, and comes back when he takes that back', async t => {
  const w = world(t);
  await w.prefer({text: 'No notices after 10 in the evening.', words: 'not after 10 please'});
  w.later(1000);
  const {id} = await w.prefer({text: 'No notices after 11 in the evening.', words: 'make it 11', replaces: (await w.preferences())[0].id});
  const [now, ...rest] = await w.preferences();
  assert.deepEqual([now.id, now.text, now.words, now.replaced.text, rest.length], [id, 'No notices after 11 in the evening.', 'make it 11', 'No notices after 10 in the evening.', 0]);
  assert.match(await w.update({lead: true, projects: ['Kites']}), /Kim wants: No notices after 11/);
  assert.equal((await w.undo()).back, 'No notices after 10 in the evening.');
  assert.deepEqual((await w.preferences()).map(p => p.text), ['No notices after 10 in the evening.']);
});

test('leads hear that Kim is away, never why, with whom or where', async t => {
  const w = world(t);
  const at = (d, h) => ({dateTime: new Date(NOW + d * DAY + h * 3_600_000).toISOString()});
  const events = [
    {id: '1', summary: 'Cardiology, Dr. Quillon Marsh', location: '12 Hill St', start: at(1, 0), end: at(1, 2)},
    {id: '2', summary: 'Vacation with Ada Vale', start: {date: '2027-06-20'}, end: {date: '2027-06-22'}},
    {id: '3', summary: 'Loan talk', hangoutLink: 'https://meet.example/x', attendees: [{email: 'bank@example.com'}], start: at(2, 0), end: at(2, 1)},
    {id: '4', summary: 'Bin day', start: {date: '2027-06-18'}, end: {date: '2027-06-19'}},
  ];
  await w.availability.replace('calendar:x', fromEvents(readEvents(events, {address: 'kim@example.com'})));
  const batch = [{messages: [{own: true, at: NOW, text: "I'm at the doctor Tuesday morning"}, {own: false, at: NOW, text: 'I am away all week'}]}];
  await w.availability.note(awayIn({away: [{t: 0, m: 0, how: 'away', from: '2027-06-22T08:00', until: '2027-06-22T12:00', why: 'doctor'}, {t: 0, m: 1, how: 'off', from: '2027-06-23T00:00', until: '2027-06-26T00:00'}]}, batch));
  const list = await w.availability.list();
  assert.deepEqual(list.map(e => [e.how, e.allDay]), [['away', false], ['busy', false], ['off', true], ['away', false]]);
  assert.deepEqual(new Set(list.flatMap(Object.keys)), new Set(['how', 'from', 'until', 'allDay']));
  assert.doesNotMatch(readFileSync(join(w.folder, 'memory/availability.json'), 'utf8'), /cardio|marsh|hill|ada|loan|doctor|bank/i);
  await w.availability.note([{how: 'off', from: list[0].from - DAY / 2, until: list[0].until + DAY / 2, allDay: true, why: 'x'}]);
  w.later(20 * DAY);
  assert.deepEqual(await w.availability.list(), []);
});
