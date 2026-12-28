import './setup.mjs';
// The lead chat on the Chat page, with a made-up chat: what is read, what is sent, and who may send.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import test from 'node:test';
import {openLine} from '../src/chat-link.mjs';
import {findIn} from '../src/chat-find.mjs';
import {createPictures} from '../src/chat-pictures.mjs';
import {createChatWindow} from '../src/chat-window.mjs';
import {typedTurns} from '../src/own-words.mjs';
import {handedOver, isListening, sendToLead, takeMessages} from '../src/talk.mjs';
import {pageKey} from '../src/needs-server.mjs';
import {HOME} from '../src/util.mjs';
import {leadChat} from './helpers/lead-chat.mjs';

const A = 'aaaaaaaaaaaa';
const B = 'bbbbbbbbbbbb';
const open = async (t, more = {}) => {
  const home = mkdtempSync(join(tmpdir(), 'window-'));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  const inbox = join(home, 'inbox');
  const lead = await leadChat(home, inbox);
  let time = Date.now();
  const make = () => createChatWindow({
    folder: home, home, leadFolder: join(HOME, 'lead'), listening: id => isListening(id, inbox),
    send: (text, given) => sendToLead(text, {...given, inbox}), inbox, check: sent => handedOver(sent, inbox), now: () => time, ...more,
  });
  const window = make();
  return {home, lead, make, window, ...window.taps, later: ms => (time += ms), view: (given = {}) => window.taps.view({wait: 0, ...given})};
};
const texts = items => items.map(i => `${i.k}: ${i.text ?? i.steps?.map(s => s.title).join(', ')}`);

test('the talk stands as it is in omp, without what programs told the lead, and its file is only read', async t => {
  const {lead, view, send} = await open(t);
  lead.note('huskyline.start', 'A list for the lead');
  lead.said('How is the garden gate?');
  lead.calls('t1', 'bash', {command: 'cat gate.md', i: 'Reading the plan'});
  let now = await view();
  assert.deepEqual([now.open, now.working, now.doing], [true, true, 'Reading the plan']);
  lead.result('t1', 'bash', 'Blue paint');
  lead.answers('It gets blue paint.');
  lead.note('async-result', 'A report of an agent');
  lead.answers('The agent is done too.');
  const before = {hash: createHash('sha256').update(readFileSync(lead.file)).digest('hex'), at: statSync(lead.file).mtimeMs};
  now = await view({have: now.rev});
  assert.deepEqual(texts(now.items), ['me: How is the garden gate?', 'work: Reading the plan', 'said: It gets blue paint.', 'said: The agent is done too.']);
  assert.deepEqual([now.working, now.model], [false, 'claude-test']);
  await send({id: A, text: 'Thank you'});
  await view();
  assert.deepEqual({hash: createHash('sha256').update(readFileSync(lead.file)).digest('hex'), at: statSync(lead.file).mtimeMs}, before);
});

test('a line said on the way to the next step is folded with the steps, and an answer never is', async t => {
  const {lead, view} = await open(t);
  const on = (text, call) => lead.add({type: 'message', message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'text', text}, {type: 'toolCall', id: call, name: 'bash', arguments: {command: 'ls', i: `Step ${call}`}}]}});
  lead.said('How is the garden?');
  on('Now the gate.', 'one');
  lead.result('one', 'bash', 'ok');
  lead.note('async-result', 'A report');
  on('The gate is done. Here is what is left:\n\n| What | When |\n| --- | --- |\n| Bench | May |', 'two');
  lead.result('two', 'bash', 'ok');
  lead.answers('Done.');
  assert.deepEqual(texts((await view()).items).map(s => s.split('\n')[0]), ['me: How is the garden?', 'work: Now the gate., Step one', 'said: The gate is done. Here is what is left:', 'work: Step two', 'said: Done.']);
  lead.said('And the bench?');
  on('Looking at the bench.', 'three');
  lead.result('three', 'bash', 'ok');
  on('The bench is **ready**.', 'four');
  lead.result('four', 'bash', 'ok');
  on('You can sit on it now.', 'five');
  lead.result('five', 'bash', 'ok');
  lead.answers('');
  assert.deepEqual(texts((await view()).items).slice(5), ['me: And the bench?', 'work: Looking at the bench., Step three', 'said: The bench is **ready**.', 'work: Step four, Step five', 'said: You can sit on it now.'], 'what is meant for them, and the last word, stay open');
});

