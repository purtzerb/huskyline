import './setup.mjs';
import assert from 'node:assert/strict';
import {execFile, execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {geminiRefusal} from '../src/gemini-guard.mjs';
import {mergeLimits} from '../src/machine-probe.mjs';
import {closedAround, createGemini, jobTitle, plainLinks, readGemini} from '../src/gemini.mjs';

const FAKE = fileURLToPath(new URL('fixtures/fake-agy.mjs', import.meta.url));
const GUARD = fileURLToPath(new URL('../src/gemini-guard.mjs', import.meta.url));
const made = [];
after(() => Promise.all(made.map(f => rm(f, {recursive: true, force: true}))));

const world = async (fake = {limits: [{remaining_fraction: 0.8}]}, options = {}) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'huskyline-gemini-')));
  made.push(root);
  const tree = join(root, 'tree');
  await mkdir(tree);
  execFileSync('git', ['init', '-q', tree]);
  await writeFile(join(root, 'fake.json'), JSON.stringify(fake));
  await symlink(FAKE, join(root, 'agy'));
  const records = join(root, 'records');
  const hooks = join(root, 'config/hooks.json');
  const own = join(root, 'settings.json');
  const gemini = createGemini({agy: join(root, 'agy'), records, hooks, own, ...options});
  const ran = async () => JSON.parse(await readFile(join(root, 'ran.json'), 'utf8'));
  return {root, tree, records, hooks, own, ran, run: given => gemini({kind: 'review', folder: tree, task: 'Check a.js', ...given})};
};

test('returns the answer, keeps other hooks, passes no keys along and leaves a record', async () => {
  const w = await world();
  await mkdir(join(w.root, 'config'));
  await writeFile(w.hooks, JSON.stringify({mine: {Stop: []}}));
  process.env.GEMINI_API_KEY = 'not-to-be-passed';
  const out = await w.run().finally(() => delete process.env.GEMINI_API_KEY);
  assert.equal(out.ok, true);
  assert.match(out.report, /a\.js line 3/);
  const {args, env} = await w.ran();
  assert.equal(env.GEMINI_API_KEY, undefined);
  assert.ok(!args.includes('--dangerously-skip-permissions') && !args.includes('accept-edits'));
  assert.deepEqual(Object.keys(JSON.parse(await readFile(w.hooks, 'utf8'))), ['mine', 'huskyline-guard']);
  const [record] = await readGemini(w.records, Date.now());
  assert.deepEqual([record.state, record.tokens], ['finished', 1200]);
});

test('starts nothing when little is left, the amount is unreadable or nobody signed in', async () => {
  for (const [limits, said] of [[[{remaining_fraction: 0.8}, {remaining_fraction: 0.1}], /10% left/], [[{reset_time: 'later'}], /0% left/], [[], /No Gemini limit/], [null, /not signed in/]]) {
    const w = await world({limits});
    await assert.rejects(w.run(), said);
    await assert.rejects(w.ran(), /ENOENT/);
  }
});

test('a Claude model is held to its own allowance, and nothing starts while telemetry is on', async () => {
  // The fake gives Gemini all it has and the Claude and GPT group nothing.
  const w = await world({limits: [{remaining_fraction: 1}]});
  await assert.rejects(w.run({model: 'claude-sonnet-5-5-high'}), /Claude and GPT has 0% left/);
  await writeFile(w.own, JSON.stringify({enableTelemetry: true}));
  await assert.rejects(w.run(), /Telemetry is switched on/);
  await assert.rejects(w.ran(), /ENOENT/);
});

test('stops after the time limit and says so', async () => {
  const w = await world({limits: [{remaining_fraction: 1}], hang: true}, {minute: 200});
  const out = await w.run({minutes: 2});
  assert.equal(out.ok, false);
  assert.match(out.report, /stopped after 2 min/);
  assert.equal((await readGemini(w.records, Date.now()))[0].state, 'failed');
});

test('does not call a run good whose tool calls the guard never saw', async () => {
  const w = await world({limits: [{remaining_fraction: 1}], unguarded: true});
  assert.match((await w.run()).report, /guard did not run/);
});

