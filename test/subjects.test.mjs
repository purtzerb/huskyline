import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createSubjects} from '../src/subjects.mjs';

const DAY = 86_400_000;
const setUp = t => {
  const folder = mkdtempSync(join(tmpdir(), 'subjects-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const w = {folder, time: Date.parse('2026-12-26T18:32:00'), said: {}};
  w.subjects = createSubjects({folder, now: () => w.time, lastSaid: key => w.said[key] ?? 0});
  return w;
};

test('a name alone makes a subject, and the same name again is the one that is there', async t => {
  const {subjects} = setUp(t);
  const add = name => subjects.taps['subject-add']({name});
  assert.deepEqual(await Promise.all([add('Marketing'), add(' marketing '), add('Größe & Maß')]), [{id: 'subject:marketing'}, {id: 'subject:marketing'}, {id: 'subject:große-maß'}]);
  await assert.rejects(add('!!'), /letters/);
  await assert.rejects(subjects.write({id: 'sales', now: []}), /There are: Marketing/);
  assert.equal((await subjects.list()).length, 2);
});

test('it holds what belongs to it once, also what the lead only names in its talk, and keeps those pictures', async t => {
  const {subjects, folder} = setUp(t);
  const report = join(folder, 'Flyer.md');
  writeFileSync(report, '# The test');
  await subjects.write({name: 'Marketing', now: [{text: 'The spring flyer', line: '200 copies'}], add: ['idea:i-0000a1', {file: report, label: 'The flyer'}]});
  await subjects.mentioned('subject:marketing', 'See [[show:show-0000000a]], [[idea:i-0000a1]] and [[subject:marketing]]');
  await subjects.mentioned('request:r-0000a1', 'not a subject: [[idea:i-0000a2]]');
  const [{holds, now, nowAt}] = await subjects.list();
  assert.deepEqual(holds.map(h => h.thing ?? h.label), ['show:show-0000000a', 'The flyer', 'idea:i-0000a1']);
  assert.deepEqual([now, nowAt], [[{text: 'The spring flyer', line: '200 copies'}], Date.parse('2026-12-26T18:32:00')]);
  assert.ok((await subjects.holding()).has('show:show-0000000a'));
  await subjects.write({id: 'marketing', remove: ['idea:i-0000a1', report]});
  assert.equal((await subjects.list())[0].holds.length, 1);
  await assert.rejects(subjects.write({id: 'marketing', add: ['/etc/hosts']}), /\.md or \.txt/);
  assert.match((await subjects.named('marketing')).more[0], /show:show-0000000a/);
});

test('after 30 quiet days it sleeps, and wakes with the next word in it', async t => {
  const w = setUp(t);
  const sleeps = async () => (await w.subjects.list())[0].sleeps;
  await w.subjects.write({name: 'Marketing', now: ['The spring flyer']});
  w.time += 29 * DAY;
  assert.equal(await sleeps(), false);
  w.time += 2 * DAY;
  assert.equal(await sleeps(), true);
  w.said['subject:marketing'] = w.time;
  assert.equal(await sleeps(), false);
});
