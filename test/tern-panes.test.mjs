import './setup.mjs';
// Todos, Routines, Machine and Start inside Tern, drawn by a real Tern without a window.
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {nightOf} from '../src/night.mjs';
import {FAKE, FAKE_OWNER, SHOWS} from './fixtures/pane-answers.mjs';
import FIRST from './fixtures/first-run-answers.json' with {type: 'json'};
import {BLOCK, noTern, openPane, openTern} from './helpers/pane.mjs';
import {ROOT} from '../src/util.mjs';

/** He has looked a moment ago, so nothing on Today is new. */
const SEEN = {asks: [], seen: {at: Date.now(), problems: ['Walnut API: 2 new errors since yesterday']}};
const LIST = '==== NOW ====\n1. -[] Answer the vet\n   He wrote twice\n2. -[] Check Android\n3. -[] Add the clinic (from a message: Dana, Dec 22)\n==== LATER ====\n4. -[] Tidy the settings\n';
const open = async (t, title, ready, {answers = FAKE, own = false, ...options} = {}) => {
  const pane = await openPane(t, title, {
    ...options,
    config: dir => ({areas: [{name: 'Walnut', about: 'Your pet app and website.', folders: [], repos: [join(dir, 'api'), join(dir, 'app')], todo: join(dir, 'walnut.txt'), addTo: 'NOW'}]}),
    prepare: dir => writeFileSync(join(dir, 'walnut.txt'), LIST),
    seed: ({answerWith}) => Object.entries({...answers, ...(own ? FAKE_OWNER : {'/owner/state': SEEN, '/first/view': FAKE_OWNER['/first/view']})}).forEach(([method, value]) => answerWith(JSON.stringify(value), method)),
  });
  await pane.shows(ready);
  await pane.tell('wait 500');
  return {...pane, file: () => readFileSync(join(pane.dir, 'walnut.txt'), 'utf8')};
};
/** Waits until the views he has not been to are there: `{method: how often it was asked for}`. */
const readAhead = async (pane, wanted) => {
  await pane.until(async () => {
    await pane.tell('wait 200');
    return Object.entries(wanted).every(([method, n]) => pane.asked(method).length >= n);
  }, 'the other views are read ahead');
  await new Promise(done => setTimeout(done, 300));
  await pane.tell('wait 50');
};
/** Presses the button with these words, the nth of them. */
const button = async ({tell, until}, text, nth = 0) => {
  const [x, y, w, h] = (await until(async () => (await tell('tree .sf-button')).nodes.filter(n => n.text === text).at(nth), `a button “${text}”`)).rect;
  await tell(`click ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`);
};

test('todos: a tap opens one, details go into his own file, and he can tick it, drop it and take both back', {skip: noTern}, async t => {
  const pane = await open(t, 'todos', '3 yours');
  const inFile = (text, what) => pane.until(() => pane.file() === text, what);
  await pane.tell('click ".sf-card"');
  await pane.shows('Start now');
  await pane.tell('click ".sf-editor"');
  await pane.tell('type " and asks for prices"');
  await button(pane, 'Save');
  const saved = LIST.replace('He wrote twice', 'He wrote twice and asks for prices');
  await inFile(saved, 'the details are in the file');
  await pane.until(async () => !(await pane.drawn()).includes('Save'), 'nothing is left to save');
  // Without Save they go in as well, as soon as he leaves.
  await pane.tell('type "!"');
  await pane.tell('click "[data-id$=\'top.close\']"');
  const left = LIST.replace('He wrote twice', 'He wrote twice and asks for prices!');
  await inFile(left, 'they are saved when he closes it');
  await pane.tell('click ".sf-card"');
  await button(pane, 'Not needed');
  await pane.until(() => /^1\. -\[x\] Answer the vet\n   He wrote twice and asks for prices!\n   Not needed \(\w+ \d+\)$/m.test(pane.file()), 'it is dropped');
  await pane.press('undo.1');
  await inFile(left, 'it is as before');
  await pane.shows('3 yours');
  await pane.tell('wait 800');
  await pane.tell('click ".sf-card"');
  await button(pane, 'Done');
  await inFile(left.replace('1. -[]', '1. -[x]'), 'it is ticked');
  await pane.shows('2 yours');
  await pane.press('undo.1');
  await inFile(left, 'it is open again');
  await pane.tell('click ".sf-input[aria-placeholder=\'Add to Walnut\']"');
  await pane.tell('type "Call Dana"');
  await pane.tell('key Enter');
  await pane.until(() => /^5\. -\[\] Call Dana$/m.test(pane.file()), 'it is in the file');
});

test('todos: what somebody else wrote below a todo meanwhile is not lost, nor what he typed', {skip: noTern}, async t => {
  const pane = await open(t, 'todos', '3 yours');
  await pane.tell('click ".sf-card"');
  await pane.shows('Start now');
  await pane.tell('click ".sf-editor"');
  await pane.tell('type " mine"');
  const theirs = LIST.replace('He wrote twice', 'He wrote three times');
  writeFileSync(join(pane.dir, 'walnut.txt'), theirs);
  await button(pane, 'Save');
  await pane.shows('“He wrote three times”');
  assert.equal(pane.file(), theirs);
  // Leaving it or ticking it is no yes to that.
  await pane.press('do.done');
  await new Promise(done => setTimeout(done, 300));
  await pane.press('top.close');
  await pane.shows('Your details are not saved yet');
  assert.equal(pane.file(), theirs);
  await pane.tell('click ".sf-card"');
  await pane.shows('“He wrote three times”');
  await button(pane, 'Save');
  await pane.until(() => pane.file() === LIST.replace('He wrote twice', 'He wrote twice mine'), 'his own, now that he has seen the other');
  // The whole line goes: his text stays until he throws it away.
  await pane.tell('click ".sf-editor"');
  await pane.tell('type " more"');
  writeFileSync(join(pane.dir, 'walnut.txt'), LIST.replace('Answer the vet', 'Answer the vet and Sam'));
  await pane.tell('key Escape');
  await pane.tell('key r');
  await pane.shows('This todo was changed in your list while you were writing');
  assert.ok((await pane.drawn()).includes('He wrote twice mine more'));
});

test('todos: one starts by itself with its details, several together with the code he chose and his yes', {skip: noTern}, async t => {
  const pane = await open(t, 'todos', '3 yours', {phone: true});
  pane.answerWith('{}', 'taskStart');
  const card = async nth => {
    await pane.tell('wait 800');
    const [x, y] = (await pane.tell('tree .sf-card')).nodes[nth].rect;
    await pane.tell(`click ${Math.round(x + 40)} ${Math.round(y + 20)}`);
  };
  await card(1);
  await pane.shows('Start now');
  await pane.tell('click ".sf-editor"');
  await pane.tell('type "only the new phones"');
  await button(pane, 'Start now');
  await pane.until(() => pane.asked('taskStart').length === 1, 'it is sent');
  assert.deepEqual(pane.asked('taskStart')[0], {area: 'Walnut', demo: false, repos: ['api', 'app'], items: [{raw: '2. -[] Check Android', context: ''}]});
  assert.ok(pane.file().includes('2. -[] Check Android\n    only the new phones\n'), 'written before it starts');
  await pane.until(async () => !(await pane.drawn()).includes('Start now'), 'it closes');
  await card(0);
  await button(pane, 'Add to batch');
  await pane.shows('1 picked for Walnut');
  await pane.tell('click "[data-id$=\'top.close\']"');
  await pane.until(async () => !(await pane.drawn()).includes('Start now'), 'it closes');
  await card(2);
  await pane.shows('Pressing Start now counts as your yes.');
  await button(pane, 'Add to batch');
  await pane.shows('2 picked for Walnut');
  await button(pane, 'Set up');
  await pane.shows('Pressing Go counts as your yes.');
  await button(pane, 'app');
  // The server cannot write it this time: then it goes along with the start.
  pane.answerWith('null', 'todoDetails');
  await pane.tell('wait 300');
  await pane.tell('click ".sf-editor"');
  await pane.tell('type " but answer today"');
  await pane.shows('but answer today');
  await pane.tell('wait 300');
  await button(pane, 'Go: start 2 together');
  await pane.until(() => pane.asked('taskStart').length === 2, 'both are sent');
  assert.deepEqual(pane.asked('taskStart')[1], {
    area: 'Walnut', demo: false, repos: ['api'],
    items: [{raw: '1. -[] Answer the vet', context: 'He wrote twice but answer today'}, {raw: '3. -[] Add the clinic (from a message: Dana, Dec 22)', context: '', ownerSaidYes: true}],
  });
  await pane.until(async () => !(await pane.drawn()).includes('picked for'), 'nothing is picked any more');
});

test('routines: on and off, run and cancel reach the server as his', {skip: noTern}, async t => {
  const pane = await open(t, 'routines', 'What it does', {answers: {}});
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
  const pane = await open(t, 'routines', 'Routines are running', {phone: true});
  const seen = await pane.drawn();
  for (const text of ['Call the printer company', 'An agent has been stuck for 40 minutes', 'Turned off', 'watch: 5 times since', 'Asked it what it waits for.', 'skipped (the Mac slept)', 'Two facts were brought up to date.', 'All fine. 2 things are being handled.']) assert.ok(seen.includes(text), text);
});

