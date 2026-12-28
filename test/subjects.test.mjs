import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createIdeas} from '../src/ideas.mjs';
import {createSubjects} from '../src/subjects.mjs';
import {createTalks} from '../src/talks.mjs';
import {createThings} from '../src/things.mjs';
import {world} from './helpers/leads-world.mjs';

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

test('blocks stand in the order the lead gives, each with its line, and what is empty is not there', async t => {
  const {subjects, folder} = setUp(t);
  const page = async () => (await subjects.taps.subject({id: 'subject:marketing'})).blocks;
  await subjects.write({name: 'Marketing', now: ['The spring flyer'], add: ['idea:i-0000a1']});
  assert.deepEqual((await page()).map(b => b.id), ['now', 'files'], 'nobody has arranged it yet');
  const worked = join(folder, 'worked.md');
  writeFileSync(worked, '# What worked\n- **Flyers** at the market');
  const arranged = [
    {kind: 'calendar', days: [{day: '2027-01-10', text: 'The second flyer'}, {day: '2026-12-26', time: '08:00', text: 'Printed'}, {day: '2026-12-28', time: '19:00', text: 'First numbers'}]},
    {kind: 'page', title: 'The map', url: 'http://localhost:4000/map/'}, {kind: 'pictures'}, {kind: 'text', title: 'What has worked', file: worked}, {kind: 'now'},
  ];
  await subjects.write({id: 'marketing', blocks: arranged});
  const blocks = await page();
  assert.deepEqual(blocks.map(b => [b.id, b.line]), [['calendar', 'Mon 7 PM: First numbers'], ['page-the-map', 'Tap to use it here'], ['text-what-has-worked', 'Flyers at the market'], ['now', 'The spring flyer']]);
  assert.deepEqual(blocks[0].items.map(d => Boolean(d.past)), [true, false, false]);
  const shaped = [{kind: 'page', title: 'The map', place: 'main', url: 'https://example.com/map', line: 'The map is ready to try.'}, {kind: 'calendar', title: 'Next', place: 'near', days: [{day: '2026-12-01', text: 'Printed'}]}, {kind: 'decide', place: 'near'}, {kind: 'now', place: 'near'}];
  await subjects.write({id: 'marketing', blocks: shaped});
  const {sentence, blocks: drawn} = await subjects.taps.subject({id: 'subject:marketing'});
  assert.deepEqual([sentence, drawn.map(b => [b.id, b.place])], ['The map is ready to try.', [['page-the-map', 'main'], ['calendar-next', undefined], ['now', 'near']]], 'near is only what matters now');
  assert.equal((await subjects.list())[0].line, 'The map is ready to try.');
  await assert.rejects(subjects.write({id: 'marketing', blocks: [shaped[0], {...shaped[0], title: 'x'}]}), /One block is "main"/);
  await subjects.write({id: 'marketing', blocks: arranged});
  rmSync(worked);
  assert.deepEqual((await page()).map(b => Boolean(b.problem)), [false, false, true, false], 'one that cannot be read hides no other');
  for (const [bad, why] of [[{kind: 'magic'}, /"blocks" is a list/], [{kind: 'page', title: 'x', url: 'http://example.com'}, /https/], [{kind: 'page', title: 'x', url: 'https://kim:secret@example.com'}, /without a password/], [{kind: 'calendar', days: [{day: 'Monday', text: 'x'}]}, /2027-01-04/], [{kind: 'now', html: '<b>'}, /has no "html"/]]) await assert.rejects(subjects.write({id: 'marketing', blocks: [bad]}), why);
  assert.equal((await page()).length, 4, 'a refused one changes nothing');
  await subjects.write({id: 'marketing', blocks: []});
  assert.deepEqual((await page()).map(b => b.id), ['now', 'files']);
});

