import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {listCopies, removeCopy} from '../src/copies.mjs';
import {add, change, parse} from '../src/todos.mjs';

const LIST = `================ USER (priority) ================

(A note from Kim.)
1. -[] First thing
2. -[x] Second thing
    -> a note on it
38. -[] Last one

================ LATER ================
39. -[] Uses the next number
100. -[] Far away
  -[] a nested step
`;
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'huskyline-')));
const listFile = () => {
  const dir = temp();
  writeFileSync(join(dir, 'todo.txt'), LIST);
  return {file: join(dir, 'todo.txt'), backups: join(dir, 'backups')};
};

test('reads sections, numbers, ticks, notes and nested steps', () => {
  const items = parse(LIST);
  assert.deepEqual(items.map(i => [i.number, i.done, i.section.split(' ')[0]]), [
    [1, false, 'USER'], [2, true, 'USER'], [38, false, 'USER'], [39, false, 'LATER'], [100, false, 'LATER'], [null, false, 'LATER'],
  ]);
  assert.deepEqual(items[1].notes, ['-> a note on it']);
});

test('ticking changes one box, nothing else, and keeps a backup', async () => {
  const {file, backups} = listFile();
  const [first] = parse(LIST);
  await change({file, line: first.line, raw: first.raw, done: true}, backups);
  assert.equal(readFileSync(file, 'utf8'), LIST.replace('1. -[] First', '1. -[x] First'));
  assert.equal(readFileSync(join(backups, readdirSync(backups)[0]), 'utf8'), LIST);
});

test('follows an item that moved, and refuses one that an agent rewrote', async () => {
  const {file, backups} = listFile();
  const [first] = parse(LIST);
  writeFileSync(file, `new line on top\n${LIST}`);
  await change({file, line: first.line, raw: first.raw, done: true}, backups);
  assert.match(readFileSync(file, 'utf8'), /^1\. -\[x\] First thing$/m);
  writeFileSync(file, LIST.replace('First thing', 'Something else'));
  await assert.rejects(change({file, line: first.line, raw: first.raw, done: true}, backups), /changed/);
});

test('details are written below their todo, read back as they are, and make no todo of their own', async () => {
  const {file, backups} = listFile();
  const write = (raw, before, after, done) => change({file, line: 0, raw, done, details: {before, after}}, backups);
  const text = () => readFileSync(file, 'utf8');
  assert.deepEqual(await write('1. -[] First thing', '', 'see the mail\n\n  - from Dana  \n[] ask Sam\n'), {raw: '1. -[] First thing', details: 'see the mail\n  - from Dana\n• [] ask Sam'});
  assert.equal(text(), LIST.replace('First thing\n', 'First thing\n    see the mail\n      - from Dana\n    • [] ask Sam\n'));
  // Read and written back it is the same; gone again, the list is as before.
  await write('1. -[] First thing', 'see the mail\n  - from Dana\n• [] ask Sam', '');
  assert.equal(text(), LIST);
  await assert.rejects(write('2. -[x] Second thing', 'what it said once', 'mine'), /changed in the file/);
  assert.equal(text(), LIST);
  assert.equal((await write('  -[] a nested step', '', 'why', true)).raw, '  -[x] a nested step');
  assert.match(text(), /  -\[x\] a nested step\n      why\n/);
});

test('what is written for the lead is marked in the file, and its words come without the mark', async () => {
  const {file, backups} = listFile();
  await add({file, section: 'USER', text: 'Change the staging password', forLead: true}, backups);
  await add({file, section: 'USER', text: 'Lead: already marked', forLead: true}, backups);
  await add({file, section: 'USER', text: 'Lead the walk on Sunday'}, backups);
  const found = parse(readFileSync(file, 'utf8')).filter(i => i.number >= 40 && i.number < 100).map(i => [i.raw, i.text, i.forLead === true]);
  assert.deepEqual(found, [['40. -[] lead: Change the staging password', 'Change the staging password', true], ['41. -[] Lead: already marked', 'already marked', true], ['42. -[] Lead the walk on Sunday', 'Lead the walk on Sunday', false]]);
});

test('a new item goes at the end of its section and never reuses a number', async () => {
  const {file, backups} = listFile();
  assert.deepEqual(await add({file, section: 'USER', text: ' Fix\nthe map '}, backups), {number: 40});
  assert.match(readFileSync(file, 'utf8'), /38\. -\[\] Last one\n40\. -\[\] Fix the map\n\n=+ LATER/);
});

