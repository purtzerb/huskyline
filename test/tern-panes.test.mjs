import './setup.mjs';
// Todos, Routines, Machine and Start inside Tern, drawn by a real Tern without a window.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {FAKE} from './fixtures/pane-answers.mjs';
import {noTern, openPane, openTern} from './helpers/pane.mjs';

const LIST = '==== NOW ====\n1. -[] Answer the vet\n   He wrote twice\n2. -[] Check Android\n3. -[] Add the clinic (from a message: Dana, Dec 22)\n==== LATER ====\n4. -[] Tidy the settings\n';
const open = async (t, title, ready, {answers = FAKE, ...options} = {}) => {
  const pane = await openPane(t, title, {
    ...options,
    config: dir => ({areas: [{name: 'Walnut', folders: [], repos: [join(dir, 'api'), join(dir, 'app')], todo: join(dir, 'walnut.txt'), addTo: 'NOW'}]}),
    prepare: dir => writeFileSync(join(dir, 'walnut.txt'), LIST),
    seed: ({answerWith}) => Object.entries(answers).forEach(([method, value]) => answerWith(JSON.stringify(value), method)),
  });
  await pane.shows(ready);
  await pane.tell('wait 500');
  return {...pane, file: () => readFileSync(join(pane.dir, 'walnut.txt'), 'utf8')};
};
/** Presses the button with these words, the nth of them. */
const button = async ({tell, until}, text, nth = 0) => {
  const [x, y, w, h] = (await until(async () => (await tell('tree .sf-button')).nodes.filter(n => n.text === text)[nth], `a button “${text}”`)).rect;
  await tell(`click ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`);
};

test('todos: done, taken back, and a new one with Enter, all in the file itself', {skip: noTern}, async t => {
  const pane = await open(t, 'Todos', '4 open');
  await button(pane, 'Done');
  await pane.until(() => pane.file().includes('1. -[x] Answer the vet'), 'it is ticked in the file');
  await pane.shows('3 open');
  await pane.press('undo.1');
  await pane.until(() => pane.file() === LIST, 'the file is as before');
  await pane.shows('4 open');
  await pane.tell('click ".sf-input[aria-placeholder=\'Add to Walnut\']"');
  await pane.tell('type "Call Dana"');
  await pane.tell('key Enter');
  await pane.until(() => /^5\. -\[\] Call Dana$/m.test(pane.file()), 'it is in the file');
});

test('todos: a batch goes out with the notes, the yes to what came from a message, and the code that was chosen', {skip: noTern}, async t => {
  const pane = await open(t, 'Todos', '4 open', {phone: true});
  await button(pane, 'Pick', 0);
  await pane.shows('1 picked for Walnut');
  await button(pane, 'Pick', 1);
  await pane.shows('2 picked for Walnut');
  await button(pane, 'Set up');
  await pane.shows('Somebody else asked for this');
  await button(pane, 'app');
  await pane.tell('wait 300');
  await pane.tell('click ".sf-editor"');
  await pane.tell('type "only the first one"');
  pane.answerWith('{}', 'taskStart');
  await button(pane, 'Go: start 2 together');
  const [sent] = await pane.until(() => pane.asked('taskStart').length && pane.asked('taskStart'), 'it is sent');
  assert.deepEqual(sent, {
    area: 'Walnut', demo: false, repos: ['api'],
    items: [{raw: '1. -[] Answer the vet', context: 'only the first one'}, {raw: '3. -[] Add the clinic (from a message: Dana, Dec 22)', context: '', ownerSaidYes: true}],
  });
  await pane.until(async () => !(await pane.drawn()).includes('picked for'), 'nothing is picked any more');
});

test('routines: on and off, run and cancel reach the server as the owner\'s', {skip: noTern}, async t => {
  const pane = await open(t, 'Routines', 'What it does', {answers: {}});
  const named = async name => (await pane.api('routines')).routines.find(r => r.name === name);
  assert.equal((await named('watch')).on, true);
  await pane.press('r-watch.in.do.on');
  await pane.until(async () => (await named('watch')).on === false, 'it is off');
  await pane.shows('Turned off');
  await pane.press('r-morning.in.do.run');
  await pane.until(async () => (await named('morning')).lastRun, 'it ran');
  await pane.api('remindMe', {text: 'Call the printer company', at: new Date(Date.now() + 86_400_000).toISOString()});
  await pane.tell('key r');
  await pane.shows('Call the printer company');
  await pane.tell('wait 800');
  await button(pane, 'Cancel');
  await pane.until(async () => (await pane.api('routines')).reminders.length === 0, 'the reminder is gone');
});

test('routines: all of a full day is there, repeats as one line', {skip: noTern}, async t => {
  const pane = await open(t, 'Routines', 'Routines are running', {phone: true});
  const seen = await pane.drawn();
  for (const text of ['Call the printer company', 'An agent has been stuck for 40 minutes', 'Turned off', 'watch: 5 times since', 'Asked it what it waits for.', 'skipped (the Mac slept)', 'Two facts were brought up to date.']) assert.ok(seen.includes(text), text);
});

