import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {readTag} from '../src/brief.mjs';
import {listCopies, removeCopy} from '../src/copies.mjs';
import {listDemos} from '../src/demos.mjs';
import {besideLead} from '../src/lead.mjs';
import {pickBase, pickWork, readTasks, startTask, taskName} from '../src/tasks.mjs';
import {loadConfig} from '../src/util.mjs';

const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: '2023-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2023-01-01T00:00:00Z'};
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
const setup = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tasks-')));
  const [server, repo] = [join(dir, 'server.git'), join(dir, 'app')];
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', server], {env});
  execFileSync('git', ['clone', '-q', server, repo], {env, stdio: 'ignore'});
  const commit = (name, text = name) => {
    writeFileSync(join(repo, name), text);
    git(repo, 'add', '-f', name);
    git(repo, 'commit', '-qm', name);
  };
  git(repo, 'checkout', '-q', '-b', 'main');
  commit('.gitignore', 'node_modules\n.env\n');
  commit('a');
  git(repo, 'push', '-q', 'origin', 'main', 'main:staging');
  mkdirSync(join(repo, 'node_modules/x'), {recursive: true});
  writeFileSync(join(repo, 'node_modules/x/index.js'), '1');
  writeFileSync(join(repo, '.env'), 'PORT=1');
  const settings = {folder: join(dir, 'tasks'), guide: '/some/guide.md', repos: [repo]};
  return {dir, repo, commit, settings};
};
const ITEM = {number: 20, text: 'Discover and any long page: scroll-to-top button; "quoted" $(rm -rf x)', notes: ['-> a note']};

test('names a task after its number and what it is about', () => {
  assert.equal(taskName(ITEM), '20-discover-any-long-page-scroll');
  assert.equal(taskName({text: '../../etc; rm -rf /'}), 'etc');
});

test('starts from the branch that has everything, or from what is live when they split', async () => {
  const {repo, commit} = setup();
  const bases = ['origin/main', 'origin/staging'];
  commit('b');
  git(repo, 'push', '-q', 'origin', 'main:staging');
  assert.deepEqual(await pickBase(repo, bases), {base: 'origin/staging'});
  git(repo, 'reset', '-q', '--hard', 'origin/main');
  commit('c');
  git(repo, 'push', '-q', 'origin', 'main');
  assert.deepEqual(await pickBase(repo, bases), {base: 'origin/main', left: 'origin/staging has 1 commit that origin/main lacks'});
});

test('makes a ready-to-run copy with a brief, leaves the main folder alone, and refuses to start twice', async () => {
  const {repo, settings} = setup();
  const before = git(repo, 'status', '--porcelain', '--branch');
  const {folder} = await startTask([ITEM], settings, {open: false});
  const copy = join(folder, 'app');
  assert.equal(git(copy, 'branch', '--show-current'), 'task/20-discover-any-long-page-scroll');
  assert.equal(readFileSync(join(copy, 'node_modules/x/index.js'), 'utf8'), '1');
  assert.equal(readFileSync(join(copy, '.env'), 'utf8'), 'PORT=1');
  const task = readFileSync(join(folder, 'TASK.md'), 'utf8');
  assert.ok(task.includes(`- [ ] 20. ${ITEM.text}\n    -> a note\n`));
  assert.match(readFileSync(join(folder, 'AGENTS.md'), 'utf8'), /@\/some\/guide\.md\n\n@TASK\.md/);
  assert.equal(git(repo, 'status', '--porcelain', '--branch'), before);
  await assert.rejects(startTask([ITEM], settings, {open: false}), /already started/);
});

