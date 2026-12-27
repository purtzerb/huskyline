import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {after} from 'node:test';
import {createWaysApart} from '../src/way-apart.mjs';

// The helper keeps what it found there.
const data = mkdtempSync(join(tmpdir(), 'huskyline-apart-data-'));
process.env.HUSKYLINE_DATA = data;
after(() => rmSync(data, {recursive: true, force: true, maxRetries: 5}));

test('the look at the code runs in a program beside the server, waits while the Mac is busy, and is started anew when it ended', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'huskyline-apart-'));
  t.after(() => rmSync(repo, {recursive: true, force: true, maxRetries: 5}));
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {stdio: ['ignore', 'pipe', 'pipe']}).toString().trim();
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  const commit = git('rev-parse', 'HEAD');
  const make = busy => createWaysApart({areas: () => [], evidence: {get: () => null}, own: {name: 'Own', repo}, running: async () => commit, busy});
  const ways = make(1e9);
  const code = [{repo, commit}];
  assert.equal((await ways.of({code})).key, 'everyone');
  const cut = ways.of({code});
  const helper = execFileSync('pgrep', ['-P', String(process.pid), '-f', 'way-helper']).toString().trim();
  process.kill(Number(helper), 'SIGKILL');
  assert.equal((await cut).key, 'everyone', 'asked again of a new one');
  assert.equal(await ways.holds(repo, commit, 'main'), true);
  assert.equal(await ways.holds(repo, commit, 'nowhere'), false);
  assert.equal((await ways.git(repo, ['rev-parse', 'HEAD'])).trim(), commit);
  await assert.rejects(ways.git(repo, ['rev-parse', '--verify', 'nowhere']));
  const waits = await Promise.race([make(-1).of({code}).then(() => 'answered'), new Promise(done => setTimeout(done, 1500, 'waits'))]);
  assert.equal(waits, 'waits');
});
