import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {listQueue, nextIn} from '../src/heavy.mjs';
import {labelOf, safe, standing} from '../src/requests.mjs';
import {world} from './helpers/leads-world.mjs';

/** One look now, and one after Kim has stopped tapping. */
const settle = async w => {
  await w.work.look();
  w.minute += 1;
  await w.work.look();
};
const list = async w => (await w.work.requests()).open;
const by = async (w, title) => [...(await w.work.requests()).open, ...(await w.work.requests()).done].find(r => r.title === title);

test('one message can hold several wishes, each with his own words, and a further word joins and moves its request up', async t => {
  const w = world(t);
  const from = w.mainChat.id;
  const first = w.mainChat.kim('Make the product photos bigger, and the search faster please');
  const photos = await w.work.request({from, title: 'Bigger product photos', project: 'cards', words: 'make the product photos bigger'});
  const search = await w.work.request({from, message: first, title: 'Faster search', project: 'Cards', words: 'the search faster'});
  assert.deepEqual((await list(w)).map(r => [r.title, r.words[0].text, r.place]), [['Bigger product photos', 'make the product photos bigger', 1], ['Faster search', 'the search faster', 2]]);
  await assert.rejects(w.work.request({from, title: 'X', words: 'something he never said'}), /as it was written/);
  assert.equal((await w.work.request({from, message: first, title: 'Faster search', project: 'Cards'})).already, true);
  w.minute = 2;
  w.mainChat.kim('still slow');
  assert.equal((await w.work.request({from, joins: search.id})).joined, 1);
  assert.deepEqual((await list(w)).map(r => [r.title, r.words.length]), [['Faster search', 2], ['Bigger product photos', 1]]);
  assert.ok(photos.next.includes(photos.id));
});

test('what fits no project stands under Misc, and is never put anywhere by guessing', async t => {
  const w = world(t);
  w.mainChat.kim('Something about Cards and Pets, or neither');
  const r = await w.work.request({from: 'main-1', title: 'Unclear'});
  assert.equal(r.project, 'Misc');
  await assert.rejects(w.work.requestSet({id: r.id, project: 'Kards'}), /What fits none is Misc/);
  assert.deepEqual((await w.work.requests()).projects.map(p => [p.name, p.open]), [['Cards', 0], ['Pets', 0], ['Personal', 0], ['Huskyline', 0], ['Misc', 1]]);
  await w.work.requestTaps.project({id: r.id, project: 'Pets'});
  await w.work.look();
  assert.match(w.told.at(-1)[1], /Moved to Pets, out of Misc/);
});

test('its state follows from the work: an agent that says it is finished does not make it so', async t => {
  const w = world(t);
  w.mainChat.kim('Write the titles for Cards');
  await w.work.request({from: 'main-1', title: 'Titles', project: 'Cards'});
  assert.equal((await by(w, 'Titles')).state, 'waiting');
  w.mainChat.orders('Titles', 'Write the titles for Cards');
  await w.work.look();
  assert.equal((await by(w, 'Titles')).state, 'built', 'tied by the message it followed');
  w.minute = 3;
  w.mainChat.ends('Titles', 'All done, live and perfect.');
  await w.work.look();
  const r = await by(w, 'Titles');
  assert.equal(r.state, 'checked');
  assert.doesNotMatch(JSON.stringify([r.line, r.steps.map(s => s.text)]), /w-[0-9a-f]{6}|live and perfect/);
  await w.work.requestSet({id: r.id, result: {text: 'Here are the titles', link: 'https://example.com/titles'}});
  assert.deepEqual([(await by(w, 'Titles')).state, (await by(w, 'Titles')).unseen], ['look', true]);
  await w.work.requestTaps.seen({id: r.id});
  assert.deepEqual([(await list(w)).length, (await w.work.requests()).done.map(d => d.title)], [0, ['Titles']]);
  await w.work.requestSet({id: r.id, waits: {text: 'The printer has to deliver'}});
  await w.work.requestSet({id: r.id, result: {text: 'Delivered'}});
  assert.equal((await by(w, 'Titles')).unseen, true, 'what is new about it he has not seen');
});

