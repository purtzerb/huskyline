import './setup.mjs';
import assert from 'node:assert/strict';
import {execFile, execFileSync, spawn} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {createSeen, listCopies} from '../src/copies.mjs';
import {createPageTimes, LIMIT, slowPagesIn} from '../src/page-times.mjs';
import {changedBy, createPatches} from '../src/pane-views.mjs';
import {askedByPane, faultOf} from '../src/smoke.mjs';
import {ROOT} from '../src/util.mjs';
import {createViews} from '../src/views.mjs';

const folderFor = t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'views-')));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 5}));
  return dir;
};
const until = async work => {
  for (let i = 0; i < 2000; i++) {
    if (await work()) return;
    await new Promise(done => setTimeout(done, 5));
  }
  throw new Error('It never came');
};
/** A source that answers when it is told to. */
const slow = () => {
  const waiting = [];
  const run = () => new Promise((done, fail) => waiting.push({done, fail}));
  return {run, waiting, answer: value => waiting.shift().done(value)};
};
const valueOf = answer => JSON.parse(answer.text);

test('a slow source holds up nobody: the last answer comes at once, one reading serves all, and the new one follows', async t => {
  const folder = folderFor(t);
  const source = slow();
  let time = 1_000_000;
  const make = () => createViews({folder, patience: 20, now: () => time, views: {work: {run: source.run, fresh: 1000, old: 60_000}}});
  let views = make();
  const first = [views.read('work'), views.read('work')];
  await until(() => source.waiting.length === 1);
  source.answer({n: 1});
  assert.deepEqual((await Promise.all(first)).map(valueOf), [{n: 1}, {n: 1}]);
  await until(() => existsSync(join(folder, 'work.json')));

  // After a restart, an hour later, with a source that never answers.
  time += 3_600_000;
  views = make();
  const began = performance.now();
  const kept = await views.read('work');
  assert.ok(performance.now() - began < LIMIT, 'at once');
  assert.deepEqual([valueOf(kept), kept.coming, kept.old], [{n: 1}, true, true]);
  await views.read('work');
  assert.equal(source.waiting.length, 1, 'still the one reading');
  source.answer({n: 2});
  await until(async () => !(await views.read('work')).coming);
  const now = await views.read('work');
  assert.deepEqual([valueOf(now), now.old, source.waiting.length], [{n: 2}, false, 0]);
});

test('what changes only when an answer was made is no news, and what changed under a reading is read again', async t => {
  const answers = [{now: 1, list: ['a']}, {now: 2, list: ['a']}, {now: 3, list: ['b']}];
  const views = createViews({folder: folderFor(t), views: {agents: {run: async () => answers.shift()}}});
  const revs = [];
  for (let i = 0; i < 3; i++) revs.push((await views.read('agents')).rev);
  assert.equal(revs[0], revs[1]);
  assert.notEqual(revs[1], revs[2]);

  const source = slow();
  const work = createViews({folder: folderFor(t), patience: 5, views: {work: {run: source.run}}});
  const read = work.read('work');
  await until(() => source.waiting.length);
  work.changed('work', known => known);
  source.answer({copies: ['gone', 'left']});
  await until(() => source.waiting.length);
  source.answer({copies: ['left']});
  assert.deepEqual(valueOf(await read), {copies: ['left']});
  // Put right by hand at once, while the long reading still runs.
  work.changed('work', () => ({copies: []}));
  assert.deepEqual(valueOf(await work.read('work')), {copies: []});
});

test('his own change is not answered with how it was before, and a failing source keeps what is known', async t => {
  const list = ['a'];
  let broken = false;
  const views = createViews({folder: folderFor(t), patience: 1, views: {todos: {run: async () => {
    await new Promise(done => setTimeout(done, 40));
    if (broken) throw new Error('offline');
    return [...list];
  }}}});
  t.mock.method(console, 'error', () => {});
  await views.read('todos');
  list.push('b');
  views.changed('todos');
  assert.deepEqual(valueOf(await views.read('todos')), ['a', 'b']);
  broken = true;
  list.push('c');
  views.changed('todos');
  const old = await views.read('todos');
  assert.deepEqual([valueOf(old), old.coming], [['a', 'b'], true], 'it says that this is not all');
  broken = false;
  await until(async () => valueOf(await views.read('todos')).length === 3);
  list.pop();
  await views.read('todos', {fresh: true});
  broken = true;
  await assert.rejects(views.read('todos', {fresh: true}), /offline/);
  assert.deepEqual(valueOf(await views.read('todos')), ['a', 'b']);
});