/** Subjects beside the real ideas and talks, with a lead that takes every message at once. */
const together = async t => {
  const w = world(t);
  const folder = mkdtempSync(join(tmpdir(), 'subjects-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const lead = {send: async text => (out.push(text), {file: String(out.length)}), check: async () => 'taken'};
  const [out, things] = [[], createThings({folder, now: w.now})];
  const subjects = createSubjects({
    folder, now: w.now, lastSaid: key => talks.lastAt(key), record: key => things.one(key), needs: async () => [{id: 'need-0000000a', question: 'Which paper?'}, {id: 'need-0000000b', question: 'How many lanterns?'}],
    shows: async () => [{id: 'show-0000000a', title: 'The first lantern', at: w.now(), files: [{kind: 'picture', still: '/lantern.jpg'}], ofIdea: true}, {id: 'show-0000000b', title: 'The gate', at: w.now(), files: [{kind: 'film'}]}],
    ideas: {inSubjects: () => ideas.inSubjects(), goOn: (...of) => ideas.goOn(...of), goAlone: id => ideas.goAlone(id)},
  });
  const ideas = createIdeas({
    folder, now: w.now, projects: () => ['Cards', 'Pets', 'Huskyline'], leads: () => w.leads, said: w.work.said, lead, files: {root: '/ideas', list: async () => ({shows: []}), show: async () => ({id: 'show-0000000a'})},
    requests: {make: w.work.requestAdd, stand: w.work.ideaRequests, stop: w.work.requestStop},
    subjects: {on: true, make: subjects.makeFrom, said: key => talks.said(key), answered: key => talks.settled(key)},
  });
  const talks = createTalks({folder, now: w.now, ideas, things, lead, leads: () => w.leads, named: async key => ({title: key, ...(key.startsWith('subject:') && (await subjects.named(key.slice(8))))})});
  const POSITION = {stand: 'for', sure: 'very', why: 'People stay longer.', against: 'It is a lot of work.', change: 'Nobody comes.'};
  const later = async minutes => {
    w.minute += minutes;
    for (const _ of [1, 2]) for (const one of [ideas, talks]) await one.tick();
  };
  return {w, folder, subjects, ideas, talks, out, later, say: given => ideas.methods.ideaSay({from: w.mainChat.id, position: POSITION, ...given}, w.main), answer: given => talks.methods.thingSay({forYou: 'nothing', ...given}, w.main)};
};
const KEY = 'subject:lantern-walk';

test('a big idea goes on as a subject after its Go, with all that was said, decided and shown, and answers given in either place arrive', async t => {
  const s = await together(t);
  const {id} = await s.ideas.taps.add({text: 'Lantern walk: lights along the path', projects: ['Pets']});
  s.w.minute += 1;
  await s.say({id, text: 'How many lanterns?', size: 'big', files: [{file: '/lantern.png', label: 'The first lantern'}]});
  s.w.minute += 1;
  await s.ideas.taps.say({id, text: 'A hundred, all by hand'});
  s.w.minute += 1;
  await s.say({id, text: 'A hundred it is.', decided: [{text: 'A hundred lanterns', words: 'A hundred, all by hand'}]});
  await s.ideas.taps.yes({id});
  await s.ideas.tick();
  assert.equal((await s.subjects.list()).length, 0, 'a Go can still be taken back');
  await s.later(2);
  const [made] = await s.subjects.list();
  assert.deepEqual([made.id, made.name, made.from], [KEY, 'Lantern walk', [id]]);
  assert.equal((await s.ideas.one({id})).subject, KEY);

  s.w.minute += 1;
  await s.say({id, text: 'Going.', first: 'one tag', when: 'tonight'});
  s.w.minute += 1;
  await s.talks.taps['talk-say']({id: KEY, message: 'a'.repeat(12), text: 'And one for the gate?'});
  const texts = async () => (await s.talks.taps.talk({id: KEY})).talk.map(m => m.text);
  assert.deepEqual(await texts(), ['How many lanterns?', 'A hundred, all by hand', 'A hundred it is.', 'Go', 'Going.', 'And one for the gate?']);
  await s.later(1);
  assert.match(s.out.at(-1), /And one for the gate\?[\s\S]*goes on here[\s\S]*You: Going\./, 'the lead has what was said before');
  assert.match(readFileSync(join(s.folder, 'ideas', `${id}.md`), 'utf8'), /Said in subject:lantern-walk[\s\S]*And one for the gate\?/, 'and whoever builds it reads it too');

  s.w.minute += 1;
  await s.say({id, text: 'Yes, a small bell.'});
  const talk = await s.talks.taps.talk({id: KEY});
  assert.deepEqual([talk.talk.at(-1).text, talk.waits], ['Yes, a small bell.', false], 'an answer to the idea answers the subject');
  const {talks: [listed]} = await s.talks.taps['talk-list']();
  assert.deepEqual([listed.id, listed.unread > 0, listed.last.text], [KEY, true, 'Yes, a small bell.']);
  await s.talks.taps['talk-seen']({id: KEY, at: s.w.now()});
  assert.deepEqual((await s.talks.taps['talk-list']()).talks.map(x => [x.id, x.unread]), [[KEY, 0]], 'read in one place is read in both');

  s.w.minute += 1;
  await s.ideas.taps.say({id, text: 'Or two bells'});
  await s.later(1);
  assert.equal((await s.talks.taps.talk({id: KEY})).waits, true);
  await s.answer({id: KEY, text: 'Two.', decided: [{text: 'Two bells', words: 'two bells'}]});
  assert.equal((await s.ideas.one({id})).waits, false, 'an answer in the subject answers the idea');

  await s.subjects.write({id: 'lantern-walk', add: ['need:need-0000000b']});
  const {blocks} = await s.subjects.taps.subject({id: KEY});
  const of = Object.fromEntries(blocks.map(b => [b.id, b]));
  assert.deepEqual(of.decide.items, [{thing: 'need:need-0000000b', title: 'How many lanterns?'}]);
  assert.deepEqual(of.pictures.items.map(p => [p.thing, p.files?.[0].still]), [['show:show-0000000a', '/lantern.jpg']]);
  assert.deepEqual(of.decided.items.map(d => d.text), ['Two bells', 'A hundred lanterns.']);
  assert.deepEqual(of.files.items.map(f => f.thing), [`idea:${id}`]);
});

test('an idea joins a subject that is there, by a tap or by the lead, and can leave it again with nothing lost', async t => {
  const s = await together(t);
  await s.subjects.write({name: 'Lantern walk', now: ['The map']});
  await s.talks.taps['talk-say']({id: KEY, message: 'a'.repeat(12), text: 'First words here'});
  const {id} = await s.ideas.taps.add({text: 'Lantern walk', projects: ['Pets']});
  s.w.minute += 1;
  await s.ideas.taps.say({id, text: 'Words at the idea'});
  assert.deepEqual(await s.ideas.taps.subject({id}), {id, subject: KEY});
  await s.ideas.taps.subject({id});
  assert.deepEqual([(await s.subjects.list()).length, (await s.talks.taps.talk({id: KEY})).talk.map(m => m.text)], [1, ['First words here', 'Words at the idea']]);
  assert.deepEqual((await s.subjects.write({id: 'lantern-walk', from: []})).from, undefined);
  assert.deepEqual([(await s.talks.taps.talk({id: KEY})).talk.map(m => m.text), (await s.ideas.one({id})).talk.map(m => m.text)], [['First words here'], ['Words at the idea']]);
  await s.subjects.write({id: 'lantern-walk', from: id});
  assert.equal((await s.talks.taps.talk({id: KEY})).talk.length, 2);
  await assert.rejects(s.subjects.write({id: 'lantern-walk', from: [id, 'i-ffffff']}), /There is no idea/);
});