test('the states in his words, from where the code stands', () => {
  const at = (work, r = {}, more = {}) => standing({at: 1, ...r}, {work, ...more}).state;
  const code = {state: 'done', branch: 'task/x', stateAt: 5};
  assert.equal(at([{...code, landed: 'live'}]), 'done');
  assert.equal(at([{...code, landed: 'live'}, {state: 'running', why: 'x'}], {}, {way: {key: 'off', partly: true}}), 'built');
  assert.equal(at([{...code, landed: 'next'}]), 'checked');
  assert.equal(at([{...code, state: 'ready', landed: 'next', why: 'On staging'}]), 'checked');
  assert.equal(at([{...code, landed: 'live'}, {state: 'running', why: 'x'}]), 'built');
  assert.equal(at([{state: 'running', reviewer: true}]), 'checked');
  assert.equal(at([{state: 'slot', why: 'Waits for room'}]), 'built');
  assert.equal(at([{state: 'dropped'}]), 'waiting');
  assert.equal(at([{...code, landed: 'live'}], {backAt: 9}), 'waiting', 'he sent it back after that');
  assert.equal(at([{...code, landed: 'live'}], {}, {needs: [{id: 'need-1', question: 'Which?'}]}), 'needs');
  assert.equal(at([{...code, state: 'ready', landed: 'next', why: 'On staging'}], {result: {text: 'x', picture: '/a.png', at: 6}}), 'look');
  assert.equal(at([{...code, state: 'ready', landed: 'next', why: 'On staging'}], {result: {text: 'x', picture: '/a.png', at: 6}, seenAt: 7}), 'checked', 'seen, but not live');
  assert.equal(at([], {batch: 'b'}, {batch: {stage: 'waiting on Kim'}}), 'needs');
  assert.equal(at([], {batch: 'b'}, {batch: {stage: 'done'}}), 'checked');
  assert.equal(at([], {batch: 'b'}, {batch: {stage: 'done'}, batchLive: true}), 'done');
});

test('moving one has an effect: free work, the queue and the lead follow, and the lead hears it once', async t => {
  const w = world(t);
  const wait = async (title, project = 'Cards') => {
    w.minute += 1;
    w.mainChat.kim(title);
    const r = await w.work.request({from: 'main-1', title, project});
    await w.work.add({what: title, project, order: {tasks: [{name: title, task: `${title} (${r.id})`}]}, for: ['lead']});
    return r.id;
  };
  const [a, b, c] = [await wait('First'), await wait('Second'), await wait('Third')];
  const d = await wait('Other project', 'Pets');
  await w.work.requestTaps.top({id: c});
  await w.work.requestTaps.down({id: a});
  const {note} = await w.work.requestTaps.urgent({id: d});
  assert.match(note, /goes first/);
  assert.deepEqual((await list(w)).map(r => r.title), ['Other project', 'Third', 'Second', 'First']);
  await w.work.requestTaps.later({id: b});
  assert.equal((await list(w)).at(-1).title, 'Second');
  w.told.length = 0;
  await settle(w);
  await w.work.look();
  const moves = w.told.filter(([, text]) => text.includes('They changed the order'));
  assert.equal(moves.length, 2, 'one for each lead');
  assert.match(moves.find(([to]) => to === 'cards-1')[1], /Cards now: 1\. Third .* 2\. First .* 3\. Second/);
  assert.match(moves[0][1], /permit no release/);
  // All free at once: they go out in his order.
  w.told.length = 0;
  const ids = (await w.work.items()).filter(i => i.waitsFor);
  await w.work.set({id: ids.map(i => i.id), for: ['need-00000001']});
  for (const i of ids) await w.work.set({id: i.id, for: []});
  const page = await w.work.page();
  assert.ok(page.indexOf('Third') < page.indexOf('First') && page.indexOf('First') < page.indexOf('Second'));
});