test('routines: what only he can end has its button', {skip: noTern}, async t => {
  const forYou = [{key: 'x', text: 'The backup is old', does: 'Connect the drive', fix: {what: 'no-such-thing', label: 'Open the backup'}}];
  const pane = await open(t, 'routines', 'The backup is old.', {answers: {...FAKE, routines: {...FAKE.routines, forYou}}});
  const seen = await pane.drawn();
  assert.ok(seen.includes('2 things are being handled.') && !seen.includes('All fine. '));
  pane.answerWith('{"done":"It is open"}', '/routines/fix');
  await button(pane, 'Open the backup');
  await pane.until(() => pane.asked('/routines/fix').length, 'it is sent');
  assert.deepEqual(pane.asked('/routines/fix'), [{what: 'no-such-thing'}]);
});

test('requests: by project with what needs him first; opened, moved, sent back and added as his own taps', {skip: noTern}, async t => {
  const pane = await open(t, 'requests', 'Walnut · 3', {phone: true, own: true});
  const seen = await pane.drawn();
  const at = text => seen.indexOf(text);
  assert.ok(at('Reminders on weekends') < at('Larger pictures on the visit page') && at('Larger pictures on the visit page') < at('The map opens faster'), 'needs him, then to look at, then under way');
  assert.ok(at('Misc · 1') > at('ORB · 1'));
  assert.doesNotMatch(seen, /r-00000|w-00000/);
  // Looking at a new one is his tap, and nothing else marks it as seen.
  assert.deepEqual(pane.asked('/requests/seen'), []);
  await pane.press('r-000002');
  await pane.shows('make the pictures bigger on the visit page');
  await pane.until(() => pane.asked('/requests/seen').length === 1, 'he has seen it');
  await pane.press('back-r-000002');
  await pane.tell('type "Bigger, not wider"');
  // The field comes over the keyboard first, and the button with it.
  await pane.tell('wait 400');
  await button(pane, 'Not what I meant');
  await pane.until(() => pane.asked('/requests/back').length === 1, 'it is sent back');
  assert.deepEqual(pane.asked('/requests/back'), [{id: 'r-000002', text: 'Bigger, not wider'}]);
  await button(pane, 'ORB 1');
  await pane.shows('Waiting · 1');
  assert.ok(!(await pane.drawn()).includes('The map opens faster'));
  await pane.press('r-000004');
  await pane.shows('which host is cheaper for us?');
  await button(pane, 'Urgent');
  await pane.until(() => pane.asked('/requests/urgent').length === 1, 'it is urgent');
  await pane.press('field-request-new');
  await pane.tell('type "Ask the printer too"');
  // The field comes over the keyboard first, and the button with it.
  await pane.tell('wait 400');
  await button(pane, 'Ask');
  await pane.until(() => pane.asked('/requests/add').length === 1, 'it is asked');
  assert.deepEqual(pane.asked('/requests/add'), [{text: 'Ask the printer too', project: 'ORB'}]);
});

test('work: what runs, what waits and why, what needs him, in plain sentences', {skip: noTern}, async t => {
  const pane = await open(t, 'jobs', '1 question waits for you', {phone: true});
  const seen = await pane.drawn();
  for (const text of ['Making the map open faster.', 'Now · 10', '2 more', 'Waits for room on the Mac']) assert.ok(seen.includes(text), text);
  await pane.api('need', {project: 'Walnut', question: 'Print 100 or 500 cards?', background: 'The printer waits for the number.', choices: ['100', '500'], key: 'cards'});
  const [{id}] = (await pane.api('needs')).open;
  const view = structuredClone(FAKE.workView);
  Object.assign(view.needsYou[0], {id, need: id});
  pane.answerWith(JSON.stringify(view), 'workView');
  await pane.tell('key r');
  await pane.tell('wait 2000');
  await button(pane, 'Answer');
  await pane.shows('The printer waits for the number.');
  await pane.tab('requests');
  await pane.sub('Done today');
  await pane.shows('A memory for the lead chat.');
  await pane.shows('and 24 smaller things');
});

test('work: a tap opens a piece of work with who is on it, what it does now and its last words', {skip: noTern}, async t => {
  const pane = await open(t, 'jobs', 'Now · 10', {phone: true});
  await pane.press('r-w-000001');
  await pane.shows('Now: Measuring the map on an iPhone');
  await pane.shows('The map is twice as fast.');
  await pane.shows('task/fast-map');
  assert.ok(!(await pane.drawn()).includes('What the first try was'), 'only the last words');
  await pane.press('do.agent');
  await pane.shows('Show in omp');
  await pane.shows('Agents');
  // It is open there, and the row of an agent that is well has no alarm in it.
  await pane.shows('Now: Measuring the map on an iPhone');
});

test('machine: only what needs him stands out, with a button; the rest is one line that opens', {skip: noTern}, async t => {
  const pane = await open(t, 'machine', 'iPhone 17 has been idle for 14 h');
  assert.ok(!(await pane.drawn()).includes('17 of about 20 min'));
  await pane.tell('click "[data-id$=\'fold-calm\'] > .sf-section-head"');
  await pane.shows('App update 1.6.0: tests, 17 of about 20 min, normal');
  assert.ok((await pane.drawn()).includes('2 other things are being handled.'));
  pane.answerWith('{}', '/machine/stop');
  await button(pane, 'Shut it down');
  await pane.until(() => pane.asked('/machine/stop').length === 1, 'it is asked once');
  assert.deepEqual(pane.asked('/machine/stop'), [{id: 'sim:E3E6'}]);
  const calm = structuredClone(FAKE.machine);
  Object.assign(calm, {title: 'All fine, a release is running. 1 thing is being handled.', forYou: []});
  pane.answerWith(JSON.stringify(calm), 'machine');
  await pane.tell('key r');
  await pane.shows('All fine, a release is running. 1 thing is being handled.');
  const seen = await pane.drawn();
  for (const text of ['61%', '318 GB', 'Dev server (next dev)', 'Running: App update 1.6.0', '1 waiting for its turn', 'Simulator']) assert.ok(seen.includes(text), text);
});

test('permissions: one sentence for each project, one tap changes it, and Undo takes that back', {skip: noTern}, async t => {
  const pane = await open(t, 'permissions', 'I release by myself');
  const seen = await pane.drawn();
  for (const text of ['Last yes: Thu, payment links.', 'Always your yes first', 'Short messages', 'Started by itself in the last 7 days · 2']) assert.ok(seen.includes(text), text);
  assert.ok(!seen.includes('A refund shows at once'), 'what went by itself waits behind a click');
  await button(pane, 'By yourself', 0);
  assert.equal(pane.asked('/trust/set').length, 0, 'it is so already');
  pane.answerWith(JSON.stringify({project: 'Walnut', level: 'ask', at: 7, says: 'Walnut: I ask you before anything goes live, and before staging.'}), '/trust/set');
  pane.answerWith('{}', '/trust/undo');
  await button(pane, 'Ask me', 0);
  await pane.until(() => pane.asked('/trust/set').length === 1, 'it is set once');
  assert.deepEqual(pane.asked('/trust/set'), [{project: 'Walnut', level: 'ask'}]);
  await pane.press('undo.1');
  await pane.until(() => pane.asked('/trust/undo').length === 1, 'and taken back');
  assert.deepEqual(pane.asked('/trust/undo'), [{project: 'Walnut', at: 7}]);
  // More freedom than before is asked once more, with what it means.
  await button(pane, 'By yourself', 1);
  await pane.shows('Let ORB go live without asking you?');
  assert.equal(pane.asked('/trust/set').length, 1, 'nothing is set yet');
  await button(pane, 'Yes, by yourself');
  await pane.until(() => pane.asked('/trust/set').length === 2, 'now it is');
  assert.deepEqual(pane.asked('/trust/set')[1], {project: 'ORB', level: 'trust'});
});

test('chats: one that was put away comes back with Undo', {skip: noTern}, async t => {
  const pane = await open(t, 'chats', 'Compare the hosting offers');
  pane.answerWith('{}', 'chatArchive');
  pane.answerWith('{}', 'chatRestore');
  await button(pane, 'Archive');
  await pane.shows('Archived “Compare the hosting offers”');
  await pane.press('undo.1');
  await pane.until(() => pane.asked('chatRestore').length === 1, 'it comes back');
  assert.deepEqual(pane.asked('chatRestore'), [{id: 'c3'}]);
});