test('work: what runs, what waits and why, what needs you, in plain sentences', {skip: noTern}, async t => {
  const pane = await open(t, 'Work', '1 thing for you', {phone: true});
  const seen = await pane.drawn();
  for (const text of ['Print 100 or 500 cards?', 'Making the map open faster.', 'Now · 10', '2 more', 'needs about 22 GB of memory and 14 GB can be given out', 'Walnut 31 · ORB 12', 'A memory for the lead chat.', 'and 24 smaller steps']) assert.ok(seen.includes(text), text);
  assert.ok(!seen.includes('Open as a web page'), 'it has none');
  await pane.api('need', {project: 'Walnut', question: 'Print 100 or 500 cards?', background: 'The printer waits for the number.', choices: ['100', '500'], key: 'cards'});
  const [{id}] = (await pane.api('needs')).open;
  const view = structuredClone(FAKE.workView);
  Object.assign(view.needsYou[0], {id, need: id});
  pane.answerWith(JSON.stringify(view), 'workView');
  await pane.tell('key r');
  await pane.tell('wait 2000');
  await button(pane, 'Open');
  await pane.shows('The printer waits for the number.');
});

test('machine: numbers, what is wrong, who uses what', {skip: noTern}, async t => {
  const pane = await open(t, 'Machine', '1 problem on the Mac');
  const seen = await pane.drawn();
  for (const text of ['61%', '318 GB', 'Dev server (next dev)', 'Running: App update 1.6.0', 'Waiting: Booking tests', 'Simulator', 'Claude, week: 38% used']) assert.ok(seen.includes(text), text);
});

test('start: a copy goes only after a second question, a chat comes back from the archive', {skip: noTern}, async t => {
  const pane = await open(t, 'Start page', 'Weekly call with the clinic', {phone: true});
  await pane.shows('2 new errors since yesterday');
  pane.answerWith('{}', 'copyRemove');
  pane.answerWith('{}', 'chatArchive');
  pane.answerWith('{}', 'chatRestore');
  await pane.tell('click ".sf-tab[data-tab=copies]"');
  await pane.shows('Safe to remove · 1');
  await pane.tell('click "[data-id$=\'fold-copies-done\'] > .sf-section-head"');
  await button(pane, 'Remove');
  await pane.shows('Remove booking-fix?');
  await pane.press('do.0');
  await pane.until(async () => !(await pane.drawn()).includes('Remove booking-fix?'), 'the question goes');
  assert.equal(pane.asked('copyRemove').length, 0);
  await button(pane, 'Remove');
  await pane.shows('Its own .env will be backed up first.');
  await pane.press('do.1');
  await pane.until(() => pane.asked('copyRemove').length === 1, 'it is removed');
  assert.deepEqual(pane.asked('copyRemove'), [{path: '/w/tasks/booking-fix'}]);
  await pane.tell('click ".sf-tab[data-tab=chats]"');
  await pane.shows('Compare the hosting offers');
  await button(pane, 'Archive');
  await pane.shows('Archived “Compare the hosting offers”');
  await pane.press('undo.1');
  await pane.until(() => pane.asked('chatRestore').length === 1, 'it comes back');
  assert.deepEqual(pane.asked('chatRestore'), [{id: 'c3'}]);
});

test('every tab lives with answers it cannot read', {skip: noTern}, async t => {
  const pane = await open(t, 'Start page', 'Weekly call with the clinic');
  for (const [tab, method] of [['jobs', 'workView'], ['todos', 'todos'], ['routines', 'routines'], ['machine', 'machine']]) {
    for (const text of ['7', 'null', '"words"', '<html>', ...(tab === 'todos' ? [] : ['{}'])]) {
      pane.answerWith(text, method);
      await pane.tell(`click ".sf-tab[data-tab=${tab}]"`);
      await pane.shows('Huskyline does not answer');
      await pane.tell('key r');
    }
  }
  for (const text of ['7', '{}', '[]', '<html>']) for (const method of ['brief', 'inbox', 'work']) {
    pane.answerWith(text, method);
    await pane.tell('click ".sf-tab[data-tab=status]"');
    await pane.tell('key r');
    await pane.tell('wait 300');
  }
  await pane.shows('Weekly call with the clinic');
});

test('every command opens its view, and New project its form', {skip: noTern}, async t => {
  const pane = await openTern(t);
  Object.entries(FAKE).forEach(([method, value]) => pane.answerWith(JSON.stringify(value), method));
  for (const [command, words] of [['new-project', 'Add project'], ['routines', 'Routines are running'], ['machine', '1 problem on the Mac'], ['todos', 'Todos'], ['inbox', 'Messages and meetings']]) {
    await pane.tell(`plugins run plugin.huskyline.${command}`);
    await pane.shows(words);
  }
  assert.equal((await pane.tell('state')).panes.length, 6);
});