test('a heavy job of what he moved up goes before the others that wait, never before a release', async t => {
  const w = world(t);
  const folder = join(w.root, 'data');
  mkdirSync(join(folder, 'heavy'), {recursive: true});
  const ticket = (n, more) => writeFileSync(join(folder, 'heavy', `${Date.now()}-${n}.json`), JSON.stringify({pid: process.pid, at: Date.now(), kind: 'suite', what: `job ${n}`, cwd: '/x', ...more}));
  w.mainChat.kim('Titles please');
  const {id} = await w.work.request({from: 'main-1', title: 'Titles', project: 'Cards'});
  w.mainChat.orders('Titles', 'Write the titles for Cards');
  ticket(1, {chat: 'id-Other'});
  ticket(2, {chat: 'id-Titles'});
  assert.equal(nextIn(await listQueue(folder)).what, 'job 1');
  await w.work.requestTaps.top({id});
  await w.work.look();
  assert.equal(nextIn(await listQueue(folder)).what, 'job 2');
  ticket(3, {kind: 'release'});
  assert.equal(nextIn(await listQueue(folder)).what, 'job 3');
  await w.work.requestTaps.later({id});
  await w.work.look();
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'heavy-first.json'), 'utf8')), {});
});

test('a wish nobody wrote down goes beside the next turn of the lead, once, and a code in it is never repeated', async t => {
  const w = world(t);
  const say = (text, does) => {
    const id = w.mainChat.kim(text);
    if (does) w.mainChat.orders(does, `${does}: something else`);
    w.mainChat.says('Answered.');
    return id;
  };
  say('Bigger photos');
  await w.work.request({from: 'main-1', title: 'Bigger photos', project: 'Cards'});
  w.minute = 1;
  say('And the map is broken, the code for it is 4821', 'Map');
  say('483920', 'Code');
  await w.work.request({from: 'main-1', message: say('please make me laugh', 'Laugh'), none: 'talk'});
  w.told.length = 0;
  await w.work.look();
  assert.equal(w.work.forgotten(w.main), '', 'the lead gets time');
  w.minute = 20;
  await w.work.look();
  assert.equal(w.work.forgotten(w.cards), '', 'not in its chat');
  const text = w.work.forgotten(w.main);
  assert.match(text, /A message of Kim looks like a wish.*the map is broken/s);
  assert.doesNotMatch(`${text}${await w.work.page()}`, /4821|483920|laugh/);
  w.minute = 30;
  say('Can you print a stand?', 'Stand');
  w.minute = 60;
  await w.work.look();
  assert.equal(w.work.forgotten(w.main), '', 'not twice within two hours');
  w.minute = 145;
  await w.work.look();
  const later = w.work.forgotten(w.main);
  assert.match(later, /print a stand/);
  assert.doesNotMatch(later, /map is broken/);
  assert.deepEqual(w.told, [], 'nothing of it ever wakes the lead');
});

test('agreement, talk and what was answered in words need no note; what asks for something does', async t => {
  const w = world(t);
  w.mainChat.kim('Bigger photos');
  await w.work.request({from: 'main-1', title: 'Bigger photos', project: 'Cards'});
  const say = (text, worked) => {
    w.minute += 1;
    w.mainChat.kim(text);
    if (worked) w.mainChat.orders(`A${w.minute}`, `Work ${w.minute}`);
    w.mainChat.says('Answered.');
  };
  // Work was going on in each of these turns, so only the words decide.
  const quiet = ["okay, that's fine", 'did we lose the photo page? the one with the tomatoes?', "it's the one with the tomatoes by the way", 'good. it was right to ask the one who knows the shop'];
  const wishes = ["the calendar is too small. it should show me a whole week, with today in the middle and the days before in gray.",
    'I should be able to open an order and see who packed it', 'photos in the shop are starting to overflow the page on a small screen.', "the photos keep changing size, from small to huge. what's going on?",
    'I just want it simple, and I don’t want to have to scroll for the price. should be right at the top'];
  for (const text of [...quiet, ...wishes]) say(text, true);
  // Short, and only answered in words.
  say('can you see the photos?', false);
  w.minute += 20;
  await w.work.look();
  const text = w.work.forgotten(w.main);
  assert.match(text, new RegExp(`^Huskyline requests.* ${wishes.length} messages`));
  for (const said of quiet) assert.ok(!text.includes(said.slice(0, 30)), said);
  for (const said of wishes) assert.ok(text.includes(said.slice(0, 30)), said);
  assert.doesNotMatch(text, /can you see the tabs/);
});

