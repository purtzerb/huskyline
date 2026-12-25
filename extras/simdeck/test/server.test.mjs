import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {connect, createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

const freePort = () =>
  new Promise(done => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const {port} = s.address();
      s.close(() => done(port));
    });
  });

test('no web page can bring the server down or frame its page, and a link to it opens', async t => {
  const home = mkdtempSync(join(tmpdir(), 'simdeck-server-'));
  const port = await freePort();
  const server = spawn(process.execPath, [join(import.meta.dirname, '../src/server.mjs')], {env: {...process.env, HOME: home, SIMDECK_PORT: String(port)}, stdio: ['ignore', 'pipe', 'inherit']});
  t.after(async () => {
    server.kill();
    if (server.exitCode === null) await new Promise(done => server.once('exit', done));
    rmSync(home, {recursive: true});
  });
  await new Promise(done => server.stdout.once('data', done));
  const get = (path, headers = {}) =>
    new Promise((done, failed) => request({host: '127.0.0.1', port, path, headers}, res => done(res.resume().statusCode)).once('error', failed).end());
  for (const path of ['//', '//[', '/%']) assert.equal(await get(path), 404, path);
  await new Promise((done, failed) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(`GET // HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`));
    socket.once('close', done).once('error', failed).resume();
  });
  // An app Simdeck knows, with no device open. "constructor" is a name every object has.
  const api = (method, body) => fetch(`http://127.0.0.1:${port}/api/${method}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  const app = join(home, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), '{"dependencies":{"react-native":"1"}}');
  writeFileSync(join(app, 'app.json'), '{}');
  assert.equal((await api('state', {project: app})).status, 200);
  const {code} = await new Promise((done, failed) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/device/constructor?app=${encodeURIComponent(realpathSync(app))}`);
    ws.addEventListener('close', done);
  });
  assert.equal(code, 4404);
  const from = (site, dest) => ({'sec-fetch-site': site, 'sec-fetch-dest': dest});
  assert.equal(await get('/', from('cross-site', 'iframe')), 403);
  assert.equal(await get('/', from('cross-site', 'document')), 200);
});
