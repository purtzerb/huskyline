import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {after, test} from 'node:test';
import {chooseDevice} from '../src/deck.mjs';
import {localPorts, locate} from '../src/project.mjs';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'simdeck-test-')));
after(() => rmSync(base, {recursive: true}));

const put = (path, content = '') => {
  const file = join(base, path);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
};
const app = path => {
  put(`${path}/package.json`, {dependencies: {'react-native': '1'}});
  put(`${path}/app.json`, {});
};

test('finds the phone app from anywhere in a monorepo', () => {
  put('mono/.git/HEAD');
  put('mono/package.json', {workspaces: ['apps/*']});
  put('mono/apps/web/package.json', {dependencies: {next: '1'}});
  put('mono/packages/shared/src/a.ts');
  app('mono/apps/mobile');
  app('mono/node_modules/example');
  const mobile = join(base, 'mono/apps/mobile');
  for (const from of ['mono', 'mono/apps/web', 'mono/packages/shared/src', 'mono/apps/mobile']) assert.equal(locate(join(base, from)), mobile);
});

test('names the choices instead of picking when a folder holds several apps', () => {
  put('two/.git/HEAD');
  app('two/one');
  app('two/other');
  assert.throws(() => locate(join(base, 'two')), /one, other/);
  assert.equal(locate(join(base, 'two/other')), join(base, 'two/other'));
});

test('a worktree is its own app, not the repo it came from', () => {
  app('repo');
  put('repo/.git/HEAD');
  app('repo/.claude/worktrees/lane');
  put('repo/.claude/worktrees/lane/.git', 'gitdir: elsewhere');
  assert.equal(locate(join(base, 'repo/.claude/worktrees/lane')), join(base, 'repo/.claude/worktrees/lane'));
});

test('reads only the ports of servers on this Mac', () => {
  app('env');
  put('env/.env', 'API=http://localhost:3005/api\nCDN=https://cdn.example.com:8443\nMEDIA=http://127.0.0.1:9000');
  assert.deepEqual(localPorts(join(base, 'env')), [3005, 9000]);
});

const phone = (id, name, booted = false) => ({id, name, booted});

test('a new app gets a stock device nobody runs or uses, never a custom or running one', () => {
  const list = [phone('a', 'my-e2e'), phone('b', 'iPhone 17', true), phone('c', 'iPhone Air'), phone('d', 'iPhone 17e')];
  assert.equal(chooseDevice(list, 'ios', undefined, undefined, new Set(['c'])).id, 'd');
  assert.throws(() => chooseDevice(list, 'ios', undefined, undefined, new Set(['c', 'd'])), /Choose/);
});
