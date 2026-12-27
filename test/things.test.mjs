import './setup.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {LEAD_FOLDER} from '../src/lead.mjs';
import {createThings, seatAt, typedOnPage} from '../src/things.mjs';
import {OWNER, ROOT} from '../src/util.mjs';

const GATE = {key: 'idea:i-0000a1', title: 'Paint the garden gate'};

/** Two chats of the owner's, as omp runs them: each is given what `update` says before it answers, and forgets when it is shortened. */
const world = t => {
  const folder = mkdtempSync(join(tmpdir(), 'things-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const w = {folder, time: Date.parse('2026-12-26T18:00:00')};
  // A record of its own for each, as they are programs of their own.
  const chatOf = (chat, seat) => {
    const things = createThings({folder, now: () => w.time});
    const c = {things, told: '', since: 0, turns: [], asked: ''};
    /** The owner writes; gives what the chat is told beside it. */
    c.says = (text, asked = c.asked) => {
      w.time += 60_000;
      const given = things.update({...seat, chat, prompt: text, asked, told: c.told, since: c.since});
      c.told += given;
      things.heard({...seat, chat, text, asked});
      c.turns.unshift({at: w.time, text});
      c.asked = '';
      return given;
    };
    c.answers = text => (c.asked = text);
    c.notes = note => things.note(note, {...seat, chat, turns: c.turns});
    /** While it is at work: what another chat wrote down meanwhile. */
    c.hears = () => {
      const given = things.update({...seat, chat, told: c.told, since: c.since});
      c.told += given;
      return given;
    };
    c.shortened = () => {
      w.time += 1000;
      Object.assign(c, {told: '', since: w.time});
      return c.hears();
    };
    return c;
  };
  w.main = chatOf('chat-main', {main: true});
  w.talk = chatOf('chat-gate', {main: false, about: GATE});
  return w;
};
const blue = {id: GATE.key, title: GATE.title, stands: 'The color is chosen', decided: [{text: 'Blue, two coats', words: 'blue it is, two coats'}], open: ['Who buys the paint']};

test('what is decided in the talk of a thing is known in the main chat a minute later, and the other way round', t => {
  const {main, talk} = world(t);
  assert.match(talk.says('what colors are there?'), /All of .* share this one record/);
  talk.says('ok, Blue it is, two coats. thanks');
  talk.notes(blue);
  // At work, the main chat has it in one line at once, and in full when it comes up.
  assert.match(main.hears(), /idea:i-0000a1 “Paint the garden gate” \[t-\w+ \d+\]: The color is chosen · Decided .*: Blue, two coats · 1 open/);
  assert.match(main.says('did we choose a color for the gate?'), /Decided: Blue, two coats .*in its own talk: “blue it is, two coats”/i);

  main.says('about [[idea:i-0000a1]]: make it green after all');
  const {id} = main.things.one(GATE.key).decided[0];
  main.notes({id: GATE.key, decided: [{text: 'Green', words: 'make it green after all', replaces: id}], open: []});
  const heard = talk.hears();
  assert.match(heard, /Decided: Green .*in the main chat/);
  assert.doesNotMatch(heard, /Decided: Blue|- Open:/, 'what it takes the place of no longer holds');
});

test('a decision nobody wrote down still reaches the other chat, in the owner\'s words', t => {
  const {main, talk} = world(t);
  main.answers('I would paint it blue. Is that right for [[idea:i-0000a1]]?');
  main.says('no, green please');
  const given = talk.says('which color?');
  assert.match(given, /said, .*in the main chat: “no, green please” after they were told: “I would paint it blue/);
  assert.equal(talk.says('and when?'), '', 'it is told once');
});

test('after a chat was shortened it has all of it again, also what it had written down itself', t => {
  const {main, talk} = world(t);
  talk.says('blue it is, two coats');
  talk.notes(blue);
  assert.equal(talk.hears(), '', 'it knows what it just wrote');
  assert.match(talk.shortened(), /Decided: Blue, two coats/);
  main.hears();
  assert.match(main.shortened(), /Decided .*: Blue, two coats/);
  assert.match(main.says('what about the gate?'), /“blue it is, two coats”/);
});

test('a word of theirs after a decision stands beside it, as it may change it', t => {
  const {main, talk} = world(t);
  talk.says('blue it is, two coats');
  talk.notes(blue);
  main.says('hm, the gate idea: maybe red is nicer [[idea:i-0000a1]]');
  const given = talk.hears() || talk.says('go on');
  assert.match(given, /Decided: Blue[\s\S]*in the main chat: “hm, the gate idea: maybe red/);
  assert.doesNotMatch(given, /said, [^\n]*“blue it is/, 'what was written down is not said twice');
});

test('only words the owner wrote are a decision, and a code is never kept', t => {
  const {main, talk} = world(t);
  talk.says('what do you think?');
  assert.throws(() => talk.notes({...blue, decided: [{text: 'Blue', words: 'yes, blue'}]}), new RegExp(`${OWNER} did not write`));
  assert.throws(() => main.notes({id: 'gate', title: 'x', stands: 'y'}), /"id" is the kind/);
  assert.throws(() => talk.notes({...blue, id: 'idea:i-1a2b3c'}), /This is the talk about idea:i-0000a1/);
  assert.throws(() => main.notes({id: 'idea:i-1a2b3c', title: 'Gate', stands: 'y'}), /There is no idea:i-1a2b3c/, 'a made-up id would split one thing in two');
  talk.says('the code for the gate is 482913');
  assert.doesNotMatch(JSON.stringify(main.things.one(GATE.key)), /482913/);
});

test('what has nothing to do with a message is not brought up', t => {
  const {main, talk} = world(t);
  talk.says('blue it is, two coats');
  talk.notes(blue);
  main.hears();
  assert.equal(main.says('how is the release going?'), '');
  assert.equal(main.says('yes', 'Shall I send the letter?'), '');
});

test('several programs write at once, and one that is cut off costs no other line', async t => {
  const {main, folder} = world(t);
  const write = n => `import {createThings} from ${JSON.stringify(join(ROOT, 'src/things.mjs'))}; const t = createThings({folder: ${JSON.stringify(folder)}}); for (let i = 0; i < 50; i++) t.heard({chat: 'c${n}', about: {key: 'idea:i-00000${n}', title: 'T${n}'}, text: 'word ' + i});`;
  const {spawn} = await import('node:child_process');
  await Promise.all([1, 2, 3].map(n => new Promise((done, fail) => spawn(process.execPath, ['--input-type=module', '-e', write(n)], {stdio: 'inherit'}).on('exit', code => (code ? fail(new Error(String(code))) : done())))));
  appendFileSync(main.things.file, '{"what":"said","key":"idea:i-0000');
  main.says('and [[idea:i-000001]] is the last');
  assert.deepEqual([1, 2, 3].map(n => main.things.one(`idea:i-00000${n}`).said.length), [20, 20, 20]);
  assert.equal(main.things.one('idea:i-000001').said.at(-1).words, 'and [[idea:i-000001]] is the last');
  assert.equal(spawnSync('grep', ['-c', '"said"', main.things.file], {encoding: 'utf8'}).stdout.trim(), '152');
});

test('only the main lead and a talk Huskyline made for a thing have a place in it', t => {
  const {folder: root} = world(t);
  const chat = (name, more) => {
    mkdirSync(join(root, name, 'work'), {recursive: true});
    writeFileSync(join(root, name, 'chat.json'), JSON.stringify({id: name, ...more}));
    return seatAt(join(root, name, 'work'), root);
  };
  assert.equal(chat('first', {}), null, 'the chat to try things out in');
  assert.deepEqual(chat('gate', {about: {kind: 'idea', id: 'i-0000a1', title: 'Gate'}}), {main: false, about: {key: 'idea:i-0000a1', title: 'Gate'}});
  assert.deepEqual(seatAt(LEAD_FOLDER, root), {main: true});
  assert.equal(seatAt('/somewhere/else', root), null);
});

test('what they wrote on the Chat page counts as their words, unless it never arrived', t => {
  const {main, folder} = world(t);
  assert.deepEqual(typedOnPage(folder), []);
  writeFileSync(join(folder, 'chat-window.json'), JSON.stringify({sent: [{id: 'a1', text: 'Blue it is, two coats', at: 5, state: 'read', where: {}}, {id: 'a2', text: 'make it red', at: 6, state: 'lost'}]}));
  const note = words => main.things.note({id: 'show:gate', title: 'Gate', decided: [{text: 'x', words}]}, {main: true, chat: 'm', turns: typedOnPage(folder)});
  assert.equal(note('blue it is').decided.length, 1);
  assert.throws(() => note('make it red'), /did not write/);
});