test('start: one part that fails is named and left alone for a while, the rest stays', {skip: noTern}, async t => {
  const pane = await open(t, 'Start page', 'Could not read messages and meetings', {answers: {...FAKE, inbox: null}});
  await pane.shows('2 new errors since yesterday');
  for (let i = 0; i < 6; i++) {
    await pane.tell('wait 10500');
    await new Promise(done => setTimeout(done, 100));
  }
  assert.deepEqual(['brief', 'work', 'inbox'].map(method => pane.asked(method).length), [1, 1, 1]);
  assert.ok(!(await pane.drawn()).includes('No connection'));
  // Later it is asked again by itself.
  pane.answerWith(JSON.stringify(FAKE.inbox), 'inbox');
  await pane.tell('wait 180000');
  await pane.shows('Weekly call with the clinic');
});

test('todos: a batch that started shows its stage by itself, and is never offered again meanwhile', {skip: noTern}, async t => {
  const pane = await open(t, 'Todos', '4 open');
  await button(pane, 'Pick');
  await button(pane, 'Set up');
  pane.answerWith('{}', 'taskStart');
  const items = [{number: 1, text: 'Answer the vet'}];
  pane.answerWith(JSON.stringify({vet: {area: 'Walnut', items, step: 'Copying'}}), 'tasks');
  await button(pane, 'Go: start it');
  await pane.shows('Copying…');
  let give;
  pane.answerWith(() => new Promise(done => (give = done)), 'work');
  pane.answerWith('{}', 'tasks');
  await pane.tell('wait 10500');
  await pane.until(() => give, 'the work is read again');
  await pane.tell('wait 10500');
  await pane.shows('Copying…');
  give(JSON.stringify({...FAKE.work, tasks: [{area: 'Walnut', name: 'vet', stage: 'building', items: [{...items[0], done: false}]}]}));
  await pane.shows('Building');
  assert.equal((await pane.tell('tree .sf-button')).nodes.filter(n => n.text === 'Pick').length, 2);
});

test('todos: one batch that started while another began is seen too', {skip: noTern}, async t => {
  const pane = await open(t, 'Todos', '4 open');
  const [vet, android] = [[{number: 1, text: 'Answer the vet'}], [{number: 2, text: 'Check Android'}]];
  pane.answerWith(JSON.stringify({vet: {area: 'Walnut', items: vet, step: 'Copying'}}), 'tasks');
  await pane.tell('key r');
  await pane.shows('Copying…');
  pane.answerWith(JSON.stringify({...FAKE.work, tasks: [{area: 'Walnut', name: 'vet', stage: 'building', items: [{...vet[0], done: false}]}]}), 'work');
  pane.answerWith(JSON.stringify({android: {area: 'Walnut', items: android, step: 'Installing'}}), 'tasks');
  await pane.tell('wait 10500');
  await pane.shows('Building');
  await pane.shows('Installing…');
});

test('start: after the server was away the page is whole again at the next look', {skip: noTern}, async t => {
  const pane = await open(t, 'Start page', 'Weekly call with the clinic');
  pane.lose(/./);
  for (const method of ['brief', 'inbox', 'work']) pane.answerWith(null, method);
  await pane.tell('key r');
  await pane.shows('Could not read what is going on');
  pane.lose(null);
  for (const method of ['brief', 'inbox', 'work']) pane.answerWith(JSON.stringify(FAKE[method]), method);
  await pane.tell('wait 10500');
  await pane.until(async () => {
    await pane.tell('wait 20');
    return !(await pane.drawn()).includes('Could not read');
  }, 'the failure goes');
});

test('start: a reading that began before archiving does not bring the chat back', {skip: noTern}, async t => {
  const pane = await open(t, 'Start page', 'Weekly call with the clinic');
  await pane.tell('click ".sf-tab[data-tab=chats]"');
  await pane.shows('Compare the hosting offers');
  const gives = [];
  pane.answerWith(() => new Promise(done => gives.push(done)), 'work');
  pane.answerWith('{}', 'chatArchive');
  await pane.tell('key r');
  await pane.until(() => gives.length === 1, 'it reads');
  await button(pane, 'Archive');
  await pane.shows('Archived “Compare the hosting offers”');
  gives[0](JSON.stringify(FAKE.work));
  await pane.until(() => gives.length === 2, 'it reads once more');
  await pane.tell('wait 300');
  const has = async () => (await pane.tell('tree .sf-text')).nodes.some(n => n.text === 'Compare the hosting offers');
  assert.equal(await has(), false);
  gives[1](JSON.stringify({...FAKE.work, chats: FAKE.work.chats.filter(c => c.id !== 'c3')}));
  await pane.tell('wait 300');
  assert.equal(await has(), false);
});

test('start: chats are found by their words, and a tap leads to the Needs tab', {skip: noTern}, async t => {
  const pane = await open(t, 'Start page', '2 from your messages wait for your answer');
  await pane.tell('click ".sf-tab[data-tab=chats]"');
  await pane.shows('Compare the hosting offers');
  await pane.press('field-find-work');
  await pane.tell('type "picker"');
  await pane.until(async () => !(await pane.drawn()).includes('Compare the hosting offers'), 'the others go');
  assert.ok((await pane.drawn()).includes('Booking screen on Android'));
  await pane.tell('click ".sf-tab[data-tab=today]"');
  await pane.press('onNeeds.1');
  await pane.shows('Nothing needs you');
});