test('every tab lives with answers it cannot read', {skip: noTern}, async t => {
  const tabs = [['requests', 'Running', 'workView'], ['requests', 'Agents', 'agents'], ['todos', null, 'todos'], ['system', 'Mac', 'machine'], ['system', 'Routines', 'routines']];
  const pane = await open(t, 'today', 'Weekly call with the shop', {answers: {...FAKE, ...Object.fromEntries(tabs.map(([, , method]) => [method, 7]))}});
  for (const [tab, sub, method] of tabs) {
    for (const text of ['7', 'null', '"words"', '<html>', ...(tab === 'todos' ? [] : ['{}'])]) {
      pane.answerWith(text, method);
      await pane.tab(tab);
      if (sub) await pane.sub(sub);
      await pane.shows('Huskyline is not responding');
      await pane.tell('key r');
    }
  }
  for (const text of ['7', '{}', '[]', '<html>']) for (const method of ['brief', 'workView', '/ready/list']) {
    pane.answerWith(text, method);
    await pane.tab('today');
    await pane.tell('key r');
    await pane.tell('wait 300');
  }
  await pane.shows('Weekly call with the shop');
});

test('commands lead the pane he has to its view; a second one keeps its own place, and a new one opens where he was last', {skip: noTern}, async t => {
  const pane = await openTern(t);
  Object.entries(FAKE).forEach(([method, value]) => pane.answerWith(JSON.stringify(value), method));
  const run = command => pane.tell(`plugins run plugin.huskyline.${command}`);
  const panes = async () => (await pane.tell('state')).panes.length;
  const before = await panes();
  for (const [command, words] of [['new-project', 'Add project'], ['routines', 'Routines are running'], ['machine', 'iPhone 17 has been idle'], ['plans', 'All fine. Grok starts over 3 PM'], ['todos', '0 yours'], ['today', 'Weekly call with the shop']]) {
    await run(command);
    await pane.shows(words);
  }
  assert.equal(await panes(), before + 1, 'all in one pane');
  await pane.tab('system');
  await pane.shows('All fine. Grok starts over 3 PM');
  await pane.tell(`palette "New ${BLOCK} block"`);
  await pane.tell('key Enter');
  await pane.until(async () => (await panes()) === before + 2, 'a second pane');
  await pane.until(async () => (await pane.drawn()).split('All fine. Grok starts over 3 PM').length > 2, 'the new one opens where he was last');
});

test('today: the first question is answered right there, and what the lead sees to is one line', {skip: noTern}, async t => {
  const pane = await open(t, 'today', 'Nothing needs you. All fine. 2 things are being handled.', {phone: true});
  assert.ok(!/web page|Nothing in the last/.test(await pane.drawn()));
  assert.ok(!(await pane.drawn()).includes('work never committed'), 'that is behind the line');
  await pane.press('fold-calm');
  await pane.shows('Walnut: work never committed in a code copy');
  for (const question of ['Print 100 or 500 cards?', 'Which paper?']) await pane.api('need', {project: 'Walnut', question, background: 'The printer waits.', choices: ['100', '500']});
  await pane.tell('key r');
  await pane.shows('1 more for you');
  await pane.shows('Print 100 or 500 cards?');
  await pane.press('choices.choice2');
  await new Promise(done => setTimeout(done, 200));
  await pane.until(async () => {
    await pane.tell('wait 800');
    if ((await pane.api('needs')).count === 2) await pane.press('choices.choice2');
    return (await pane.api('needs')).count === 1;
  }, 'it is answered');
  const {history: [{question, answer}]} = await pane.api('needs');
  assert.deepEqual([question, answer.choice], ['Print 100 or 500 cards?', '500']);
  await pane.shows('Which paper?');
});

test('today: what cannot be read is named, the rest stays', {skip: noTern}, async t => {
  const pane = await open(t, 'today', 'Nothing needs you. All fine. 1 thing is being handled.', {answers: {...FAKE, brief: null}});
  await pane.press('fold-calm');
  await pane.shows('Could not read what is going on');
  await pane.shows('Weekly call with the shop');
  assert.ok(!(await pane.drawn()).includes('No connection'));
  // Later it is asked again by itself.
  pane.answerWith(JSON.stringify(FAKE.brief), 'brief');
  await pane.tell('wait 10500');
  await pane.shows('All fine. 2 things are being handled.');
});

test('todos: a batch that started shows its stage by itself, and is never offered again meanwhile', {skip: noTern}, async t => {
  const pane = await open(t, 'todos', '3 yours');
  await pane.tell('click ".sf-card"');
  await pane.shows('Start now');
  pane.answerWith('{}', 'taskStart');
  const items = [{number: 1, text: 'Answer the vet'}];
  pane.answerWith(JSON.stringify({vet: {area: 'Walnut', items, step: 'Copying'}}), 'tasks');
  await button(pane, 'Start now');
  await pane.shows('Copying…');
  const gives = [];
  pane.answerWith(() => new Promise(done => gives.push(done)), 'work');
  pane.answerWith('{}', 'tasks');
  await pane.tell('wait 10500');
  await pane.until(() => gives.length, 'the work is read again');
  await pane.tell('wait 10500');
  await pane.shows('Copying…');
  const read = JSON.stringify({...FAKE.work, tasks: [{area: 'Walnut', name: 'vet', stage: 'building', items: [{...items[0], done: false}]}]});
  for (const give of gives) give(read);
  pane.answerWith(read, 'work');
  await pane.shows('Building');
  await pane.tell('click ".sf-card"');
  await pane.shows('Not needed');
  assert.ok(!(await pane.drawn()).includes('Start now'));
});

test('todos: one batch that started while another began is seen too', {skip: noTern}, async t => {
  const pane = await open(t, 'todos', '3 yours');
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
  const pane = await open(t, 'today', 'Weekly call with the shop');
  await pane.press('fold-calm');
  pane.lose(/./);
  pane.answerWith(null, 'brief');
  await pane.tell('key r');
  await pane.shows('Could not read what is going on');
  pane.lose(null);
  pane.answerWith(JSON.stringify(FAKE.brief), 'brief');
  await pane.tell('wait 10500');
  await pane.until(async () => {
    await pane.tell('wait 20');
    return !(await pane.drawn()).includes('Could not read');
  }, 'the failure goes');
});