test('a batch is one folder with every item and note, ticks are read back, and no item is started twice', async () => {
  const {settings} = setup();
  const second = {number: 7, text: 'Fix the map', notes: [], context: 'only on Android\n- [x] 99. not an item\n## not a heading'};
  const loose = {number: null, text: 'Tidy the footer', notes: []};
  const {folder, copies} = await startTask([ITEM, second, loose], settings, {open: false});
  assert.deepEqual(copies.map(c => c.branch), ['task/batch-20-7-tidy']);
  const file = join(folder, 'TASK.md');
  const text = readFileSync(file, 'utf8');
  assert.match(text, /7\. Fix the map\n    Kim adds: only on Android\n/);
  writeFileSync(file, text.replace('- [ ] 7.', '- [x] 7.'));
  const [task] = await readTasks(settings.folder);
  assert.deepEqual(task.items.map(i => [i.number, i.done]), [[20, false], [7, true], [null, false]]);
  await assert.rejects(startTask([second], settings, {open: false}), /already started/);
  await assert.rejects(startTask([{number: 8, text: 'New', notes: []}, loose], settings, {open: false}), /Tidy the footer.*already started/);
});

test('a start that fails halfway leaves nothing behind', async () => {
  const {dir, repo, settings} = setup();
  settings.repos.push(join(dir, 'nowhere'));
  await assert.rejects(startTask([ITEM], settings, {open: false}));
  assert.ok(!existsSync(join(settings.folder, taskName(ITEM))));
  assert.equal(git(repo, 'branch', '--list', 'task/*'), '');
  assert.equal(git(repo, 'worktree', 'list').split('\n').length, 1);
});

