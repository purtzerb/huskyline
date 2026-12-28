import './setup.mjs';
// Photos and files beside every field: what is chosen waits at that field, goes with the words, and is back when they did not arrive.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createAlong} from '../src/along.mjs';
import {ONLY, withFiles, withoutFiles} from '../src/sent-along.mjs';
import {noTern, openPane} from './helpers/pane.mjs';
import {createIdeas} from '../src/ideas.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const world = t => {
  const dir = mkdtempSync(join(tmpdir(), 'huskyline-along-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  let page;
  const along = createAlong({folder: dir, browser: async o => (o.op === 'blocks' ? {blocks: []} : void (page = o.url)), tapper: async () => 'tern'});
  const upload = async (at, name = 'a.png', bytes = PNG) => {
    let said;
    const req = Object.assign((async function* () { yield bytes; })(), {method: 'POST', url: at, headers: {origin: 'x', 'x-name': name}, socket: {}});
    await along.handle(req, {writeHead: code => (said = code), end: () => {}}, new URL(at).pathname, {json: code => (said = code)});
    return said;
  };
  /** A tap that sends `body`, and how the server answered it. */
  const tap = async (body, code = 200) => {
    const res = Object.assign(new EventEmitter(), {statusCode: code});
    const got = await along.reading(res, async () => body)({});
    res.emit('close');
    return got;
  };
  const chosen = async field => (await along.taps.look({field, pane: 1})).draft;
  return {dir, along, upload, tap, chosen, page: () => page};
};

test('what is chosen waits at its own field alone, goes along below the words, and the same tap twice takes the same', async t => {
  const w = world(t);
  const plus = async field => (await w.along.taps.look({field, pane: 1})).plus.at;
  assert.notEqual(await plus('idea-1'), await plus('idea-2'));
  assert.equal(await w.upload(await plus('idea-1')), 200);
  await w.along.taps.pick({field: 'idea-1', pane: 1});
  assert.equal(await w.upload(w.page(), 'My plan.pdf', Buffer.from('%PDF-1.7')), 200);
  const draft = await w.chosen('idea-1');
  assert.deepEqual([draft.map(d => d.kind), await w.chosen('idea-2')], [['picture', 'pdf'], []]);
  const body = {id: 'i-1', text: 'Like these', along: {field: 'idea-1', ids: draft.map(d => d.id)}};
  const got = await w.tap(body);
  assert.equal(got.text, `Like these\n[Sent along. Look at it before you answer:]\n${draft.map(d => `File: ${d.file}`).join('\n')}`);
  assert.ok(draft.every(d => existsSync(d.file)));
  assert.deepEqual(await w.chosen('idea-1'), []);
  assert.equal((await w.tap(body)).text, got.text, 'the answer got lost, and it is tapped once more');
  await assert.rejects(w.tap({...body, along: {field: 'idea-2', ids: body.along.ids}}), /another device/);
  assert.equal(withoutFiles(got.text), 'Like these');
});

test('a tap that comes to nothing leaves the pictures at the field, and one can be left out', async t => {
  const w = world(t);
  const {plus} = await w.along.taps.look({field: 'need-1', pane: 1});
  for (const _ of [1, 2]) await w.upload(plus.at);
  const [one, two] = await w.chosen('need-1');
  assert.equal((await w.tap({id: 'need-1', words: '', along: {field: 'need-1', ids: [one.id, two.id]}}, 400)).words.split('\n')[0], ONLY);
  assert.deepEqual((await w.chosen('need-1')).map(d => d.id), [one.id, two.id]);
  await w.along.taps.leave({field: 'need-1', id: one.id});
  assert.deepEqual((await w.chosen('need-1')).map(d => d.id), [two.id]);
  await assert.rejects(w.along.taps.open({id: join(w.dir, 'along.json')}), /gone/);
  assert.match((await w.along.taps.open({id: two.file})).at, /\/chat-file\/[0-9a-f]{32}$/);
});

test('a new idea can be photos alone: they are its own pictures, and two such ideas stay two', async t => {
  const w = world(t);
  const shown = [];
  const ideas = createIdeas({folder: w.dir, projects: () => ['Walnut'], lead: {send: async () => null, check: async () => 'waiting'}, requests: {stand: async () => []}, files: {root: w.dir, list: async () => ({shows: shown.map(id => ({id, title: 'a', files: [{kind: 'picture'}]}))}), show: async ({file}) => {
    assert.deepEqual(readFileSync(file), PNG);
    shown.push(`show-0000000${shown.length}`);
    return {id: shown.at(-1)};
  }}});
  const make = name => {
    const file = join(w.dir, name);
    writeFileSync(file, PNG);
    return {text: withFiles('', [{file}]), files: [{file, name}]};
  };
  const [a, b] = [await ideas.taps.add(make('a.png')), await ideas.taps.add(make('b.png'))];
  assert.notEqual(a.id, b.id);
  const {title, files} = await ideas.one({id: a.id});
  assert.deepEqual([title, files.length], [ONLY, 1]);
});

test('after Undo the files are back at the field, and a field that keeps them in its own text takes them at once', async t => {
  const w = world(t);
  await w.upload((await w.along.taps.look({field: 'need-1', pane: 1})).plus.at);
  await w.along.taps.pick({field: 'need-1', pane: 1});
  await w.upload(w.page(), 'My plan.pdf', Buffer.from('%PDF-1.7'));
  const ids = (await w.chosen('need-1')).map(d => d.id);
  const {files} = await w.tap({id: 'need-1', words: 'Like this', along: {field: 'need-1', ids}});
  await w.along.taps.back({field: 'need-1', files: files.map(f => f.file)});
  const again = await w.chosen('need-1');
  assert.deepEqual(again.map(d => [d.id, d.kind]), [[ids[0], 'picture'], [ids[1], 'pdf']]);
  assert.match(again[1].name, /^My-plan\.pdf$/);
  await assert.rejects(w.along.taps.back({field: 'need-1', files: ['/etc/hosts']}), /gone/);
  assert.deepEqual(await w.along.taps.take({field: 'need-1', ids}), {files: again.map(d => d.file)});
  assert.deepEqual(await w.chosen('need-1'), []);
});

test('on the phone he adds a photo to a request, sees it over the field, and it stands with his words', {skip: noTern}, async t => {
  const pane = await openPane(t, 'requests', {phone: true});
  await pane.shows('Ask for something');
  const at = await pane.until(async () => (await pane.tell('stats')).webviews.find(v => /chat-pick/.test(v.url))?.url, 'the + is there');
  assert.equal((await fetch(at.split('?')[0], {method: 'POST', headers: {origin: new URL(at).origin, connection: 'close'}, body: PNG})).status, 200);
  await pane.until(async () => (await pane.tell('wait 200'), (await pane.tell("tree [data-id$='away']")).nodes.length === 1), 'the photo is chosen');
  await pane.tell('wait 900');
  await pane.press('new.row.send');
  await pane.shows('Look at what I sent along');
  const {open: [made]} = await pane.api('requests');
  assert.match(made.words[0].text, /^Look at what I sent along\.\n\[Sent along[^\n]*\n(?:File: \/.*\/chat-pictures\/[0-9a-f]{16}\.png)$/);
  assert.equal((await pane.tell("tree [data-id$='away']")).nodes.length, 0);
  await pane.tell('wait 900');
  await pane.press(made.id);
  await pane.until(async () => (await pane.tell("tree [data-id$='sent.p1']")).nodes.length === 1, 'and stands with his words');
});

test('a photo goes with a new todo, among the details of one, with one comment for several questions and from the search; Undo brings it back', {skip: noTern}, async t => {
  const todo = dir => join(dir, 'todo.txt');
  const pane = await openPane(t, 'todos', {
    phone: true, config: dir => ({areas: [{name: 'Walnut', todo: todo(dir), addTo: 'NOW', folders: [], repos: []}]}), prepare: async dir => writeFileSync(todo(dir), '==== NOW ====\n1. -[] Water the garden\n'),
    seed: async ({api}) => {
      for (const n of [1, 2]) await api('need', {project: 'Walnut', kind: 'question', question: `Which colour, ${n}?`, background: 'For the gate.', choices: ['Blue', 'Green'], recommended: 'Blue'});
    },
  });
  const file = () => readFileSync(todo(pane.dir), 'utf8');
  /** He chooses a photo with the + that stands there. */
  const choose = async key => {
    const at = await pane.until(async () => {
      await pane.tell('wait 300');
      const place = (await pane.tell(`tree [data-id$='${key}.add.phone']`)).nodes[0].rect.slice(0, 2).map(Math.round).join();
      return (await pane.tell('stats')).webviews.find(v => v.box && v.box.slice(0, 2).map(Math.round).join() === place)?.url;
    }, `the + of ${key}`);
    assert.equal((await fetch(at.split('?')[0], {method: 'POST', headers: {origin: new URL(at).origin, connection: 'close'}, body: PNG})).status, 200);
  };
  const rests = async () => {
    await pane.tell('wait 900');
    await new Promise(done => setTimeout(done, 800));
    await pane.tell('wait 900');
  };
  const chosen = n => pane.until(async () => (await pane.tell('wait 200'), (await pane.tell("tree [data-role='huskyline.leave']")).nodes.length === n), `${n} chosen`);
  await pane.shows('Water the garden');
  await choose('add.row');
  await chosen(1);
  const [leave] = (await pane.tell("tree [data-role='huskyline.leave']")).nodes;
  assert.ok(Math.min(leave.rect[2], leave.rect[3]) >= 44, 'large enough for a thumb');
  await rests();
  await pane.press('add.row.send');
  await pane.until(() => /-\[\] Look at what I sent along\.\n {3}File: \/.*\/chat-pictures\/[0-9a-f]{16}\.png/.test(file()), 'the todo and below it the file').catch(e => assert.fail(e.message + file()));
  // Among the details it is a line like any other, and a small picture below them.
  await pane.tell('click ".sf-card"');
  await pane.shows('Details');
  await rests();
  await choose('details.do');
  await pane.shows('File: /');
  await pane.until(async () => (await pane.tell('wait 200'), (await pane.tell("tree [data-id$='details.sent.p1']")).nodes.length === 1), 'it is seen');
  await rests();
  await pane.press('details.do.save');
  await pane.until(() => /Water the garden\n +File: \/.*\.png/.test(file()), 'it is saved').catch(e => assert.fail(e.message + file()));
  // One comment for two questions, and Undo.
  await pane.tab('needs');
  await pane.shows('Which colour, 1?');
  await rests();
  await pane.press('select');
  await rests();
  const ids = (await pane.api('needs')).open.map(n => n.id);
  for (const id of ids) {
    await pane.press(`row-${id}`);
    await pane.tell('wait 900');
  }
  await pane.shows('2 selected');
  await rests();
  await choose('dock.say');
  await chosen(1);
  await rests();
  await pane.hit((await pane.tell('tree .sf-dock .sf-button')).nodes.find(n => /^Reject/.test(n.text)).rect);
  await pane.shows('Rejected 2');
  const words = async () => JSON.parse(readFileSync(join(pane.dir, 'needs.json'), 'utf8')).items.map(i => i.closed?.words ?? '');
  assert.ok((await words()).every(w => /File: \/.*\.png$/.test(w)), 'the lead gets it with each');
  await rests();
  await pane.hit((await pane.tell('tree .sf-dock .sf-button')).nodes.find(n => n.text === 'Undo').rect);
  await pane.shows('Which colour, 1?');
  await pane.press('select');
  await rests();
  await pane.press(`row-${ids[0]}`);
  await chosen(1);
  // From the search, for the lead.
  await pane.press('raising-line');
  await rests();
  await choose('write.row');
  await chosen(1);
  await rests();
  await pane.press('write.row.send');
  await pane.shows('Give to the lead');
  await rests();
});

test('while they look for a file on the phone the + stays awake: its page takes a step now and then, and the pane follows', {skip: noTern}, async t => {
  const pane = await openPane(t, 'requests', {phone: true});
  await pane.shows('Ask for something');
  const plus = async () => (await pane.tell('stats')).webviews.find(v => /chat-pick/.test(v.url));
  const {url} = await pane.until(plus, 'the + is there');
  const stands = body => fetch(url.split('#')[0], {method: 'PUT', headers: {origin: new URL(url).origin, connection: 'close'}, body});
  assert.equal((await stands('open#0')).status, 200);
  await pane.until(async () => (await pane.tell('wait 200'), (await pane.tell("tree [data-role='huskyline.ways.open']")).nodes.length), 'it is as large as its ways');
  for (let i = 1; i <= 9; i++) {
    await stands(`open#${i}`);
    await pane.until(async () => (await pane.tell('wait 200'), (await plus())?.url === `${url}#${i}`), 'it is awake, at the step it took');
    await pane.tell('wait 10000');
  }
  await stands('#9');
  await pane.until(async () => (await pane.tell('wait 200'), !(await pane.tell("tree [data-role='huskyline.ways.open']")).nodes.length), 'and is small again');
});

test('any ordinary file goes in as it is, under its own name', async t => {
  const w = world(t);
  const {plus} = await w.along.taps.look({field: 'need-1', pane: 1});
  const names = ['transcript.txt', 'notes.md', 'letter.rtf', 'letter.docx', 'plan.pdf', 'table.csv', 'rec.m4a', 'rec.mp3', 'rec.wav', 'pack.zip', 'Notiz vom Käfer', 'strange.xyz'];
  for (const name of names) await w.upload(plus.at, name, Buffer.from(`What ${name} says`));
  const chosen = await w.chosen('need-1');
  assert.deepEqual(chosen.map(d => d.name), names);
  for (const {file, name} of chosen) assert.equal(readFileSync(file, 'utf8'), `What ${name} says`);
  assert.equal(await w.upload(plus.at, 'one more.txt', Buffer.from('x')), 400, 'twelve at a time');
});
