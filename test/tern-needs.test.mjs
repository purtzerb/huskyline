import './setup.mjs';
// The Needs pane inside Tern, drawn by a real Tern without a window: what a tap does, and what no program can do for Kim.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {createNeeds} from '../src/needs.mjs';
import {BLOCK, noTern, openPane, openTern} from './helpers/pane.mjs';

const APPROVAL = {project: 'Walnut', kind: 'approval', urgency: 'urgent', question: 'Release the booking fix?', background: 'It is on staging.', covers: {commit: 'a1b2c3d', changes: 'The time picker', risk: 'Low', tested: 'On both phones'}};
const TODO = {project: 'ORB', kind: 'todo', question: 'Remove the old accounts', background: 'Nobody used them since June.'};
const QUESTION = {project: 'Walnut', question: 'Reminders on weekends?', background: 'Three vets asked.', choices: ['On', 'Off'], recommended: 'Off', urgency: 'low'};

const open = async (t, items, options = {}) => {
  const ids = [];
  const pane = await openPane(t, 'needs', {...options, seed: async ({api}) => {
    for (const item of items) ids.push((await api('need', item)).id);
  }});
  await pane.shows(items.length === 1 ? '1 waits for your word' : `${items.length} wait for your word`);
  // A new pane glides into place; a tap before that hits what is gone.
  await pane.tell('wait 500');
  return {...pane, ids, list: () => pane.api('needs')};
};
const event = body => `\x1b_tsp;e;${JSON.stringify(body)}\x1b\\`;

test('one tap is his yes, with what he typed; the minute runs under Being done on every page, and Undo there takes it back', {skip: noTern}, async t => {
  const {ids: [id], press, tell, tab, list, shows, until, drawn, replies} = await open(t, [APPROVAL], {phone: true, theirs: true});
  await shows('Your yes counts. You can undo it for a minute');
  await press(`field-${id}`);
  await tell('type "Only after 5 pm 👍🏽"');
  await tell('key Backspace');
  await tell('commit "é"');
  await press('choices.choice1');
  await shows('Your yes. It starts in a minute');
  const {doing: [{answer}]} = await until(async () => {
    const found = await list();
    return found.count === 0 && found;
  }, 'the answer arrives');
  assert.deepEqual([answer.choice, answer.words, answer.by, answer.via, answer.counts, answer.from], ['Yes', 'Only after 5 pm é', 'Kim', 'page', true, 'phone']);
  assert.deepEqual(replies('/needs/once'), [200]);
  await shows('Being done · 1');
  await tab('requests');
  // It begins at 1:00, and Tern's clock only goes on when it is told to.
  const seconds = async () => {
    await tell('wait 300');
    const [, m, s] = (await drawn()).match(/Starts in (\d):(\d\d)/) ?? [];
    return Number(m) * 60 + Number(s);
  };
  const first = await until(seconds, 'the time runs on Work');
  assert.ok(!(await drawn()).includes('Your yes counts'), 'it is no question any more');
  await until(async () => (await seconds()) < first - 1, 'and goes on by itself');
  // Undo brings the item and his words back.
  await press('unsay');
  await until(async () => (await list()).count === 1, 'it is open again');
  await tab('needs');
  await shows('Only after 5 pm é');
});

test('without a net the card goes with the tap, and comes back with a sentence', {skip: noTern}, async t => {
  let answer;
  const {press, tell, shows, list, drawn, answerWith} = await open(t, [APPROVAL]);
  answerWith(() => new Promise(done => (answer = done)), '/needs/once');
  await press('choices.choice1');
  await shows('Nothing needs you');
  assert.equal((await list()).count, 1, 'the server has not heard of it');
  // Read again meanwhile, it stays away.
  await tell('wait 10500');
  assert.ok((await drawn()).includes('Nothing needs you'));
  answer('no answer');
  await shows('1 waits for your word');
  await shows('Release the booking fix?');
  assert.ok(!(await drawn()).includes('It starts in a minute'));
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
  const {open: [item], doing, rejected} = await list();
  assert.deepEqual([item.id, item.status, doing.length, rejected.length], [id, 'open', 0, 0]);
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
  const {press, tell, tab, list, shows, until} = await open(t, [TODO, {...TODO, question: 'Close the old forum'}]);
  await press('choices.choice1');
  await shows('1 waits for your word');
  await press('choices.choice1');
  await until(async () => (await list()).count === 1, 'the first is answered');
  await new Promise(done => setTimeout(done, 500));
  assert.equal((await list()).count, 1);
  await tell('wait 800');
  await press('choices.choice1');
  await shows('Nothing needs you');
  await shows('Being done · 2');
  assert.equal((await list()).doing.length, 2);
  await tab('requests');
  await shows('Remove the old accounts');
});