test('what they write arrives once and word for word, and is their message in the talk once the lead has read it', async t => {
  const {lead, make, view, send, window} = await open(t);
  lead.answers('Good morning.');
  const text = 'Huskyline should get\n\n  *larger* photos & <b>names</b>';
  assert.deepEqual(await Promise.all([send({id: A, text}), send({id: A, text})]), [{sent: true}, {sent: true}]);
  await make().taps.send({id: A, text});
  let now = await view();
  assert.deepEqual(now.waits.map(w => [w.text, w.state]), [[text, 'waiting']]);
  assert.deepEqual(await window.asks(), []);
  const taken = lead.takes();
  assert.equal(taken.length, 1);
  assert.ok(taken[0].startsWith(`${text}\n\n<husky-id>${A}</husky-id>`));
  now = await view();
  assert.equal(now.waits[0].state, 'taken');
  lead.reads(taken);
  lead.answers('They will be larger.');
  now = await view();
  assert.deepEqual([now.waits, texts(now.items)], [[], ['said: Good morning.', `me: ${text}`, 'said: They will be larger.']]);
  assert.deepEqual((await window.asks()).map(a => [a.id, a.text, a.answer]), [[A, text, true]]);
  await make().taps.send({id: A, text});
  assert.equal(lead.takes().length, 0, 'sent again by a pane that never heard the answer');
  assert.deepEqual(typedTurns(readFileSync(lead.file, 'utf8').trim().split('\n')), [], 'it is no word typed in omp, so it is no yes for a release');
});

test('what does not arrive says so, and its words come back', async t => {
  const {lead, view, send, away, later} = await open(t);
  lead.answers('Good morning.');
  await send({id: A, text: 'One'});
  await assert.rejects(away({id: A}), /arrived/);
  lead.closes();
  later(6000);
  await view();
  await new Promise(done => setTimeout(done, 200));
  let now = await view();
  assert.deepEqual([now.open, now.waits.map(w => w.state)], [false, ['lost']]);
  assert.deepEqual((await view()).waits.map(w => w.state), ['lost'], 'and it stays so');
  assert.deepEqual(await away({id: A}), {text: 'One'});
  await assert.rejects(send({id: B, text: 'Two'}), /not open/);
  now = await view();
  assert.deepEqual(now.waits, []);
});

test('pictures go along as files, and stand with his words in the talk', async t => {
  let page;
  const {lead, view, send, away, unpicture, pick, window, home, later} = await open(t, {browser: async o => (o.op === 'blocks' ? {blocks: []} : void (page = o.url))});
  await pick({pane: 1});
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const upload = async (bytes, path = new URL(page).pathname, headers = {origin: 'x'}) => {
    let said;
    const req = Object.assign((async function* () { yield bytes; })(), {method: 'POST', headers, socket: {}});
    await window.handle(req, {writeHead: code => (said = [code]), end: () => {}}, path, {json: (...a) => (said = a)});
    return said;
  };
  assert.equal((await upload(png, `/chat-pick/${'0'.repeat(32)}`))[0], 404);
  assert.equal((await upload(png, undefined, {}))[0], 404);
  for (let i = 0; i < 3; i++) assert.equal((await upload(png))[0], 200);
  lead.answers('Good morning.');
  let now = await view();
  await unpicture({id: now.draft[2].id});
  const ids = now.draft.slice(0, 2).map(d => d.id);
  await assert.rejects(send({id: B, text: 'x', pictures: [now.draft[2].id]}), /another device/);
  await send({id: A, text: '', pictures: ids});
  now = await view();
  assert.deepEqual([now.draft, now.waits[0].pictures.length], [[], 2]);
  const [sent] = lead.takes();
  assert.ok(ids.every(id => sent.includes(`File: ${join(home, 'chat-pictures', id)}.png\n`)));
  lead.reads([sent]);
  now = await view();
  assert.deepEqual([now.items.at(-1).text, now.items.at(-1).pictures.map(p => readFileSync(p.path).equals(png))], ['', [true, true]]);
  await upload(png);
  await send({id: B, text: 'One more', pictures: (await view()).draft.map(d => d.id)});
  lead.closes();
  later(6000);
  await view();
  await away({id: B});
  assert.equal((await view()).draft.length, 1, 'what did not arrive comes back with its picture');
});

