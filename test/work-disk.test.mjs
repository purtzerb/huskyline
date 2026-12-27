import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {pruneLinks, switchBack, switchFolder, workDiskAway, workDiskProblems, workTemp} from '../src/work-disk.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {encoding: 'utf8'}).trim();

const setUp = () => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'work-disk-')));
  const [folder, mount, repo] = ['tasks', 'volume', 'repo'].map(n => join(top, n));
  for (const path of [folder, mount, repo, join(folder, 'reports')]) mkdirSync(path);
  writeFileSync(join(folder, 'reports/one.md'), 'mine');
  writeFileSync(join(folder, '.keep'), 'x\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(repo, 'worktree', 'add', '-q', '-b', 'old', join(folder, 'old'));
  return {folder, repo, disk: {mount}, main: `${folder}.main`, place: join(mount, 'tasks')};
};

test('after the switch old paths work, old work stays off the volume, and new work lands on it', async () => {
  const {folder, repo, disk, main, place} = setUp();
  assert.deepEqual((await switchFolder(folder, {disk})).problems, []);

  assert.equal(readFileSync(join(folder, 'reports/one.md'), 'utf8'), 'mine');
  writeFileSync(join(folder, 'reports/two.md'), 'new report');
  assert.ok(existsSync(join(main, 'reports/two.md')), 'a new report is kept with the old ones');
  mkdirSync(join(folder, 'new'));
  assert.equal(realpathSync(join(folder, 'new')), join(place, 'new'));

  writeFileSync(join(folder, 'old/file'), 'x');
  git(join(folder, 'old'), 'add', '.');
  git(join(folder, 'old'), 'commit', '-q', '-m', 'work goes on');
  git(repo, 'worktree', 'add', '-q', '-b', 'fresh', join(folder, 'fresh'));
  assert.equal(git(join(folder, 'fresh'), 'rev-parse', '--abbrev-ref', 'HEAD'), 'fresh');

  git(repo, 'worktree', 'remove', join(folder, 'fresh'));
  git(repo, 'worktree', 'remove', join(folder, 'old'));
  assert.ok(!existsSync(join(main, 'old')));
  assert.equal(await pruneLinks({disk, folders: [folder]}), 1);
  assert.deepEqual(readdirSync(place).sort(), ['.keep', 'new', 'reports']);
  assert.equal(git(repo, 'log', '-1', '--format=%s', 'old'), 'work goes on');
});

test('the switch can be undone while nothing new lies on the volume, and never leaves new work behind', async () => {
  const {folder, repo, disk, main, place} = setUp();
  await switchFolder(folder, {disk});
  mkdirSync(join(folder, 'new'));
  await assert.rejects(switchBack(folder, {disk}), /new/);
  assert.ok(existsSync(join(folder, 'new')));

  rmSync(join(folder, 'new'), {recursive: true});
  await switchBack(folder, {disk});
  assert.ok(!existsSync(main) && !existsSync(place));
  assert.equal(readFileSync(join(folder, 'reports/one.md'), 'utf8'), 'mine');
  assert.match(git(repo, 'worktree', 'list'), new RegExp(`${folder}/old `));
});

test('something else in the way on the volume stops the switch before anything changes', async () => {
  const {folder, disk, main, place} = setUp();
  mkdirSync(join(place, 'reports'), {recursive: true});
  await assert.rejects(switchFolder(folder, {disk}), /Nothing was changed: reports/);
  assert.ok(!existsSync(main));
  assert.equal(readFileSync(join(folder, 'reports/one.md'), 'utf8'), 'mine');
});

test('a switch broken off at any point is finished by running it again', async () => {
  for (const until of ['links', 'swap']) {
    const {folder, repo, disk, main, place} = setUp();
    mkdirSync(place);
    symlinkSync(join(main, 'reports'), join(place, 'reports'));
    if (until === 'swap') {
      renameSync(folder, main);
      symlinkSync(place, folder);
      mkdirSync(join(main, 'late'));
    } else symlinkSync(place, main);
    assert.deepEqual((await switchFolder(folder, {disk})).problems, []);
    assert.equal(readFileSync(join(folder, 'reports/one.md'), 'utf8'), 'mine');
    assert.match(git(repo, 'worktree', 'list'), new RegExp(`${main}/old `));
    if (until === 'swap') assert.ok(existsSync(join(folder, 'late')));
  }
});