test('an answer the version before kept in another shape is read anew, not given', async t => {
  const folder = folderFor(t);
  const kept = shape => createViews({folder, views: {train: {shape, run: async () => ({shape})}}});
  await kept(1).read('train');
  await until(() => existsSync(join(folder, 'train.json')));
  assert.deepEqual(valueOf(await kept(1).read('train')), {shape: 1});
  assert.deepEqual(valueOf(await kept(2).read('train')), {shape: 2});
});

test('a reading he asks for begins after he asked', async t => {
  const given = [];
  const source = slow();
  const views = createViews({folder: folderFor(t), views: {train: {run: how => (given.push(how.fresh ?? false), source.run())}}});
  const first = views.read('train');
  await until(() => source.waiting.length);
  const asked = views.read('train', {fresh: true});
  await new Promise(done => setTimeout(done, 5));
  source.answer({n: 1});
  await until(() => source.waiting.length);
  source.answer({n: 2});
  assert.deepEqual([await first, await asked].map(valueOf), [{n: 2}, {n: 2}]);
  assert.deepEqual(given, [false, true]);
});

test('what nobody looks at is read rarely, and not on battery or while a release runs', async t => {
  let ran = 0;
  const state = {battery: true, busy: false, time: Date.now()};
  const views = createViews({folder: folderFor(t), battery: async () => state.battery, now: () => state.time, busy: async ({first}) => state.busy === 'release' || (!first && state.busy), views: {brief: {run: async () => ({ran: ++ran}), idle: 60_000}, agents: {run: async () => ({ran: ++ran}), fresh: 0}}});
  t.mock.timers.enable({apis: ['setInterval']});
  await views.start();
  Object.assign(state, {battery: false, busy: 'release'});
  await views.start();
  assert.equal(ran, 0);
  // What was never read has nothing to show, so it does not wait until the Mac is quiet.
  state.busy = 'load';
  await views.start();
  assert.equal(ran, 2);
  state.time += 60_000;
  await views.start();
  assert.equal(ran, 2);
  state.busy = false;
  await views.start();
  await views.start();
  assert.equal(ran, 3);
  await views.read('agents', {quiet: true});
  assert.equal(ran, 3, 'read ahead with what is known');
});

test('the pane is given the chat list as it is after one was archived and brought back', () => {
  const patches = createPatches();
  const work = {chats: [{id: 'a', at: 2}, {id: 'b', at: 1}], copies: [{path: '/x'}], tasks: []};
  const without = patches.chatArchive({id: 'a'}, work);
  assert.deepEqual(without.chats.map(c => c.id), ['b']);
  assert.deepEqual(patches.chatRestore({id: 'a'}, without).chats, work.chats);
  assert.deepEqual(patches.copyRemove({path: '/x'}, work).copies, []);
  assert.deepEqual(changedBy('needs/answer'), ['needs', 'workView', 'ready', 'requests']);
  assert.deepEqual(changedBy('requests/top'), ['requests', 'ideas']);
  assert.deepEqual(changedBy('needs'), []);
});

test('health names a page that got slow, and not one slow moment', async t => {
  const folder = folderFor(t);
  const noted = [];
  t.mock.timers.enable({apis: ['setTimeout']});
  const times = createPageTimes({folder, log: line => noted.push(line)});
  for (const ms of [20, 30, 900, 25, 40]) await times.answered('needs', ms);
  for (const ms of [2300, 2500, 90, 2400, 2600]) await times.first(`today:${ms}`);
  await times.first('nothing of the kind\n');
  assert.equal(noted[0], 'Pane: today showed its first content after 2300 ms');
  assert.equal(noted.length, 5);
  t.mock.timers.tick(60_000);
  t.mock.timers.reset();
  await until(() => existsSync(join(folder, 'page-times.json')));
  const [problem, ...more] = await slowPagesIn(folder);
  assert.match(problem.text, /today takes 2400 ms/);
  assert.doesNotMatch(problem.text, /needs/);
  assert.equal(more.length, 0);
});

const git = (repo, ...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {encoding: 'utf8', stdio: 'pipe'}).trim();
const repoIn = (dir, branches) => {
  const repo = join(dir, 'shop');
  mkdirSync(repo, {recursive: true});
  git(repo, 'init', '-qb', 'main');
  writeFileSync(join(repo, 'one.txt'), 'one');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'One');
  for (let i = 0; i < branches; i++) {
    git(repo, 'worktree', 'add', '-q', '-b', `task/t${i}`, join(dir, 'copies', `t${i}`));
    if (i % 2) git(join(dir, 'copies', `t${i}`), 'commit', '-q', '--allow-empty', '-m', `Change ${i}`);
  }
  return repo;
};