test('"Not what I meant" opens it again, first in line, and the lead gets his words', async t => {
  const w = world(t);
  w.mainChat.kim('Titles please');
  const {id} = await w.work.request({from: 'main-1', title: 'Titles', project: 'Cards'});
  await w.work.requestSet({id, result: {text: 'Written'}});
  assert.equal((await by(w, 'Titles')).state, 'done');
  await w.work.requestTaps.seen({id});
  await w.work.requestTaps.back({id, text: 'In German, I said'});
  const r = await by(w, 'Titles');
  assert.deepEqual([r.state, r.over, r.words.length], ['waiting', false, 2]);
  assert.equal(w.told.at(-1)[0], 'cards-1');
  assert.match(w.told.at(-1)[1], /Not what they meant.*In German, I said/);
});

test('one he adds himself reaches the lead of that project, also when no chat was open at that moment', async t => {
  const w = world(t);
  w.open.clear();
  assert.equal((await w.work.requestTaps.add({text: 'Print a stand. With my name on it.', project: 'Pets'})).told, false);
  w.open.add('main-1');
  await w.work.look();
  await w.work.look();
  assert.deepEqual(w.told.map(([to]) => to), ['main-1']);
  assert.match(w.told[0][1], /New .*Print a stand\. With my name on it\./);
  assert.equal((await list(w))[0].title, 'Print a stand.');
});

test('a lead for some projects sees and writes only their requests', async t => {
  const w = world(t);
  w.mainChat.kim('Call the clinic');
  const {id} = await w.work.request({from: 'main-1', title: 'Call the clinic', project: 'Personal'});
  assert.deepEqual((await w.work.requests(w.cards)).open, []);
  assert.doesNotMatch(await w.work.page({lead: w.cards}), /clinic/);
  await assert.rejects(w.work.requestSet({id, title: 'Mine'}, w.cards), /Pass it on yourself/);
  w.cardsChat.kim('Something for the pets');
  await assert.rejects(w.work.request({from: 'cards-1', title: 'Pets', project: 'Pets'}, w.cards), /Pass it on yourself/);
});

test('the line says what he gets next: the lead\'s own sentence first, never what an agent mutters', async t => {
  const line = (work, r = {}) => standing({at: 1, ...r}, {work}).line;
  const agent = {state: 'running', why: 'Repairing test mocks'};
  assert.equal(line([agent]), undefined);
  assert.equal(line([agent], {now: 'Built; the test on the phones comes next'}), 'Built; the test on the phones comes next');
  assert.equal(line([{state: 'slot', why: 'Waits for room on the Mac: it needs about 27 GB'}]), 'Its test waits for its turn on the Mac');
  assert.equal(line([{state: 'waiting', why: 'It waits for the lead\'s "go on"', wait: {for: ['lead']}}]), undefined);
  assert.equal(line([{state: 'waiting', why: 'Waits for Apple', wait: {for: ['lead'], why: 'Waits for Apple'}}]), 'Waits for Apple');
  const w = world(t);
  w.mainChat.kim('Titles please');
  const {id} = await w.work.request({from: 'main-1', title: 'Titles', project: 'Cards', now: 'Half of them are written'});
  assert.equal((await by(w, 'Titles')).line, 'Half of them are written.');
  await w.work.requestSet({id, result: {text: 'All written'}});
  assert.equal((await by(w, 'Titles')).line, 'All written.');
});

test('what he types in the pane counts like a message in the chat', async t => {
  const typed = [{id: 'a'.repeat(12), at: Date.now(), text: 'Is the map fast now?'}, {id: 'b'.repeat(12), at: Date.now(), text: 'Thanks', answer: 'Yes'}];
  const w = world(t, {typed: async () => typed});
  w.mainChat.kim('Bigger photos');
  await w.work.request({from: 'main-1', title: 'Bigger photos', project: 'Cards'});
  typed.push({id: 'c'.repeat(12), at: Date.now() + 1000, text: 'And print a stand'});
  w.minute = 20;
  await w.work.look();
  const text = w.work.forgotten(w.main);
  assert.match(text, /And print a stand/);
  assert.doesNotMatch(text, /Thanks/);
  assert.equal((await w.work.request({from: 'main-1', message: 'c'.repeat(12), title: 'A stand'})).project, 'Misc');
});