const DAYS_AGO = days => new Date(Date.now() - days * 86_400_000);
const repoWith = () => {
  const dir = temp();
  const main = join(dir, 'main');
  const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: DAYS_AGO(20).toISOString(), GIT_COMMITTER_DATE: DAYS_AGO(20).toISOString()};
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  const commit = (cwd, name, text = name) => {
    writeFileSync(join(cwd, name), text);
    git(cwd, 'add', name);
    git(cwd, 'commit', '-qm', `add ${name}`);
  };
  writeFileSync(join(main, '.gitignore'), '.env*\nnode_modules\nartifacts\n');
  commit(main, 'a.txt');
  git(main, 'add', '.gitignore');
  git(main, 'commit', '-qm', 'ignore');
  const publish = () => git(main, 'update-ref', 'refs/remotes/origin/main', 'main');
  publish();
  const copy = (name, ...args) => {
    git(main, 'worktree', 'add', '-q', join(dir, name), ...(args.length ? args : ['-b', name]));
    return join(dir, name);
  };
  // Rewrites the dates inside the log and leaves the file itself brand new, as git's own cleanup does.
  const age = path => {
    const log = join(git(path, 'rev-parse', '--absolute-git-dir'), 'logs/HEAD');
    writeFileSync(log, readFileSync(log, 'utf8').replace(/> \d+ /g, `> ${Math.floor(DAYS_AGO(10) / 1000)} `));
  };
  const touch = path => {
    const log = join(git(path, 'rev-parse', '--absolute-git-dir'), 'logs/HEAD');
    writeFileSync(log, readFileSync(log, 'utf8').replace(/> \d+ /g, `> ${Math.floor(Date.now() / 1000)} `));
  };
  return {dir, main, git, commit, copy, age, touch, publish, repos: [{path: main, area: 'Test'}]};
};

test('only a merged, clean, idle copy is safe to remove', async () => {
  const r = repoWith();
  const paths = {};
  paths.merged = r.copy('merged');
  paths.dirty = r.copy('dirty');
  paths.unmerged = r.copy('unmerged');
  r.commit(paths.unmerged, 'b.txt');
  paths.loose = r.copy('loose', '--detach');
  r.commit(paths.loose, 'c.txt');
  paths.settings = r.copy('settings');
  writeFileSync(join(paths.settings, '.env.local'), 'ONLY=here');
  paths.shots = r.copy('shots');
  mkdirSync(join(paths.shots, 'artifacts'));
  writeFileSync(join(paths.shots, 'artifacts/1.png'), 'x');
  paths.recent = r.copy('recent');
  paths.chatting = r.copy('chatting');
  paths.lender = r.copy('lender');
  mkdirSync(join(paths.lender, 'node_modules'));
  paths.borrower = r.copy('borrower');
  symlinkSync(join(paths.lender, 'node_modules'), join(paths.borrower, 'node_modules'));
  paths.kept = r.copy('kept');
  writeFileSync(join(r.dir, '.keep'), 'kept\n');
  writeFileSync(join(paths.dirty, 'new.txt'), 'x');
  utimesSync(join(paths.dirty, 'new.txt'), DAYS_AGO(9), DAYS_AGO(9));
  for (const [name, path] of Object.entries(paths)) (name === 'recent' ? r.touch : r.age)(path);

  const chats = [{id: 'c1', folder: join(paths.chatting, 'src'), live: 'idle', at: DAYS_AGO(9).getTime()}];
  const copies = await listCopies(r.repos, chats);
  assert.deepEqual(Object.fromEntries(copies.map(c => [c.name, c.verdict])), {
    merged: 'done', dirty: 'unsaved', unmerged: 'unfinished', loose: 'unsaved', settings: 'done', shots: 'unsaved',
    recent: 'active', chatting: 'active', lender: 'active', borrower: 'done', kept: 'active',
  });
  assert.ok(!copies.some(c => c.path === r.main), 'the main folder is never offered');
});

test('work that was squashed or rebased into main counts as merged', async () => {
  const r = repoWith();
  const path = r.copy('feature');
  r.commit(path, 'b.txt');
  r.commit(r.main, 'other.txt');
  r.git(r.main, 'cherry-pick', 'feature');
  r.publish();
  r.age(path);
  assert.equal((await listCopies(r.repos, []))[0].verdict, 'done');
});