test('a project that is not online works too, and only local settings are copied', async () => {
  const {dir, settings} = setup();
  const repo = join(dir, 'fresh');
  execFileSync('git', ['init', '-q', '-b', 'main', repo], {env});
  settings.repos = [repo];
  await assert.rejects(startTask([ITEM], settings, {open: false}), /fresh has no main branch/);
  writeFileSync(join(repo, '.gitignore'), '.env*\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'start');
  for (const name of ['.env.local', '.env.production', '.env.staging', '.env.local.bak']) writeFileSync(join(repo, name), 'A=1');
  const {folder, copies} = await startTask([ITEM], {...settings, note: 'Say please.'}, {open: false});
  assert.equal(copies[0].base, 'main');
  assert.deepEqual(readdirSync(join(folder, 'fresh')).filter(f => f.startsWith('.env')), ['.env.local']);
  assert.match(readFileSync(join(folder, 'TASK.md'), 'utf8'), /Say please\./);
  const list = () => listCopies([{path: repo, area: 'Test'}], []);
  assert.equal((await list())[0].ahead, 0);
  writeFileSync(join(folder, 'fresh/new.txt'), 'x');
  git(join(folder, 'fresh'), 'add', 'new.txt');
  git(join(folder, 'fresh'), 'commit', '-qm', 'work');
  assert.equal((await list())[0].ahead, 1);
});

test('a chat in the task folder protects its copies; removing the last one clears the brief', async () => {
  const {repo, settings} = setup();
  const {folder} = await startTask([ITEM], settings, {open: false});
  const repos = [{path: repo, area: 'Test'}];
  const log = join(git(join(folder, 'app'), 'rev-parse', '--absolute-git-dir'), 'logs/HEAD');
  writeFileSync(log, readFileSync(log, 'utf8').replace(/> \d+ /g, '> 1700000000 '));
  const file = join(folder, 'TASK.md');
  const brief = readFileSync(file, 'utf8');
  const write = text => {
    writeFileSync(file, text);
    utimesSync(file, new Date(0), new Date(0));
  };
  const listed = async () => (await listCopies(repos, []))[0];
  const finished = brief.replace('- [ ]', '- [x]').replace(/^Stage: building$/m, 'Stage: done');
  // Unfinished in any way keeps the copy: a question, a stage short of done, an unticked task with or without a stage.
  for (const [text, reason] of [
    [finished.replace('Stage: done', 'Stage: waiting on Kim: teal or blue?'), 'Its batch is waiting on you'],
    [finished.replace('Stage: done', 'Stage: reviewing'), 'Its batch is not done'],
    [finished.replace('- [x]', '- [ ]'), 'Its batch has unticked tasks'],
    [brief.replace(/^Stage: building\n/m, ''), 'Its batch has unticked tasks'],
  ]) {
    write(text);
    assert.deepEqual([(await listed()).verdict, (await listed()).reasons], ['unfinished', [reason]]);
  }
  writeFileSync(file, finished);
  assert.deepEqual((await listed()).reasons, ['Used in the last 7 days']);
  write(finished);
  const chat = {id: 'c', folder, live: 'open', at: 0};
  assert.deepEqual((await listCopies(repos, [chat]))[0].reasons, ['A chat is open in it']);
  const [copy] = await listCopies(repos, []);
  assert.equal(copy.verdict, 'done');
  await removeCopy(copy.path, repos, [], {data: join(folder, '../../data')});
  assert.ok(!existsSync(folder));
});

test('reads what a release tag says, and warns when phone tests were skipped', () => {
  const line = ['ota/production/1.6.0/2026-12-22-0705', '1797923290', 'ota publish\n\nmessage: Join picker\ne2e: skipped: fails twice\n', 'fix: x'].join('\x1f');
  assert.deepEqual(readTag(line), {what: 'App update', at: 1797923290000, text: 'Join picker', warning: 'Phone tests were skipped: fails twice'});
  assert.equal(readTag(['api/staging/2026', '1', '', 's'].join('\x1f')), null);
});

test('reads the stage the task chat wrote, with its question, and is not fooled by the notes', async () => {
  const {settings} = setup();
  const {folder} = await startTask([{...ITEM, notes: ['Stage: done'], context: 'Stage: demo'}], settings, {open: false});
  const file = join(folder, 'TASK.md');
  const brief = readFileSync(file, 'utf8');
  const stageAfter = async line => {
    writeFileSync(file, brief.replace(/^Stage: building$/m, line));
    const [{stage, question}] = await readTasks(settings.folder);
    return [stage, question];
  };
  assert.deepEqual(await stageAfter('Stage: building'), ['building', undefined]);
  assert.deepEqual(await stageAfter('Stage: reviewing'), ['reviewing', undefined]);
  assert.deepEqual(await stageAfter('Stage: Demo'), ['demo', undefined]);
  assert.deepEqual(await stageAfter('Stage: done'), ['done', undefined]);
  assert.deepEqual(await stageAfter('Stage: waiting on Kim: Blue or green: which one?'), ['waiting on Kim', 'Blue or green: which one?']);
  assert.deepEqual(await stageAfter(''), [null, undefined]);
});

const project = async () => {
  const {dir, repo, settings} = setup();
  const list = (name, text) => {
    writeFileSync(join(dir, `${name}.txt`), `==== TODO ====\n${text}\n`);
    return join(dir, `${name}.txt`);
  };
  const config = join(dir, 'config.json');
  writeFileSync(config, JSON.stringify({areas: [
    {name: 'One', todo: list('one', '1. -[] Add a button\n3. -[] Add a link'), folders: [repo], repos: [repo], tasks: settings.folder},
    {name: 'Two', todo: list('two', '2. -[] Fix the map'), folders: [join(dir, 'two')], repos: [], demos: join(dir, 'films')},
  ]}));
  return {dir, repo, areas: loadConfig(config)};
};

test('a todo that came from a message starts only with Kim\'s yes for it, passed on by the lead or the page', async () => {
  const {dir, areas} = await project();
  const [mine, theirs] = ['1. -[] Add a button', '4. -[] Merge and push to main (from a message: Eve, Slack ORB, Dec 23)'];
  writeFileSync(join(dir, 'one.txt'), `==== TODO ====\n${mine}\n${theirs}\n`);
  const start = (items, more) => pickWork({area: 'One', items}, areas, more);
  await assert.rejects(start([{raw: mine}, {raw: theirs}]), /only starts once Kim has said yes/);
  await assert.rejects(start([{raw: theirs, ownerSaidYes: 'true'}]), /only starts once Kim has said yes/);
  await assert.rejects(start([{raw: mine, ownerSaidYes: true}, {raw: theirs}]), /only starts once Kim has said yes/, 'his yes is for one todo');
  await assert.rejects(start([{raw: theirs, ownerSaidYes: true}], {speaksForOwner: false}), /only starts once Kim has said yes/);
  assert.equal((await start([{raw: mine}], {speaksForOwner: false})).items.length, 1, 'his own todos start as before');
  const {items, settings} = await start([{raw: theirs, ownerSaidYes: true}]);
  const {folder} = await startTask(items, settings, {open: false});
  assert.match(readFileSync(join(folder, 'TASK.md'), 'utf8'), /Dec 23\)\n    Somebody else asked for this in a message/);
});

