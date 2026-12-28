import './setup.mjs';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {ROOT} from '../src/util.mjs';

const freePort = () => new Promise(done => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(() => done(String(port)));
  });
});

test('the made-up projects take the place of an empty setup and leave nothing behind; whoever has something of their own keeps it', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sample-'));
  const data = join(home, '.local/state/data');
  mkdirSync(join(home, 'settings'));
  writeFileSync(join(home, 'settings/config.json'), '{"me":{"name":"Lee"},"areas":[]}');
  const env = {...process.env, HOME: home, HUSKYLINE_PORT: await freePort(), HUSKYLINE_DATA: data, HUSKYLINE_HOME: join(home, 'settings'), CLAUDE_CODE_SESSION_ID: '', PI_SESSION_ID: ''};
  const huskyline = (...args) => new Promise((done, fail) => execFile(process.execPath, [join(ROOT, 'src/cli.mjs'), ...args], {env}, (error, out, err) => (error ? fail(new Error(err)) : done(out))));
  const asked = async () => JSON.parse(await huskyline('needs')).open.map(n => n.question);
  t.after(async () => {
    const {pid} = JSON.parse(await huskyline('version'));
    process.kill(pid);
    rmSync(home, {recursive: true, force: true, maxRetries: 20, retryDelay: 100});
  });

  await huskyline('sample');
  assert.deepEqual((await asked()).sort(), ['May the new order page go live?', 'Should reminders go out on weekends too?']);
  assert.deepEqual(JSON.parse(await huskyline('todos')).map(l => l.area), ['Garden', 'Bakery']);
  // The panes take the key from where it always lies.
  assert.equal(readFileSync(join(data, 'sample/needs-page-key'), 'utf8'), readFileSync(join(data, 'needs-page-key'), 'utf8'));
  await assert.rejects(huskyline('sample'), /there already/);

  await huskyline('sample', '{"off":true}');
  assert.ok(!existsSync(join(data, 'sample')));
  assert.deepEqual(await asked(), []);
  await huskyline('need', '{"project":"Misc","question":"Blue or green?","background":"The gate."}');
  await assert.rejects(huskyline('sample'), /things of your own/);
  assert.deepEqual(await asked(), ['Blue or green?']);
});
