import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {listCopies, removeCopy, reposOf} from '../src/copies.mjs';
import {loadConfig} from '../src/util.mjs';
import {autoTidy, planTidy, runTidy, tidyNamed} from '../src/tidy.mjs';

const daysAgo = days => Date.now() - days * 86_400_000;
const runsFolder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'tidy-'));
  for (const [name, days] of [['2026-12-01_101010', 9], ['2026-12-20_101010', 2], ['my-notes', 90]]) {
    mkdirSync(join(dir, name));
    utimesSync(join(dir, name), new Date(daysAgo(days)), new Date(daysAgo(days)));
  }
  return dir;
};

test('the daily run takes only live, clean, old copies where it is turned on, and lists the rest to ask about', async () => {
  const dir = runsFolder();
  const copy = (path, area, verdict, days, more) => ({path, area, verdict, onLive: true, at: daysAgo(days), ...more});
  const chat = (id, area, more) => ({id, title: id, area, agent: 'Claude', folderGone: true, live: null, at: daysAgo(9), ...more});
  const copies = [
    copy('/old', 'Walnut', 'done', 9), copy('/recent', 'Walnut', 'done', 6), copy('/tasks/orb/batch-1/app', 'ORB', 'done', 9),
    copy('/staging-only', 'Walnut', 'done', 90, {onLive: false}), copy('/cannot-tell', 'Walnut', 'done', 90, {onLive: null}),
    ...['unsaved', 'unfinished', 'active', 'unknown', 'gone'].map(v => copy(`/${v}`, 'Walnut', v, 90)),
  ];
  const chats = [chat('old', 'Walnut'), chat('other', 'Other'), chat('recent', 'Walnut', {at: daysAgo(6)}), chat('open', 'Walnut', {live: 'idle'}), chat('has-folder', 'Walnut', {folderGone: false}), chat('omp', 'Walnut', {agent: 'omp'})];
  const plan = areas => planTidy({areas, copies, chats});
  const listed = result => result.candidates.copies.map(c => [c.path, c.removable]);

  const off = await plan([{name: 'Walnut'}, {name: 'ORB'}]);
  assert.deepEqual([off.copies, off.chats, off.testRuns], [[], [], []]);
  assert.deepEqual(listed(off).map(c => c[0]), ['/old', '/tasks/orb/batch-1/app', '/staging-only', '/cannot-tell', '/unsaved', '/unfinished', '/unknown']);

  const on = await plan([{name: 'Walnut', tidy: {copies: true, testRuns: [dir]}}, {name: 'ORB'}]);
  assert.deepEqual([on.copies, on.chats, on.testRuns], [['/old'], [], [join(dir, '2026-12-01_101010')]]);
  assert.deepEqual(listed(on), [['/tasks/orb/batch-1/app', true], ['/staging-only', true], ['/cannot-tell', true], ['/unsaved', false], ['/unfinished', true], ['/unknown', false]]);
  assert.deepEqual(on.candidates.chats.map(c => c.id), ['old', 'other']);
});

test('by hand, only the copies named are removed, and naming none removes nothing', async () => {
  const removed = [];
  const remove = async path => {
    removed.push(path);
    return {removed: path};
  };
  for (const paths of [undefined, [], '/a']) assert.throws(() => tidyNamed(paths, remove), /without its path/);
  await tidyNamed(['/a'], remove);
  assert.deepEqual(removed, ['/a']);
});

test('one thing that cannot go is reported and does not stop the rest', async () => {
  const dir = runsFolder();
  const archived = [];
  const done = await runTidy(
    {copies: ['/busy', '/fine'], chats: [{id: 'c', title: 'Chat'}], testRuns: [join(dir, '2026-12-01_101010')]},
    {
      removeCopy: async path => {
        if (path === '/busy') throw new Error('Not removed: A chat is open in it');
        return {removed: path};
      },
      archiveChat: async id => archived.push(id),
    },
  );
  assert.deepEqual([done.copies, archived, done.testRuns], [['/fine'], ['c'], 1]);
  assert.deepEqual(done.problems, ['/busy: Not removed: A chat is open in it']);
  assert.ok(!existsSync(join(dir, '2026-12-01_101010')));
  assert.ok(existsSync(join(dir, '2026-12-20_101010')) && existsSync(join(dir, 'my-notes')));
});

const data = () => mkdtempSync(join(tmpdir(), 'data-'));
const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: '2023-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2023-01-01T00:00:00Z'};
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();