test('a copy is read again once something was committed, staged or merged there, and else is known', async t => {
  const dir = folderFor(t);
  const repo = repoIn(dir, 2);
  const repos = [{path: repo, area: 'Shop', live: undefined}];
  const seen = createSeen(join(dir, 'data'));
  const plain = list => list.map(c => [c.name, c.subject, c.dirty, c.ahead]);
  const first = await listCopies(repos, [], {seen});
  assert.deepEqual(plain(first), plain(await listCopies(repos, [])));
  assert.deepEqual(first, await listCopies(repos, [], {seen: createSeen(join(dir, 'data'))}), 'the same from the disk');
  writeFileSync(join(dir, 'copies/t0/new.txt'), 'new');
  git(join(dir, 'copies/t0'), 'add', '.');
  assert.deepEqual(plain(await listCopies(repos, [], {seen}))[0], ['t0', 'One', 1, 0]);
  git(repo, 'merge', '-q', '--ff-only', 'task/t1');
  assert.deepEqual(plain(await listCopies(repos, [], {seen}))[1], ['t1', 'Change 1', 0, 0]);
  // Removing never goes by what was known.
  assert.equal((await listCopies(repos, [], {only: join(dir, 'copies/t0')})).length, 1);
});

const freePort = () => new Promise(done => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(() => done(port));
  });
});
const LEAD = '00000000-0000-4000-8000-000000000001';
/** A home with far more in it than Kim has: 500 agents, 2,000 todos, 100 branches, each in a copy of its own. */
const bigHome = (t, {agents = 500, todos = 2000, branches = 100} = {}) => {
  const home = folderFor(t);
  const [data, lead] = [join(home, 'data'), join(home, 'lead')];
  for (const folder of [join(data, 'views'), lead, join(home, '.local/bin')]) mkdirSync(folder, {recursive: true});
  const at = ago => new Date(Date.now() - ago).toISOString();
  const sessions = join(home, '.omp/agent/sessions', '-lead');
  mkdirSync(join(sessions, `2030_${LEAD}`), {recursive: true});
  const lines = entries => entries.map(e => `${JSON.stringify(e)}\n`).join('');
  writeFileSync(join(sessions, `2030_${LEAD}.jsonl`), lines([{type: 'session', id: LEAD, cwd: lead, timestamp: at(7_200_000)}]));
  for (let i = 0; i < agents; i++) writeFileSync(join(sessions, `2030_${LEAD}`, `Agent${i}.jsonl`), lines([
    {type: 'session', id: `agent-${i}`, cwd: lead, timestamp: at(3_600_000)},
    {type: 'session_init', task: `# Target\nMake part ${i} of the shop faster.`, context: '', agent: 'task', timestamp: at(3_600_000)},
    ...Array.from({length: 40}, (_, n) => ({type: 'message', timestamp: at(60_000 * (41 - n)), message: {role: 'assistant', content: [{type: 'text', text: `Step ${n}. ${'What was found there. '.repeat(20)}`}], stopReason: 'stop'}})),
  ]));
  writeFileSync(join(home, 'todo.txt'), `==== NOW ====\n${Array.from({length: todos}, (_, i) => `${i + 1}. -[${i % 3 ? '' : 'x'}] A thing to do, number ${i + 1}\n    with a line about it`).join('\n')}\n`);
  const repo = repoIn(home, branches);
  writeFileSync(join(home, 'config.json'), JSON.stringify({areas: [{name: 'Shop', todo: join(home, 'todo.txt'), addTo: 'NOW', folders: [home], repos: [repo], branches: [{name: 'Shop', repo, live: 'main', next: 'main'}]}], features: {cleanup: true, data: true, map: true, memory: true, printer: true}}));
  writeFileSync(join(home, '.local/bin/omp'), `#!/bin/sh\ncase "$1" in session) echo '{"held":["${LEAD}"]}';; *) echo '{"reports":[],"entries":[]}';; esac\n`, {mode: 0o755});
  // What was known before the restart is as big.
  writeFileSync(join(data, 'views/agents.json'), JSON.stringify({at: Date.now() - 3_600_000, value: {agents: Array.from({length: agents}, (_, i) => ({id: `a${i}`, name: `Agent ${i}`, goal: 'x'.repeat(300), state: 'working'}))}}));
  writeFileSync(join(data, 'last-tidy.json'), JSON.stringify({at: Date.now(), copies: [], testRuns: 0, chats: [], problems: []}));
  const env = {
    PATH: process.env.PATH, HOME: home, USER: 'test', TMPDIR: process.env.TMPDIR, HUSKYLINE_ENDS_WITH: process.env.HUSKYLINE_ENDS_WITH, HUSKYLINE_DATA: data, HUSKYLINE_CONFIG: join(home, 'config.json'), HUSKYLINE_TASKS: join(home, 'tasks'), HUSKYLINE_LEAD: lead,
    HUSKYLINE_TERN: '/usr/bin/false', TERN_CONFIG_DIR: join(home, 'tern'),
  };
  return {home, data, env};
};
const huskyline = (env, root, ...args) => promisify(execFile)(process.execPath, [join(root, 'src/cli.mjs'), ...args], {env, cwd: env.HOME, timeout: 180_000, maxBuffer: 1 << 24}).then(({stdout}) => ({ok: true, out: stdout}), error => ({ok: false, out: `${error.stdout}\n${error.stderr}`}));

