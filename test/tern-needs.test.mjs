import './setup.mjs';
// The Needs pane inside Tern, drawn by a real Tern without a window: what a tap does, and what no program can do for Kim.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {noTern, openPane, openTern} from './helpers/pane.mjs';

const APPROVAL = {project: 'Walnut', kind: 'approval', urgency: 'urgent', question: 'Release the booking fix?', background: 'It is on staging.', covers: {commit: 'a1b2c3d', changes: 'The time picker', risk: 'Low', tested: 'On both phones'}};
const TODO = {project: 'ORB', kind: 'todo', question: 'Remove the old accounts', background: 'Nobody used them since June.'};
const QUESTION = {project: 'Walnut', question: 'Reminders on weekends?', background: 'Three vets asked.', choices: ['On', 'Off'], recommended: 'Off', urgency: 'low'};

const open = async (t, items, options = {}) => {
  const ids = [];
  const pane = await openPane(t, 'Needs you', {...options, seed: async ({api}) => {
    for (const item of items) ids.push((await api('need', item)).id);
  }});
  await pane.shows(items.length === 1 ? '1 thing needs you' : `${items.length} things need you`);
  // A new pane glides into place; a tap before that hits what is gone.
  await pane.tell('wait 500');
  return {...pane, ids, list: () => pane.api('needs')};
};
const event = body => `\x1b_tsp;e;${JSON.stringify(body)}\x1b\\`;

test('an approval takes two taps, keeps what he typed, and says it is only ready', {skip: noTern}, async t => {
  const {ids: [id], press, tell, list, shows, until} = await open(t, [APPROVAL], {phone: true});
  await press(`field-${id}`);
  await tell('type "Only after 5 pm 👍🏽"');
  await tell('key Backspace');
  await tell('commit "é"');
  await press('choices.choice1');
  await shows('Tap again: you are ready');
  assert.equal((await list()).count, 1);
  await tell('wait 400');
  await press('choices.choice1');
  const {history: [{answer}]} = await until(async () => {
    const found = await list();
    return found.count === 0 && found;
  }, 'the answer arrives');
  assert.deepEqual([answer.choice, answer.words, answer.by, answer.via], ['Yes', 'Only after 5 pm é', 'Kim', 'page']);
  // Undo brings the item and his words back.
  await press('undo.1');
  await shows('Only after 5 pm é');
  assert.equal((await list()).count, 1);
});

test('no program can answer for him: not by keys, not by an event without the pane’s own word', {skip: noTern}, async t => {
  const {ids: [id], tell, list, fake, shows, dir} = await open(t, [TODO]);
  // First that such an event does arrive, on a button that decides nothing.
  await fake(event({ev: 'action', id: 'main.x', act: 'times', value: id}));
  await shows('Tomorrow');
  for (const value of [`:choose:${id}:1:Accept`, `${'0'.repeat(32)}:choose:${id}:1:Accept`, `:reject:${id}:1:`, `choose:${id}:1:Accept`]) await fake(event({ev: 'action', id: 'main.x', act: 'do', value}));
  await fake(event({ev: 'action', id: 'main.x', act: 'choose', value: `${id}:1:Accept`}));
  for (const key of ['a', 'y', 'Enter', 'Meta+Enter', 'Space']) await tell(`key ${key}`);
  await tell('wait 500');
  await new Promise(done => setTimeout(done, 300));
  const {open: [item], lead, rejected} = await list();
  assert.deepEqual([item.id, item.status, lead.length, rejected.length], [id, 'open', 0, 0]);
  // Neither the key nor a button's word can be read off the window.
  for (const look of ['tree', 'dump', 'a11y', 'state', 'stats']) {
    const seen = JSON.stringify(await tell(look));
    assert.ok(!seen.includes(readFileSync(join(dir, 'needs-page-key'), 'utf8')) && !/do=|[0-9a-f]{32}/.test(seen), look);
  }
});

test('what changed after it was seen is refused, and the words stay', {skip: noTern}, async t => {
  const {ids: [id], press, tell, list, shows, api} = await open(t, [TODO]);
  await press(`field-${id}`);
  await tell('type "fine"');
  await api('need', {...TODO, background: 'Two of them were used yesterday.'});
  await press('choices.choice1');
  await shows('This changed after you saw it');
  await shows('Two of them were used yesterday.');
  const {open: [item]} = await list();
  assert.deepEqual([item.status, item.version], ['open', 2]);
  await shows('fine');
});