test('several at once with one comment; what needs its own answer stays', {skip: noTern}, async t => {
  const {ids, press, tell, list, shows, until} = await open(t, [TODO, {...QUESTION, recommended: undefined}, APPROVAL], {phone: true});
  await press('end.select');
  await press('groups.all');
  await shows('2 need their own answer');
  await press('field-batch');
  await tell('type "go"');
  await press('batch.0');
  const done = await until(async () => {
    const found = await list();
    return found.count === 2 && found;
  }, 'one is accepted');
  assert.deepEqual(done.doing.map(i => [i.id, i.answer.words, i.answer.choice]), [[ids[0], 'go', 'Accept']], 'what an approval covers stands on its own page');
});

test('what arrives above does not swap the item being read, nor take a tap already on its way', {skip: noTern}, async t => {
  const {ids: [id], press, tell, api, list, shows, drawn, until} = await open(t, [TODO]);
  await press(`field-${id}`);
  await tell('type "half a sen"');
  await api('need', APPROVAL);
  // In small steps, so that the tap comes right after the arrival also when the Mac is busy and the answer late.
  await tell('wait 9800');
  let came;
  await until(async () => {
    came = Date.now();
    await tell('wait 20');
    return (await drawn()).includes('2 wait for your word');
  }, 'the new one is there');
  // 0.7 seconds later the tap would count, and on a busy Mac so much may have gone by here.
  if (Date.now() - came < 400) {
    await tell(`click "[data-id$='choices.choice1']"`);
    await new Promise(done => setTimeout(done, 300));
    assert.equal((await list()).count, 2);
  }
  await press(`field-${id}`);
  await tell('type "tence"');
  await shows('half a sentence');
  await tell('wait 800');
  await press('choices.choice1');
  await shows('1 waits for your word');
  const {open: [left], doing} = await until(async () => {
    const found = await list();
    return found.doing.length && found;
  }, 'the answer arrives');
  assert.deepEqual([left.kind, doing[0].answer.words], ['approval', 'half a sentence']);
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
  await shows('Being done · 1');
  const {doing: [{answer}]} = await list();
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
  await shows('Being done · 2');
  assert.equal((await list()).doing.length, 2);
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
  assert.equal((await list()).doing[0].answer.words, 'first');
});

/** The list as it is a minute later: what he answered can no longer be undone. */
const aMinuteOn = async pane => {
  const later = await pane.list();
  for (const item of later.doing) delete item.stand.hold;
  pane.answerWith(JSON.stringify(later), 'needs');
  await pane.tell('key r');
};

test('a yes that waits for his word in the chat says so before and after, and can be changed, also after a reject by accident', {skip: noTern}, async t => {
  const pane = await open(t, [{...APPROVAL, confirm: 'chat'}]);
  const {ids: [id], press, tell, tab, list, shows, drawn, until, answerWith} = pane;
  await shows('The lead asks you once more in the chat.');
  await press('choices.choice1');
  await until(async () => (await list()).doing[0]?.stand.state === 'word', 'it is only ready');
  await tab('requests');
  await shows('Goes to the lead in 0:');
  await aMinuteOn(pane);
  await shows('Waits for your word in the chat');
  await tell('wait 800');
  await press(`being-${id}.top.text`);
  await shows('You said yes on the Mac today');
  await shows(`Yes: May Walnut ${APPROVAL.covers.commit} go to production?`);
  assert.ok(!(await drawn()).includes(id), 'its number is behind a tap');
  answerWith(null);
  await press('do.reject');
  await until(async () => (await list()).rejected.length === 1, 'it is rejected');
  await press('undo.1');
  await until(async () => (await list()).count === 1, 'it is open again, and his yes is not back');
  await tell('wait 800');
  await tab('needs');
  // All of it is there again, and what he had said is one line.
  await shows('That no longer counts.');
  await shows('Accept');
  await shows('Reject · not required');
  await shows('Snooze');
  const {open: [item], ready} = await list();
  assert.deepEqual([item.id, item.answer, ready.length], [id, undefined, 0]);
});

