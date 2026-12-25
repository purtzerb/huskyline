import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {addProject} from '../src/projects.mjs';
import {add, isOpen, parse, readList} from '../src/todos.mjs';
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
  const made = await addProject({name: 'Recipe Box!', folder: '', about: ' Our family recipes. '}, places);
  assert.deepEqual([made.folder, made.created], [join(home, 'code/recipe-box'), true]);
  assert.match(execFileSync('git', ['-C', made.folder, 'log', '--oneline'], {encoding: 'utf8'}), /Start Recipe Box!/);
  const area = loadConfig(config).find(a => a.name === 'Recipe Box!');
  assert.deepEqual([area.repos, area.about], [[made.folder], 'Our family recipes.']);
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

test('a list nobody made yet is empty, and the first todo makes it; what cannot be read is said in plain words', async t => {
  t.mock.method(console, 'error', () => {});
  const dir = mkdtempSync(join(tmpdir(), 'lists-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'todos/home.txt');
  assert.deepEqual(await readList(file), {file, items: [], numbers: []});
  await add({file, section: 'TODO', text: 'Water the plants'}, join(dir, 'backups'));
  await add({file, section: 'TODO', text: 'Call Dana'}, join(dir, 'backups'));
  assert.equal(readFileSync(file, 'utf8'), '================ TODO ================\n1. -[] Water the plants\n2. -[] Call Dana\n');
  // Moved away, it is no empty list, and none is made in its place.
  renameSync(file, `${file}.away`);
  await assert.rejects(readList(file, join(dir, 'backups')), /This list is not there any more/);
  await assert.rejects(add({file, section: 'TODO', text: 'One more'}, join(dir, 'backups')), /not there any more/);
  assert.equal(existsSync(file), false);
  renameSync(`${file}.away`, file);
  const said = async path => (await readList(path).catch(error => error)).message;
  chmodSync(file, 0o000);
  assert.equal(await said(file), 'Huskyline is not allowed to read this list.');
  assert.equal(await said(dir), 'This list could not be read just now.');
});

test('an empty box under a WATCH heading is a note and no open todo', () => {
  const items = parse('==== NOW ====\n1. -[] One\n==== WATCH: errors after the release ====\n2. -[] Nobody complains\n3. -[x] It went out\n==== WATCH (standing) ====\n5. -[] As before\n==== WATCH APP ====\n4. -[] Two\n');
  assert.deepEqual(items.filter(isOpen).map(i => i.number), [1, 4]);
  assert.deepEqual(items.map(i => i.watch ?? false), [false, true, true, true, false]);
});
