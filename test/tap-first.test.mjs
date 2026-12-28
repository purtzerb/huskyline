import './setup.mjs';
// A yes waits for nothing the server does besides.
import assert from 'node:assert/strict';
import {connect, createServer} from 'node:net';
import test from 'node:test';

process.env.HUSKYLINE_TAPPER = process.execPath;
const {tapperOf} = await import('../src/tap-check.mjs');
const {run, startBeside} = await import('../src/util.mjs');

test('who tapped is looked up at once, also while dozens of other programs wait for their turn', async t => {
  // What stands in line there is not started while this runs.
  let inLine = 0;
  startBeside(() => (inLine++, new Promise(() => {})));
  run('/usr/bin/true', []);
  assert.equal(inLine, 1, 'any other program stands in line');
  const server = createServer();
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const socket = new Promise(done => server.once('connection', done));
  const client = connect(server.address().port, '127.0.0.1');
  t.after(() => (client.destroy(), server.close()));
  assert.equal(await tapperOf(await socket), 'tern');
  assert.equal(inLine, 1);
});