test('any file goes along: from the phone, and dropped or pasted as paths of this Mac', async t => {
  const {lead, view, send, attach, pick, window, home} = await open(t, {browser: async o => (o.op === 'blocks' ? {blocks: []} : void (page = o.url))});
  let page;
  await pick({pane: 1});
  let said;
  await window.handle(Object.assign((async function* () { yield Buffer.from('%PDF-'); yield Buffer.from('1.7'); })(), {method: 'POST', headers: {origin: 'x', 'x-name': encodeURIComponent('../The plan `1`.pdf')}, socket: {}}), {}, new URL(page).pathname, {json: (...a) => (said = a)});
  assert.equal(said[0], 200);
  writeFileSync(join(home, 'two words.csv'), 'a,b');
  writeFileSync(join(home, "it's.zip"), 'PK');
  assert.deepEqual(await attach({text: '/etc is a folder'}), {added: 0, words: true});
  assert.deepEqual(await attach({text: `${home}/none.txt`}), {added: 0, words: true});
  assert.deepEqual(await attach({text: `${home}/two\\ words.csv ${home}/it\\'s.zip `}), {added: 2, words: false});
  const {draft} = await view();
  assert.deepEqual(draft.map(d => [d.name, d.kind, readFileSync(d.file, 'utf8')]), [['The plan 1.pdf', 'pdf', '%PDF-1.7'], ['two words.csv', 'text', 'a,b'], ["it's.zip", undefined, 'PK']]);
  assert.ok(draft.every(d => dirname(d.file) === join(home, 'chat-pictures')));
  lead.answers('Good morning.');
  await send({id: A, text: 'Read them', pictures: draft.map(d => d.id)});
  lead.reads(lead.takes());
  const mine = (await view()).items.at(-1);
  assert.deepEqual(mine.files.map(f => f.path), draft.map(d => d.file));
  await assert.rejects(window.taps.open({id: '/etc/hosts'}), /not in the talk/);
  assert.match((await window.taps.open({id: mine.files[0].path})).at, /\/chat-file\/[0-9a-f]{32}$/);
});

test('a picture goes along by its path in the words, and from the clipboard', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-pictures-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const shot = join(folder, 'Screenshot 2027-01-05 at 8.49.12\u202fAM.png');
  writeFileSync(shot, png);
  writeFileSync(join(folder, 'notes.txt'), 'x');
  const added = [];
  let copied = true;
  const pictures = createPictures({folder: join(folder, 'taken'), add: async one => void added.push(one.name), tool: async (command, args) => {
    if (copied) writeFileSync(args.at(-1), png);
    return copied ? 'yes\n' : '\n';
  }});
  assert.deepEqual(await pictures.attach(shot.replaceAll(' ', '\\ ')), {added: 1, words: false});
  assert.deepEqual(await pictures.attach(`Is ${shot} right? See ${folder}/notes.txt and ${folder}/none.png`), {added: 1, words: true});
  assert.deepEqual(await pictures.attach(''), {added: 1});
  copied = false;
  assert.deepEqual(await pictures.attach(''), {added: 0});
  assert.deepEqual(added, [basename(shot), basename(shot), 'Pasted picture.png']);
});

test('Stop is for the turn they saw, and what the lead has not read can be taken back', async t => {
  const {home, lead, view, send, back, stop} = await open(t);
  lead.answers('Good morning.');
  const now = {turn: 3, busy: true, live: {text: 'It gets', thinks: false}, model: {id: 'a/b', name: 'B'}, level: 'low'};
  const stopped = [];
  const line = await openLine(lead.id, {inbox: join(home, 'inbox'), state: () => now, orders: {stop: async ({turn}) => {
    if (turn !== now.turn) throw new Error('It was done already');
    stopped.push(turn);
  }}});
  t.after(() => line.close());
  await assert.rejects(stop({turn: 3}), /opened anew/, 'a chat that has not said anything yet');
  await new Promise(done => setTimeout(done, 100));
  const seen = await view();
  assert.deepEqual([seen.working, seen.turn, seen.live.text, seen.model, seen.level], [true, 3, 'It gets', 'B', 'low']);
  await assert.rejects(stop({turn: 2}), /done already/);
  await stop({turn: 3});
  assert.deepEqual(stopped, [3]);
  await send({id: A, text: 'One'});
  assert.deepEqual(await takeMessages(lead.id, join(home, 'inbox'), {held: true}), [], 'while it works it stays where it is');
  assert.deepEqual(await back({id: A}), {text: 'One'});
  assert.deepEqual([(await view()).waits, lead.takes()], [[], []]);
  await send({id: B, text: 'Two'});
  lead.takes();
  await assert.rejects(back({id: B}), /read it already/);
});