/** Every way a copy can hold work that is nowhere else, beside one that holds none. */
const copiesWithWork = online => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keep-')));
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo], {env});
  writeFileSync(join(repo, 'a'), 'a');
  git(repo, 'add', 'a');
  git(repo, 'commit', '-qm', 'a');
  if (online) {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'server.git')], {env});
    git(repo, 'remote', 'add', 'origin', join(dir, 'server.git'));
    git(repo, 'push', '-q', 'origin', 'main');
  }
  const copy = (name, work = () => {}, ...args) => {
    const path = join(dir, name);
    git(repo, 'worktree', 'add', '-q', path, ...(args.length ? args : ['-b', name]));
    work(path);
    const log = join(git(path, 'rev-parse', '--absolute-git-dir'), 'logs/HEAD');
    writeFileSync(log, readFileSync(log, 'utf8').replace(/> \d+ /g, '> 1700000000 '));
    return path;
  };
  const write = (path, name, text) => {
    writeFileSync(join(path, name), text);
    utimesSync(join(path, name), new Date(0), new Date(0));
  };
  const commit = path => {
    write(path, 'b', 'b');
    git(path, 'add', 'b');
    git(path, 'commit', '-qm', 'b');
  };
  const hide = flag => path => {
    git(path, 'update-index', flag, 'a');
    write(path, 'a', 'changed');
  };
  const paths = {
    merged: copy('merged'),
    changed: copy('changed', p => write(p, 'a', 'changed')),
    staged: copy('staged', p => { write(p, 'new', 'x'); git(p, 'add', 'new'); }),
    untracked: copy('untracked', p => write(p, 'new', 'x')),
    assumed: copy('assumed', hide('--assume-unchanged')),
    skipped: copy('skipped', hide('--skip-worktree')),
    unmerged: copy('unmerged', commit),
    // Its own message, or it would be the very commit `unmerged` holds, and so on a branch after all.
    loose: copy('loose', p => { commit(p); git(p, 'commit', '-q', '--amend', '-m', 'on no branch'); }, '--detach'),
  };
  // Makes `status` and `worktree remove` overlook files that were never added.
  git(repo, 'config', 'status.showUntrackedFiles', 'no');
  return {repo, paths, repos: [{path: repo, area: 'Test'}]};
};

