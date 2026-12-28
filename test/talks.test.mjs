import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {MAIN} from '../src/lead.mjs';
import {handedOver, listen, sendToLead, takeMessages} from '../src/talk.mjs';
import {createTalks} from '../src/talks.mjs';
import {createThings} from '../src/things.mjs';
import {OWNER} from '../src/util.mjs';

const THINGS = {
  'request:r-0000a1': {title: 'Larger photos', project: 'Walnut', line: 'Being built'},
  'need:need-0000000a': {title: 'Release the update?', project: 'Walnut'},
  'todo:Walnut|Mend the [old] fence': {title: 'Mend the [old] fence', project: 'Walnut'},
  'release:Walnut:a': {title: 'Version 1.6', project: 'Walnut'},
  'show:show-0000000a': {title: 'Before and after'},
};
const KEY = 'request:r-0000a1';

const world = t => {
  const folder = mkdtempSync(join(tmpdir(), 'talks-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const w = {folder, time: Date.parse('2026-12-26T18:32:00'), sent: [], state: 'taken', open: true, n: 0};
  const now = () => w.time;
  const ideas = {
    one: async ({id}) => ({id, title: 'A map', line: 'Being talked about', waits: false, seenAt: 0, talk: [{id: 't-1', by: 'owner', text: 'at night, please', at: w.time - 1000}]}),
    taps: {say: async given => (w.idea = given), seen: async given => given}, unheard: async () => [], inSubjects: async () => new Map(), methods: {ideaSay: async given => (w.ideaSaid = given)},
  };
  w.start = () => {
    w.things = createThings({folder, now});
    w.talks = createTalks({
      folder, now, ideas, things: w.things,
      named: async key => THINGS[key] ?? Promise.reject(new Error(`There is no ${key}`)),
      lead: w.lead ?? {send: async (text, how) => (w.open ? (w.sent.push({text, how}), {chat: 'lead', file: `/m${w.sent.length}`}) : null), check: async () => w.state},
    });
  };
  w.start();
  w.message = () => (++w.n).toString(16).padStart(12, '0');
  w.says = (text, id = KEY) => w.talks.taps['talk-say']({id, message: w.message(), text});
  w.later = async (ms = 5000) => ((w.time += ms), await w.talks.tick());
  w.answers = given => w.talks.methods.thingSay({from: 'x', id: KEY, ...given}, MAIN);
  w.talk = (id = KEY) => w.talks.taps.talk({id});
  return w;
};

test('what is said on a thing stays there in order, with its time, for every kind, also after a restart', async t => {
  const w = world(t);
  for (const id of Object.keys(THINGS)) {
    await w.says('  How far is it?\nI am curious.  ', id);
    await w.later();
    await w.answers({id, text: 'Nearly done.', forYou: 'nothing'});
  }
  w.start();
  for (const id of Object.keys(THINGS)) {
    const {title, talk, waits} = await w.talk(id);
    assert.deepEqual([title, talk.map(m => [m.by, m.text]), waits], [THINGS[id].title, [['owner', 'How far is it?\nI am curious.'], ['lead', 'Nearly done.']], false]);
    assert.ok(talk[0].at < talk[1].at);
  }
  assert.equal(w.sent.length, Object.keys(THINGS).length);
  await assert.rejects(w.says('x', 'request:r-ffffff'), /There is no request:r-ffffff/);
});

test('the lead hears it once and quietly, with what was said and decided before, and that it permits nothing', async t => {
  const w = world(t);
  const message = w.message();
  for (const _ of [1, 2]) await w.talks.taps['talk-say']({id: KEY, message, text: 'Blue it is, two coats'});
  await w.says('and hurry');
  await w.talks.tick();
  assert.equal(w.sent.length, 0, 'they may still be writing');
  await w.later();
  assert.equal(w.sent.length, 1);
  const [{text, how}] = w.sent;
  assert.equal(how.quiet, true);
  assert.match(text, /in the talk of the request “Larger photos” \(request:r-0000a1\).*permits no release/);
  assert.match(text, /“Blue it is, two coats”\n- \w+: “and hurry”/);
  await w.answers({text: 'Done.', forYou: 'nothing', decided: [{text: 'Blue', words: 'blue it is'}], stands: 'The color is chosen'});
  await w.says('when?');
  await w.later();
  assert.match(w.sent[1].text, /The color is chosen[\s\S]*Blue “blue it is”[\s\S]*talk before that:[\s\S]*You: Done\./);
  assert.equal(w.sent[1].text.match(/“when\?”/g).length, 1);
});

test('what is decided in the talk of a thing reaches the main chat, and the other way round', async t => {
  const w = world(t);
  await w.says('Blue it is');
  await w.answers({decided: [{text: 'Blue', words: 'Blue it is'}], done: true});
  assert.match(w.things.update({chat: 'main', main: true}), /request:r-0000a1 “Larger photos”.*Decided .*: Blue/);
  w.time += 60_000;
  w.things.heard({chat: 'main', main: true, text: `[[${KEY}]] make it green after all`});
  w.things.note({id: KEY, decided: [{text: 'Green', words: 'make it green after all', replaces: w.things.one(KEY).decided[0].id}]}, {chat: 'main', main: true});
  const {decided} = await w.talk();
  assert.deepEqual(decided.map(d => [d.text, d.words]), [['Green', 'make it green after all']]);
  await w.says('which color now?');
  await w.later();
  assert.match(w.sent.at(-1).text, /Decided \(d-\w+\): Green/);
  await assert.rejects(w.answers({text: 'Red then', forYou: 'nothing', decided: [{text: 'Red', words: 'red please'}]}), new RegExp(`${OWNER} did not write`));
  assert.equal((await w.talk()).talk.at(-1).text, 'which color now?', 'nothing is said of what was not kept');
});

test('nothing is lost while the lead is closed, and what it never read is sent again', async t => {
  const w = world(t);
  w.open = false;
  await w.says('Hello?');
  await w.later(120_000);
  assert.deepEqual([(await w.talk()).held, w.sent.length], [true, 0]);
  w.start();
  w.open = true;
  await w.later();
  assert.equal(w.sent.length, 1);
  w.state = 'lost';
  await w.later();
  assert.equal(w.sent.length, 2);
  w.state = 'taken';
  await w.later();
  await w.later();
  assert.equal(w.sent.length, 2);
  await w.later(31 * 60_000);
  assert.match(w.sent[2].text, new RegExp(`${OWNER} has waited 3\\d minutes`));
  await w.later(31 * 60_000);
  assert.equal(w.sent.length, 3, 'once');
});

test('an answer does not count for what came after it was begun', async t => {
  const w = world(t);
  await w.says('First');
  await w.later();
  await w.later();
  await w.says('Second');
  await w.answers({text: 'To the first', forYou: 'nothing'});
  assert.equal((await w.talk()).waits, true);
  assert.deepEqual(w.talks.waiting().map(x => x.title), ['Larger photos']);
  await w.later();
  assert.match(w.sent.at(-1).text, /“Second”/);
});

test('an answer is new until it was on the screen', async t => {
  const w = world(t);
  await w.says('Hi');
  await w.later();
  await w.answers({text: 'Hello', forYou: 'nothing'});
  const at = w.time;
  w.time += 1000;
  await w.answers({text: 'And one more thing', forYou: 'nothing'});
  const unread = async () => (await w.talks.taps['talk-list']()).talks[0].unread;
  assert.equal(await unread(), 2);
  await w.talks.taps['talk-seen']({id: KEY, at});
  assert.equal(await unread(), 1);
});

test('an idea keeps the one talk it has, with its decisions in the same record', async t => {
  const w = world(t);
  await w.says('at night, please', 'idea:i-0000a1');
  assert.deepEqual(w.idea, {id: 'i-0000a1', text: 'at night, please'});
  await w.answers({id: 'idea:i-0000a1', text: 'Good', decided: [{text: 'At night', words: 'at night'}]});
  assert.equal(w.ideaSaid.id, 'i-0000a1');
  const {talk, decided} = await w.talk('idea:i-0000a1');
  assert.deepEqual([talk.length, decided[0].text, (await w.talks.taps['talk-list']()).talks.length], [1, 'At night', 0]);
});

test('a damaged talk stops only itself and is not written over', async t => {
  const w = world(t);
  await w.says('One');
  await w.says('Two', 'release:Walnut:a');
  const file = join(w.folder, 'talks', readdirSync(join(w.folder, 'talks')).find(n => n.startsWith('request-')));
  writeFileSync(file, '{"key":');
  w.start();
  await assert.rejects(w.says('Three'), /cannot be read/);
  await assert.rejects(w.talk(), /cannot be read/);
  assert.equal(readFileSync(file, 'utf8'), '{"key":');
  assert.equal((await w.talk('release:Walnut:a')).talk.length, 1);
});

test('through the lead chat\'s own inbox a talk arrives as a message the chat does not draw', async t => {
  const w = world(t);
  const inbox = join(w.folder, 'inbox');
  mkdirSync(inbox);
  await listen('lead-1', inbox);
  const chat = {id: 'lead-1'};
  w.lead = {send: (text, how) => sendToLead(text, {...how, lead: undefined, chat, inbox}), check: sent => handedOver(sent, inbox)};
  w.start();
  await w.says('Hello');
  await w.later();
  await sendToLead('Something else', {chat, inbox});
  const got = await takeMessages('lead-1', inbox);
  assert.deepEqual(got.map(m => m.quiet).sort(), [false, true]);
  await w.answers({text: 'Hi', forYou: 'nothing'});
  assert.equal((await w.talk()).waits, false);
});

test('“Looks good” is written down as decided and told once as a judgement and no yes, after the time to take it back', async t => {
  const w = world(t);
  const id = 'show:show-0000000a';
  const [taken, kept] = [w.message(), w.message()];
  await w.talks.judge(id, taken);
  await w.later(9000);
  assert.deepEqual([(await w.talk(id)).talk.map(m => m.text), w.sent.length], [['Looks good'], 0]);
  await w.talks.unjudge(id, taken);
  await w.later(20_000);
  assert.deepEqual([(await w.talk(id)).talk, (await w.talk(id)).decided, w.sent.length], [[], [], 0]);

  w.open = false;
  for (const _ of [1, 2]) await w.talks.judge(id, kept);
  await w.later(16_000);
  await w.later();
  w.start();
  w.open = true;
  await w.later();
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].text, /“Before and after” \(show:show-0000000a\)[\s\S]*“Looks good” \(a tap\)[\s\S]*never a yes: not to a release, money/);
  assert.deepEqual((await w.talk(id)).decided.map(d => [d.text, d.words]), [['Looks good', 'Looks good']], 'once, though the lead was closed at first');
  await assert.rejects(w.talks.unjudge(id, kept), /has it already/);
  await w.later(31 * 60_000);
  assert.deepEqual([w.sent.length, w.talks.waiting(), (await w.talk(id)).waits], [1, [], false], 'it needs no answer');
});

test('an answer says what is left for them to do, and one that would be hidden is refused', async t => {
  const w = world(t);
  await w.says('Do whatever you think is best');
  await w.later();
  assert.match(w.sent[0].text, /"forYou":"nothing"/);
  await assert.rejects(w.answers({text: 'Done.'}), /Say in "forYou" what is left/);
  await assert.rejects(w.answers({text: 'Done.', forYou: 'nothing much'}), /Say in "forYou"/);
  await assert.rejects(w.answers({text: 'Yes or no?', forYou: 'need:need-ffffffff'}), /There is no need:need-ffffffff/);
  await assert.rejects(w.answers({text: '4829 1376', forYou: 'nothing'}), /Nothing of this was shown/);
  assert.equal((await w.talk()).talk.length, 1);
  await w.answers({text: 'It waits for your yes.', forYou: 'need:need-0000000a'});
  assert.equal((await w.talk()).talk.at(-1).forYou, 'need:need-0000000a');
  assert.equal((await w.talks.taps['talk-list']()).talks[0].last.forYou, 'need:need-0000000a');
});