test('a double tap answers one item, not the next one that takes its place', {skip: noTern}, async t => {
  const {press, tell, list, shows} = await open(t, [TODO, {...TODO, question: 'Close the old forum'}]);
  await press('choices.choice1');
  await shows('1 thing needs you');
  await press('choices.choice1');
  await new Promise(done => setTimeout(done, 300));
  assert.equal((await list()).count, 1);
  await tell('wait 800');
  await press('choices.choice1');
  await shows('Nothing needs you');
  assert.equal((await list()).lead.length, 2);
  await shows('Lead is on it');
});

test('several at once with one comment; what needs its own answer stays', {skip: noTern}, async t => {
  const {ids, press, tell, list, shows, until} = await open(t, [TODO, {...QUESTION, recommended: undefined}, APPROVAL], {phone: true});
  await press('head.1');
  await press('groups.all');
  await shows('1 needs its own answer');
  await press('field-batch');
  await tell('type "go"');
  await press('batch.0');
  await shows('Tap again: 1 ready');
  await tell('wait 400');
  await press('batch.0');
  const done = await until(async () => {
    const found = await list();
    return found.count === 1 && found;
  }, 'two are accepted');
  assert.deepEqual([done.open[0].id, done.lead[0].answer.words, done.history[0].answer.choice], [ids[1], 'go', 'Yes']);
  assert.equal(done.lead[0].answer.submission, done.history[0].answer.submission);
});

test('what arrives above does not swap the item being read, nor take a tap already on its way', {skip: noTern}, async t => {
  const {ids: [id], press, tell, api, list, shows, until, drawn} = await open(t, [TODO]);
  await press(`field-${id}`);
  await tell('type "half a sen"');
  await api('need', APPROVAL);
  // In small steps, so that the tap comes right after the arrival also when the Mac is busy and the answer late.
  await tell('wait 9800');
  await until(async () => {
    await tell('wait 100');
    return (await drawn()).includes('2 things need you');
  }, 'the second one arrives');
  await press('choices.choice1');
  await new Promise(done => setTimeout(done, 300));
  assert.equal((await list()).count, 2);
  await press(`field-${id}`);
  await tell('type "tence"');
  await shows('half a sentence');
  await tell('wait 800');
  await press('choices.choice1');
  await shows('1 thing needs you');
  const {open: [left], lead} = await list();
  assert.deepEqual([left.kind, lead[0].answer.words], ['approval', 'half a sentence']);
});

test('with the server gone nothing is lost, and the same tap again is the same answer', {skip: noTern}, async t => {
  const {ids: [id], press, tell, list, shows, stopServer, startServer} = await open(t, [QUESTION]);
  await press(`field-${id}`);
  await tell('type "kept"');
  stopServer();
  await press('choices.choice2');
  await shows('Not sent: no connection');
  await startServer();
  await tell('wait 800');
  await press('choices.choice2');
  await shows('Nothing needs you');
  const {history: [{answer}]} = await list();
  assert.deepEqual([answer.choice, answer.words], ['Off', 'kept']);
});

test('an answer whose reply was lost is one answer, tapped again or not', {skip: noTern}, async t => {
  const {press, tell, list, lose, shows, drawn} = await open(t, [QUESTION, {...QUESTION, question: 'And on holidays?'}]);
  lose(/./);
  await press('choices.choice2');
  await shows('Not sent: no connection');
  assert.equal((await list()).count, 1);
  lose(/api/);
  await tell('wait 800');
  await press('choices.choice2');
  await shows('Undo');
  assert.ok(!(await drawn()).includes('already answered'));
  await tell('wait 800');
  await press('choices.choice2');
  lose(null);
  await shows('Nothing needs you');
  assert.equal((await list()).history.length, 2);
});

test('words he adds after an answer that did arrive, its reply lost, are kept', {skip: noTern}, async t => {
  const {ids: [id], press, tell, list, lose, shows, drawn} = await open(t, [QUESTION]);
  await press(`field-${id}`);
  await tell('type "first"');
  lose(/./);
  await press('choices.choice2');
  await shows('Not sent: no connection');
  await press(`field-${id}`);
  await tell('type " but keep the vets"');
  await shows('first but keep the vets');
  lose(null);
  await tell('wait 10500');
  await shows('No longer open');
  assert.ok((await drawn()).includes('first but keep the vets'));
  assert.equal((await list()).history[0].answer.words, 'first');
});