test(`with 500 agents, 2,000 todos and 100 branches every view of the pane answers within ${LIMIT} ms`, {timeout: 200_000}, async t => {
  const {data, env} = bigHome(t);
  const before = readdirSync(data);
  const {ok, out} = await huskyline({...env, HUSKYLINE_PORT: '1'}, ROOT, 'smoke', '{"seconds":170}');
  assert.ok(ok, out);
  const {views} = JSON.parse(out);
  const asked = Object.keys(askedByPane(readFileSync(join(ROOT, 'tern/panes/server.luau'), 'utf8')));
  for (const name of [...asked.filter(n => !['todoDetails', 'ideaOne', 'agentView', 'workOne', 'releaseOne'].includes(n)), 'ready']) assert.ok(views[name].again <= LIMIT, `${name}: ${out}`);
  assert.ok(views.agents.atStart <= LIMIT, 'right after the start');
  assert.ok(views.agents.bytes > 50_000 && views.todos.bytes > 200_000, 'it was as big as said');
  assert.deepEqual(readdirSync(data), before, 'the real data is untouched');
  assert.deepEqual(readdirSync(env.HOME).filter(n => n.includes('smoke')), [], 'and no copy of it is left');
});

/** The views the pane asks for, by the way it asks for them. */
const VIEWS = Object.keys(askedByPane(readFileSync(join(ROOT, 'tern/panes/server.luau'), 'utf8'))).filter(n => !['todoDetails', 'ideaOne', 'agentView', 'workOne', 'releaseOne'].includes(n));

test('a server that was ended and started again answers every view at once, while no source answers yet', {timeout: 150_000}, async t => {
  const {home, data, env: base} = bigHome(t, {agents: 50, todos: 200, branches: 10});
  rmSync(join(data, 'views'), {recursive: true});
  const env = {...base, HUSKYLINE_PORT: String(await freePort())};
  let server;
  t.after(() => server.kill('SIGKILL'));
  const ask = async name => {
    const began = performance.now();
    const res = await fetch(`http://127.0.0.1:${env.HUSKYLINE_PORT}/api/${name}`, {method: 'POST', headers: {'content-type': 'application/json', 'x-pane': 'look'}, body: '{}'});
    const text = await res.text();
    assert.equal(res.status, 200, `${name}: ${text}`);
    return {text, rev: res.headers.get('x-rev'), ms: performance.now() - began};
  };
  const start = async more => {
    server = spawn(process.execPath, [join(ROOT, 'src/server.mjs')], {env: {...env, ...more}, stdio: 'ignore'});
    await until(() => ask('version').then(() => true, () => false));
  };
  await start();
  const before = Object.fromEntries(await Promise.all(VIEWS.map(async name => [name, await ask(name)])));
  // These two are read anew each time.
  const kept = VIEWS.filter(name => !['tasks', 'tabStarts'].includes(name));
  await until(() => kept.every(name => existsSync(join(data, `views/${name}.json`))));
  const gone = new Promise(done => server.on('exit', done));
  server.kill('SIGTERM');
  await gone;

  // Git, omp and all else hang now, as on a Mac with too much to do.
  const stuck = join(home, 'stuck');
  mkdirSync(stuck);
  for (const file of [join(stuck, 'git'), join(stuck, 'ps'), join(home, '.local/bin/omp')]) writeFileSync(file, '#!/bin/sh\nexec sleep 20\n', {mode: 0o755});
  await start({PATH: `${stuck}:${env.PATH}`});
  for (const name of kept) {
    const tries = [await ask(name), await ask(name), await ask(name)];
    assert.ok(Math.min(...tries.map(a => a.ms)) <= LIMIT, `${name}: ${tries.map(a => a.ms)}`);
    if (['work', 'train', 'workView', 'agents', 'brief', 'plansView'].includes(name)) assert.equal(tries[0].text, before[name].text, name);
  }
});

