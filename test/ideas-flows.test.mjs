import './setup.mjs';
import assert from 'node:assert/strict';
import {copyFileSync, readFileSync, realpathSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {createIdeas} from '../src/ideas.mjs';
import {noTern, openPane} from './helpers/pane.mjs';

/**
 * The ways one idea can go, each on a phone with the real server from the wall to the end, and with how many taps. `SHOTS` is a
 * folder for a picture of what stands there afterwards.
 */
const rest = ms => new Promise(done => setTimeout(done, ms));
const MAIN = {id: 'main', name: 'Main', projects: null};
const SKETCH = '```svg\n<svg viewBox="0 0 320 200"><circle cx="110" cy="100" r="50" fill="var(--c3)"/><circle cx="220" cy="100" r="50" fill="var(--c2)"/></svg>\n```';
const POSITION = {stand: 'for', sure: 'fairly', why: 'People show their gnomes to everybody.', against: 'They laugh once and are gone.', change: 'Nobody shares one in two weeks.'};

/** The same ideas file as the server's, written by the lead between two taps. */
const leadOf = folder => {
  const {methods} = createIdeas({
    folder, projects: () => ['Pets', 'Cards'], leads: () => [MAIN], said: async ({words}) => ({text: words, at: Date.now()}), levelOf: async () => 'ask',
    lead: {send: async () => null, check: async () => 'taken'}, requests: {make: async () => 'r-000001', stand: async () => [], stop: async () => []},
    files: {root: folder, show: async () => null, list: async () => ({shows: []})},
  });
  return Object.fromEntries(['idea', 'ideaSay'].map(name => [name, given => methods[name]({from: 'chat', ...given}, MAIN)]));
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
    ...pane, id, lead: leadOf(realpathSync(pane.dir)), tap, press, opened: () => press(`${id}.all.in.text.title`),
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
  await s.shows('Put away: A gnome that waves');
  await s.shows('Too much work');
  await s.end('flow-1', 2);
  assert.deepEqual([s.all()[s.id].stage, s.all()[s.id].requests], ['no', []]);
});

test('2: a word about it, an answer, and still no, with why', {skip: noTern}, async t => {
  const s = await start(t);
  await s.tap('Say something');
  await s.write('Who would use this twice?');
  await s.press('all.write.row.send');
  await s.shows('Got it. The lead looks into it');
  await s.lead.ideaSay({id: s.id, text: 'Hardly anybody, I fear. It brings people in, it does not keep them.'});
  // The pane looks every few seconds by itself.
  await rest(5000);
  await s.shows('The lead answered you');
  await s.opened();
  await s.press(`field-idea-${s.id}`);
  await s.write('Then it is not worth it');
  await s.tap('No, and …');
  await s.shows('Put away: A gnome that waves');
  await s.end('flow-2', 5);
  const one = s.all()[s.id];
  assert.deepEqual([one.stage, one.choices.at(-1).why, one.talk.at(-1).text], ['no', 'Then it is not worth it', 'Then it is not worth it']);
});

test('3: talked about, then go with what has to change; it says since when and what comes first, and Stop asks once', {skip: noTern}, async t => {
  const s = await start(t);
  await s.tap('Say something');
  await s.write('Cats too?');
  await s.press('all.write.row.send');
  await s.shows('Got it. The lead looks into it');
  await s.lead.ideaSay({id: s.id, text: 'Yes, the same six looks.'});
  // The pane looks every few seconds by itself.
  await rest(5000);
  await s.shows('The lead answered you');
  await s.opened();
  await s.press(`field-idea-${s.id}`);
  await s.write('Cats first, and no free text');
  await s.tap('Go, and …');
  await s.shows('You said go: A gnome that waves');
  await s.shows('Going since');
  await s.lead.ideaSay({id: s.id, text: 'I begin with the cats.', first: 'twelve pictures', when: 'tonight'});
  await s.shows('First: twelve pictures, tonight.');
  await s.press('back');
  await s.shows('First: twelve pictures, tonight.');
  await s.end('flow-3', 6);
  assert.deepEqual([s.all()[s.id].stage, s.all()[s.id].talk.find(e => e.yes).along], ['yes', 'Cats first, and no free text']);
});

test('4: go at once, and taken back as long as nobody was told', {skip: noTern}, async t => {
  const s = await start(t);
  await s.opened();
  await s.tap('Go');
  await s.shows('You said go: A gnome that waves');
  await s.shows('Going since');
  await s.end('flow-4', 2);
  assert.equal(s.all()[s.id].stage, 'yes');
  await s.tap('Undo');
  await s.until(() => s.all()[s.id].stage === 'new', 'it is an idea again');
});

test('5: not this one, but it gives another idea, which takes the talk along; then one quiet question about the old one', {skip: noTern}, async t => {
  const s = await start(t);
  await s.tap('More');
  await s.tap('This gives me another idea');
  await s.write('Cut out a gnome of your own');
  await s.press('spark.row.send');
  await s.shows('is an idea of its own now');
  await s.shows('And this one?');
  await s.end('flow-5', 3);
  const made = Object.values(s.all()).find(i => i.origin);
  assert.deepEqual([made.words[0].text, made.origin.id, made.links, s.all()[s.id].stage], ['Cut out a gnome of your own', s.id, [{to: s.id, kind: 'grew'}], 'new']);
  await s.tap('Later');
  await s.until(() => s.all()[s.id].stage === 'later', 'the old one is put off');
});
