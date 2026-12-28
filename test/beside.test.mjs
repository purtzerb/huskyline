import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createBeside} from '../src/beside.mjs';
import {ROOT, run, runWhole, startBeside} from '../src/util.mjs';

const starters = () => execFileSync('/bin/ps', ['-Aww', '-o', 'pid=,ppid=,command=']).toString().split('\n').map(l => l.trim().split(/\s+/)).filter(([, parent, ...command]) => Number(parent) === process.pid && command.join(' ').includes('starter.mjs')).map(([pid]) => Number(pid));

test('a program started by the one beside the server answers as one started here, and one that ends it takes nobody with it', async t => {
  t.after(() => startBeside(null));
  const both = async work => {
    startBeside(null);
    const here = await work().catch(error => ({failed: error.message}));
    startBeside(createBeside('./starter.mjs'));
    assert.deepEqual(await work().catch(error => ({failed: error.message})), here);
    return here;
  };
  const sh = (script, options) => () => run('/bin/sh', ['-c', script], options);
  assert.equal(await both(sh('printf "$GREETING ü"; pwd', {env: {GREETING: 'hello'}, cwd: '/'})), 'hello ü/\n');
  assert.deepEqual(await both(sh('echo no >&2; exit 3')), {failed: 'no'});
  assert.equal(await both(sh('echo some; exit 3', {allowFailure: true})), 'some\n');
  assert.deepEqual(await both(sh('sleep 9', {timeout: 200})), {failed: 'sh took longer than 0.2 seconds'});
  assert.deepEqual(await both(() => run('/nowhere/tool', [])), {failed: 'tool is not installed, or its folder is gone'});
  assert.deepEqual(await both(() => runWhole('/bin/sh', ['-c', 'echo a; echo b >&2; exit 1'])), {code: 1, out: 'a\n', err: 'b\n'});
  assert.deepEqual(await both(() => runWhole('/bin/sh', ['-c', 'kill -9 $$'])), {failed: 'sh was cut short'});
  assert.equal((await both(() => run('/usr/bin/seq', ['1', '400000']))).length, 2_688_895);

  startBeside(createBeside('./starter.mjs'));
  await run('/usr/bin/true', []);
  const cut = run('/bin/sleep', ['5']);
  const lost = assert.rejects(cut, /ended before it answered/, 'it may have done something, so it is not started a second time');
  for (const pid of starters()) process.kill(pid, 'SIGKILL');
  await lost;
  assert.equal(await run('/bin/echo', ['again']), 'again\n');
});

test('where no program beside it can be started, the server starts programs itself', async t => {
  t.after(() => startBeside(null));
  startBeside(async () => {
    throw Object.assign(new Error('it does not start'), {started: false});
  });
  assert.equal(await run('/bin/echo', ['here']), 'here\n');
});

test('a server that ends while an answer is on its way leaves no error behind, and what the program keeps is still written', {timeout: 60_000}, async t => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-beside-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  // Busy while the server goes, it answers before it can have noticed.
  writeFileSync(join(folder, 'program.mjs'), `import {writeFileSync} from 'node:fs';
import {answering} from '${ROOT}/src/beside.mjs';
answering(({ms}) => {
  for (const end = Date.now() + ms; Date.now() < end;);
  return 'x'.repeat(1e6);
}, async () => writeFileSync('${folder}/kept', 'all'));
`);
  writeFileSync(join(folder, 'server.mjs'), `import {createBeside} from '${ROOT}/src/beside.mjs';
const ask = createBeside('file://${folder}/program.mjs');
setInterval(() => {}, 1000);
await ask({ms: 0});
ask({ms: 1000});
setTimeout(() => process.kill(process.pid, 'SIGKILL'), 300);
`);
  const server = spawn(process.execPath, [join(folder, 'server.mjs')], {stdio: ['ignore', 'ignore', 'pipe']});
  let said = '';
  server.stderr.on('data', part => (said += part));
  // Closed only when the program with this pipe has ended too.
  await new Promise(done => server.on('close', done));
  assert.equal(said, '');
  assert.equal(readFileSync(join(folder, 'kept'), 'utf8'), 'all');
});