test('the hook keeps a job in its folder, its sandbox and away from secrets', async () => {
  const w = await world();
  await writeFile(join(w.tree, '.env'), 'API_KEY=abc\n');
  await symlink(w.root, join(w.tree, 'out'));
  const call = (name, args, kind = 'review') => geminiRefusal({toolCall: {name, args}, cwd: w.tree}, {folder: w.tree, kind});
  for (const [name, args, kind] of [['read_file', {Path: '.env'}], ['read_file', {Path: join(w.root, 'fake.json')}], ['read_file', {Path: 'out/fake.json'}], ['write_file', {Path: 'a.js'}],
    ['run_command', {CommandLine: 'cat .env'}], ['run_command', {CommandLine: 'npm test', BypassSandbox: true}], ['call_mcp_tool', {}], ['grep_search', {Query: 'x'}], ['invoke_subagent', {}], ['read_file', {}], ['write_file', {TargetFile: '/etc/x'}, 'build'],
    ['run_command', {Command: 'ls'}], ['write_file', {Path: '.git/hooks/pre-commit'}, 'build'], ['edit_file', {Path: '.GIT'}, 'build'], ['manage_task', {Action: 'send_input'}]]) assert.ok(await call(name, args, kind), `${name} ${JSON.stringify(args)}`);
  assert.equal(await call('write_file', {Path: 'new/a.js'}, 'build'), null);
  assert.equal(await call('run_command', {CommandLine: 'npm test'}), null);
});

test('the hook answers deny, not an error, when it cannot read the call', async () => {
  const out = await new Promise(done => execFile(process.execPath, [GUARD], (error, stdout) => done({error, stdout})).stdin.end('not json'));
  assert.equal(out.error, null);
  assert.equal(JSON.parse(out.stdout).decision, 'deny');
});

test('notes what the job took of each limit', async () => {
  const w = await world({limits: [{window: 'weekly', remaining_fraction: 0.8}, {window: '5h', remaining_fraction: 0.5}], cost: 0.02});
  assert.match((await w.run()).report, /Used 2% of the week, 2% of 5h/);
  assert.deepEqual(JSON.parse(await readFile(join(w.records, 'used.jsonl'), 'utf8')).used, {weekly: 2, '5h': 2});
});

test('a review in a worktree may read the history outside it and write only where tools keep scratch files', async () => {
  const w = await world();
  const main = join(w.root, 'main');
  execFileSync('git', ['init', '-q', main]);
  execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one']);
  const tree = join(w.root, 'worktree');
  execFileSync('git', ['-C', main, 'worktree', 'add', '-q', tree]);
  await mkdir(join(tree, 'node_modules'));
  await w.run({folder: tree});
  const {args} = await w.ran();
  const {allow} = JSON.parse(args[args.indexOf('--settings') + 1]).permissions;
  assert.ok(allow.includes(`read_file(${join(main, '.git')})`));
  assert.ok(allow.includes(`write_file(${join(tree, 'node_modules/.vite-temp')})`));
  assert.ok(!allow.includes(`write_file(${tree})`) && !allow.includes(`write_file(${join(main, '.git')})`));
  execFileSync('git', ['-C', main, 'remote', 'add', 'origin', 'https://me:hunter2@example.com/x.git']);
  await assert.rejects(w.run({folder: tree}), /holds a saved login/);
  execFileSync('git', ['-C', main, 'remote', 'set-url', 'origin', 'https://ghp_abc@example.com/x.git']);
  await assert.rejects(w.run({folder: main}), /holds a saved login/);
});

test('names files as path:line instead of file addresses', () => {
  const root = '/w/tree';
  for (const [from, to] of [
    ['[transactions.ts](file:///w/tree/src/a/transactions.ts#L42-L46)', 'src/a/transactions.ts:42-46'],
    ['see [the guard](file:///w/tree/src/g.ts#L7) here', 'see the guard (src/g.ts:7) here'],
    ['file:///w/tree/100%.md', '100%.md'],
    ['`file:///w/tree/My%20x.md` and file:///other/y.js#L3', '`My x.md` and /other/y.js:3'],
  ]) assert.equal(plainLinks(from, root), to);
});

test('a job whose `huskyline` is gone is failed and nobody was told; its scratch folders do not stay', async () => {
  const w = await world();
  await w.run();
  assert.deepEqual((await readdir(w.tree)).sort(), ['.git']);
  const gone = {id: 'gemini-x', state: 'working', pid: 2 ** 22, deadline: Date.now() + 60_000};
  await writeFile(join(w.records, 'gemini-x.json'), JSON.stringify(gone));
  const found = (await readGemini(w.records, Date.now())).find(r => r.id === 'gemini-x');
  assert.deepEqual([found.state, found.unheard], ['failed', true]);
});

