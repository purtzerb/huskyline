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
  writeFileSync(join(w.dir, 'words.txt'), 'x');
  for (const [file, why] of [[link, /can be shown/], [join(homedir(), '.zshrc'), /can be shown|no file/], [join(w.dir, '.ssh/key.png'), /can be shown/], [join(w.dir, 'words.txt'), /none of/], [join(w.dir, 'gone.png'), /no file/]]) await assert.rejects(w.shows.show({file, title: 'x'}), why);
  await assert.rejects(w.shows.show({files: [w.make('b.png'), join(w.dir, 'gone.png')], title: 'x'}), /no file/);
  assert.deepEqual((await w.shows.list()).shows, []);
  assert.deepEqual(execFileSync('ls', ['-A', join(w.dir, 'data/shows')], {encoding: 'utf8'}), '');
});

test('its page is found only under its own address, gives parts of a film, and shuts a shown page in', {skip: has}, async t => {
  const w = world(t);
  writeFileSync(join(w.dir, 'p.html'), '<script>fetch("/api/version")</script>');
  const {id} = await w.shows.show({files: [{file: w.make('a.mp4', 2), label: '<Before>'}, join(w.dir, 'p.html')], title: 'Two'});
  const server = createServer(async (req, res) => (await w.shows.handle(req, res, req.url)) || res.writeHead(500).end());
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
  assert.match((await get(`${at}/2`)).headers.get('content-security-policy'), /^sandbox allow-scripts;/);
  for (const path of ['/look/', `/look/${id}`, `/look/${id}/${'0'.repeat(32)}`, `${at}/3`]) assert.equal((await get(path)).status, 404, path);
  w.time += 31 * 86_400_000;
  assert.equal((await get(at)).status, 404);
  await w.shows.clean();
  assert.ok(!existsSync(join(w.dir, 'data/shows', id)), 'gone after 30 days');
});
