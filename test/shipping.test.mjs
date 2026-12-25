import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {shipping} from '../src/brief.mjs';

const DAY = 86_400_000;
const NOW = Date.parse('2027-01-20T12:00:00Z');

test('counts finished work waiting for staging and production once, and warns when it is old or large', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'huskyline-shipping-'));
  t.after(() => rmSync(repo, {recursive: true, force: true}));
  const git = (daysAgo, ...args) => {
    const date = `${Math.floor((NOW - daysAgo * DAY) / 1000)} +0000`;
    return execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {env: {...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date}, encoding: 'utf8'});
  };
  const commit = (name, daysAgo = 1) => {
    writeFileSync(join(repo, name), name);
    git(daysAgo, 'add', name);
    git(daysAgo, 'commit', '-qm', name);
  };
  const branch = (name, from, ...commits) => {
    git(0, 'checkout', '-qb', name, from);
    for (const c of commits) commit(c);
  };
  git(0, 'init', '-qb', 'live');
  commit('start', 30);
  git(0, 'branch', 'next');
  git(0, 'checkout', '-q', 'next');
  commit('staged', 2);
  branch('task/one', 'next', 'a', 'b');
  // The same work joined with more: counted once.
  branch('task/joint', 'next', 'c');
  git(0, 'cherry-pick', 'task/one~1', 'task/one');
  branch('task/building', 'next', 'half');
  branch('feature/abandoned', 'next', 'old');
  branch('task/squashed', 'next', 's1', 's2');
  git(0, 'checkout', '-q', 'next');
  git(0, 'merge', '-q', '--squash', 'task/squashed');
  git(1, 'commit', '-qm', 'squashed');

  const areas = [{name: 'P', branches: [{name: 'app', repo, live: 'live', next: 'next'}]}, {name: 'none'}];
  const tasks = [{name: 'building', stage: 'building', items: [{done: false}]}];
  assert.deepEqual(await shipping(areas, tasks, NOW), [{project: 'P', staging: {changes: 3, days: 1}, production: {changes: 2, days: 2}}]);
  assert.equal((await shipping(areas, tasks, NOW + 7 * DAY))[0].warn, true);

  branch('task/big', 'next');
  for (let i = 0; i < 38; i++) commit(`big${i}`);
  const [large] = await shipping(areas, tasks, NOW);
  assert.deepEqual([large.staging.changes, large.warn], [41, true]);
});