test('start: a reading that began before he archived does not bring the chat back', {skip: noTern}, async t => {
  const pane = await open(t, 'today', 'Weekly call with the shop');
  await pane.tab('requests');
  await pane.sub('Chats');
  await pane.shows('Compare the hosting offers');
  // Todos, chats and copies are read ahead, and each asks for the same.
  await readAhead(pane, {work: 3});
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

test('start: chats are found by their words, and a new question stands on Today', {skip: noTern}, async t => {
  const pane = await open(t, 'today', 'Weekly call with the shop');
  await pane.tab('requests');
  await pane.sub('Chats');
  await pane.shows('Compare the hosting offers');
  await pane.press('field-find-work');
  await pane.tell('type "picker"');
  await pane.until(async () => !(await pane.drawn()).includes('Compare the hosting offers'), 'the others go');
  assert.ok((await pane.drawn()).includes('Booking screen on Android'));
  await pane.api('need', {project: 'Walnut', question: 'Print 100 or 500 cards?', background: 'The printer waits for the number.', choices: ['100', '500'], key: 'cards'});
  await pane.tab('today');
  await pane.shows('The printer waits for the number.');
});

test('the line: Enter only looks; telling the lead and adding a todo take a tap, and the answer comes back there', {skip: noTern}, async t => {
  const pane = await open(t, 'todos', '3 yours', {phone: true, own: true});
  await pane.press('field-line');
  await pane.tell('type "slow map android"');
  await pane.tell('key Enter');
  for (const text of ['Dana Fischer', 'Making the map open faster.', 'Check Android', 'Fixed in 1.5.2', 'Booking screen on Android']) await pane.shows(text);
  assert.deepEqual(pane.asked('/owner/search'), [{text: 'slow map android'}]);
  assert.equal(pane.asked('/owner/tell').length, 0);
  pane.answerWith('{"sent": true}', '/owner/tell');
  pane.answerWith(JSON.stringify({...FAKE_OWNER['/owner/state'], asks: [{id: 'a'.repeat(12), text: 'slow map android', at: Date.now()}]}), '/owner/state');
  await pane.press('say.do.tell');
  await pane.shows('The lead has it');
  const [{id, text}] = pane.asked('/owner/tell');
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.equal(text, 'slow map android');
  await pane.shows('3 yours');
  pane.answerWith(JSON.stringify({...FAKE_OWNER['/owner/state'], asks: [{id: 'a'.repeat(12), text: 'slow map android', at: Date.now(), answer: 'It is fixed in 1.5.2.'}]}), '/owner/state');
  await pane.tell('wait 10500');
  await pane.shows('It is fixed in 1.5.2.');
  // A todo from the same line goes to the list he taps.
  await pane.press('field-line');
  await pane.tell('type "Call Dana"');
  await pane.press('line.find');
  await pane.press('say.do.add1');
  await pane.until(() => /-\[\] Call Dana$/m.test(pane.file()), 'it is on his list');
});

test('the line: a todo that was found opens in its list', {skip: noTern}, async t => {
  const pane = await open(t, 'today', 'Weekly call with the shop', {own: true});
  await pane.press('field-line');
  await pane.tell('type "android"');
  await pane.tell('key Enter');
  await pane.shows('Check Android');
  await pane.tell('click "[data-id$=\'todos.g1\']"');
  await pane.shows('Start now');
  assert.ok((await pane.drawn()).includes('Not needed'));
});

test('today: what broke and what got finished since he last looked, until he says Seen', {skip: noTern}, async t => {
  const pane = await open(t, 'today', 'Since you last looked', {own: true});
  await pane.shows('Walnut API: 2 new errors since yesterday');
  await pane.shows('A memory for the lead chat.');
  await pane.shows('All fine. 1 thing is being handled.');
  pane.answerWith('{}', '/owner/seen');
  const seen = {at: FAKE.workView.lookedAt, problems: ['Walnut API: 2 new errors since yesterday']};
  pane.answerWith(JSON.stringify({asks: [], seen}), '/owner/state');
  await button(pane, 'Seen');
  await pane.shows('All fine. 2 things are being handled.');
  assert.deepEqual(pane.asked('/owner/seen'), [seen]);
  assert.ok(!(await pane.drawn()).includes('Since you last looked'));
  assert.ok(!(await pane.drawn()).includes('nothing new in errors'));
  // Gone from a good reading, the problem is new again when it comes back. A reading that missed a part says nothing.
  const problems = items => JSON.stringify({...FAKE.brief, sections: [{title: 'Production problems', items}]});
  pane.answerWith(problems([{text: 'Walnut: errors could not be checked', unchecked: true}]), 'brief');
  await pane.tell('key r');
  await pane.press('fold-calm');
  await pane.shows('errors could not be checked');
  assert.equal(pane.asked('/owner/seen').length, 1);
  pane.answerWith(problems([{text: 'Walnut: nothing new in errors'}]), 'brief');
  await pane.tell('key r');
  await pane.until(() => pane.asked('/owner/seen').length === 2, 'it is forgotten');
  assert.deepEqual(pane.asked('/owner/seen')[1], {at: seen.at, problems: []});
});

test('memory: a page with its story; a private fact shows only after his tap and is gone when he leaves', {skip: noTern}, async t => {
  const pane = await open(t, 'memory', 'Dana Fischer', {phone: true, own: true});
  await pane.press('p-p-dana');
  for (const text of ['She waits for the new map', 'Send her the price list.', 'The map is slow on her old Android phone.', 'No longer so · 1']) await pane.shows(text);
  const month = new Date(Date.now() - 40 * 86_400_000).toLocaleDateString('en-US', {month: 'long', year: 'numeric'}).replace(' ', '-');
  await pane.press(`fold-month-${month}`);
  await pane.shows('Private: health');
  assert.equal(pane.asked('/owner/memory-reveal').length, 0);
  await button(pane, 'Show');
  await pane.shows('She is away for an operation in Elmsworth.');
  assert.deepEqual(pane.asked('/owner/memory-reveal'), [{fact: 'f4'}]);
  await pane.tab('needs');
  await pane.tab('memory');
  await pane.shows('Private: health');
  assert.ok(!(await pane.drawn()).includes('operation'));
  await pane.sub('Decisions');
  await pane.shows('Reminders wait until Monday');
  await pane.shows('Replaced · 1');
});

test('night shift: Start reaches the server as his, with only the jobs left on', {skip: noTern}, async t => {
  const night = nightOf(Date.now());
  const jobs = ['Try the slow map.', 'List what people miss.'].map((text, i) => ({key: `j${i + 1}`, text, project: 'Walnut', task: 'Do it', model: 'anthropic/claude-haiku-5-5', mac: 'light'}));
  const pane = await openPane(t, 'today', {
    phone: true,
    prepare: dir => writeFileSync(join(dir, 'night.json'), JSON.stringify({nights: {[night]: {jobs, proposedAt: 1}}, handled: {}})),
    seed: ({answerWith}) => Object.entries({...FAKE, nightView: {tonight: {night, proposed: 1, jobs: jobs.map(j => ({...j, plan: 'Claude'}))}, results: [], running: 0}}).forEach(([method, value]) => answerWith(JSON.stringify(value), method)),
  });
  await pane.shows('Start 2 jobs');
  await pane.press('j2.switch');
  await pane.shows('Start 1 job');
  await pane.press('do.start');
  await pane.until(() => JSON.parse(readFileSync(join(pane.dir, 'night.json'), 'utf8')).nights[night].startedAt, 'the night is started');
  const made = Object.values(JSON.parse(readFileSync(join(pane.dir, 'work.json'), 'utf8')).items);
  assert.deepEqual(made.map(item => item.what), ['Try the slow map.']);
});

test('releases: one line of time, from what comes to what went out, and an entry opens in its place', {skip: noTern}, async t => {
  const pane = await open(t, 'releases', 'Medicine you type stays in your own words', {phone: true});
  await pane.tell('size 390 3600 3');
  await pane.shows('Orders paid short are held back');
  const seen = await pane.drawn();
  const order = ['Coming up', 'Labels for valuable packages work before holidays', 'Sat, Dec 26 at the earliest', 'Now', 'A refund shows at once in the booking', '21 of about 28 min', 'Being watched, no trouble so far.', '13 things, for example: A list of all you asked for', 'Version 1.6.1: The home of your pets', 'iPhone app: waiting for the store', 'Did not go out', 'What is live right now'];
  const at = order.map(text => seen.indexOf(text));
  assert.ok(at.every((n, i) => n > (at[i - 1] ?? -1)), JSON.stringify(order.map((text, i) => [text, at[i]])));
  assert.match(seen, /2\d min ago/, 'what is fresh says how long ago');
  const clock = ms => new Date(ms).toTimeString().slice(0, 5);
  for (const at of [FAKE.train.entries[0].at, FAKE.train.entries[3].at, FAKE.train.entries[4].at]) assert.ok(seen.includes(clock(at)), `the time ${clock(at)} stands there without a tap`);
  for (const text of ['test version', 'The map opens where you are', 'How to go back']) assert.ok(!seen.replaceAll('Show test versions', '').includes(text), `${text} waits behind a tap`);
  await pane.press('e-Walnut-a.is.head');
  for (const text of ['A corrected dose replaces the one saved before', 'and 1 smaller change behind the scenes', 'Never change the words of a medicine', 'Left out: the test server', 'Vercel puts the version before it back within a minute.']) await pane.shows(text);
  assert.ok(!(await pane.drawn()).includes('chore(review)'));
  assert.deepEqual(pane.asked('releaseOne').at(-1), {id: 'Walnut:a'});
  await pane.press('e-Walnut-a.is.head');
  await pane.until(async () => !(await pane.drawn()).includes('How to go back'), 'it folds again');
});

test('releases: one project alone, test versions only when he wants them, and his card one tap away', {skip: noTern}, async t => {
  const pane = await open(t, 'releases', 'Labels for valuable packages work before holidays');
  await pane.press('filter.f2');
  await pane.until(async () => !(await pane.drawn()).includes('Medicine you type'), 'only ORB');
  await pane.shows('Order emails show the size of every pot');
  await pane.press('filter.f3');
  await pane.until(async () => !(await pane.drawn()).includes('13 things, for example'), 'its own releases one by one');
  await pane.shows('A list of all you asked for');
  await pane.press('filter.f1');
  await pane.shows('Medicine you type');
  await pane.press('tests.switch');
  await pane.shows('1 test version');
  await pane.press('filter.all');
  await pane.press('do.answer');
  await pane.until(async () => !(await pane.drawn()).includes('Coming up'), 'it leads to Needs');
});

test('releases: whatever an answer leaves out costs its own entry only, never the page', {skip: noTern}, async t => {
  const pane = await open(t, 'releases', 'Labels for valuable packages work before holidays');
  await pane.tell('size 1280 3600 2');
  const reads = async (id, answer) => {
    pane.answerWith(JSON.stringify(answer), 'releaseOne');
    const head = `e-${id.replace(/\W/g, '-')}.is.head`;
    await pane.press(head);
    const shown = async () => (await pane.tell(`tree [data-id$='all-${id.replace(/\W/g, '-')}.in']`)).nodes.length > 0;
    // A view that fails leaves the page as it was, still reading.
    await pane.until(async () => (await shown()) && !(await pane.drawn()).includes('Reading all about it'), `${id} opens with ${JSON.stringify(answer).slice(0, 80)}`);
    const seen = await pane.drawn();
    await pane.press(head);
    await pane.until(async () => !(await shown()), `${id} closes`);
    return seen;
  };
  // As the server gave it for a project's next version, which has nothing else.
  const next = await reads('p-1', {id: 'p-1', inside: [{title: 'New', list: ['A pet can have two homes'], more: 0}, {title: 'Smaller things, on the test server', inner: true, list: ['a'], more: 0}, {title: 'Smaller things, built and not tested there yet', inner: true, list: ['b', 'c'], more: 0}], holds: [], links: []});
  assert.ok(next.includes('A pet can have two homes') && next.includes('and 1 smaller change behind the scenes') && next.includes('and 2 smaller changes behind the scenes') && !next.includes('could not be read.'));
  const whole = {...FAKE.releaseOne, ask: 'It needs your yes first.', holds: ['A test'], tested: 'y'};
  for (const field of Object.keys(whole).filter(k => k !== 'id')) {
    for (const value of [undefined, null, Array.isArray(whole[field]) ? [] : '']) {
      if (value === '' && field === 'watch') continue;
      assert.ok(!(await reads('Walnut:a', {...whole, [field]: value})).includes('The details could not be read'), `${field}: ${JSON.stringify(value)}`);
    }
  }
  const broken = await reads('Walnut:a', {...whole, parts: [{name: 'App', state: 'nobody knows'}]});
  assert.ok(broken.includes('The details could not be read.') && broken.includes('Labels for valuable packages'));

  for (const [list, i] of [['entries', 0], ['coming', 0]]) {
    for (const field of Object.keys(FAKE.train[list][i])) {
      for (const value of [undefined, null]) {
        const train = structuredClone(FAKE.train);
        const mark = `Checked ${list} ${field} ${value}`;
        train[list][i][field] = value;
        train.entries[4].title = mark;
        pane.answerWith(JSON.stringify(train), 'train');
        await pane.tell('key r');
        await pane.shows(mark);
      }
    }
  }
});

test('releases: what went wrong stays on top, and what could not be read is said', {skip: noTern}, async t => {
  const train = structuredClone(FAKE.train);
  Object.assign(train, {running: [], readAt: Date.now() - 3_600_000, missing: [{name: 'App Store', why: 'Apple does not answer'}]});
  train.entries[4].at = Date.now() - 5 * 3_600_000;
  train.entries[4].watch = {state: 'bad', text: '2 new errors since then: PaymentTimeout.', url: 'https://example.com/issue/9'};
  const pane = await open(t, 'releases', '2 new errors since then: PaymentTimeout.', {answers: {...FAKE, train, leadOpen: {opened: 'Opened the lead chat'}}});
  const seen = await pane.drawn();
  for (const text of ['and not again since then', 'Could not be read just now: App Store', 'Look at it']) assert.ok(seen.includes(text), text);
  await pane.press('do.lead');
  await pane.until(() => pane.asked('leadOpen').length === 1, 'it brings the lead chat up, and does nothing else');
});

test('today: what comes next and what went live, each once and leading to its entry', {skip: noTern}, async t => {
  const pane = await open(t, 'today', 'Coming up next', {phone: true});
  await pane.tell('size 390 3000 3');
  await pane.shows('Went live');
  const seen = await pane.drawn();
  assert.ok(seen.includes('Medicine you type stays in your own words'));
  assert.ok(!seen.includes('A list of all you asked for'), 'Huskyline itself is no news');
  assert.ok(!seen.includes('Only smaller things'));
  await pane.press('live.w0.show');
  await pane.shows('How to go back');
});

test('today: what is ready opens in its place, is counted, and private facts come only with his tap', {skip: noTern}, async t => {
  const pane = await open(t, 'today', 'Weekly call with the shop, in', {phone: true});
  // So that no button of it is below the edge, whatever else stands on Today.
  await pane.tell('size 390 1800 3');
  await pane.until(() => pane.asked('/ready/seen').length, 'what he sees is counted');
  assert.deepEqual(pane.asked('/ready/seen')[0].keys, ['call:1', 'crash:WALNUT-APP-33']);
  await pane.shows('You promised: Kim will send Dana Lee the export');
  assert.ok(!(await pane.drawn()).includes('Dana Lee asked what it costs'));
  await pane.press('r1');
  await pane.shows('Dana Lee asked what it costs for a year.');
  assert.deepEqual(pane.asked('/ready/opened'), [{key: 'call:1'}]);
  assert.equal(pane.asked('/ready/private').length, 0);
  pane.answerWith(JSON.stringify({facts: [{name: 'Dana Lee', kind: 'contract', at: Date.now(), text: 'Rent is due in January.'}]}), '/ready/private');
  await button(pane, 'Show what is private too');
  await pane.shows('Rent is due in January.');
  await pane.press('r1.in.top.text');
  await pane.until(async () => !(await pane.drawn()).includes('Rent is due'), 'it is gone when he closes it');
  await pane.press('r1');
  await pane.shows('Show what is private too');
  assert.ok(!(await pane.drawn()).includes('Rent is due'));
});

test('today: nothing prepared, nothing shown; what he never opens takes one line', {skip: noTern}, async t => {
  const [call, ...rest] = FAKE['/ready/list'].items;
  const pane = await open(t, 'today', '2 more things are ready', {answers: {...FAKE, '/ready/list': {items: [], less: [call, ...rest], notChecked: []}}});
  assert.ok(!(await pane.drawn()).includes('Weekly call with the shop'));
  pane.answerWith(JSON.stringify({items: [], less: [], notChecked: []}), '/ready/list');
  await pane.tell('key r');
  await pane.until(async () => !/ready/i.test(await pane.drawn()), 'there is no trace of it');
});

const ABOUT = JSON.parse(readFileSync(join(ROOT, 'tern/about.json'), 'utf8')).views;

test('every page and every project says in one sentence what it is for', {skip: noTern}, async t => {
  const pane = await open(t, 'today', ABOUT.today.line);
  const heard = new Set([ABOUT.today.line]);
  for (const tab of ['needs', 'requests', 'todos', 'memory', 'system']) {
    await pane.tab(tab);
    await pane.tell('wait 300');
    const subs = (await pane.tell("tree [data-id*='subs.']")).nodes.filter(n => n.tag === 'button').map(n => n.text);
    for (const sub of subs.length ? subs : [null]) {
      if (sub) await pane.sub(sub);
      const line = await pane.until(async () => {
        await pane.tell('wait 50');
        const drawn = await pane.drawn();
        return Object.values(ABOUT).map(v => v.line).find(l => drawn.includes(l) && (!heard.has(l) || ['Walnut'].includes(sub)));
      }, `a sentence on ${tab}, ${sub}`);
      heard.add(line);
    }
  }
  assert.deepEqual([...heard].sort(), Object.values(ABOUT).map(v => v.line).sort(), 'and none is written for a page that is gone');
  await pane.tab('todos');
  await pane.sub('All');
  await pane.shows('Your pet app and website.');
});

test('the sentence is large once, then gray; ? tells the rest in a few words and closes', {skip: noTern}, async t => {
  for (const [at, {what, can, example}] of Object.entries(ABOUT)) assert.ok(`${what} ${can} ${example}`.split(/\s+/).length <= 60, at);
  const pane = await open(t, 'todos', ABOUT.todos.line, {phone: true});
  await button(pane, 'Got it');
  await pane.until(async () => !(await pane.drawn()).includes('Got it'), 'it is not asked again');
  await pane.shows(ABOUT.todos.line);
  await button(pane, '?');
  await pane.shows(ABOUT.todos.example);
  await pane.tell('key Escape');
  await pane.until(async () => !(await pane.drawn()).includes(ABOUT.todos.example), 'Esc closes it');
  await button(pane, '?');
  await pane.shows(ABOUT.todos.example);
  await pane.tell('click 195 130');
  await pane.until(async () => !(await pane.drawn()).includes(ABOUT.todos.example), 'a tap beside it closes it');
  assert.ok((await pane.drawn()).includes('3 yours'), 'and does nothing beneath');
});

test('lead chat: one opens at once; of several he picks, sees where something waits, and makes another', {skip: noTern}, async t => {
  const pane = await open(t, 'today', 'Weekly call with the shop');
  pane.answerWith('{"opened": "Opened the lead chat"}', 'leadOpen');
  await pane.press('line.lead');
  await pane.until(() => pane.asked('leadOpen').length === 1, 'it opens');
  assert.deepEqual(pane.asked('leadOpen'), [{}]);
  const main = FAKE.leads.leads[0];
  pane.answerWith(JSON.stringify({leads: [main, {id: 'orb', name: 'Cards', main: false, projects: ['ORB'], notes: '', open: false, waits: 2}]}), 'leads');
  pane.answerWith(JSON.stringify([{name: 'Walnut'}, {name: 'ORB'}]), 'projects');
  await pane.tell('key r');
  await pane.until(() => pane.asked('leads').length > 1, 'they are read again');
  await pane.tell('wait 300');
  await pane.press('line.lead');
  await pane.shows('2 for you');
  assert.equal(pane.asked('leadOpen').length, 1, 'nothing opens before he picks');
  // It comes in with a movement, and a click on its way misses.
  const settled = async () => {
    await new Promise(done => setTimeout(done, 500));
    await pane.tell('wait 500');
  };
  await settled();
  await pane.until(async () => {
    await pane.press('leads.in.new');
    await new Promise(done => setTimeout(done, 200));
    await pane.tell('wait 100');
    return (await pane.drawn()).includes('Its name');
  }, 'he can name a new one');
  await settled();
  await pane.press('field-lead-name');
  await pane.tell('type "Pets"');
  await pane.press('projects.p1');
  await pane.until(async () => (await pane.tell("tree [data-id$='projects.p1']")).nodes[0].class.includes(' on'), 'it is picked');
  pane.answerWith('{"lead": "Pets", "projects": ["Walnut"], "opened": "Opened Pets"}', 'leadNew');
  await pane.until(async () => {
    if (!pane.asked('leadNew').length) await pane.press('making.make');
    await new Promise(done => setTimeout(done, 200));
    return pane.asked('leadNew').length === 1;
  }, 'it is made');
  assert.deepEqual(pane.asked('leadNew'), [{name: 'Pets', projects: ['Walnut']}]);
});

test('today: what got finished before midnight and a failed release are named, also while the briefing cannot be read', {skip: noTern}, async t => {
  const view = structuredClone(FAKE.workView);
  view.doneSince = [{id: 'w-9', project: 'Walnut', text: 'The evening piece.', state: '', since: Date.now() - 60_000}, {id: 'w-8', project: 'ORB', text: 'The one before.', state: '', since: Date.now() - 120_000}];
  view.waiting[0] = {...view.waiting[0], text: 'App update 1.6.1.', state: 'It ended with an error.', since: Date.now() - 60_000, failedRelease: true};
  view.done = [];
  const pane = await open(t, 'today', 'The evening piece.', {own: true, answers: {...FAKE, brief: null, workView: view}});
  for (const text of ['App update 1.6.1.', 'and 1 more finished']) await pane.shows(text);
});

test('todos: his own stand first in a plain sentence; those for the lead are one line that opens', {skip: noTern}, async t => {
  const pane = await open(t, 'todos', '3 yours', {phone: true});
  writeFileSync(join(pane.dir, 'walnut.txt'), `${LIST.split('==== LATER')[0].replace('Check Android', 'Check Android (branch task/x, 33b8167f). Then tell Dana.')}7. -[] lead: Change the staging password (see ~/.claude.json). It was printed.\n==== LATER ====\n`);
  await pane.tell('wait 10500');
  await pane.shows('The lead takes care of these · 1');
  const seen = await pane.drawn();
  assert.ok(seen.includes('Yours · 3') && seen.includes('2. Check Android.') && !/33b8167f|tell Dana|staging password/.test(seen), seen);
  await pane.press('-lead');
  await pane.shows('7. Change the staging password.');
});

test('today: two columns on a wide Mac, one below that', {skip: noTern}, async t => {
  const pane = await open(t, 'today', 'Weekly call with the shop', {size: [1900, 900]});
  assert.ok(!(await pane.drawn()).includes('Running · 10'), 'half of it is one column');
  await pane.tell('zoom');
  await pane.shows('Running · 10');
});

test('a view he goes to stands there with what was read ahead, before anybody answers', {skip: noTern}, async t => {
  const pane = await openPane(t, 'today', {seed: ({answerWith}) => Object.entries(FAKE).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
  await pane.shows('Weekly call with the shop');
  await readAhead(pane, {agents: 1, room: 1, plansView: 1});
  // Nobody answers any more, and what was read ahead stands there all the same.
  for (const method of ['agents', 'machine', 'plansView']) pane.answerWith(() => new Promise(() => {}), method);
  for (const [tab, sub, words] of [['requests', 'Agents', 'Fast map'], ['system', 'Mac', 'iPhone 17 has been idle'], ['system', 'AI plans', 'All fine. Grok starts over 3 PM']]) {
    await pane.tab(tab);
    await pane.sub(sub);
    await pane.shows(words);
  }
});

test('the real server answers with nothing where nothing changed, and says from when an old answer is', {skip: noTern}, async t => {
  const pane = await openPane(t, 'routines', {prepare: dir => {
    mkdirSync(join(dir, 'views'));
    writeFileSync(join(dir, 'views/plansView.json'), JSON.stringify({at: Date.now() - 3 * 3_600_000, value: FAKE.plansView}));
  }});
  await pane.shows('Every 30 min');
  await pane.until(async () => {
    await pane.tell('wait 2000');
    return pane.replies('mapStatus').includes(304);
  }, 'it is not sent twice');
  await pane.sub('AI plans');
  await pane.shows('This is from 3 h ago.');
});

test('todos: notes to be watched are not counted and stand behind one line; a list nobody made yet is empty', {skip: noTern}, async t => {
  const pane = await openPane(t, 'todos', {
    config: dir => ({areas: [{name: 'Shop', folders: [], repos: [], todo: join(dir, 'shop.txt'), addTo: 'NOW'}, {name: 'Home', folders: [], repos: [], todo: join(dir, 'new/home.txt'), addTo: 'TODO'}]}),
    prepare: dir => writeFileSync(join(dir, 'shop.txt'), '==== NOW ====\n1. -[] Answer the vet\n\n==== WATCH: after the release ====\n2. -[] Nobody complains\n'),
  });
  await pane.shows('1 yours');
  await pane.shows('Just to watch · 1');
  const drawn = await pane.drawn();
  assert.ok(!drawn.includes('Nobody complains') && !drawn.includes('ENOENT'));
  assert.match(drawn, /Home/);
});

test('connections: opens by itself for somebody new, reads nothing unasked, and mail goes one way he picks', {skip: noTern}, async t => {
  const pane = await openPane(t, 'pane', {size: [1280, 3000], seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER, '/first/view': FIRST.developer.look}).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
  await pane.shows('Let me look around first');
  await pane.tell('zoom');
  await pane.tell('wait 500');
  const choose = structuredClone(FIRST.developer.choose);
  const mail = choose.offers.find(o => o.id === 'mail');
  Object.assign(mail.ways[1], {onMac: undefined, warning: 'This way can also write.'});
  pane.answerWith(JSON.stringify(choose), '/first/look');
  await pane.press('step.do.look');
  await pane.shows('What may I read?');
  assert.deepEqual(pane.asked('/first/look'), [{work: []}]);
  pane.answerWith(JSON.stringify(choose), '/first/view');
  const seen = await pane.drawn();
  for (const text of ['It never', 'Ask your company first whether an AI may read it', 'This way can also write.', 'Open System Settings, Privacy & Security, Calendars.']) assert.ok(seen.includes(text), text);
  pane.answerWith(JSON.stringify(choose), '/first/allow');
  await pane.press('offer-mail.in.ways.way-google.in.do.pick');
  await pane.tell('wait 400');
  await pane.press('field-first-address');
  await pane.tell('type "Mia@tidepool.test"');
  await new Promise(done => setTimeout(done, 300));
  await pane.tell('wait 200');
  await pane.press('offer-mail.in.ways.way-google.in.do.use');
  await pane.shows('Yes, use it');
  assert.equal(pane.asked('/first/allow').length, 0, 'what is risky is asked once more');
  await button(pane, 'Yes, use it');
  await pane.until(() => pane.asked('/first/allow').length === 1, 'it is allowed');
  assert.deepEqual(pane.asked('/first/allow'), [{id: 'mail', on: true, way: 'google', version: mail.version, address: 'Mia@tidepool.test'}]);
});

test('connections: one question at a time; he changes it, leaves one out, skips, and goes back', {skip: noTern}, async t => {
  const pane = await openPane(t, 'connections', {phone: true, seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER, '/first/view': FIRST.agency.questions}).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
  await pane.shows('Are these your projects?');
  await pane.tell('wait 500');
  const [projects, trust] = FIRST.agency.questions.screens;
  const next = structuredClone(FIRST.agency.questions);
  next.screens[0].answer = {value: projects.value.slice(1)};
  pane.answerWith(JSON.stringify(next), '/first/answer');
  await pane.press('step.do.change');
  await pane.press(`e-${projects.value[0].id}.in.out`);
  // The field below moves up into its place first.
  await new Promise(done => setTimeout(done, 300));
  await pane.tell('wait 500');
  await pane.press(`field-first-name-${projects.value[1].id}`);
  await new Promise(done => setTimeout(done, 300));
  await pane.tell('wait 500');
  await pane.tell('type " shop"');
  await new Promise(done => setTimeout(done, 300));
  await pane.tell('wait 500');
  pane.answerWith(JSON.stringify(next), '/first/view');
  await pane.press('step.do.right');
  await pane.shows('What may go live without asking you?');
  const [sent] = pane.asked('/first/answer');
  assert.deepEqual([sent.id, sent.version, sent.value.length, sent.value[0].name, sent.value[0].id], ['projects', projects.version, projects.value.length - 1, `${projects.value[1].name} shop`, projects.value[1].id]);
  assert.deepEqual([sent.value[0].details.folders, sent.value[0].details.branches], [projects.value[1].details.folders, []], 'where it is goes along unchanged');
  assert.ok(!(await pane.drawn()).includes('By yourself'), 'no more freedom here than asking');
  await pane.press('step.do.back');
  await pane.shows('Are these your projects?');
  await pane.press('step.do.right');
  await pane.shows('What may go live without asking you?');
  await pane.press('step.do.skip');
  await pane.until(() => pane.asked('/first/answer').length === 3, 'it is skipped');
  assert.deepEqual(pane.asked('/first/answer')[2], {id: 'trust', version: trust.version, skip: true});
});

test('connections: whoever is set up opens on Today and is not asked', {skip: noTern}, async t => {
  const pane = await open(t, 'pane', 'Weekly call with the shop', {own: true});
  await pane.until(() => pane.asked('/first/view').length > 0, 'it was looked up');
  await pane.tell('wait 300');
  assert.ok(!(await pane.drawn()).includes('Let me look around'));
});

test('memory: topics stand by project and group; one is moved with Undo, opened from its project, and taken apart', {skip: noTern}, async t => {
  const pane = await open(t, 'memory', 'Dana Fischer', {own: true});
  await pane.sub('Topics');
  await pane.shows('Places and map · 3');
  assert.ok(!(await pane.drawn()).includes('Dog parks'), 'a group opens on a tap');
  await pane.press('fold-topics-1-1');
  await pane.shows('1 smaller one');
  const page = {...FAKE_OWNER['/owner/memory-page'], id: 't-map', kind: 'topic', name: 'The map', aka: [], places: [{project: 'Walnut', group: 'Places and map', byOwner: false}], goesWith: [{id: 't-parks', name: 'Dog parks', kind: 'topic', shared: 4, open: 1}]};
  page.facts = [{...page.facts[0], projects: ['Walnut']}, {...page.facts[0], id: 'f9', text: 'ORB wants a map of shops.', projects: ['ORB']}];
  pane.answerWith(JSON.stringify(page), '/owner/memory-page');
  await pane.tell('wait 500');
  await pane.press('p-t-map');
  for (const text of ['Listed under Walnut, Places and map', 'Dog parks · 1 open', 'About other projects · 1', 'Also in here · 1']) await pane.shows(text);
  assert.ok(!(await pane.drawn()).includes('ORB wants a map'));
  assert.deepEqual(pane.asked('/owner/memory-page').at(-1), {id: 't-map', project: 'Walnut'});
  await button(pane, 'Move');
  await pane.shows('Where should it go?');
  await button(pane, 'Shipping');
  await button(pane, 'Put it here');
  await pane.until(() => pane.asked('/owner/memory-move').length === 1, 'it is moved');
  assert.deepEqual(pane.asked('/owner/memory-move')[0], {id: 't-map', places: [{project: 'Walnut', group: 'Places and map'}, {project: 'ORB', group: 'Shipping'}]});
  await pane.press('undo.1');
  await pane.until(() => pane.asked('/owner/memory-move').length === 2, 'and back');
  assert.deepEqual(pane.asked('/owner/memory-move')[1], {id: 't-map', places: [{project: 'Walnut', group: 'Places and map'}]});
  await pane.press('fold-memory-joined');
  await button(pane, 'Take apart');
  await pane.shows('Each gets its own page again');
  assert.equal(pane.asked('/owner/memory-split').length, 0);
  await button(pane, 'Take apart', 1);
  await pane.until(() => pane.asked('/owner/memory-split').length === 1, 'it is taken apart');
  assert.deepEqual(pane.asked('/owner/memory-split'), [{joined: 7}]);
});

const MANY = {open: Array.from({length: 12}, (_, i) => ({id: `need-${String(i).padStart(12, '0')}`, version: 1, project: 'Walnut', kind: 'question', question: `Should reminders for unpaid invoices go out on weekends too, case ${i}?`, background: 'Three vets asked for it.', choices: ['On', 'Off', 'Per clinic'], recommended: 'Per clinic', accepts: 'Per clinic', askedBy: 'the lead', askedAt: Date.now(), earlier: [], status: 'open'})), count: 12, snoozed: [], ready: [], history: [], rejected: [], lead: [], undelivered: 0};

/** Goes through every page, and gives what is drawn wider than the screen on each of them. */
const tooWide = async (pane, width) => {
  const wide = [];
  const look = async page => {
    await pane.tell('wait 400');
    // Tern measures a table in a row of its own that nobody sees, and lets the edge of the numbers on top stand out to the left.
    for (const n of (await pane.tell('tree .sf, .sf *')).nodes) if (n.rect[2] > 0 && !/^0+$/.test(n.text ?? '') && !/sf-tbl-probe|sf-tbl-h|sf-stat/.test(n.class ?? '') && (n.rect[0] < -1 || n.rect[0] + n.rect[2] > width + 1)) wide.push(`${page}: ${n.id ?? n.class ?? ''} “${(n.text ?? '').slice(0, 60)}” ends at ${Math.round(n.rect[0] + n.rect[2])}`);
  };
  return {wide, look};
};

for (const [width, text] of [[360], [390], [430], [360, 18]]) test(`all six tabs and what is below them fit a phone ${width} points wide${text ? ' with large text' : ''}`, {skip: noTern}, async t => {
  const pane = await openPane(t, 'today', {phone: true, width, text, seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER, needs: MANY, '/owner/shows': SHOWS}).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
  await pane.shows('Weekly call with the shop');
  const {wide, look} = await tooWide(pane, width);
  await look('today');
  await pane.tab('needs');
  await look('needs');
  for (const [tab, subs] of [['requests', ['Requests', 'Running', 'Done today', 'Agents', 'Releases', 'Chats']], ['todos', ['All', 'New project']], ['memory', ['People', 'Goals', 'Topics', 'Decisions']], ['system', ['Mac', 'Routines', 'AI plans', 'Permissions', 'Connections']]]) {
    await pane.tab(tab);
    for (const sub of subs) {
      await pane.sub(sub);
      await look(`${tab}, ${sub}`);
    }
  }
  assert.deepEqual(wide, []);
});

for (const [width, text] of [[360], [360, 18]]) test(`what opens fits a phone ${width} points wide${text ? ' with large text' : ''}: cards, choices, questions and windows`, {skip: noTern}, async t => {
  const areas = ['Walnut', 'ORB', 'Personal', 'Bug hunt', 'Machines', 'The harbour museum', 'Bakery', 'Choir', 'Dentist', 'Garden and the house'];
  const leads = {leads: [{name: 'Lead', main: true, projects: [], open: true, waits: 2}, {name: 'The lead of the harbour museum', projects: ['The harbour museum', 'Bakery'], open: false, waits: 1}]};
  const pane = await openPane(t, 'today', {
    phone: true, width, text,
    config: dir => ({areas: areas.map((name, i) => ({name, folders: [], repos: [], todo: join(dir, `list-${i}.txt`), addTo: 'NOW'}))}),
    prepare: dir => areas.forEach((name, i) => writeFileSync(join(dir, `list-${i}.txt`), LIST)),
    seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER, needs: MANY, leads, '/owner/shows': SHOWS}).forEach(([method, value]) => answerWith(JSON.stringify(value), method)),
  });
  await pane.shows('Weekly call with the shop');
  await pane.tell('wait 500');
  const {wide, look} = await tooWide(pane, width);
  const then = async (name, ...keys) => {
    for (const key of keys) {
      await pane.press(key);
      await new Promise(done => setTimeout(done, 200));
      await pane.tell('wait 500');
    }
    await look(name);
  };
  await then('what is this page', 'line.help');
  await then('closed again', 'help.close');
  await then('lead chats', 'line.lead');
  await then('a new lead chat', 'leads.in.new');
  await then('closed again', 'leads.close');
  await pane.tab('needs');
  await then('snooze', 'more.snooze');
  await then('select', 'select', 'groups.all');
  await then('go through them', 'select', 'end.deck');
  await pane.tab('todos');
  await pane.sub('Garden and the house');
  await pane.tell('click ".sf-card"');
  await then('a todo');
  await pane.tab('memory');
  await then('a person', 'p-p-dana');
  await pane.tab('memory');
  await pane.sub('Topics');
  await pane.tell('wait 500');
  await then('a group', 'fold-topics-1-1');
  await pane.tab('system');
  await pane.sub('Permissions');
  await button(pane, 'By yourself', 1);
  await then('a question before it');
  assert.deepEqual(wide, []);
});

test('the tabs keep their look while the width jumps between two devices, and columns change only when it stays', {skip: noTern}, async t => {
  const pane = await openPane(t, 'today', {size: [1900, 900], seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER}).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
  await pane.shows('What matters now');
  await pane.tell('zoom');
  await pane.shows('Running · 10');
  const top = async () => (await pane.tell("tree [data-id*='main.tabs']")).nodes.map(n => n.text);
  const before = await top();
  for (const word of ['Today', 'Needs', 'Requests', 'Todos', 'Memory', 'System']) assert.ok(before.includes(word), word);
  for (const width of [480, 1900, 560, 1900, 390, 1900]) {
    await pane.tell(`size ${width} 900 2`);
    await new Promise(done => setTimeout(done, 100));
    await pane.tell('wait 200');
    assert.deepEqual(await top(), before, `at ${width}`);
    assert.ok((await pane.drawn()).includes('Running · 10'), `nothing else jumps at ${width}`);
  }
  await pane.tell('size 480 900 2');
  await pane.until(async () => {
    await pane.tell('wait 500');
    return !(await pane.drawn()).includes('Running · 10');
  }, 'one column once it stays narrow');
  assert.deepEqual(await top(), before);
});

test('an empty tab says what was found and offers one button; reading mail takes a tap here, and a sample keeps nothing', {skip: noTern}, async t => {
  const tabs = {
    ...FAKE.tabStarts.tabs,
    needs: {found: 'Nothing needs you.', why: 'This is how it looks when something does.', button: 'Show me one', does: 'sample'},
    memory: {found: 'Read the last 30 days of Mail?', why: 'It is counted first.', button: 'Count first', does: 'memoryCount', cost: 'a few seconds, no AI'},
    releases: {found: 'You use Vercel.', why: 'It knows which version is live.', button: 'Show what is live', does: 'offer', arg: 'vercel'},
  };
  const pane = await openPane(t, 'needs', {phone: true, seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER, tabStarts: {step: 'done', tabs}, '/first/view': FIRST.agency.done, '/first/memory': {step: 'counted'}}).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
  await pane.shows('This is how it looks when something does.');
  await pane.tell('wait 500');
  await button(pane, 'Show me one');
  await pane.shows('Print 100 or 500 cards?');
  await pane.tell('wait 500');
  await pane.press('sample.in.do.a');
  await pane.shows('You said 500.');
  assert.deepEqual([pane.asked('/needs/answer').length, (await pane.api('needs')).history.length], [0, 0]);
  await pane.press('sample.close');
  await new Promise(done => setTimeout(done, 300));
  await pane.tell('wait 500');
  await pane.tab('memory');
  await button(pane, 'Count first');
  await pane.until(() => pane.asked('/first/memory').length === 1, 'it is counted');
  assert.deepEqual(pane.asked('/first/memory'), [{do: 'count'}]);
  await pane.tab('requests');
  await pane.sub('Releases');
  await button(pane, 'Show what is live');
  await pane.shows('What I may read');
});

test('connections: what a source left in the memory is forgotten only after one more question', {skip: noTern}, async t => {
  const pane = await openPane(t, 'connections', {size: [1280, 3000], seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER, '/first/view': FIRST.agency.done, '/first/memory': {step: 'done', forgotten: 12}}).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
  await pane.shows('Monday round');
  await pane.tell('wait 500');
  await pane.press('offer-calendar.in.forget.forget');
  await pane.shows('This cannot be undone.');
  assert.equal(pane.asked('/first/memory').length, 0);
  await button(pane, 'Stop and forget', -1);
  await pane.until(() => pane.asked('/first/memory').length === 1, 'it is forgotten');
  assert.deepEqual(pane.asked('/first/memory'), [{do: 'forget', source: 'calendar'}]);
});

test('connections: who is set up sees what is read today, and stops one with a tap that can be taken back', {skip: noTern}, async t => {
  const pane = await open(t, 'connections', 'Connected today', {own: true, phone: true});
  const seen = await pane.drawn();
  for (const text of ['Mail · kim@walnut.example', 'Stopped. Nothing is read from there', 'Your agents work in it']) assert.ok(seen.includes(text), text);
  assert.match(seen, /Walnut · Read 1\d min ago/);
  assert.ok(!seen.includes('Look around'));
  const stopped = structuredClone(FAKE_OWNER['/owner/sources']);
  stopped.sources[0].on = false;
  pane.answerWith(JSON.stringify(stopped), '/owner/source');
  await button(pane, 'Stop');
  await pane.shows('What was noted from it stays');
  await pane.press('undo.1');
  await pane.until(() => pane.asked('/owner/source').length === 2, 'it is started again');
  assert.deepEqual(pane.asked('/owner/source'), [{key: 'mail:kim@walnut.example', on: false}, {key: 'mail:kim@walnut.example', on: true}]);
});

test('connections: after the last question stands what comes next, and the empty tabs are looked at anew', {skip: noTern}, async t => {
  const last = structuredClone(FIRST.developer.questions);
  for (const screen of last.screens.slice(0, -1)) screen.answer = {skipped: true};
  const pane = await openPane(t, 'connections', {phone: true, seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER, '/first/view': last, '/first/answer': FIRST.developer.done}).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
  await pane.shows('Shall these go on your list?');
  await pane.tell('wait 500');
  pane.answerWith(JSON.stringify(FIRST.developer.done), '/first/view');
  const before = pane.asked('tabStarts').length;
  await pane.press('step.do.right');
  await pane.shows('Everything you allowed is set up.');
  assert.ok(pane.asked('tabStarts').length > before);
  assert.ok(!(await pane.drawn()).includes('It never'), 'the long page waits behind a button');
  await pane.tell('wait 500');
  await button(pane, FIRST.developer.done.offers.some(o => o.on && o.id !== 'code') ? 'Choose what I remember' : 'Go to your list');
  await pane.shows(FIRST.developer.done.offers.some(o => o.on && o.id !== 'code') ? 'Find a name' : 'Find a todo');
});

test('everything says the name the owner uses, what is sent keeps the stored one, and both are found', {skip: noTern}, async t => {
  const needs = structuredClone(MANY);
  Object.assign(needs.open[0], {project: 'Huskyline', question: 'May Huskyline look at the app Huskyline reader?'});
  const requests = structuredClone(FAKE.requests);
  const pane = await openPane(t, 'needs', {
    config: dir => ({appName: 'Husky', areas: [{name: 'Huskyline', folders: [], repos: [], todo: join(dir, 'own.txt'), addTo: 'NOW'}]}),
    prepare: dir => writeFileSync(join(dir, 'own.txt'), '==== NOW ====\n1. -[] Make Huskyline quicker\n2. -[] Water the garden\n'),
    seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER, needs, requests}).forEach(([method, value]) => answerWith(JSON.stringify(value), method)),
  });
  await pane.shows('May Husky look at the app Huskyline reader?');
  await pane.tell('wait 500');
  await pane.tab('todos');
  await pane.shows('1. Make Husky quicker');
  assert.ok(!(await pane.drawn()).includes('Huskyline'), await pane.drawn());
  for (const typed of ['huskyline', 'husky']) {
    await pane.press('field-find');
    await pane.tell(`type "${typed}"`);
    await pane.until(async () => {
      await pane.tell('wait 50');
      const seen = await pane.drawn();
      return seen.includes('Make Husky quicker') && !seen.includes('Water the garden');
    }, `“${typed}” finds it`);
    for (const _ of typed) await pane.tell('key Backspace');
    await pane.shows('Water the garden');
    await pane.tell('wait 300');
  }
  await new Promise(done => setTimeout(done, 300));
  await pane.tell(`click "[data-id*='field-add-']"`);
  await pane.tell('type "Huskyline in blue"');
  await pane.until(async () => (await pane.drawn()).includes('Huskyline in blue'), 'what is typed stays as it was typed');
  await button(pane, 'Add');
  await pane.until(() => readFileSync(join(pane.dir, 'own.txt'), 'utf8').includes('3. -[] Huskyline in blue'), 'and is stored so');
});