test('a fix made inside a merge commit is not mistaken for merged work', async () => {
  const r = repoWith();
  const path = r.copy('feature');
  r.git(r.main, 'branch', 'side');
  r.commit(path, 'b.txt');
  r.git(r.main, 'cherry-pick', 'feature');
  r.publish();
  const side = r.copy('side-copy', 'side');
  r.commit(side, 'c.txt');
  r.git(r.main, 'cherry-pick', 'side');
  r.publish();
  r.git(path, 'merge', '-q', '--no-commit', 'side');
  writeFileSync(join(path, 'only-here.txt'), 'x');
  r.git(path, 'add', '-A');
  r.git(path, 'commit', '-qm', 'merge with a fix in it');
  r.age(path);
  assert.equal((await listCopies(r.repos, [])).find(c => c.name === 'feature').verdict, 'unfinished');
});

test('a copy with a finished app or a result goes only when somebody names it, and an ignored file named like a build folder is somebody\'s own', async () => {
  const r = repoWith();
  const data = join(r.dir, 'data');
  mkdirSync(join(r.main, 'android/app'), {recursive: true});
  r.commit(r.main, 'android/app/build.gradle');
  r.publish();
  writeFileSync(join(r.main, '.git/info/exclude'), 'build\ncoverage\n.next\n');
  const results = {apk: 'android/app/build/outputs/app-release.apk', report: 'android/app/build/reports/tests.html', device: 'android/app/build/outputs/androidTest-results/x', numbers: 'build/results.sqlite', lines: 'coverage/lcov.info'};
  const put = (path, file) => {
    mkdirSync(join(path, file, '..'), {recursive: true});
    writeFileSync(join(path, file), 'x');
  };
  const paths = Object.fromEntries([...Object.keys(results), 'plain', 'file'].map(name => [name, r.copy(name)]));
  for (const [name, file] of Object.entries(results)) put(paths[name], file);
  for (const file of ['.next/server/app/reports/page.js', 'android/app/build/intermediates/x']) put(paths.plain, file);
  put(paths.file, 'coverage');
  Object.values(paths).forEach(path => r.age(path));
  const found = Object.fromEntries((await listCopies(r.repos, [])).map(c => [c.name, c]));
  assert.match(found.file.reasons.join(), /only here: coverage/);
  assert.deepEqual(Object.fromEntries(Object.entries(found).map(([name, c]) => [name, c.result])), {apk: results.apk, report: 'android/app/build/reports', device: 'android/app/build/outputs/androidTest-results', numbers: 'build/', lines: 'coverage/', plain: '', file: undefined});
  for (const name of Object.keys(results)) await assert.rejects(removeCopy(paths[name], r.repos, [], {data, byItself: true}), /a finished app or a result/, name);
  await removeCopy(paths.apk, r.repos, [], {data});
  assert.ok(!existsSync(paths.apk));
});

test('removing checks again, deletes only the folder and keeps the branch', async () => {
  const r = repoWith();
  const path = r.copy('old');
  r.age(path);
  assert.equal((await listCopies(r.repos, []))[0].verdict, 'done');
  writeFileSync(join(path, 'late.txt'), 'work that arrived after the page was drawn');
  utimesSync(join(path, 'late.txt'), DAYS_AGO(9), DAYS_AGO(9));
  await assert.rejects(removeCopy(path, r.repos, [], {data: join(r.dir, 'data')}), /not committed/);
  assert.ok(existsSync(join(path, 'late.txt')));
  await assert.rejects(removeCopy(r.main, r.repos, [], {data: join(r.dir, 'data')}), /no longer there/);

  execFileSync('rm', [join(path, 'late.txt')]);
  writeFileSync(join(path, '.env.local'), 'ONLY=here');
  const data = join(r.dir, 'data');
  await removeCopy(path, r.repos, [], {data});
  const backups = join(data, 'settings-backups');
  assert.ok(!existsSync(path));
  const saved = join(backups, readdirSync(backups)[0], '.env.local');
  assert.equal(readFileSync(saved, 'utf8'), 'ONLY=here');
  assert.equal(statSync(saved).mode & 0o777, 0o600);
  assert.equal(r.git(r.main, 'branch', '--list', 'old', '--format=%(refname:short)'), 'old');
});
