import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createRecords, PAGE_MOST} from '../src/records.mjs';
import {mistakesCheck} from '../src/routine-checks.mjs';

const setup = () => {
  const folder = mkdtempSync(join(tmpdir(), 'records-'));
  const clock = {now: Date.parse('2027-01-05T10:00:00')};
  const projects = () => [{name: 'Walnut', folders: ['/code/walnut']}, {name: 'ORB', folders: ['/code/orb']}];
  return {folder, clock, records: createRecords({folder, projects, now: () => clock.now})};
};

test('the same mistake is counted, the most frequent comes first, and the lead hears of one at three', async () => {
  const {records} = setup();
  await records.mistake({what: 'Ran the whole test suite for one change', where: 'walnutApp'});
  const first = await records.mistake({what: 'Piped test output into tail', where: 'web-api'});
  const again = await records.mistake({what: 'piped  test output into `tail`.', where: 'orb-admin'});
  assert.deepEqual([again.id, again.count], [first.id, 2]);
  const check = mistakesCheck(records.mistakes);
  assert.deepEqual((await check()).events, []);
  await records.mistake({id: first.id});
  const {mistakes} = await records.mistake();
  assert.deepEqual(mistakes.map(m => m.count), [3, 1]);
  assert.deepEqual(mistakes[0].where, ['orb-admin', 'web-api']);
  const {events} = await check();
  assert.deepEqual(events.map(e => e.key), [`mistake:${first.id}`]);
  assert.match(events[0].text, /3 times/);
  // Other words for it are pointed to, not merged by guessing.
  assert.equal((await records.mistake({what: 'Test output was piped to tail', where: 'x'})).alike[0].id, first.id);
});

test('counts made at the same moment are all kept', async () => {
  const {records} = setup();
  await Promise.all(Array.from({length: 5}, () => records.mistake({what: 'Forgot the why line', where: 'huskyline'})));
  assert.equal((await records.mistakes())[0].count, 5);
});

test('a handover page is at most 2,000 characters, and a refused one leaves the old page', async () => {
  const {records} = setup();
  const full = 'x '.repeat(PAGE_MOST / 2 - 1) + 'ok';
  assert.equal((await records.handover({project: 'walnut', text: full})).characters, PAGE_MOST);
  await assert.rejects(records.handover({project: 'Walnut', text: `${full}y`}), /2001 characters/);
  await assert.rejects(records.handover({project: 'Nothing', text: 'a'}), /one of: Walnut, ORB/);
  assert.equal((await records.handover({project: 'Walnut'})).text, full);
});

test('secrets and customer data are refused everywhere and never written', async () => {
  const {records} = setup();
  const unsafe = [`Deploys use token=ghp_${'abcdefghijklmnop'}1234567890`, 'The customer is jane.doe@example.com', 'Admin password is hunter2secret'];
  for (const bad of unsafe) {
    await assert.rejects(records.handover({project: 'ORB', text: `Going on\n${bad}`}), /line 2/, bad);
    await assert.rejects(records.mistake({what: bad, where: 'x'}), /secret or private/, bad);
    await assert.rejects(records.mistake({what: 'Fine', where: bad.slice(0, 100)}), /secret or private/, bad);
    await assert.rejects(records.decide({project: 'ORB', title: 'T', what: 'W', why: bad, who: 'Kim', ends: []}), /secret or private/, bad);
  }
  assert.deepEqual(await records.handover(), {pages: []});
  assert.deepEqual(await records.mistake(), {mistakes: []});
  assert.deepEqual(await records.decisions({all: true}), {decisions: []});
});

test('a decision is replaced by a newer one, never rewritten, and only the newest can be replaced', async () => {
  const {records} = setup();
  const page = {project: 'Walnut', title: 'Release path', what: 'Release only with the scripts', why: 'Hand deploys broke production', who: 'Kim', date: '2026-12-22', ends: []};
  const {id: old} = await records.decide(page);
  assert.deepEqual(await records.decide({...page, why: 'Another why'}), {id: old, already: true});
  const {id: newer} = await records.decide({...page, what: 'Scripts run from CI', date: '2027-01-05', replaces: old});
  await assert.rejects(records.decide({...page, what: 'Third way', replaces: old}), /already replaced by/);
  await assert.rejects(records.decide({...page, what: 'Third way', replaces: 'dec-00000000'}), /No decision/);
  const kept = await records.decisions({id: old});
  assert.deepEqual([kept.why, kept.replacedBy], ['Hand deploys broke production', newer]);
  assert.deepEqual((await records.decisions()).decisions.map(d => d.id), [newer]);
  assert.deepEqual((await records.decisions({find: 'release HAND broke'})).decisions.map(d => d.id), [newer, old]);
  assert.deepEqual((await records.decisions({project: 'ORB'})).decisions, []);
});

test('one decision for every project takes the place of the same one kept twice', async () => {
  const {records} = setup();
  const page = {title: 'Staging', what: 'Needs no question', why: 'It piled up', who: 'Kim', ends: []};
  const ids = [];
  for (const project of ['Walnut', 'ORB']) ids.push((await records.decide({...page, project})).id);
  const {id} = await records.decide({...page, project: 'all', replaces: ids});
  for (const project of ['Walnut', 'ORB']) assert.deepEqual((await records.decisions({project})).decisions.map(d => d.id), [id]);
  assert.equal((await records.decisions({id: ids[1]})).replacedBy, id);
  await assert.rejects(records.handover({project: 'All', text: 'x'}), /one of: Walnut, ORB/);
});

test('a decision must say which wordings it ends, and none that would find the decision itself', async () => {
  const {records} = setup();
  const page = {project: 'ORB', title: 'Errors go to PostHog', what: 'Nobody looks at the old monitor', why: 'Kim said so', who: 'Kim'};
  await assert.rejects(records.decide(page), /Say in "ends"/);
  await assert.rejects(records.decide({...page, ends: ['monitor']}), /one word/);
  await assert.rejects(records.decide({...page, ends: ['at the old … monitor', 'looks at the OLD monitor']}), /what the decision itself says/);
  const {id} = await records.decide({...page, ends: ['check the monitor']});
  assert.deepEqual((await records.decide({id, ends: ['monitor … dashboard', 'check the monitor']})).ends, ['check the monitor', 'monitor … dashboard']);
  assert.equal((await records.decisions()).decisions.length, 1);
});
