import './setup.mjs';
import assert from 'node:assert/strict';
import {copyFileSync, readFileSync, realpathSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {createIdeas} from '../src/ideas.mjs';
import {FAKE, FAKE_OWNER} from './fixtures/pane-answers.mjs';
import {noTern, openPane} from './helpers/pane.mjs';

/**
 * The ways one idea can go, each on a phone with the real server from the wall to the end, and with how many taps. `SHOTS` is a
 * folder for a picture of what stands there afterwards.
 */
const rest = ms => new Promise(done => setTimeout(done, ms));
const MAIN = {id: 'main', name: 'Main', projects: null};
const SKETCH = '```svg\n<svg viewBox="0 0 320 200"><circle cx="110" cy="100" r="50" fill="var(--c3)"/><circle cx="220" cy="100" r="50" fill="var(--c2)"/></svg>\n```';
const POSITION = {stand: 'for', sure: 'fairly', why: 'People show their gnomes to everybody.', against: 'They laugh once and are gone.', change: 'Nobody shares one in two weeks.'};

/** Two of them are being built and have an answer. */
const MANY = ['trying', 'trying', ...Array(8).fill('trying'), ...Array(8).fill('new'), 'later', 'later', 'live', 'live', 'no', 'no'].map((stage, i) => ({
  ...FAKE.ideas.ideas[1], id: `i-${String(i + 1).padStart(6, '0')}`, title: `Idea ${i + 1}.`, stage, against: false, forYou: stage === 'new', at: Date.now() - i * 60_000, ...(i < 2 && {yours: true, answered: true, unread: 1}),
}));

/** The same ideas file as the server's, written by the lead between two taps. */
const leadOf = folder => {
  const {methods} = createIdeas({
    folder, projects: () => ['Pets', 'Cards'], leads: () => [MAIN], said: async ({words}) => ({text: words, at: Date.now()}), levelOf: async () => 'ask',
    lead: {send: async () => null, check: async () => 'taken'}, requests: {make: async () => 'r-000001', stand: async () => [], stop: async () => []},
    files: {root: folder, show: async () => null, list: async () => ({shows: []})},
  });
  return Object.fromEntries(['idea', 'ideaSay'].map(name => [name, given => methods[name]({from: 'chat', ...given}, MAIN)]));
};

/** The pane looks every few seconds by itself, and on a busy Mac one answer can come too late for it. */
const newAnswer = async pane => {
  const look = async () => (await pane.tell('wait 5000'), pane.shows('New answer 1'));
  await look().catch(look);
};

const start = async t => {
  let id;
  const pane = await openPane(t, 'ideas', {
    phone: true, config: {me: {name: 'Kim'}, areas: [{name: 'Pets', folders: [], repos: []}, {name: 'Cards', folders: [], repos: []}]},
    prepare: async dir => ({id} = await leadOf(dir).idea({title: 'A gnome that waves', projects: ['Pets'], brief: 'Pick a color and a hat, and the gnome waves at the gate.', cover: SKETCH, step: 'Six gnomes, made by hand.', position: POSITION, pattern: 'with'})),
  });
  await pane.shows('A gnome that waves');
  await pane.tell('wait 600');
  let taps = 0;
  const tap = async text => {
    await rest(500);
    await pane.tell('wait 400');
    await pane.reach(() => pane.until(async () => (await pane.tell('tree .sf-button')).nodes.filter(n => n.text?.replace(/^[♡♥] /, '') === text).at(-1), `a button “${text}”`));
    taps += 1;
  };
  const press = async key => {
    await rest(500);
    await pane.tell('wait 400');
    await pane.press(key);
    taps += 1;
  };
  return {
    ...pane, id, lead: leadOf(realpathSync(pane.dir)), tap, press, opened: () => press(`${id}.all.text.head.title`),
    /** Back to the wall. The server has written that down before the lead of this test writes into the same file. */
    leaves: async () => {
      const from = Date.now();
      await press('back');
      await pane.until(() => JSON.parse(readFileSync(join(pane.dir, 'ideas.json'), 'utf8')).ideas[id].seenAt >= from, 'they have read it');
    },
    unfold: async () => {
      await rest(700);
      await pane.tell(`touch tap 1 ${(await pane.tell(`tree [data-id$='fold-idea-more-${id}'] > .sf-section-head`)).nodes[0].rect.slice(0, 2).map(n => Math.round(n + 14)).join(' ')}`);
      taps += 1;
    },
    write: async text => {
      await pane.until(async () => (await pane.tell('tree .ph-typing')).nodes.length > 0, 'ready to write');
      await rest(400);
      await pane.tell(`type "${text}"`);
      await pane.shows(text);
    },
    all: () => JSON.parse(readFileSync(join(pane.dir, 'ideas.json'), 'utf8')).ideas,
    end: async (name, most) => {
      await rest(900);
      await pane.tell('wait 900');
      if (process.env.SHOTS) copyFileSync((await pane.tell('shot x')).png, join(process.env.SHOTS, `${name}.png`));
      assert.equal(taps, most, 'taps');
    },
  };
};

test('1: no at once', {skip: noTern}, async t => {
  const s = await start(t);
  await s.opened();
  await s.tap('No thanks');
  await s.shows('Now in No thanks: A gnome that waves');
  await s.shows('Too much work');
  await s.end('flow-1', 2);
  assert.deepEqual([s.all()[s.id].stage, s.all()[s.id].requests], ['no', []]);
});

test('2: a word about it, an answer, and still no, with why', {skip: noTern}, async t => {
  const s = await start(t);
  await s.opened();
  await s.press(`field-idea-${s.id}`);
  await s.write('Who would use this twice?');
  await s.press('say.row.send');
  await s.until(() => s.all()[s.id].talk.length === 1, 'it is said');
  await s.leaves();
  await s.lead.ideaSay({id: s.id, text: 'Hardly anybody, I fear. It brings people in, it does not keep them.'});
  await newAnswer(s);
  await s.opened();
  await s.press(`field-idea-${s.id}`);
  await s.write('Then it is not worth it');
  await s.tap('No, and …');
  await s.shows('Now in No thanks: A gnome that waves');
  await s.end('flow-2', 7);
  const one = s.all()[s.id];
  assert.deepEqual([one.stage, one.choices.at(-1).why, one.talk.at(-1).text], ['no', 'Then it is not worth it', 'Then it is not worth it']);
});

test('3: talked about, then go with what has to change; it says since when and what comes first, and Stop asks once', {skip: noTern}, async t => {
  const s = await start(t);
  await s.opened();
  await s.press(`field-idea-${s.id}`);
  await s.write('Cats too?');
  await s.press('say.row.send');
  await s.until(() => s.all()[s.id].talk.length === 1, 'it is said');
  await s.leaves();
  await s.lead.ideaSay({id: s.id, text: 'Yes, the same six looks.'});
  await newAnswer(s);
  await s.opened();
  await s.press(`field-idea-${s.id}`);
  await s.write('Cats first, and no free text');
  await s.tap('Go, and …');
  await s.shows('Now in Being built: A gnome that waves');
  await s.shows('Going since');
  await s.lead.ideaSay({id: s.id, text: 'I begin with the cats.', first: 'twelve pictures', when: 'tonight'});
  await s.shows('First: twelve pictures, tonight.');
  await s.press('back');
  await s.shows('First: twelve pictures, tonight.');
  await s.end('flow-3', 8);
  assert.deepEqual([s.all()[s.id].stage, s.all()[s.id].talk.find(e => e.yes).along], ['yes', 'Cats first, and no free text']);
});

test('4: go at once, and taken back as long as nobody was told', {skip: noTern}, async t => {
  const s = await start(t);
  await s.opened();
  await s.tap('Go');
  await s.shows('Now in Being built: A gnome that waves');
  await s.shows('Going since');
  await s.end('flow-4', 2);
  assert.equal(s.all()[s.id].stage, 'yes');
  await s.tap('Undo');
  await s.until(() => s.all()[s.id].stage === 'new', 'it is an idea again');
});

test('5: not this one, but it gives another idea, which takes the talk along; then one quiet question about the old one', {skip: noTern}, async t => {
  const s = await start(t);
  await s.press(`${s.id}.all.text.head.more`);
  await s.unfold();
  await s.tap('This gives me another idea');
  await s.write('Cut out a gnome of your own');
  await s.press('spark.row.send');
  await s.shows('is an idea of its own now');
  await s.shows('And this one?');
  await s.end('flow-5', 4);
  const made = Object.values(s.all()).find(i => i.origin);
  assert.deepEqual([made.words[0].text, made.origin.id, made.links, s.all()[s.id].stage], ['Cut out a gnome of your own', s.id, [{to: s.id, kind: 'grew'}], 'new']);
  await s.tap('Later');
  await s.until(() => s.all()[s.id].stage === 'later', 'the old one is put off');
});

test('moving: from the three dots or a long press, each chip and group with the same number, taken back, and the row slides', {skip: noTern}, async t => {
  const s = await start(t);
  const more = `${s.id}.all.text.head.more`;
  const stage = is => s.until(() => s.all()[s.id].stage === is, `it is in ${is}`);
  const chips = async () => (await s.tell("tree [data-role='huskyline.states'] .sf-button")).nodes;
  const names = async () => (await chips()).map(n => n.text);
  assert.deepEqual(await names(), ['All 1', 'New 1']);
  await s.press(more);
  await s.shows('No thanks');
  const places = (await s.tell("tree [data-role='huskyline.goes'] .sf-button")).nodes;
  assert.deepEqual(places.map(n => n.text), ['Go', 'Later', 'Done', 'No thanks']);
  assert.equal(new Set(places.map(n => Math.round(n.rect[2]))).size, 1, 'all alike');
  assert.ok(!(await s.drawn()).includes('It belongs to'), 'the rest is folded');
  await s.tap('Done');
  await stage('live');
  await s.shows('Now in Done: A gnome that waves');
  await s.shows('Done 1');
  await s.tap('Undo');
  await stage('new');
  await s.shows('New 1');
  // A long press offers the same places.
  await rest(700);
  const [x, y] = (await s.tell(`tree [data-id$='${s.id}.all.text.last']`)).nodes[0].rect;
  await s.tell(`touch down 1 ${Math.round(x + 40)} ${Math.round(y + 8)}`);
  await rest(900);
  await s.tell('wait 900');
  await s.tell(`touch up 1 ${Math.round(x + 40)} ${Math.round(y + 8)}`);
  await s.shows('Go');
  if (process.env.SHOTS) copyFileSync((await s.tell('shot x')).png, join(process.env.SHOTS, 'hold.png'));
  const at = await s.until(async () => (await s.tell('tree *')).nodes.findLast(n => n.text === 'No thanks'), 'No thanks is offered');
  await s.hit(at.rect);
  await stage('no');
  await s.shows('No thanks 1');
});

test('while they only read, the wall is not sent to the pane again, also with a field for photos on the page', {skip: noTern}, async t => {
  const s = await start(t);
  await s.opened();
  await s.until(() => s.replies('/along/look').length > 0, 'it asks what goes along');
  await rest(500);
  const before = s.replies('ideas').length;
  await s.until(async () => (await s.tell('wait 4000'), s.replies('ideas').length > before + 1), 'it looks again');
  // Once at first, and once after it was marked as read. The rest had nothing new.
  assert.equal(s.replies('ideas').filter(status => status === 200).length, 2, `${s.replies('ideas')}`);
});

test('an idea with an answer stands under New answer alone; coming back, chip, place and order are as they were, and the chips slide', {skip: noTern}, async t => {
  const pane = await openPane(t, 'ideas', {phone: true, seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER, ideas: {...FAKE.ideas, ideas: MANY}}).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
  await pane.shows('Idea 1.');
  await pane.tell('wait 900');
  const chips = async () => (await pane.tell("tree [data-role='huskyline.states'] .sf-button")).nodes;
  assert.deepEqual((await chips()).map(n => n.text), ['All 24', 'New answer 2', 'Being built 8', 'New 8', 'Later 2', 'Done 2', 'No thanks 2']);
  const slide = async (from, to) => {
    const y = Math.round((await chips())[0].rect[1] + 20);
    for (const line of [`touch down 1 ${from} ${y}`, `touch move 1 ${to} ${y} steps 8`, `touch up 1 ${to} ${y}`, 'wait 1500']) await pane.tell(line);
  };
  const last = async () => (await chips()).at(-1).rect;
  assert.ok((await last())[0] > 390, 'not all of them fit');
  await slide(340, 40);
  await slide(340, 40);
  const [x, , w] = await last();
  assert.ok(x > 0 && x + w <= 390, `slid into sight: ${x}`);
  await pane.shows('Idea 1.');
  await slide(40, 340);
  await slide(40, 340);
  await pane.press('s-built');
  const tiles = async () => (await pane.tell("tree [data-role='huskyline.tile']")).nodes;
  await pane.until(async () => !(await pane.drawn()).includes('Idea 1.'), 'only those being built');
  await rest(500);
  for (const line of ['touch down 1 200 600', 'touch move 1 200 300 steps 8', 'touch up 1 200 300', 'wait 2500']) await pane.tell(line);
  const where = async () => (await tiles()).map(n => Math.round(n.rect[1]));
  const before = await where();
  const [left, top] = (await tiles()).find(n => n.rect[1] > 250).rect;
  await pane.tell(`touch tap 1 ${Math.round(left + 60)} ${Math.round(top + 50)}`);
  await pane.press('back');
  await pane.until(async () => (await tiles()).length > 0, 'the wall is back');
  await pane.tell('wait 1500');
  assert.deepEqual(await where(), before);
  assert.equal((await pane.tell("tree [data-id$='s-built']")).nodes[0].class.split(' ').includes('on'), true, 'the same chip');
  // Whoever likes it goes through those that wait one by one.
  await pane.press('states.all');
  await pane.shows('Idea 1.');
  await rest(700);
  await pane.press('head.through');
  // A finger on a page that still moves only stops it.
  await pane.tell('wait 1500');
  if (!(await pane.drawn()).includes('Next: ')) await pane.press('head.through');
  await pane.shows('Next: ');
});