test('the last step stands on Today, and its button copies and opens the chat; what takes the place of a question takes no tap already on its way', {skip: noTern}, async t => {
  const pane = await open(t, [{...APPROVAL, confirm: 'chat'}]);
  const {ids: [id], press, tell, tab, api, answerWith, asked, until, shows, drawn, list} = pane;
  await press('choices.choice1');
  await until(async () => (await list()).doing.length === 1, 'the answer arrives');
  answerWith('{"opened": "Opened the lead chat"}', 'leadOpen');
  await tab('today');
  await aMinuteOn(pane);
  await shows('waits for your word in the chat');
  await tell('wait 900');
  await press('yours.all.list.f1');
  await shows('Waits for your word in the chat');
  await tell('wait 800');
  await press(`being-${id}.top.text`);
  await press('do.lead');
  await until(() => asked('leadOpen').length === 1, 'the lead chat opens');
  answerWith(null, 'needs');
  await tab('needs');
  await api('need', {...QUESTION, question: 'The first one?', urgency: 'normal'});
  await api('need', {...QUESTION, question: 'And this one?'});
  await tell('key r');
  await shows('2\nDecide');
  await tell('wait 800');
  // The lead settles the first, and the one behind it comes in its place.
  const both = await list();
  answerWith(JSON.stringify({...both, count: 1, open: both.open.slice(1)}), 'needs');
  let came;
  // In small steps, as the clock runs on after the change as well.
  await until(async () => {
    came = Date.now();
    await tell('wait 150');
    return !(await drawn()).includes('The first one?');
  }, 'the other one is there', 20);
  if (Date.now() - came < 400) {
    await tell(`click "[data-id$='choices.reject']"`);
    await new Promise(done => setTimeout(done, 300));
    assert.equal((await list()).rejected.length, 0);
  }
  answerWith(null, 'needs');
  // What he writes to it stays in sight when something more urgent arrives.
  const other = (await list()).open.find(q => q.question === 'And this one?').id;
  await tell('key r');
  await shows('The first one?');
  await tell('wait 800');
  await press(`field-${other}`);
  await tell('type "half a"');
  await api('need', {...APPROVAL, question: 'Something urgent?'});
  await tell('wait 10500');
  await shows('3\nDecide');
  assert.ok((await drawn()).includes('half a'));
});

test('snooze, reject and bring back', {skip: noTern}, async t => {
  const {press, tell, list, shows, tab} = await open(t, [TODO, QUESTION]);
  await press('more.snooze');
  await press('times.time1');
  await shows('On hold · 1');
  assert.ok((await list()).snoozed[0].snoozedUntil > Date.now() + 3_000_000);
  await tell('wait 800');
  await press('choices.reject');
  await shows('Earlier');
  await tell('click "[data-id$=\'fold-earlier\'] > .sf-section-head"');
  await shows('Rejected');
  await shows('Bring back');
});

test('all of a project waits until its working week begins: the shelf opens it, Undo and the button bring it back', {skip: noTern}, async t => {
  // Every day but tomorrow and the day after is free, so that work begins again tomorrow whatever day this runs.
  const tomorrow = new Date(Date.now() + 24 * 3_600_000);
  const day = tomorrow.toLocaleDateString('en-US', {weekday: 'long'});
  const {press, tell, list, shows, until, api} = await open(t, [TODO, QUESTION], {phone: true, config: {areas: [{name: 'ORB', folders: [], repos: [], workDays: [day]}]}});
  await press('days-off.all-ORB');
  await shows(`On hold · 1 · ORB until ${day}`);
  await shows(`All ORB until ${day}`);
  await press('undo.1');
  await until(async () => (await list()).count === 2, 'Undo');
  await tell('wait 800');
  await press('days-off.all-ORB');
  await shows(`On hold · 1 · ORB until ${day}`);
  await tell('click "[data-id$=\'fold-held\'] > .sf-section-head"');
  await shows(`1 ORB thing waits until ${day}`);
  await api('need', {...TODO, question: 'Count the chairs'});
  await tell('wait 10500');
  await shows(`2 ORB things wait until ${day}`);
  await shows('Count the chairs');
  await press('all.back1');
  await until(async () => (await list()).count === 3, 'all is back');
});

test('the day work begins again stands on the card itself on a day off, else first among the times', {skip: noTern}, async t => {
  const day = new Date(Date.now() + 24 * 3_600_000).toLocaleDateString('en-US', {weekday: 'long'});
  const {press, tell, list, shows, until, answerWith} = await open(t, [TODO], {config: {areas: [{name: 'ORB', folders: [], repos: [], workDays: [day]}]}});
  await press('more.until');
  await shows(`Until ${day}`);
  assert.equal((await list()).snoozed.length, 1);
  await press('undo.1');
  await until(async () => (await list()).count === 1, 'Undo');
  await tell('wait 800');
  const lists = await list();
  answerWith(JSON.stringify({...lists, work: lists.work.map(w => ({...w, direct: false}))}));
  await tell('wait 10500');
  await until(async () => !(await tell("tree [data-id$='more.until']")).nodes.length, 'on a working day the card has no such button');
  await press('more.snooze');
  await shows('Next week');
  await press('times.work');
  await until(async () => (await list()).snoozed.length === 1, 'the first of the times');
});