for (const online of [true, false]) {
  test(`the daily cleanup never takes uncommitted or unmerged work, ${online ? 'with' : 'without'} an origin`, async () => {
    const {repo, paths, repos} = copiesWithWork(online);
    const areas = [{name: 'Test', tasks: '/none', tidy: {copies: true}}];
    const plan = await planTidy({areas, chats: [], copies: await listCopies(repos, [])});
    assert.deepEqual(plan.copies, [paths.merged]);
    const kept = data();
    const done = await runTidy(plan, {removeCopy: path => removeCopy(path, repos, [], {byItself: true, data: kept}), archiveChat: () => {}});
    assert.deepEqual([done.copies, done.problems], [[paths.merged], []]);
    const [logged] = readFileSync(join(kept, 'removed-copies.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual([logged.path, logged.branch, logged.commit], [paths.merged, 'merged', git(repo, 'rev-parse', 'merged')]);

    await assert.rejects(removeCopy(paths.unmerged, repos, [], {byItself: true, data: kept}), /not merged/);
    for (const [name, path] of Object.entries(paths).slice(1).filter(([name]) => name !== 'unmerged')) {
      await assert.rejects(removeCopy(path, repos, [], {data: kept}), /Not removed/, name);
      assert.ok(existsSync(path), name);
    }
    // Asked for by name, an unmerged copy goes: its commits stay on its branch.
    await removeCopy(paths.unmerged, repos, [], {data: kept});
    assert.ok(!existsSync(paths.unmerged));
    for (const name of ['changed', 'assumed', 'skipped']) assert.equal(readFileSync(join(paths[name], 'a'), 'utf8'), 'changed');
    assert.ok(existsSync(join(paths.untracked, 'new')));
    const branches = git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
    assert.deepEqual(branches, ['assumed', 'changed', 'main', 'merged', 'skipped', 'staged', 'unmerged', 'untracked']);
  });
}

test('a copy holding ignored files, another copy or commits only its log remembers is not removed', async () => {
  const {repo, paths, repos} = copiesWithWork(false);
  const path = paths.merged;
  writeFileSync(join(repo, '.git/info/exclude'), '*.sqlite\nlocal/\nnested/\nnode_modules/\ndist/\n.env*\n');
  const put = (name, text = 'x') => {
    mkdirSync(join(path, name, '..'), {recursive: true});
    writeFileSync(join(path, name), text);
  };
  const list = async () => (await listCopies(repos, [])).find(c => c.path === path);
  // What installing and building makes again, and the settings that get backed up, do not count.
  for (const name of ['node_modules/x/i.js', 'dist/out.js', '.env.local']) put(name);
  assert.equal((await list()).verdict, 'done');

  for (const name of ['dev.sqlite', 'local/notes.md', 'packages/api/.env.local']) put(name);
  execFileSync('git', ['init', '-q', join(path, 'nested/repo')], {env});
  const held = await list();
  assert.equal(held.verdict, 'unsaved');
  assert.match(held.reasons[0], /^Ignored by git and only here: dev\.sqlite, local\/, nested\/ and 1 more$/);
  await assert.rejects(removeCopy(path, repos, []), /Not removed/);
  assert.ok(existsSync(join(path, 'local/notes.md')));

  const outer = paths.untracked;
  writeFileSync(join(outer, 'new'), '');
  execFileSync('rm', [join(outer, 'new')]);
  writeFileSync(join(repo, '.git/info/exclude'), 'inner/\n');
  git(repo, 'worktree', 'add', '-q', '-b', 'inner', join(outer, 'inner'));
  const around = (await listCopies(repos, [])).find(c => c.path === outer);
  assert.ok(around.reasons.includes('Holds another code copy: inner'), around.reasons.join());

  // Committed on no branch, then left by going back to one.
  git(paths.loose, 'checkout', '-q', '-b', 'back', 'main');
  const left = (await listCopies(repos, [])).find(c => c.path === paths.loose);
  assert.equal(left.verdict, 'unsaved');
  assert.ok(left.reasons.includes('1 commit on no branch'), left.reasons.join());
});

test('a candidate says whether its commits are on the live branch, not merely merged', async () => {
  const {repo, paths} = copiesWithWork(true);
  git(repo, 'config', 'status.showUntrackedFiles', 'normal');
  const path = paths.unmerged;
  git(path, 'push', '-q', 'origin', 'HEAD:staging');
  const look = async () => {
    const [copy] = (await planTidy({areas: [], chats: [], copies: (await listCopies([{path: repo, area: 'Test', live: 'origin/main'}], [])).filter(c => c.path === path)})).candidates.copies;
    return [copy.liveBranch, copy.onLive, copy.notOnLive];
  };
  assert.deepEqual(await look(), ['origin/main', false, ['b']]);
  git(path, 'push', '-q', 'origin', 'HEAD:main');
  assert.deepEqual(await look(), ['origin/main', true, []]);
});

test('a copy merged only into staging stays, and so does one whose batch chat is running', async t => {
  const {repo, paths, repos} = copiesWithWork(true);
  git(repo, 'config', 'status.showUntrackedFiles', 'normal');
  const path = paths.unmerged;
  git(path, 'push', '-q', 'origin', 'HEAD:staging');
  const find = async of => (await listCopies(repos, [])).find(c => c.path === of);
  assert.deepEqual([(await find(path)).verdict, (await find(path)).onLive], ['done', false]);
  await assert.rejects(removeCopy(path, repos, [], {byItself: true, data: data()}), /not all of it is on origin\/main/);
  assert.ok(existsSync(path));

  // A finished batch: the copy sits one folder below its brief, where its chat runs.
  const batch = join(repo, '../batch');
  git(repo, 'worktree', 'add', '-q', '-b', 'in-batch', join(batch, 'app'), 'main');
  const log = join(git(join(batch, 'app'), 'rev-parse', '--absolute-git-dir'), 'logs/HEAD');
  writeFileSync(log, readFileSync(log, 'utf8').replace(/> \d+ /g, '> 1700000000 '));
  writeFileSync(join(batch, 'TASK.md'), '- [x] 1. Done\n\nStage: done\n');
  utimesSync(join(batch, 'TASK.md'), new Date(0), new Date(0));
  assert.equal((await find(realpathSync(join(batch, 'app')))).verdict, 'done');
  const chat = spawn('sleep', ['60'], {cwd: batch, stdio: 'ignore'});
  t.after(() => chat.kill());
  await new Promise(done => chat.once('spawn', done));
  assert.deepEqual((await find(realpathSync(join(batch, 'app')))).reasons, ['A program is running in it']);
});

/** A repo with a production branch beside main, and one clean, old copy whose commit has reached main only. */
const stagingOnly = () => {
  const made = copiesWithWork(true);
  const {repo, paths} = made;
  git(repo, 'config', 'status.showUntrackedFiles', 'normal');
  git(repo, 'push', '-q', 'origin', 'main:production');
  git(paths.unmerged, 'push', '-q', 'origin', 'HEAD:main');
  const areas = settings => [{name: 'Test', repos: [repo], extraRepos: [], liveUnknown: [], tasks: '/none', tidy: {copies: true}, ...settings}];
  return {...made, areas, path: paths.unmerged};
};
const daily = areas => autoTidy({areas, repos: reposOf(areas), chats: async () => [], archiveChat: () => {}, data: data()});

test('work that reached only staging stays, and so does everything where the live branch is unknown', async () => {
  const {repo, paths, areas, path} = stagingOnly();
  const production = areas({branches: [{repo, live: 'origin/production'}]});
  assert.deepEqual((await daily(production)).copies, [paths.merged]);
  assert.ok(existsSync(path));
  const unknown = areas({liveUnknown: [repo]});
  const plan = await planTidy({areas: unknown, chats: [], copies: await listCopies(reposOf(unknown), [])});
  assert.deepEqual(plan.copies, []);
  assert.equal(plan.candidates.copies.find(c => c.path === path).onLive, null);
  assert.deepEqual((await daily(unknown)).copies, []);
  git(path, 'push', '-q', 'origin', 'HEAD:production');
  assert.deepEqual((await daily(production)).copies, [path]);
});

test('a repo that cannot be fetched keeps its copies', async () => {
  const {repo, paths, areas, path} = stagingOnly();
  const server = git(repo, 'remote', 'get-url', 'origin');
  renameSync(server, `${server}.away`);
  assert.deepEqual((await daily(areas({}))).copies, []);
  assert.ok(existsSync(paths.merged) && existsSync(path));
  renameSync(`${server}.away`, server);
  assert.deepEqual((await daily(areas({}))).copies.sort(), [paths.merged, path].sort());
});

test('the daily run removes nothing when it cannot see the running programs', async t => {
  const {paths, areas} = stagingOnly();
  const runs = runsFolder();
  const bin = mkdtempSync(join(tmpdir(), 'bin-'));
  const original = process.env.PATH;
  t.after(() => (process.env.PATH = original));
  process.env.PATH = `${bin}:${original}`;
  const settings = areas({tidy: {copies: true, testRuns: [runs]}});
  // Failing outright, and answering without this process in the list.
  for (const script of ['exit 1', 'printf "p1\\nfcwd\\nn/\\n"']) {
    writeFileSync(join(bin, 'lsof'), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, 'lsof'), 0o755);
    await assert.rejects(daily(settings));
    await assert.rejects(removeCopy(paths.merged, reposOf(settings), [], {data: data()}), /Cannot tell whether a program is running/);
    assert.ok(existsSync(paths.merged) && existsSync(join(runs, '2026-12-01_101010')));
  }
});

test('a repo inside a rebuildable folder, or a hidden link now pointing nowhere, keeps the copy', async () => {
  const {repo, paths, repos} = copiesWithWork(false);
  writeFileSync(join(repo, '.git/info/exclude'), 'build/\n');
  const path = paths.merged;
  const find = async of => (await listCopies(repos, [])).find(c => c.path === of);
  mkdirSync(join(path, 'build/deep'), {recursive: true});
  writeFileSync(join(path, 'build/deep/out.js'), 'x');
  assert.equal((await find(path)).verdict, 'done');
  execFileSync('git', ['init', '-q', join(path, 'build/deep/mine')], {env});
  assert.deepEqual((await find(path)).reasons, ['Holds a git repo of its own in build/deep/mine']);

  symlinkSync('a', join(repo, 'link'));
  git(repo, 'add', 'link');
  git(repo, 'commit', '-qm', 'link');
  const linked = join(repo, '../linked');
  git(repo, 'worktree', 'add', '-q', '-b', 'linked', linked);
  git(linked, 'update-index', '--assume-unchanged', 'link');
  assert.equal((await find(realpathSync(linked))).dirty, 0);
  execFileSync('ln', ['-sfn', 'nowhere', join(linked, 'link')]);
  assert.equal((await find(realpathSync(linked))).dirty, 1);
});