test('look: what is new to see stands on Today and at its request; one tap opens it beside, the next closes it', {skip: noTern}, async t => {
  const show = {id: 'show-00000001', title: 'The new sign-in', at: Date.now() - 60_000, request: 'r-000002', project: 'Walnut', files: [{kind: 'film', file: '/nowhere/1.mp4', name: '1.mp4', seconds: 75}]};
  const {request: _, ...loose} = show;
  const pane = await open(t, 'requests', 'Walnut · 3', {own: true, size: [1000, 2400]});
  pane.answerWith(JSON.stringify({shows: [show, {...loose, id: 'show-00000002', title: 'His pass', private: true}, {...loose, id: 'show-00000003', title: 'Seen before', seenAt: 1}]}), '/owner/shows');
  await pane.tab('today');
  await pane.shows('The new sign-in');
  await pane.shows('Film, 1 min 15 s');
  await pane.shows('Private');
  assert.ok(!(await pane.drawn()).includes('Seen before'));
  // What has just moved takes no tap.
  await pane.tell('wait 2000');
  await pane.press(`look-${show.id}.in.text.do.open`);
  await pane.until(() => pane.asked('/owner/show-open').length === 1, 'his tap arrives');
  await pane.shows('Close');
  const {id, pane: beside} = pane.asked('/owner/show-open').at(-1);
  assert.deepEqual([id, Number.isInteger(beside)], [show.id, true]);
  pane.answerWith(JSON.stringify({open: false}), '/owner/show-open');
  await pane.press(`look-${show.id}.in.text.do.open`);
  await pane.until(async () => !(await pane.drawn()).includes('Close'), 'closed again');
  await pane.tab('requests');
  await pane.shows('Larger pictures on the visit page');
  assert.ok(!(await pane.drawn()).includes('The new sign-in'));
  await pane.press('r-000002');
  await pane.shows('The new sign-in');
});