test('a yes that waits for his word in the chat can be put off too, and stands among what is being done no more', {skip: noTern}, async t => {
  const pane = await open(t, [{...APPROVAL, confirm: 'chat'}]);
  const {ids: [id], press, tell, tab, list, drawn, until, answerWith} = pane;
  await press('choices.choice1');
  await until(async () => (await list()).ready.length === 1, 'the answer arrives');
  await tab('requests');
  await aMinuteOn(pane);
  await tell('wait 800');
  await press(`being-${id}.top.text`);
  await press('do.snooze');
  answerWith(null);
  await press('times.time1');
  await until(async () => (await list()).snoozed.length === 1, 'it is put off');
  assert.equal((await list()).doing.length, 0);
  await until(async () => !(await drawn()).includes('Release the booking fix?'), 'Work no longer shows it');
});

test('on a phone attached to this Mac the keyboard comes up and the field stays above it', {skip: noTern}, async t => {
  const {api, tell, press, shows, tab, until} = await openTern(t, {phone: true});
  const {id} = await api('need', {...APPROVAL, covers: {...APPROVAL.covers, changes: 'The time picker no longer closes by itself. '.repeat(6)}});
  // The phone's own way: another machine's Tern draws what this Mac's plugin sends it.
  for (const line of ['remote loopback kim@mac', 'remote wait', 'ready', `palette "New ${BLOCK} block"`, 'key Enter']) await tell(line);
  await shows('Today');
  await tab('needs');
  await shows('Release the booking fix?');
  const boxOf = async key => (await tell(`tree [data-id$='${key}']`)).nodes[0].rect;
  // Today may name the same question already.
  const [x, y, w, h] = await until(() => boxOf(`field-${id}`), 'the field is there');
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
  await shows('1 waits for your word');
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
  await shows('400 wait for your word');
  await tell('key Down');
  answerWith(null);
  await tell('key r');
  await shows('1 waits for your word');
});

test('he goes through them: a card thrown right is accepted, left rejected, half way nothing, and Undo brings it back', {skip: noTern}, async t => {
  const {ids: [approval, todo, question], press, tell, list, shows, until} = await open(t, [APPROVAL, TODO, QUESTION], {phone: true});
  await press('deck');
  await shows('3 to go');
  await tell('wait 500');
  const drag = async (id, by) => {
    const [x, y, w] = (await tell(`tree [data-id$='throw-${id}']`)).nodes[0].rect;
    const from = Math.round(x + w / 2);
    await tell(`down ${from} ${Math.round(y + 14)}`);
    for (const step of [0.3, 0.7, 1]) {
      await tell(`move ${Math.round(from + by * step)} ${Math.round(y + 14)}`);
      await tell('wait 120');
    }
    await tell('up');
    await tell('wait 600');
  };
  await drag(approval, 30);
  assert.equal((await list()).count, 3, 'a small drag decides nothing');
  await drag(approval, 180);
  await shows('2 to go');
  const {doing: [{answer}]} = await until(async () => {
    const found = await list();
    return found.count === 2 && found;
  }, 'the approval is accepted');
  assert.deepEqual([answer.choice, answer.words ?? '', answer.via], ['Yes', '', 'page']);
  await drag(todo, -180);
  await shows('The last one');
  await until(async () => (await list()).rejected.length === 1, 'the other is rejected');
  await press('undo.1');
  await until(async () => (await list()).open.some(i => i.id === todo), 'and is back');
  await shows('2 to go');
  // What he passes over stays on the list.
  await press('next');
  await shows('The last one');
  await press('next');
  await shows('That is all of them');
  await press('deck');
  await shows('Remove the old accounts');
  assert.deepEqual((await list()).open.map(i => i.id).sort(), [todo, question].sort());
});

test('an answer prepared for somebody stands on the card with its lines, and one tap copies it', {skip: noTern}, async t => {
  const pane = await openPane(t, 'needs', {prepare: async dir => {
    const needs = createNeeds({folder: dir, lead: {}, notify: async () => {}});
    await needs.add({project: 'Walnut', kind: 'todo', question: 'Jo wrote to us', background: 'Jo asks.', draft: 'Hi Jo!\n\nTap Add.', choices: ['Done'], onlyYou: 'you send it'}, {source: {type: 'user', key: 'user:1'}});
  }});
  await pane.shows('Hi Jo!');
  await pane.shows('Tap Add.');
  await pane.tell('wait 500');
  await pane.press('draft.copy');
  await pane.shows('Copied');
});