test('a word is found wherever it was said, the newest first, and the talk around it comes up', async t => {
  const {lead, find, around, view, home} = await open(t);
  lead.said('Is the “Blue Gate” ready?');
  lead.answers('The blue gate needs a day.');
  for (let i = 0; i < 300; i++) {
    lead.note('async-result', `A report about the blue gate ${'x'.repeat(4000)}`);
    lead.answers(`Bed ${i} is dry. ${'y'.repeat(1000)}`);
  }
  lead.said('Paint it blue, "gate" and all');
  const {found} = await find({text: 'BLUE GATE'});
  assert.deepEqual(found.map(f => [f.k, f.text]), [['said', 'The blue gate needs a day.'], ['me', 'Is the “Blue Gate” ready?']], 'what programs told the lead is not in it');
  assert.equal((await find({text: '"gate"'})).found.length, 1);
  assert.deepEqual((await find({text: 'nobody said this'})).found, []);
  const small = await findIn(lead.file, 'blue gate', {part: 7000});
  assert.deepEqual(small, found, 'however the file is cut into parts');
  const place = await around({at: found[0].at});
  const i = place.items.findIndex(item => item.id === place.id);
  assert.deepEqual(texts(place.items).slice(i - 1, i + 1), ['me: Is the “Blue Gate” ready?', 'said: The blue gate needs a day.']);
  await assert.rejects(around({at: 1e12}), /not in the talk/);
  assert.ok(home && (await view()).items.length);
});

test('while omp writes its file anew, what was read before stays', async t => {
  const {lead, view} = await open(t);
  lead.answers('Good morning.');
  assert.equal((await view()).items.length, 1);
  const all = readFileSync(lead.file, 'utf8');
  writeFileSync(lead.file, '');
  assert.deepEqual(texts((await view()).items), ['said: Good morning.']);
  writeFileSync(lead.file, all);
  lead.answers('And good evening.');
  assert.deepEqual(texts((await view()).items), ['said: Good morning.', 'said: And good evening.']);
});

test('one that omp took and that never shows up is not taken for read', async t => {
  const {lead, view, send, later} = await open(t);
  lead.answers('Good morning.');
  await send({id: A, text: 'One'});
  lead.takes();
  assert.equal((await view()).waits[0].state, 'taken');
  later(61_000);
  assert.equal((await view()).waits[0].state, 'unsure');
});

test('only the pane itself sends, and a program that holds its key does not', async t => {
  let who = 'other';
  const {window, home, lead} = await open(t, {tapper: async () => who});
  const ask = async key => {
    let code;
    await window.handle({method: 'POST', headers: {origin: 'http://127.0.0.1', 'content-type': 'application/json', 'x-needs-key': key}, socket: {}}, {}, '/chat-window/send', {json: c => (code = c), readBody: async () => ({id: A, text: 'Mine'})});
    return code;
  };
  const key = await pageKey(home);
  assert.equal(await ask(key), 403);
  who = 'tern';
  assert.equal(await ask('wrong'), 403);
  assert.deepEqual(lead.takes(), []);
  assert.equal(await ask(key), 200);
  assert.equal(lead.takes().length, 1);
});

test('a talk of hundreds of megabytes opens at its end without being read whole', async t => {
  const {lead, view} = await open(t);
  const filler = 'x'.repeat(60_000);
  let lines = '';
  for (let i = 0; i < 200; i++) lines += `${JSON.stringify({type: 'message', id: `f${i}`, parentId: i ? `f${i - 1}` : null, timestamp: '2027-01-05T08:00:00.000Z', message: {role: 'toolResult', toolCallId: `c${i}`, toolName: 'bash', content: [{type: 'text', text: filler}]}})}\n`;
  for (let i = 0; i < 25; i++) appendFileSync(lead.file, lines);
  for (let i = 0; i < 60; i++) {
    lead.said(`Question ${i}`);
    lead.answers(`Answer ${i}`);
  }
  const began = performance.now();
  const now = await view();
  const took = performance.now() - began;
  t.diagnostic(`${Math.round(statSync(lead.file).size / 1e6)} MB open in ${Math.round(took)} ms`);
  assert.equal(now.items.at(-1).text, 'Answer 59');
  assert.equal(now.items.length, 40);
  assert.equal(now.more, true);
  assert.ok(took < 2000);
});