test('a view that is only slow is named and keeps nothing back, and the check ends in time', {timeout: 60_000}, async t => {
  const {home, env} = bigHome(t, {agents: 1, todos: 1, branches: 1});
  writeFileSync(join(home, '.local/bin/omp'), '#!/bin/sh\nexec sleep 60\n', {mode: 0o755});
  const began = Date.now();
  const {ok, out} = await huskyline({...env, HUSKYLINE_PORT: '1'}, ROOT, 'smoke', '{"seconds":20}');
  assert.ok(ok, out);
  assert.ok(Date.now() - began < 27_000, `${Date.now() - began} ms`);
  const {slow, problems} = JSON.parse(out);
  assert.equal(problems, undefined);
  assert.match(slow.join('\n'), /plansView: (?:not read in time|omp took longer)/);
});

test('a check that is ended in the middle leaves no server and no copy of the data', {timeout: 60_000}, async t => {
  const {home, env} = bigHome(t, {agents: 1, todos: 1, branches: 1});
  // It never answers, so the check is still at it.
  writeFileSync(join(home, '.local/bin/omp'), '#!/bin/sh\nexec sleep 30\n', {mode: 0o755});
  const copies = () => readdirSync(home).filter(n => n.includes('-smoke-'));
  const servers = name => execFileSync('/bin/ps', ['-Eww', '-ax', '-o', 'pid=,command='], {encoding: 'utf8', maxBuffer: 1 << 26}).split('\n').filter(l => l.includes('src/server.mjs') && l.includes(name));
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const check = spawn(process.execPath, [join(ROOT, 'src/cli.mjs'), 'smoke'], {env: {...env, HUSKYLINE_PORT: '1'}, stdio: 'ignore'});
    const ended = new Promise(done => check.on('exit', done));
    await until(() => copies().length === 1 && servers(copies()[0]).length === 1 && existsSync(join(home, copies()[0], 'smoke.log')));
    const [name] = copies();
    // Its server is up, and looks whether it is still wanted.
    await new Promise(done => setTimeout(done, 1500));
    check.kill(signal);
    await ended;
    await until(() => !copies().length && !servers(name).length);
  }
});

test('two parts that do not fit together keep the server that runs', {timeout: 120_000}, async t => {
  const {home, env: base} = bigHome(t, {agents: 2, todos: 2, branches: 1});
  const env = {...base, HUSKYLINE_PORT: String(await freePort())};
  const root = join(home, 'huskyline');
  for (const folder of ['src', 'tern', 'web', 'lead'].filter(f => existsSync(join(ROOT, f)))) cpSync(join(ROOT, folder), join(root, folder), {recursive: true});
  symlinkSync(join(ROOT, 'package.json'), join(root, 'package.json'));
  const server = spawn(process.execPath, [join(root, 'src/server.mjs')], {env, stdio: 'ignore'});
  let started = server.pid;
  t.after(() => started && process.kill(started, 'SIGKILL'));
  const pid = async () => fetch(`http://127.0.0.1:${env.HUSKYLINE_PORT}/api/version`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'}).then(r => r.json()).then(v => v.pid, () => null);
  await until(async () => (await pid()) === started);

  const file = join(root, 'src/server.mjs');
  const whole = readFileSync(file, 'utf8');
  // As it once was: every test of each part passed, and the page stayed empty.
  const broken = whole.replace('createAiPlans({agents: async () => (await agents.list()).agents', 'createAiPlans({agents: () => agents.list()');
  assert.notEqual(broken, whole);
  writeFileSync(file, broken);
  const refused = await huskyline(env, root, 'restart');
  assert.equal(refused.ok, false);
  assert.match(refused.out, /Not restarted.*\n- plansView: .*is not a function/);
  assert.equal(await pid(), started);

  writeFileSync(file, whole);
  const done = await huskyline(env, root, 'restart');
  assert.ok(done.ok, done.out);
  started = await pid();
  assert.notEqual(started, server.pid);
});

test('an answer without its parts, or without what was there a moment ago, is a fault', () => {
  assert.match(faultOf('work', ['chats', 'copies'], {chats: []}), /without copies/);
  assert.match(faultOf('work', ['chats', 'copies'], {chats: [], copies: [1]}, {chats: [1], copies: [1]}), /no chats/);
  assert.equal(faultOf('needs', ['open'], {open: []}, {open: [1]}), null);
  assert.match(faultOf('agents', ['agents'], null), /no answer/);
});
