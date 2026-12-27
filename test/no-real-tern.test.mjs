import './setup.mjs';
// Nothing a test does reaches the Tern of whoever runs it.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {ROOT} from '../src/util.mjs';

const node = (code, env) => spawnSync(process.execPath, ['--input-type=module', '--no-warnings', '-e', code], {encoding: 'utf8', env: {PATH: process.env.PATH, TMPDIR: tmpdir(), ...env}});

test('a copy with a made-up home or its data in a temporary folder gets no Tern at all', t => {
  const home = mkdtempSync(join(tmpdir(), 'huskyline-no-tern-'));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  const ask = `import {ternPath} from ${JSON.stringify(join(ROOT, 'src/util.mjs'))}; console.log(ternPath());`;
  for (const env of [{HOME: home}, {HOME: process.env.HOME, HUSKYLINE_DATA: join(home, 'data')}]) {
    const {status, stderr, stdout} = node(ask, env);
    assert.deepEqual([status, stdout], [1, '']);
    assert.match(stderr, /does not reach the owner's Tern/);
  }
});

test('a test that asks Tern for a tab fails, even when it looks away', () => {
  const {status, stderr} = node(`await import(${JSON.stringify(join(ROOT, 'test/setup.mjs'))}); const {askTern} = await import(${JSON.stringify(join(ROOT, 'src/util.mjs'))}); await askTern(['new', 'tab']).catch(() => {});`, {HOME: process.env.HOME});
  assert.equal(status, 1);
  assert.match(stderr, /asked the real Tern for: new tab/);
});

test('every test begins with the setup that sees to it, and the code has one way to Tern', () => {
  // These two run nothing of the kind, and read the settings of whoever runs them.
  const without = readdirSync(join(ROOT, 'test'), {recursive: true}).filter(f => f.endsWith('.test.mjs') && !f.startsWith('own/') && f !== 'private-words.test.mjs').filter(f => !/^import (?:\{ternAsked\} from )?'(?:\.\.?\/)+setup\.mjs';/m.test(readFileSync(join(ROOT, 'test', f), 'utf8')));
  assert.deepEqual(without, []);
  const past = readdirSync(join(ROOT, 'src')).filter(f => f.endsWith('.mjs') && f !== 'util.mjs').filter(f => /(?:run|works|spawn|spawnSync|execFile|execFileSync|tool)\(TERN\b/.test(readFileSync(join(ROOT, 'src', f), 'utf8')));
  assert.deepEqual(past, []);
});