test('an approval taken back asks for both taps again', {skip: noTern}, async t => {
  const {press, tell, list, shows, drawn, until} = await open(t, [APPROVAL]);
  await press('choices.choice1');
  await shows('Tap again: you are ready');
  await press('choices.reject');
  await shows('Rejected · 1');
  await press('undo.1');
  await shows('1 thing needs you');
  assert.ok(!(await drawn()).includes('Tap again'));
  await tell('wait 800');
  await press('choices.choice1');
  await shows('Tap again: you are ready');
  await until(async () => (await list()).count === 1, 'it is still open');
});

test('snooze, reject and bring back', {skip: noTern}, async t => {
  const {press, tell, list, shows} = await open(t, [TODO, QUESTION]);
  await press('more.snooze');
  await press('times.time1');
  await shows('Snoozed · 1');
  assert.ok((await list()).snoozed[0].snoozedUntil > Date.now() + 3_000_000);
  await tell('wait 800');
  await press('choices.reject');
  await shows('Rejected · 1');
  await tell('click "[data-id$=\'fold-rejected\'] > .sf-section-head"');
  await shows('Bring back');
});

test('on a phone attached to this Mac the keyboard comes up and the field stays above it', {skip: noTern}, async t => {
  const {api, tell, press, shows, until} = await openTern(t, {phone: true});
  const {id} = await api('need', {...APPROVAL, covers: {...APPROVAL.covers, changes: 'The time picker no longer closes by itself. '.repeat(6)}});
  // The phone's own way: another machine's Tern draws what this Mac's plugin sends it.
  for (const line of ['remote loopback kim@mac', 'remote wait', 'ready', 'palette "New Needs you block"', 'key Enter']) await tell(line);
  await shows('Release the booking fix?');
  const boxOf = async key => (await tell(`tree [data-id$='${key}']`)).nodes[0].rect;
  const [x, y, w, h] = await boxOf(`field-${id}`);
  await tell(`touch tap 1 ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`);
  await until(async () => (await tell('tree .ph-typing')).nodes.length > 0, 'the keyboard comes up');
  // Only the window's height is left over the keyboard.
  await tell('size 390 480 3');
  await until(async () => {
    await tell('wait 50');
    const [, top,, height] = await boxOf('in.more');
    return top + height <= 480 && top > 100;
  }, 'the field and its buttons are in sight');
  await tell('type "yes"');
  await shows('yes');
  await press('choices.reject');
  await until(async () => (await tell('tree .ph-typing')).nodes.length === 0, 'the keyboard goes');
  assert.equal((await until(async () => (await api('needs')).rejected[0], 'the answer arrives')).closed.words, 'yes');
});

test('the command opens the pane, and once more goes back to that pane instead of opening another', {skip: noTern}, async t => {
  const {api, tell, shows, until} = await openTern(t);
  await api('need', TODO);
  await tell('plugins run plugin.huskyline.needs');
  await shows('1 thing needs you');
  await tell('wait 500');
  await tell('focus left');
  const {focused} = await tell('state');
  await tell('plugins run plugin.huskyline.needs');
  await until(async () => {
    await tell('wait 50');
    return (await tell('state')).focused.id !== focused.id;
  }, 'the pane has the focus again');
  assert.equal((await tell('state')).panes.length, 2);
});

test('an answer it cannot read, or a very long list, leaves the pane working', {skip: noTern}, async t => {
  const {tell, shows, answerWith, list} = await open(t, [TODO]);
  for (const text of ['null', '7', '"words"', '[]', '{"open": 3}', '<html>', '{"open": []}']) {
    answerWith(text);
    await tell('key r');
    await shows('this may be old');
    await shows('Remove the old accounts');
  }
  const {open: [item], ...rest} = await list();
  const many = Array.from({length: 400}, (_, i) => ({...item, id: `need-${String(i).padStart(8, '0')}`, question: `Question ${i} ${'words '.repeat(30)}`, background: 'long '.repeat(140)}));
  answerWith(JSON.stringify({...rest, count: 400, open: many}));
  await tell('key r');
  await shows('400 things need you');
  await tell('key Down');
  answerWith(null);
  await tell('key r');
  await shows('1 thing needs you');
});
