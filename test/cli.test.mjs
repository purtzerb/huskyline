import './setup.mjs';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {join} from 'node:path';
import test from 'node:test';
import {ROOT} from '../src/util.mjs';

test('only the lead chat, or a person at a terminal, gets to change data', async () => {
  const says = ids => new Promise(done => {
    const {CLAUDE_CODE_SESSION_ID, PI_SESSION_ID, ...env} = process.env;
    execFile(process.execPath, [join(ROOT, 'src/cli.mjs'), 'dataApply', '{"plan":"00000000"}'], {env: {...env, ...ids}}, (error, out, err) => done(err));
  });
  assert.match(await says({CLAUDE_CODE_SESSION_ID: '', PI_SESSION_ID: 'not-the-lead'}), /Only the lead chat changes data\. Tell it/);
  for (const ids of [{}, {CLAUDE_CODE_SESSION_ID: '', PI_SESSION_ID: ''}]) assert.match(await says(ids), /or Kim in Terminal/);
});

test('a message is from the Claude that runs the command, and no spelling of tell skips setting that', async t => {
  const sent = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'POST' && req.url !== '/api/version') sent.push([req.url, JSON.parse(body)]);
    res.end('{}');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const env = {...process.env, HUSKYLINE_PORT: String(server.address().port), PI_SESSION_ID: 'the-lead', CLAUDE_CODE_SESSION_ID: 'a-claude'};
  const cli = (...args) => new Promise(done => execFile(process.execPath, [join(ROOT, 'src/cli.mjs'), ...args], {env}, error => done(!error)));
  assert.equal(await cli('tell', '{"to":"x","text":"hi","from":"the-lead"}'), true);
  assert.equal(await cli('tell?', '{"to":"x","text":"hi","from":"the-lead"}'), false);
  assert.deepEqual(sent, [['/api/tell', {to: 'x', text: 'hi', from: 'a-claude'}]]);
  // Whoever asks for something only the lead may do is known in every command, whatever it is called.
  sent.length = 0;
  for (const name of ['agentHandled', 'userDone', 'todoAdd', 'aNewOne']) await cli(name, '{"id":"x","from":"the-lead"}');
  assert.deepEqual(sent.map(([, body]) => body), Array(4).fill({id: 'x', from: 'a-claude'}));
});