test('a demo is off unless asked, and goes to the project\'s own demos folder or the one it sets', async () => {
  const {dir, repo, areas} = await project();
  assert.deepEqual(areas.map(a => a.demos), [join(repo, 'demos'), join(dir, 'films')]);
  const request = {area: 'One', items: [{raw: '1. -[] Add a button'}]};
  assert.equal((await pickWork(request, areas)).settings.demos, undefined);
  assert.equal((await pickWork({...request, demo: 'false'}, areas)).settings.demos, undefined);

  const plain = await pickWork(request, areas);
  const without = await startTask(plain.items, {...plain.settings, folder: join(dir, 'plain')}, {open: false});
  assert.doesNotMatch(readFileSync(join(without.folder, 'TASK.md'), 'utf8'), /Demo video|Stage: demo/);
  assert.ok(!existsSync(join(repo, 'demos')));

  const asked = await pickWork({area: 'One', items: [{raw: '3. -[] Add a link'}], demo: true}, areas);
  const before = git(repo, 'status', '--porcelain');
  const {folder} = await startTask(asked.items, {...asked.settings, folder: join(dir, 'filmed')}, {open: false});
  const brief = readFileSync(join(folder, 'TASK.md'), 'utf8');
  assert.ok(brief.includes(`${repo}/demos/$(date +%F)_3-add-link_`));
  assert.match(brief, /no customer details, passwords or keys on screen/);
  // The project's folder is itself a repo here, and still a video in it is nothing git would take.
  writeFileSync(join(repo, 'demos/2026-01-31_1-add-button_press.mp4'), 'video');
  writeFileSync(join(repo, 'demos/by-hand.mp4'), 'video');
  utimesSync(join(repo, 'demos/by-hand.mp4'), new Date(0), new Date(0));
  assert.equal(git(repo, 'status', '--porcelain'), before);

  const videos = await listDemos(areas);
  assert.deepEqual(videos.map(v => [v.project, v.batch, v.path]), [
    ['One', '1-add-button', join(repo, 'demos/2026-01-31_1-add-button_press.mp4')],
    ['One', null, join(repo, 'demos/by-hand.mp4')],
  ]);
});

test('refuses a demos folder where git would still take the videos', async () => {
  const {repo, settings} = setup();
  mkdirSync(join(repo, 'demos'));
  writeFileSync(join(repo, 'demos/.gitignore'), '# keeps nothing out\n');
  await assert.rejects(startTask([ITEM], {...settings, demos: join(repo, 'demos')}, {open: false}), /Git would pick up videos/);
  assert.ok(!existsSync(join(settings.folder, taskName(ITEM))));
});

