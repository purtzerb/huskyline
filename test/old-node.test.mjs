import './setup.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {ROOT} from '../src/util.mjs';

test('started with an old Node, it goes on with the one it was set up with', t => {
  const home = mkdtempSync(join(tmpdir(), 'old-node-'));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  mkdirSync(join(home, '.local/bin'), {recursive: true});
  // Stands for the good one, and says how it was called.
  const good = join(home, 'good node');
  writeFileSync(good, '#!/bin/sh\n[ "$1" = -e ] && exit 0\necho "good: $2 $3"\nexit 7\n');
  chmodSync(good, 0o755);
  writeFileSync(join(home, '.local/bin/huskyline'), `#!/bin/sh\nexec '${good}' 'cli.mjs' "$@"\n`);
  const old = `Object.defineProperty(process.versions, 'node', {value: '16.13.1'}); process.argv.push('up', '{"a b":1}'); await import(${JSON.stringify(join(ROOT, 'src/node.mjs'))}); console.log('went on');`;
  const {status, stdout} = spawnSync(process.execPath, ['--input-type=module', '-e', old, 'cli.mjs'], {env: {HOME: home, PATH: '/usr/bin:/bin'}, encoding: 'utf8'});
  assert.deepEqual([status, stdout], [7, 'good: up {"a b":1}\n']);
});
