import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createShows} from '../src/shows.mjs';

const has = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], {stdio: 'ignore'});
    return false;
  } catch {
    return 'ffmpeg is not installed';
  }
})();
const world = t => {
  const dir = mkdtempSync(join(tmpdir(), 'huskyline-shows-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const w = {dir, time: Date.now()};
  w.shows = createShows({folder: join(dir, 'data'), folders: () => [], now: () => w.time});
  w.make = (name, seconds, size = '640x400') => {
    const file = join(dir, name);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=10:duration=${seconds || 1}`, ...(seconds ? ['-pix_fmt', 'yuv420p'] : ['-frames:v', '1']), file]);
    return file;
  };
  return w;
};
const size = file => execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'csv=p=0', file], {encoding: 'utf8'}).trim().split(',').map(Number);

test('one tap opens it beside the pane, what is tapped next takes its place, and a second tap closes it', {skip: has}, async t => {
  const w = world(t);
  const [one, two] = [await w.shows.show({file: w.make('a.mp4', 4, '1600x900'), title: ' The first\nhour ', request: 'r-1'}), await w.shows.show({file: w.make('b.png'), title: 'After'})];
  const {shows} = await w.shows.list();
  const show = shows.find(s => s.id === one.id);
  assert.deepEqual([show.title, show.request, show.files[0].kind, show.files[0].seconds, size(show.files[0].still).slice(0, 2)], ['The first hour', 'r-1', 'film', 4, [1200, 676]]);
  assert.equal(statSync(join(w.dir, 'data/shows', one.id)).mode & 0o77, 0, 'for the owner alone');
  assert.ok(!('word' in show));
  let blocks = [{block: 5, url: 'http://127.0.0.1:1/needs'}];
  const browser = async op => {
    if (op.op === 'open') blocks.push({block: 9, url: op.url});
    if (op.op === 'close') blocks = blocks.filter(b => b.block !== op.block);
    return {blocks};
  };
  const tap = async id => [(await w.shows.toggle({id, pane: 7}, browser, 'http://127.0.0.1:1')).open, blocks.map(b => b.url.split('/').slice(3, 5).join('/'))];
  assert.deepEqual(await tap(one.id), [true, ['needs', `look/${one.id}`]]);
  assert.deepEqual(await tap(two.id), [true, ['needs', `look/${two.id}`]]);
  assert.deepEqual(await tap(two.id), [false, ['needs']]);
  assert.ok((await w.shows.list()).shows.every(s => s.seenAt));
});

test('only files of projects, tasks and the temporary folder are shown, also not through a link, and a failure leaves nothing', {skip: has}, async t => {
  const w = world(t);
  const link = join(w.dir, 'link.png');
  symlinkSync('/usr/share/doc', link);
  mkdirSync(join(w.dir, '.ssh'));
  writeFileSync(join(w.dir, '.ssh/key.png'), 'x');
  writeFileSync(join(w.dir, 'words.zip'), 'x');
  for (const [file, why] of [[link, /can be shown/], [join(homedir(), '.zshrc'), /can be shown|no file/], [join(w.dir, '.ssh/key.png'), /can be shown/], [join(w.dir, 'words.zip'), /none of/], [join(w.dir, 'gone.png'), /no file/]]) await assert.rejects(w.shows.show({file, title: 'x'}), why);
  await assert.rejects(w.shows.show({files: [w.make('b.png'), join(w.dir, 'gone.png')], title: 'x'}), /no file/);
  assert.deepEqual((await w.shows.list()).shows, []);
  assert.deepEqual(execFileSync('ls', ['-A', join(w.dir, 'data/shows')], {encoding: 'utf8'}), '');
});

test('its page is found only under its own address, gives parts of a film, and shuts a shown page in', {skip: has}, async t => {
  const w = world(t);
  writeFileSync(join(w.dir, 'p.html'), '<script>fetch("/api/version")</script>');
  const {id} = await w.shows.show({files: [{file: w.make('a.mp4', 2), label: '<Before>'}, join(w.dir, 'p.html')], title: 'Two'});
  const server = createServer(async (req, res) => (await w.shows.handle(req, res, req.url.split('?')[0])) || res.writeHead(500).end());
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const get = (path, headers) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {headers: {connection: 'close', ...headers}});
  let at;
  await w.shows.toggle({id, pane: 1}, async op => (op.url && (at = op.url), {}), '');
  const page = await get(at);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /&#60;Before&#62;[\s\S]*<video [^>]*muted playsinline/);
  const film = readFileSync((await w.shows.list()).shows[0].files[0].file);
  const part = await get(`${at}/1`, {range: 'bytes=10-19'});
  assert.deepEqual([part.status, part.headers.get('content-range'), Buffer.from(await part.arrayBuffer())], [206, `bytes 10-19/${film.length}`, film.subarray(10, 20)]);
  assert.equal((await get(`${at}/1`, {range: `bytes=${film.length}-`})).status, 416);
  const src = (await (await get(`${at}/2/page`)).text()).match(/src="([^"]+)"/)[1];
  const shown = await get(src);
  assert.match(shown.headers.get('content-security-policy'), /^sandbox allow-scripts; default-src 'unsafe-inline' data: blob:;/);
  assert.match(await shown.text(), /husky-compare[\s\S]*<body><script>fetch/, 'a part of a page gets the look');
  for (const path of ['/look/', `/look/${id}`, `/look/${id}/${'0'.repeat(32)}`, `${at}/3`]) assert.equal((await get(path)).status, 404, path);
  w.time += 31 * 86_400_000;
  assert.equal((await get(at)).status, 404);
  await w.shows.clean();
  assert.ok(!existsSync(join(w.dir, 'data/shows', id)), 'gone after 30 days');
});

test('a folder shows all it holds: a large picture gets a size for the phone, a table and a text can be read', {skip: has}, async t => {
  const w = world(t);
  const folder = join(w.dir, 'made');
  mkdirSync(folder);
  w.make('made/10.png', 0, '3000x2000');
  writeFileSync(join(folder, '2.csv'), 'City,Note\n"Oak, North","says ""hi"" | <b>"\n');
  writeFileSync(join(folder, '3.txt'), 'a ``` b');
  writeFileSync(join(folder, 'other.zip'), 'x');
  w.make('made/20.mov', 1, '2000x1000');
  await w.shows.show({file: folder, title: 'All of it'});
  const [{files}] = (await w.shows.list()).shows;
  assert.deepEqual(files.map(f => [f.kind, f.label]), [['text', '2'], ['text', '3'], ['picture', '10'], ['film', '20']]);
  assert.equal(readFileSync(files[0].text, 'utf8'), '| City | Note |\n| --- | --- |\n| Oak, North | says "hi" \\| \\<b\\> |');
  assert.equal(readFileSync(files[1].text, 'utf8'), '````\na ``` b\n````');
  assert.deepEqual([size(files[2].large).slice(0, 2), statSync(files[1].text).mode & 0o77], [[2000, 1334], 0]);
  assert.deepEqual([files[2].light, size(files[3].light).slice(0, 2)], [undefined, [1280, 640]], 'a film the phone can play');
});

/** A server that hands out what `shows` has, as the real one does. */
const serve = async (t, shows) => {
  const readBody = async req => JSON.parse(Buffer.concat(await req.toArray()).toString());
  const server = createServer(async (req, res) => (await shows.handle(req, res, req.url.split('?')[0], {readBody})) || res.writeHead(500).end());
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
};

test('a choice on a page is only offered: nothing is sent, it is cut short, and it is gone when he looks again', {skip: has}, async t => {
  const w = world(t);
  writeFileSync(join(w.dir, 'p.html'), '<button data-offer="A">A</button>');
  const {id} = await w.shows.show({files: [join(w.dir, 'p.html'), w.make('b.png')], title: 'Which one'});
  const base = await serve(t, w.shows);
  const {at} = await w.shows.look({id}, base);
  assert.ok((await w.shows.list()).shows[0].seenAt, 'opened is seen');
  const post = async (path, text, type = 'application/json') => (await fetch(`${at}${path}`, {method: 'POST', headers: {'content-type': type, connection: 'close'}, body: JSON.stringify({text})})).status;
  assert.deepEqual([await post('/1/offer', ` A\n${'b'.repeat(300)}`), await post('/1/offer', 'x', 'text/plain'), await post('/2/offer', 'x'), await post('/1/say', 'x'), await post('/1/page', 'x')], [204, 404, 404, 404, 404]);
  // The step by which an open page stays awake is told beside it, and forgotten when the page is loaded anew.
  assert.equal((await fetch(`${at}/1/offer`, {method: 'POST', headers: {'content-type': 'application/json', connection: 'close'}, body: '{"turn":3}'})).status, 204);
  assert.deepEqual((await w.shows.offer({id})).turn, {part: 1, n: 3});
  assert.match(await (await fetch(`${at}/1/page`, {headers: {connection: 'close'}})).text(), /replaceState/);
  assert.equal((await w.shows.offer({id})).turn, undefined);
  assert.deepEqual(await w.shows.offer({id}), {text: `A ${'b'.repeat(198)}`});
  await w.shows.look({id}, base);
  assert.deepEqual(await w.shows.offer({id}), {text: ''});
});

test('a page loads only inside its frame, once for each, and the frame leads nowhere else', {skip: has}, async t => {
  const w = world(t);
  writeFileSync(join(w.dir, 'p.html'), '<script>location.href = "https://example.com/?" + location.href</script>');
  const {id} = await w.shows.show({file: join(w.dir, 'p.html'), title: 'Out'});
  const base = await serve(t, w.shows);
  const {at} = await w.shows.look({id}, base);
  const get = path => fetch(`${base}${path}`, {redirect: 'manual', headers: {connection: 'close'}});
  const own = at.slice(base.length);
  for (const path of ['/1', `/1?${'a'.repeat(32)}`]) {
    const reply = await get(own + path);
    assert.deepEqual([reply.status, reply.headers.get('location')], [302, `${own}/1/page`]);
  }
  const frame = await get(`${own}/1/page`);
  assert.match(frame.headers.get('content-security-policy'), new RegExp(`^default-src 'none'; frame-src ${at}/1; connect-src ${at}/1/offer;`));
  const src = (await frame.text()).match(/<iframe sandbox="allow-scripts" src="([^"]+)"/)[1];
  assert.deepEqual([(await get(src)).status, (await get(src)).status], [200, 302]);
});

test('a playlist under the name of a film or picture opens no other file, and too much of a page or text says so', {skip: has}, async t => {
  const w = world(t);
  const secret = w.make('secret.mp4', 1);
  for (const name of ['a.mp4', 'a.webm', 'a.png', 'a.gif']) {
    writeFileSync(join(w.dir, name), `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile://${secret}\n#EXT-X-ENDLIST\n`);
    await assert.rejects(w.shows.show({file: join(w.dir, name), title: 'x'}), /is no picture or film/, name);
  }
  writeFileSync(join(w.dir, 'big.html'), 'x'.repeat(1024 * 1024 + 1));
  await assert.rejects(w.shows.show({file: join(w.dir, 'big.html'), title: 'x'}), /too large for a page/);
  writeFileSync(join(w.dir, 'ticks.txt'), '`'.repeat(900_000));
  await assert.rejects(w.shows.show({file: join(w.dir, 'ticks.txt'), title: 'x'}), /cannot be drawn/);
  writeFileSync(join(w.dir, 'pairs.txt'), '` '.repeat(500_000));
  writeFileSync(join(w.dir, 'quotes.csv'), '"a,b\n'.repeat(200_000));
  const began = Date.now();
  await w.shows.show({files: [join(w.dir, 'pairs.txt'), join(w.dir, 'quotes.csv')], title: 'x'});
  assert.ok(Date.now() - began < 5000, 'and none of them takes long');
  const [{files}] = (await w.shows.list()).shows;
  assert.match(readFileSync(files[0].text, 'utf8'), /is not shown\.$/);
  assert.ok(statSync(files[1].text).size < 200_000);
});

test('what was shown first goes when all together is too much, and what is left half made goes after a day', {skip: has}, async t => {
  const w = world(t);
  const shows = createShows({folder: join(w.dir, 'data'), folders: () => [], now: () => w.time, mostAll: 60_000});
  const ids = [];
  for (const name of ['a', 'b', 'c']) {
    writeFileSync(join(w.dir, `${name}.txt`), name.repeat(12_000));
    ids.push((await shows.show({file: join(w.dir, `${name}.txt`), title: name})).id);
    w.time += 1000;
  }
  assert.deepEqual((await shows.list()).shows.map(s => s.title), ['c', 'b']);
  mkdirSync(join(w.dir, 'data/shows/.making-show-0000000a'));
  w.time += 2 * 86_400_000;
  await shows.clean();
  assert.ok(!existsSync(join(w.dir, 'data/shows/.making-show-0000000a')));
});

const DAY = 86_400_000;
/** What stands under Look, and why the others do not. */
const under = async shows => Object.fromEntries((await shows.list()).shows.map(s => [s.title, s.gone ?? 'stands']));
const text = (w, name) => {
  const file = join(w.dir, name);
  writeFileSync(file, `# ${name}`);
  return file;
};

test('what he judged or put away leaves Look at once, comes back with Undo, and nothing is lost', async t => {
  const w = world(t);
  const [one, two] = [await w.shows.show({file: text(w, 'a.md'), title: 'One'}), await w.shows.show({file: text(w, 'b.md'), title: 'Two'})];
  await Promise.all([w.shows.look({id: one.id}, ''), w.shows.judge({id: one.id, how: 'good'}), w.shows.judge({id: two.id, how: 'away'})]);
  assert.deepEqual(await under(w.shows), {One: 'good', Two: 'away'});
  assert.ok((await w.shows.list()).shows.find(s => s.id === one.id).seenAt, 'opening it at the same moment is kept too');
  await w.shows.back({id: one.id});
  assert.deepEqual(await under(w.shows), {One: 'stands', Two: 'away'});
  await w.shows.judge({id: two.id, how: 'good'});
  await w.shows.back({id: two.id});
  assert.equal((await under(w.shows)).Two, 'away', 'as it was before that tap');
  await assert.rejects(w.shows.judge({id: one.id, how: 'release'}), /good/);
});

test('it never stands forever: two days once opened, seven days unopened, and what he just opened is there when he comes back', async t => {
  const w = world(t);
  const start = w.time;
  const [seen] = [await w.shows.show({file: text(w, 'a.md'), title: 'Opened'}), await w.shows.show({file: text(w, 'b.md'), title: 'Late'}), await w.shows.show({file: text(w, 'c.md'), title: 'Never', request: 'r-1'})];
  await w.shows.look({id: seen.id}, '');
  assert.deepEqual(await under(w.shows), {Opened: 'stands', Late: 'stands', Never: 'stands'});
  w.time = start + 2 * DAY + 60_000;
  assert.deepEqual(await under(w.shows), {Opened: 'opened', Late: 'stands', Never: 'stands'});
  w.time = start + 7 * DAY - 60_000;
  await w.shows.look({id: (await w.shows.list()).shows.find(s => s.title === 'Late').id}, '');
  assert.equal((await under(w.shows)).Late, 'stands');
  assert.deepEqual(await w.shows.unopened(start, w.time), []);
  w.time = start + 7 * DAY + 2 * 60 * 60_000;
  assert.deepEqual(await under(w.shows), {Opened: 'opened', Late: 'opened', Never: 'unopened'});
  assert.deepEqual((await w.shows.unopened(w.time - DAY, w.time)).map(s => [s.title, s.request]), [['Never', 'r-1']]);
  assert.deepEqual(await w.shows.unopened(w.time, w.time + DAY), [], 'it is named once');
});

test('a newer one takes the place of the older: by name, and by itself for the same path and request', async t => {
  const w = world(t);
  const file = text(w, 'page.md');
  const first = await w.shows.show({file, title: 'First', request: 'r-1'});
  await w.shows.show({file, title: 'Another request', request: 'r-2'});
  const second = await w.shows.show({files: [{file, label: 'Now'}], title: 'Second', request: 'r-1'});
  assert.deepEqual(await under(w.shows), {First: 'newer', 'Another request': 'stands', Second: 'stands'});
  assert.deepEqual(second.replaced, [first.id]);
  const third = await w.shows.show({file: text(w, 'other.md'), title: 'Third', request: 'r-1', replaces: `show:${second.id}`});
  assert.deepEqual(third.replaced, [second.id]);
  const loose = await w.shows.show({file: text(w, 'loose.md'), title: 'Loose'});
  await w.shows.show({id: loose.id, replaces: [third.id]});
  assert.equal((await under(w.shows)).Third, 'newer');
  await assert.rejects(w.shows.show({file, title: 'Fourth', replaces: 'show-ffffffff'}), /no show-ffffffff/);
  assert.equal((await w.shows.list()).shows.length, 5, 'and nothing new stands there after a refusal');
  assert.ok((await w.shows.list()).shows.every(s => !('from' in s) && !('word' in s)));
});

test('those from before there was anything to tap: opened ones stay gone, unopened ones stand, and what was decided takes one away', async t => {
  const w = world(t);
  const decided = new Map();
  const shows = createShows({folder: join(w.dir, 'data'), folders: () => [], now: () => w.time, decided: () => decided});
  const old = (n, more) => {
    const id = `show-0000000${n}`;
    mkdirSync(join(w.dir, 'data/shows', id), {recursive: true});
    writeFileSync(join(w.dir, 'data/shows', id, 'show.json'), JSON.stringify({id, word: 'a'.repeat(32), title: `Old ${n}`, at: w.time - 60_000, files: [{kind: 'text', file: '/x.md', name: 'x.md'}], ...more}));
    return id;
  };
  old(1, {seenAt: w.time - 1000});
  old(2);
  const three = old(3);
  assert.deepEqual(await under(shows), {'Old 1': 'opened', 'Old 2': 'stands', 'Old 3': 'stands'});
  decided.set(`show:${three}`, w.time);
  assert.equal((await under(shows))['Old 3'], 'decided');
  await shows.look({id: 'show-00000001'}, '');
  assert.equal((await under(shows))['Old 1'], 'opened', 'looking again does not bring it back');
});
