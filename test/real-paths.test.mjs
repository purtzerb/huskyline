import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

// Agents' folder as it is after the switch: a link to the volume, with the older work beside the link. Settings are read as the code
// loads, so they are written first.
const top = realpathSync(mkdtempSync(join(tmpdir(), 'real-')));
const [tasks, mount, outside] = ['cache/tasks', 'volume', 'outside'].map(f => join(top, f));
const [main, place] = [`${tasks}.main`, join(mount, 'tasks')];
for (const folder of [join(main, 'reports'), join(place, 'fresh'), join(outside, 'reports'), join(top, 'tmp'), join(top, 'data')]) mkdirSync(folder, {recursive: true});
symlinkSync(place, tasks);
symlinkSync(join(main, 'reports'), join(place, 'reports'));
symlinkSync(join(outside, 'reports'), join(place, 'elsewhere'));
for (const folder of [join(main, 'reports'), join(place, 'fresh'), join(outside, 'reports')]) writeFileSync(join(folder, 'one.md'), 'Some words.');
for (const folder of [join(top, 'cache'), mount]) writeFileSync(join(folder, 'beside.md'), 'Not of any task.');
process.env.HUSKYLINE_CONFIG = join(top, 'config.json');
writeFileSync(process.env.HUSKYLINE_CONFIG, JSON.stringify({areas: [], workDisk: {name: `..${mount}`, folders: [tasks]}}));
Object.assign(process.env, {HUSKYLINE_DATA: join(top, 'data'), HUSKYLINE_TASKS: tasks, TMPDIR: join(top, 'tmp')});
const load = name => import(`../src/${name}.mjs`);

/** The same files by every name they have. */
const INSIDE = [join(tasks, 'reports/one.md'), join(main, 'reports/one.md'), join(place, 'reports/one.md'), join(tasks, 'fresh/one.md'), join(place, 'fresh/one.md')];
const OUTSIDE = [join(outside, 'reports/one.md'), join(tasks, 'elsewhere/one.md'), join(place, 'elsewhere/one.md'), join(top, 'cache/beside.md'), `${tasks}/../beside.md`];

test('a folder of agents is the same one under the link, beside it and on the volume', async () => {
  const {namesOf, usualName} = await load('util');
  for (const folder of [tasks, main, place]) {
    assert.equal(usualName(`${folder}/a/b`), `${tasks}/a/b`);
    assert.deepEqual(namesOf(`${folder}/a`), [`${tasks}/a`, `${place}/a`, `${main}/a`]);
  }
  for (const other of [`${tasks}-other/a`, `${main}2`, outside]) assert.deepEqual([usualName(other), namesOf(other)], [other, [other]]);
  assert.equal(usualName(undefined), undefined);
});

test('what agents made can be shown by every name it has, and nothing outside, also not through a link', async () => {
  const {createShows} = await load('shows');
  const shows = createShows({folder: join(top, 'data'), folders: () => [tasks]});
  for (const file of INSIDE) assert.ok((await shows.show({file, title: 'A report'})).id, file);
  for (const file of OUTSIDE) await assert.rejects(shows.show({file, title: 'No'}), /Only files of a project, of a task/, file);
});

test('a source for the map may lie there, and none outside', async () => {
  const {checkedSource} = await load('map-notes');
  for (const file of INSIDE) assert.equal(await checkedSource(file, [tasks]), file);
  for (const file of OUTSIDE) await assert.rejects(checkedSource(file, [tasks]), /outside the projects/, file);
});

test('recall opens reports there, and none outside', async () => {
  const {createLookup} = await load('recall-source');
  const {open} = createLookup({folders: () => [join(tasks, 'reports')], sources: {}});
  for (const file of INSIDE.slice(0, 3)) assert.match(JSON.stringify(await open({of: file})), /Some words/, file);
  for (const file of OUTSIDE) await assert.rejects(open({of: file}), /Only reports, notes and the map/, file);
});

test('a code copy is found by the path everybody knows, though git keeps the real one', async () => {
  const {listCopies, removeCopy} = await load('copies');
  const repo = join(top, 'repo');
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'first');
  git('worktree', 'add', '-q', '-b', 'old', join(main, 'old'));
  symlinkSync(join(main, 'old'), join(place, 'old'));
  const repos = [{path: repo, area: 'Garden'}];
  for (const folder of [tasks, main, place]) assert.deepEqual((await listCopies(repos, [], {only: join(folder, 'old')})).map(c => c.path), [join(main, 'old')]);
  await assert.rejects(removeCopy(join(tasks, 'old'), repos, []), /Not removed: Used in the last/);
  await assert.rejects(removeCopy(join(tasks, 'none'), repos, []), /no longer there/);
});