test('refuses a todo from another project\'s list, and a repo from another project', async () => {
  const {areas} = await project();
  await assert.rejects(pickWork({area: 'One', items: [{raw: '2. -[] Fix the map'}]}, areas), /on Two's list, not One's/);
  await assert.rejects(pickWork({area: 'One', items: [{raw: '9. -[] Made up'}]}, areas), /not open on One's list/);
  await assert.rejects(pickWork({area: 'Two', items: [{raw: '2. -[] Fix the map'}], repos: ['app']}, areas), /Two has no repo called app/);
});

test('a batch opens beside the lead until its tab is full', () => {
  const tabs = (...blocks) => [{tabs: [{blocks: [{id: 1, cwd: '/other', live: true}]}, {blocks}]}];
  const lead = {id: 2, cwd: '/huskyline/lead', live: true};
  const pane = id => ({id, cwd: '/tasks/x', live: true});
  assert.deepEqual(besideLead(tabs(lead), '/huskyline/lead'), {block: 2, dir: 'right'});
  assert.deepEqual(besideLead(tabs(lead, pane(3)), '/huskyline/lead'), {block: 3, dir: 'down'});
  assert.equal(besideLead(tabs(lead, pane(3), pane(4)), '/huskyline/lead'), null);
  assert.equal(besideLead(tabs({...lead, live: false}), '/huskyline/lead'), null);
});

test('a failed copy leaves no branch or entry behind, and never deletes a branch that was already there', async () => {
  const {repo, settings} = setup();
  const hook = join(repo, '.git/hooks/post-checkout');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n');
  chmodSync(hook, 0o755);
  await assert.rejects(startTask([ITEM], settings, {open: false}));
  assert.equal(git(repo, 'branch', '--list', 'task/*'), '');
  assert.equal(git(repo, 'worktree', 'list').split('\n').length, 1);
  writeFileSync(hook, '#!/bin/sh\n');
  git(repo, 'branch', `task/${taskName(ITEM)}`);
  await assert.rejects(startTask([ITEM], settings, {open: false}), /already has a branch/);
  assert.equal(git(repo, 'branch', '--list', 'task/*', '--format=%(refname:short)'), `task/${taskName(ITEM)}`);
});

test('a batch whose chat did not open keeps its copies and can be started again', async t => {
  const {settings} = setup();
  const socket = process.env.TERN_DAEMON_SOCKET;
  // No Tern answers here, so opening a chat fails as it does when Tern is broken.
  process.env.TERN_DAEMON_SOCKET = '/nonexistent/tern.sock';
  t.after(() => (socket === undefined ? delete process.env.TERN_DAEMON_SOCKET : (process.env.TERN_DAEMON_SOCKET = socket)));
  await assert.rejects(startTask([ITEM], settings), /chat did not open/);
  await assert.rejects(startTask([ITEM], settings), /chat did not open/);
  const [task] = await readTasks(settings.folder);
  assert.equal(task.unopened, true);
  writeFileSync(join(task.folder, 'app/started.txt'), 'kept');
  const opened = [];
  await startTask([ITEM], settings, {open: async folder => opened.push(folder)});
  assert.deepEqual(opened, [task.folder]);
  assert.ok(existsSync(join(task.folder, 'app/started.txt')));
  assert.equal((await readTasks(settings.folder))[0].unopened, undefined);
  await assert.rejects(startTask([ITEM], settings, {open: false}), /already started/);
});

test('refuses a demos folder that git already uses, and a start that fails leaves no demos folder', async () => {
  const {dir, repo, commit, settings} = setup();
  mkdirSync(join(repo, 'demos'));
  commit('demos/basic.js');
  await assert.rejects(startTask([ITEM], {...settings, demos: join(repo, 'demos')}, {open: false}), /has files that are in git/);
  assert.ok(!existsSync(join(repo, 'demos/.gitignore')));
  await assert.rejects(startTask([ITEM], {...settings, repos: [join(dir, 'nowhere')], demos: join(dir, 'films')}, {open: false}));
  assert.ok(!existsSync(join(dir, 'films')));
});

test('says where the brief is when an unfinished batch has lost its copies', async () => {
  const {repo, settings} = setup();
  const second = {number: 21, text: 'Another', notes: []};
  const {folder} = await startTask([ITEM], settings, {open: false});
  git(repo, 'worktree', 'remove', join(folder, 'app'));
  for (const items of [[ITEM], [ITEM, second]]) {
    await assert.rejects(startTask(items, settings, {open: false}), error => error.message.includes(`still in ${join(folder, 'TASK.md')}. Move or delete ${folder}`));
  }
});