test('nothing is called live that is not, whatever was written or joined', () => {
  const at = (work, r = {}) => standing({at: 1, ...r}, {work});
  const code = {state: 'done', branch: 'task/x', project: 'Cards', stateAt: 5};
  const result = {result: {text: 'x', at: 6}};
  const joined = {...code, landed: 'joined', reached: 'open'};
  assert.equal(at([joined], result).state, 'checked', 'joined into something that is not live');
  assert.equal(at([{...code, landed: 'live', reached: 'live'}, joined]).state, 'checked', 'one part live, the other not');
  assert.equal(at([{...code, landed: 'joined', reached: 'live'}]).state, 'done', 'what it was joined into is out');
  const closed = at([{...code, closed: {state: 'done'}}], result);
  assert.deepEqual([closed.state, labelOf(closed.state)], ['done', 'Finished'], 'closed by hand proves nothing, and nothing calls it live');
  // Sent back while the first try stood on staging.
  assert.equal(at([{...code, state: 'ready', landed: 'next', ended: {at: 4}}], {backAt: 8}).state, 'waiting');
});

test('of two batches the one that is live stays finished, and seen, while the other is built', async t => {
  const batches = [{name: 'one', stage: 'done'}, {name: 'two', stage: 'building'}];
  const w = world(t, {batches: async () => batches});
  const git = (...args) => execFileSync('git', ['-C', join(w.root, 'none'), '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {stdio: 'pipe'});
  mkdirSync(join(w.root, 'none'));
  git('init', '-q', '-b', 'master');
  git('commit', '-q', '--allow-empty', '-m', 'a');
  git('checkout', '-q', '-b', 'task/one');
  git('commit', '-q', '--allow-empty', '-m', 'b');
  git('checkout', '-q', 'master');
  git('merge', '-q', '--ff-only', 'task/one');
  const one = await w.work.requestAdd({text: 'One', project: 'Cards', batch: 'one'});
  await w.work.requestAdd({text: 'Two', project: 'Cards', batch: 'two'});
  await w.work.look();
  assert.equal((await by(w, 'One')).state, 'done');
  await w.work.requestTaps.seen({id: one});
  for (let i = 0; i < 4; i++) {
    w.minute += 2;
    await w.work.look();
    assert.deepEqual([(await by(w, 'One')).state, (await by(w, 'One')).unseen], ['done', false]);
  }
});

test('a finished request does not open again because its agent got something else to do', async t => {
  const w = world(t);
  w.mainChat.kim('Titles please');
  const {id} = await w.work.request({from: 'main-1', title: 'Titles', project: 'Cards'});
  w.mainChat.orders('Titles', 'Write the titles for Cards');
  await w.work.look();
  const [{work}] = (await by(w, 'Titles')).steps;
  await w.work.requestSet({id, untie: [work]});
  await w.work.look();
  assert.deepEqual((await by(w, 'Titles')).steps, [], 'taken off, it stays off');
  await w.work.requestSet({id, work: [work]});
  w.minute = 2;
  w.mainChat.ends('Titles', 'Written.');
  await w.work.look();
  await w.work.set({id: (await w.item('titles')).id, state: 'done', why: 'Shown'});
  await w.work.requestSet({id, result: {text: 'Written'}});
  assert.equal((await by(w, 'Titles')).state, 'done');
  w.minute = 5;
  w.mainChat.says('Good.');
  w.mainChat.writes('Titles', 'Now something else: mend the footer in Cards');
  await w.work.look();
  assert.equal((await by(w, 'Titles')).state, 'done');
});

test('a damaged file costs at most the last change, and the lead hears of it', async t => {
  const w = world(t);
  w.mainChat.kim('Titles and photos');
  await w.work.request({from: 'main-1', title: 'Titles', project: 'Cards', words: 'Titles'});
  const {id} = await w.work.request({from: 'main-1', title: 'Photos', project: 'Cards', words: 'photos'});
  await w.work.requestTaps.top({id});
  const folder = join(w.root, 'data');
  for (const file of ['requests.json', 'work.json']) writeFileSync(join(folder, file), '{"requests": {"r-');
  const again = w.make();
  await again.look();
  assert.deepEqual((await again.requests()).open.map(r => r.title).sort(), ['Photos', 'Titles']);
  assert.ok(w.told.some(([to, text]) => to === 'main-1' && /was damaged/.test(text)));
  assert.ok(readdirSync(folder).some(f => f.startsWith('requests.json.damaged-')));
});

test('no code or password he wrote comes out again, whoever writes it down', async t => {
  for (const text of ['483920', 'The door code is 4821', 'my pin is 4821, use it', 'password is hunter2hunter2']) assert.doesNotMatch(safe(text), /4839|4821|hunter/, text);
  assert.equal(safe('Order 10480 needs 3 labels, code review by 2027'), 'Order 10480 needs 3 labels, code review by 2027'.replace('10480', '••••').replace('2027', '••••'));
  assert.equal(safe('Look at order 10480'), 'Look at order 10480');
  const w = world(t);
  w.mainChat.kim('483920');
  await w.work.request({from: 'main-1', title: 'Sign in', project: 'Cards'});
  await w.work.requestTaps.add({text: 'Open the gate, the code is 4821'});
  await assert.rejects(w.work.request({from: 'main-1', title: 'Code is 4821', project: 'Cards'}), /out of the title/);
  assert.doesNotMatch(`${JSON.stringify(await w.work.requests())}${w.told.join()}${await w.work.page()}${readFileSync(join(w.root, 'data/requests.json'))}`, /4839|4821/);
});

test('what he put off is not started, however free it is, until he takes it up again', async t => {
  const w = world(t);
  w.mainChat.kim('Titles please');
  const {id} = await w.work.request({from: 'main-1', title: 'Titles', project: 'Cards'});
  await w.work.requestTaps.later({id});
  await w.work.add({what: 'Titles', project: 'Cards', order: {tasks: [{name: 'Titles', task: `Write the titles (${id})`}]}}, undefined);
  await w.work.look();
  await w.work.look();
  assert.ok(!w.told.some(([, text]) => text.includes('Free now')));
  await w.work.requestTaps.later({id, on: false});
  await w.work.look();
  assert.ok(w.told.some(([, text]) => text.includes('Free now')));
});

test('only the main lead may use his words from another chat, and only later words of his show that he has seen something', async t => {
  const w = world(t);
  const secret = w.mainChat.kim('my secret plan');
  await assert.rejects(w.work.request({from: 'cards-1', message: secret, title: 'Plan', project: 'Cards'}, w.cards), /No message of Kim/);
  const {id} = await w.work.request({from: 'main-1', title: 'Plan', project: 'Cards', result: {text: 'Made'}});
  await assert.rejects(w.work.requestSet({id, seen: secret}), /older/);
  w.minute = 3;
  const nice = w.mainChat.kim('perfect');
  await w.work.requestSet({id, seen: nice});
  assert.equal((await by(w, 'Plan')).unseen, false);
});

test('what is left after an undo is told, and a move that was taken back is not', async t => {
  const w = world(t);
  const ids = [];
  for (const title of ['One', 'Two']) {
    w.minute += 1;
    w.mainChat.kim(title);
    ids.push((await w.work.request({from: 'main-1', title, project: 'Pets'})).id);
  }
  await w.work.requestTaps.top({id: ids[1]});
  const {before} = await w.work.requestTaps.urgent({id: ids[1]});
  await w.work.requestTaps.restore({id: ids[1], before});
  await settle(w);
  assert.match(w.told.at(-1)[1], /Pets now: 1\. Two \(r-\w+\) 2\. One/);
  const n = w.told.length;
  const back = await w.work.requestTaps.urgent({id: ids[0]});
  await w.work.requestTaps.restore({id: ids[0], before: back.before});
  await settle(w);
  assert.equal(w.told.length, n);
});

test('hundreds of requests are listed at once', async t => {
  const w = world(t);
  await w.work.look();
  for (let i = 0; i < 300; i++) await w.work.requestAdd({text: `Wish ${i}`, project: i % 2 ? 'Cards' : 'Pets', batch: 'x'});
  const from = performance.now();
  assert.equal((await w.work.requests()).open.length, 300);
  assert.ok(performance.now() - from < 250);
});

test('Running and Done today name work as Kim asked for it, once for all who work on it', async t => {
  const w = world(t);
  w.mainChat.kim('Titles must sound better');
  const r = await w.work.request({from: 'main-1', title: 'Better titles', project: 'Cards'});
  w.mainChat.orders('Titles', `Rework the title schema (${r.id}).`, {i: 'Measure title endpoints and cache views'});
  w.mainChat.orders('Prices', `Look at the prices for the titles too (${r.id}).`, {i: 'Compare schema variants'});
  await w.work.look();
  assert.deepEqual((await w.work.view()).now.map(i => [i.text, i.project]), [['Better titles.', 'Cards']]);
  w.mainChat.ends('Titles', 'Written.');
  w.mainChat.ends('Prices', 'Compared.');
  await w.work.look();
  await w.work.requestSet({id: r.id, result: {text: 'The titles are short now.'}});
  await w.work.look();
  const {done, waiting} = await w.work.view();
  assert.deepEqual(done.map(i => i.text), ['Better titles.']);
  assert.ok(!waiting.some(i => /title/i.test(i.text)), 'and it stands nowhere else');
});

test('an order that speaks about several requests of another project is not work on them', async t => {
  const w = world(t);
  w.mainChat.kim('Sort the shelves, and write the titles and the words for Cards');
  const own = await w.work.request({from: 'main-1', title: 'States', project: 'Huskyline', words: 'Sort the shelves'});
  const ids = [];
  for (const title of ['Titles', 'Words']) ids.push((await w.work.request({from: 'main-1', title, project: 'Cards', words: `the ${title.toLowerCase()}`})).id);
  w.mainChat.orders('States', `Sort the shelves, for ${own.id}`);
  w.mainChat.orders('Writer', `Write ${ids[0]}`);
  await w.work.look();
  w.minute = 2;
  w.mainChat.ends('States', 'Done');
  w.mainChat.ends('Writer', 'Done');
  await w.work.look();
  w.minute = 4;
  w.mainChat.writes('States', `These read wrong: ${ids.join(' and ')}`);
  w.mainChat.writes('Writer', `Go on with both: ${ids.join(' and ')}`);
  await w.work.look();
  const works = (await w.work.requests()).open.filter(r => ids.includes(r.id)).map(r => r.steps.map(x => x.text));
  assert.equal(works.length, 2);
  for (const texts of works) assert.deepEqual([texts.some(x => /^These read wrong/.test(x)), texts.some(x => /^Go on with both/.test(x))], [false, true]);
});

test('an order names what Kim asked for, or why it belongs to nothing they asked for', async t => {
  const w = world(t);
  w.mainChat.kim('Make the product photos bigger, and the search faster please');
  const photos = await w.work.request({from: 'main-1', title: 'Bigger product photos', project: 'Cards', words: 'make the product photos bigger'});
  const search = await w.work.request({from: 'main-1', title: 'Faster search', project: 'Cards', words: 'the search faster'});
  const no = await w.work.unnamed(['Rework the product photos on the visit page'], w.main);
  assert.match(no, /Nothing was started/);
  assert.ok(no.includes(photos.id) && !no.includes(search.id), 'it says which one it may be');
  assert.equal(await w.work.unnamed([`Rework the photos. Request: ${photos.id}`], w.main), null);
  assert.equal(await w.work.unnamed(['Clean up old folders.\nNo request: the disk is full'], w.main), null);
  assert.match(await w.work.unnamed(['Clean up old folders.\nNo request:'], w.main), /with the reason/, 'an empty reason is none');
  assert.match(await w.work.unnamed(['Rework the photos. Request: r-000000'], w.main), /Nothing was started/, 'one that is not there names nothing');
  assert.match(await w.work.unnamed([`For ${photos.id}`, 'Something else'], w.main), /Nothing was started/, 'each order of a call');
  w.mainChat.orders('Mender', `Mend why ${photos.id} and ${search.id} look wrong.\nNo request: the page itself is mended`);
  await w.work.look();
  assert.deepEqual((await w.work.requests()).open.map(r => r.state), ['waiting', 'waiting'], 'numbers only spoken of tie no work');
  await assert.rejects(w.work.requestSet({id: photos.id, text: 'The pieces are being joined'}), /goes into "now"/);
});

test('a request says how many agents are on it right now', async t => {
  const w = world(t);
  w.mainChat.kim('Titles must sound better');
  const r = await w.work.request({from: 'main-1', title: 'Better titles', project: 'Cards'});
  w.mainChat.orders('Titles', `Rework the titles (${r.id}).`);
  w.mainChat.orders('Prices', `Look at the prices for the titles too (${r.id}).`);
  await w.work.look();
  assert.equal((await by(w, 'Better titles')).agents, 2);
  w.mainChat.ends('Titles', 'Written.');
  await w.work.look();
  assert.equal((await by(w, 'Better titles')).agents, 1);
});
