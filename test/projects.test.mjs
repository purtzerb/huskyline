import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {addProject} from '../src/projects.mjs';
import {add, readList} from '../src/todos.mjs';
import {loadConfig} from '../src/util.mjs';

for (const who of ['AUTHOR', 'COMMITTER']) Object.assign(process.env, {[`GIT_${who}_NAME`]: 't', [`GIT_${who}_EMAIL`]: 't@t'});

const setup = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'projects-')));
  const config = join(home, 'config.json');
  writeFileSync(config, JSON.stringify({areas: [{name: 'Walnut', folders: [join(home, 'walnut')], repos: []}]}));
  const places = {config, home, code: join(home, 'code'), lists: join(home, 'code/todos')};
  const repo = (path, date) => {
    execFileSync('git', ['init', '-q', '-b', 'main', path]);
    execFileSync('git', ['-C', path, 'commit', '-q', '--allow-empty', '-m', 'x'], {env: {...process.env, GIT_COMMITTER_DATE: date}});
  };
  return {home, config, places, repo};
};

test('a new name makes a folder with git and a list that takes todos at once', async () => {
  const {home, config, places} = setup();
  const made = await addProject({name: 'Recipe Box!', folder: ''}, places);
  assert.deepEqual([made.folder, made.created], [join(home, 'code/recipe-box'), true]);
  assert.match(execFileSync('git', ['-C', made.folder, 'log', '--oneline'], {encoding: 'utf8'}), /Start Recipe Box!/);
  const area = loadConfig(config).find(a => a.name === 'Recipe Box!');
  assert.deepEqual(area.repos, [made.folder]);
  assert.match(area.tasks, /recipe-box/);
  await add({file: area.todo, section: area.addTo, text: 'First'}, join(home, 'backups'));
  assert.equal((await readList(area.todo)).items[0].text, 'First');
});

test('an existing folder keeps its own list, and its latest repos are the usual ones', async () => {
  const {home, config, places, repo} = setup();
  const folder = join(home, 'client');
  for (const [name, date] of [['old', '2020-01-01T00:00:00Z'], ['a', '2024-01-01T00:00:00Z'], ['b', '2025-01-01T00:00:00Z'], ['c', '2026-01-01T00:00:00Z']]) repo(join(folder, name), date);
  mkdirSync(join(folder, 'notes'));
  writeFileSync(join(folder, 'todo.txt'), '==== MINE ====\n1. -[] Do it\n');
  const made = await addProject({name: 'Client', folder}, places);
  assert.deepEqual([made.created, made.todo, made.repos], [false, join(folder, 'todo.txt'), 4]);
  const area = loadConfig(config).find(a => a.name === 'Client');
  assert.deepEqual([area.repos, area.extraRepos, area.addTo], [['c', 'b', 'a'].map(n => join(folder, n)), [join(folder, 'old')], 'MINE']);
});

test('refuses a taken name or folder, a place outside home, and files without git, and changes nothing', async () => {
  const {home, config, places} = setup();
  const before = readFileSync(config, 'utf8');
  const loose = join(home, 'loose');
  mkdirSync(loose);
  writeFileSync(join(loose, 'passwords.txt'), 'x');
  for (const [project, why] of [
    [{name: 'walnut'}, /already a project/],
    [{name: 'Other', folder: join(home, 'walnut')}, /belongs to Walnut/],
    [{name: 'Out', folder: '/etc'}, /inside your home/],
    [{name: 'Up', folder: join(home, '../elsewhere')}, /inside your home/],
    [{name: 'Loose', folder: loose}, /no git yet/],
    [{name: '  '}, /name/],
  ]) await assert.rejects(addProject(project, places), why);
  assert.equal(readFileSync(config, 'utf8'), before);
  assert.ok(!existsSync(join(loose, '.git')));
});
