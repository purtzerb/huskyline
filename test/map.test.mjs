import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {checkMap, fingerprint} from '../src/map.mjs';

test('the map is flagged when a source changes on the main branch or goes away, not for work in progress', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'map-'));
  const repo = join(dir, 'shop');
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {stdio: 'pipe'});
  const commit = text => {
    writeFileSync(join(repo, 'ci/deploy.yml'), text);
    git('add', '.');
    git('commit', '--quiet', '-m', text);
  };
  mkdirSync(join(repo, 'ci'), {recursive: true});
  git('init', '--quiet', '-b', 'main');
  commit('one');
  // What a clone has: the server's main branch and its HEAD.
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');

  const note = join(dir, 'note.md');
  writeFileSync(note, 'old');
  const map = join(dir, 'projects.md');
  writeFileSync(map, 'Repos: `shop`');
  const sources = join(dir, 'sources.json');
  const areas = [{repos: [repo], extraRepos: [join(dir, 'shop-admin')]}];
  const check = () => checkMap(areas, {map, sources});

  const recorded = async path => [path, await fingerprint(path)];
  writeFileSync(sources, JSON.stringify(Object.fromEntries([await recorded(join(repo, 'ci')), await recorded(note)])));
  git('switch', '--quiet', '-c', 'feature');
  commit('two');
  assert.deepEqual(await check(), {changed: [], unmapped: ['shop-admin']});

  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  rmSync(note);
  const flagged = [{source: join(repo, 'ci'), change: 'changed'}, {source: note, change: 'gone'}];
  assert.deepEqual((await check()).changed.map(({source, change}) => ({source, change})), flagged);

});