test('one source of limits that could not be read keeps its last reading', () => {
  const last = [{id: 'kim 5 Hour', used: 1}, {id: 'Antigravity Gemini 5h', used: 2}];
  assert.deepEqual(mergeLimits([{id: 'Antigravity Gemini 5h', used: 3}], last).map(l => l.used), [3, 1]);
});

test('the hook follows a link that points nowhere yet, and `..` behind a link', async () => {
  const w = await world();
  await mkdir(join(w.root, 'other/dir'), {recursive: true});
  await symlink(join(w.root, 'other/new.txt'), join(w.tree, 'dangling'));
  await symlink(join(w.root, 'other/dir'), join(w.tree, 'away'));
  for (const Path of ['dangling', 'away/../x.txt', `${w.tree}/away/../x.txt`]) {
    assert.match(await geminiRefusal({toolCall: {name: 'write_file', args: {Path}}, cwd: w.tree}, {folder: w.tree, kind: 'build'}) ?? '', /Only files inside/, Path);
  }
});

test('the hook looks for secrets where a path leads, also before an edit', async () => {
  const w = await world();
  await writeFile(join(w.tree, '.env'), 'API_KEY=made-up\n');
  await writeFile(join(w.tree, 'credentials.json'), '{}');
  await symlink('.env', join(w.tree, 'notes.txt'));
  await symlink('credentials.json', join(w.tree, 'plain.txt'));
  const call = (name, Path, job) => geminiRefusal({toolCall: {name, args: {Path}}, cwd: w.tree}, job);
  const build = {folder: w.tree, kind: 'build'};
  for (const [name, Path, job] of [['read_file', 'notes.txt', null], ['edit_file', '.env', null], ['read_file', 'plain.txt', build], ['edit_file', 'credentials.json', build]]) {
    assert.match(await call(name, Path, job) ?? '', /passwords or keys/, `${name} ${Path}`);
  }
});

test('what lies around a job in the shared cache and temp folders is closed, the way to it is not', async () => {
  const w = await world();
  const cache = join(w.root, 'cache');
  for (const f of ['tasks/mine', 'tasks/theirs', 'data', 'prisma']) await mkdir(join(cache, f), {recursive: true});
  assert.deepEqual((await closedAround([join(cache, 'tasks/mine')], [cache])).sort(), [join(cache, 'data'), join(cache, 'tasks/theirs')]);

  // Folders that lie on another volume, with links there and back.
  const volume = join(w.root, 'volume');
  for (const f of ['rooms/mine', 'rooms/theirs']) await mkdir(join(volume, f), {recursive: true});
  await mkdir(join(cache, 'rooms.main/old'), {recursive: true});
  await symlink(join(volume, 'rooms'), join(cache, 'rooms'));
  await symlink(join(cache, 'rooms.main/old'), join(volume, 'rooms/old'));
  const around = async kept => (await closedAround([kept], [cache, volume])).filter(p => p.includes('rooms')).sort();
  assert.deepEqual(await around(join(volume, 'rooms/mine')), [join(cache, 'rooms.main'), join(volume, 'rooms/theirs')]);
  assert.deepEqual(await around(join(cache, 'rooms.main/old')), [join(volume, 'rooms')]);
});

test('the hook refuses paths that only look as if they were inside the folder', async () => {
  const w = await world();
  for (const Path of ['~/.ssh/config', '~', 'file:///etc/hosts']) {
    assert.match(await geminiRefusal({toolCall: {name: 'read_file', args: {Path}}, cwd: w.tree}, {folder: w.tree, kind: 'review'}) ?? '', /plain path/, Path);
  }
});

test('a borrowed `node_modules` may be read and not written', async () => {
  const w = await world();
  const lent = join(w.root, 'lender/node_modules');
  await mkdir(lent, {recursive: true});
  await symlink(lent, join(w.tree, 'node_modules'));
  await w.run({kind: 'build'});
  const {args} = await w.ran();
  const {allow, deny} = JSON.parse(args[args.indexOf('--settings') + 1]).permissions;
  assert.ok(allow.includes(`read_file(${lent})`) && deny.includes(`write_file(${lent})`));
});

test('a job is shown by its title, or by what it is about', () => {
  assert.equal(jobTitle({title: 'Check the release', task: 'Review only, change nothing. The diff'}), 'Check the release');
  assert.equal(jobTitle({task: 'Review only, change nothing. The diff goes live tonight.'}), 'The diff goes live tonight.');
  assert.equal(jobTitle({task: 'Change nothing but the title.'}), 'Change nothing but the title.');
  assert.equal(jobTitle({task: 'Review only, change nothing.'}), 'Review only, change nothing.');
});
