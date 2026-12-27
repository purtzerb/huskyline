import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const HELPER = new URL('../setup/op-agents', import.meta.url).pathname;
const TOKEN = `ops_${'a1B_'.repeat(400)}`;

test('the token of the agents\' vault is kept whole and reaches neither a command, an argument nor the output', {skip: process.platform !== 'darwin'}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'op-agents-'));
  const keychain = join(dir, 'throw-away.keychain');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'x', keychain]);
  t.after(() => {
    execFileSync('/usr/bin/security', ['delete-keychain', keychain]);
    rmSync(dir, {recursive: true, force: true});
  });
  // Like the real one, `run` starts the command with all that it was given itself.
  writeFileSync(join(dir, 'op'), '#!/bin/sh\nif [ "$1" = run ]; then echo "masking ${OP_RUN_NO_MASKING-on}"; shift 3; exec "$@"; fi\necho "$* ${#OP_SERVICE_ACCOUNT_TOKEN}"\n');
  chmodSync(join(dir, 'op'), 0o755);
  const run = (args, input = '') => {
    const {status, stdout, stderr} = spawnSync('/bin/sh', [HELPER, ...args], {input, encoding: 'utf8', env: {PATH: `${dir}:/usr/bin:/bin`, HOME: dir, HUSKYLINE_KEYCHAIN: keychain, OP_RUN_NO_MASKING: 'true'}});
    assert.ok(!`${stdout}${stderr}`.includes(TOKEN), 'the token is shown');
    return {status, said: `${stdout}${stderr}`.trim()};
  };

  assert.match(run(['vault', 'list']).said, /No token/);
  for (const wrong of ['hello', '', 'ops_a"\ndelete-keychain', 'ops_a b']) assert.equal(run(['save'], `${wrong}\n`).status, 1, wrong);
  assert.deepEqual(run(['save'], `${TOKEN}\n`), {status: 0, said: 'Saved.'});
  assert.equal(run(['vault', 'list']).said, `vault list ${TOKEN.length}`);
  assert.equal(run(['run', '--env-file=/dev/null', '--', '/usr/bin/env']).said.includes('OP_SERVICE_ACCOUNT_TOKEN'), false);
  assert.equal(run(['run', '--env-file=/dev/null', '--', '/bin/echo', 'two  words', '$HOME']).said, 'masking on\ntwo  words $HOME');
  for (const shows of [['read', 'op://Agents/a/b'], ['inject'], ['item', 'get', 'a'], ['item', 'list', '--reveal'], ['run', '--no-masking', '--', 'env'], ['run', '--', 'env'], ['save', 'ops_x']]) {
    assert.equal(run(shows).status, 1, shows.join(' '));
  }
});