test('going back can be finished as well, and a link of somebody\'s own is never taken away', async () => {
  const {folder, repo, disk, main, place} = setUp();
  await switchFolder(folder, {disk});
  symlinkSync(join(main, 'reports'), join(folder, 'alias'));
  await assert.rejects(switchBack(folder, {disk}), /alias/);
  unlinkSync(join(folder, 'alias'));
  // As it is when it stops right after the two changed places.
  unlinkSync(folder);
  renameSync(main, folder);
  symlinkSync(place, main);
  assert.deepEqual((await switchBack(folder, {disk})).problems, []);
  assert.ok(!existsSync(main) && !existsSync(place));
  assert.match(git(repo, 'worktree', 'list'), new RegExp(`${folder}/old `));
  assert.deepEqual((await switchBack(folder, {disk})).problems, [], 'once more does nothing');
});

test('the same name made on both sides is told, never passed over', async () => {
  const {folder, disk, main} = setUp();
  await switchFolder(folder, {disk});
  mkdirSync(join(folder, 'twice'));
  mkdirSync(join(main, 'twice'));
  assert.match((await switchFolder(folder, {disk})).problems.join(), /twice is both/);
});

test('a clone with worktrees inside and outside works after the switch and after going back', async () => {
  const {folder, disk} = setUp();
  const outside = join(folder, '../outside');
  git(folder, 'init', '-q', '-b', 'main', 'clone');
  const clone = join(folder, 'clone');
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'only here');
  git(clone, 'worktree', 'add', '-q', '-b', 'in', join(folder, 'deep/a/b/c/inside'));
  git(clone, 'worktree', 'add', '-q', '-b', 'out', outside);
  const works = () => [join(folder, 'deep/a/b/c/inside'), outside].forEach(path => assert.equal(git(path, 'log', '-1', '--format=%s'), 'only here'));

  assert.deepEqual((await switchFolder(folder, {disk})).problems, []);
  works();
  assert.deepEqual((await switchBack(folder, {disk})).problems, []);
  works();
});

test('old links stay when the old folder itself cannot be seen', async () => {
  const {folder, disk, main, place} = setUp();
  await switchFolder(folder, {disk});
  rmSync(main, {recursive: true});
  assert.equal(await pruneLinks({disk, folders: [folder]}), 0);
  assert.equal(readdirSync(place).length, 3);
});

test('with the volume away, a command that uses its folders is stopped, and no other', () => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'away-')));
  const folder = join(top, 'tasks');
  symlinkSync(join(top, 'gone/tasks'), folder);
  assert.match(workDiskAway(`mkdir -p ${folder}/x`, '/', [folder]), /not there/);
  assert.match(workDiskAway('ls', join(folder, 'x'), [folder]), /not there/);
  assert.equal(workDiskAway('ls', '/', [folder]), null);
  const second = join(top, 'rooms');
  symlinkSync(join(top, 'gone/rooms'), second);
  assert.match(workDiskAway(`cd ${second} && ls`, '/', [folder, second]), /not there/);
  assert.equal(workDiskAway(`ls ${folder}.main/x`, `${folder}.main`, [folder]), null, 'the old folder is still there');
  mkdirSync(join(top, 'gone/tasks'), {recursive: true});
  assert.equal(readlinkSync(folder), join(top, 'gone/tasks'));
  assert.equal(workDiskAway(`ls ${folder}`, '/', [folder]), null);
});

test('temporary files go to the volume only while it is really there', async () => {
  const {folder, disk} = setUp();
  const other = `${folder}-not-switched`;
  assert.equal(await workTemp([folder], () => true), null);
  await switchFolder(folder, {disk});
  assert.equal(await workTemp([other, folder], () => false), null, 'a plain folder in its place is not the volume');
  assert.ok(!existsSync(join(disk.mount, 'tmp')));
  assert.equal(await workTemp([other, folder], mount => mount === disk.mount), join(disk.mount, 'tmp'));
});

test('it warns when the volume is gone, is taken into snapshots or grows, and is silent when all is well', () => {
  const well = {name: 'Work', mount: '/Volumes/Work', mounted: true, wrong: [], excluded: true, snapshots: 0, usedGb: 80};
  const keys = more => workDiskProblems({...well, ...more}).map(p => p.key);
  assert.deepEqual(keys({}), []);
  assert.deepEqual(keys({mounted: false, excluded: undefined}), ['gone']);
  assert.deepEqual(keys({excluded: false, snapshots: 3, wrong: ['/x']}), ['included']);
  assert.deepEqual(keys({excluded: null}), [], 'not known is not wrong');
  assert.deepEqual(keys({snapshots: 3, usedGb: 400}), ['snapshots', 'full']);
});
