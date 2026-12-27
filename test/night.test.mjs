import './setup.mjs';
// The paid plans as Kim reads them, which model takes a job, and the night shift with a real git repo.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {classify, createAdvice, createLedger} from '../src/advice.mjs';
import {createAiPlans, pickModel, readBench} from '../src/ai-plans.mjs';
import {createNight} from '../src/night.mjs';

const HOUR = 3_600_000;
const NOON = new Date('2026-12-25T12:00:00').getTime();
const limit = (id, used, resetsIn, hours = 168) => ({id, amount: {used, unit: 'percent'}, window: {durationMs: hours * HOUR, resetsAt: NOON + resetsIn * HOUR}});
const report = (provider, email, limits, resetCredits) => ({provider, limits, metadata: {email}, resetCredits});
const config = {
  approved: ['google-ai-ultra/gemini-4-neon', 'anthropic/claude-haiku-5-5', 'xai-oauth/grok-4.7'],
  fits: {read: ['google-ai-ultra/gemini-4-neon', 'anthropic/claude-haiku-5-5'], research: ['xai-oauth/grok-4.7', 'anthropic/claude-haiku-5-5']},
};
const bench = {tasks: {}, models: {}};

const plansOf = (usage, running = []) => createAiPlans({
  usage: async () => JSON.stringify({reports: usage}),
  history: async () => JSON.stringify({entries: []}),
  agents: async () => running,
  models: async () => config,
  names: async () => ({'orbitworks.com': 'ORB'}),
  bench: async () => bench,
  antigravity: async () => [],
  now: () => NOON,
});

test('plans: the verdict names what would go unused, and a lapsing reset is not called worth using', async () => {
  const expiry = new Date(NOON + 20 * HOUR).toISOString();
  const view = await plansOf([
    report('anthropic', 'kim@orb.test', [limit('anthropic:7d', 10, 100), limit('anthropic:7d:fable', 100, 100)]),
    report('xai-oauth', 'kim@lantern.test', [limit('xai-oauth:credits:1w', 40, 3), limit('xai-oauth:product:api:1w', 99, 3)]),
    report('openai-codex', 'kim@example.com', [limit('openai-codex:primary', 0, 600, 720)], {availableCount: 1, credits: [{status: 'available', expiresAt: expiry}]}),
  ], [{kind: 'agent', state: 'working', maker: 'Claude', name: 'x', goal: 'Making the map faster'}]).view();
  assert.match(view.verdict.text, /^All fine\. Grok starts over 3 PM, 59% would go unused\.$/);
  const [claude, grok, openai] = view.makers;
  assert.deepEqual([claude.accounts[0].left, grok.accounts[0].left], [90, 60]);
  assert.deepEqual(claude.using, ['Making the map faster']);
  assert.equal(openai.accounts[0].resets, '1 spare refill, gone tomorrow 8 AM: not needed');
  assert.equal(grok.accounts[0].who, undefined);
});

test('plans: a maker with every account used up is said first', async () => {
  const view = await plansOf([report('xai-oauth', 'a@x.com', [limit('w', 100, 5)]), report('anthropic', 'b@x.com', [limit('w', 1, 5)])]).view();
  assert.deepEqual(view.verdict, {text: 'All fine. Grok is used up until 5 PM. The other plans cover it.', tone: 'good'});
});

test('plans: Antigravity keeps its two allowances apart, and what runs through agy is never advised to the task tool', async () => {
  const view = await createAiPlans({
    usage: async () => JSON.stringify({reports: []}),
    history: async () => JSON.stringify({entries: []}),
    agents: async () => [{id: 'gemini-x', kind: 'agent', state: 'working', maker: 'Claude', name: 'Antigravity Claude review', goal: 'Reviewing the map'}],
    antigravity: async () => [{group: 'Gemini Models', window: 'weekly', percent: 99, resetsAt: NOON + 24 * HOUR}, {group: 'Gemini Models', window: '5h', percent: 9, resetsAt: NOON + HOUR}, {group: 'Claude and GPT models', window: 'weekly', percent: 100}],
    names: async () => ({}),
    now: () => NOON,
  }).view();
  const [agy] = view.makers;
  assert.deepEqual([agy.name, agy.using], ['Antigravity', ['Reviewing the map']]);
  assert.deepEqual(agy.accounts.map(a => [a.who, a.left, a.startsOver, a.short]), [['Gemini', 99, 'tomorrow 12 PM', 'Stops for a while soon: 9% left until 1 PM.'], ['Claude and GPT', 100, undefined, undefined]]);
  const rules = {approved: ['agy/claude-sonnet-5-5-high', 'anthropic/claude-haiku-5-5'], fits: {build: ['anthropic/claude-haiku-5-5', 'agy/claude-sonnet-5-5-high']}};
  const ask = request => pickModel(request, {accounts: [{maker: 'agy-claude', left: 100, resetsAt: NOON + 5 * HOUR}], config: rules, bench, now: NOON}).model;
  assert.deepEqual([ask({kind: 'build'}), ask({kind: 'build', orderable: true}), ask({kind: 'build', private: true})], ['agy/claude-sonnet-5-5-high', 'anthropic/claude-haiku-5-5', 'anthropic/claude-haiku-5-5']);
});

test('planFor: a full percent of a small allowance weighs less than a little of a large one', () => {
  const rules = {approved: ['google-ai-ultra/gemini-4-neon', 'agy/gemini-4-neon-high'], fits: {read: ['google-ai-ultra/gemini-4-neon', 'agy/gemini-4-neon-high']}, room: {gemini: 8, 'agy-gemini': 170}};
  const accounts = [{maker: 'gemini', left: 90, resetsAt: NOON + 24 * HOUR}, {maker: 'agy-gemini', left: 50, resetsAt: NOON + 24 * HOUR}];
  const picked = pickModel({kind: 'read'}, {accounts, config: rules, bench, now: NOON});
  assert.deepEqual([picked.model, picked.jobsLeft], ['agy/gemini-4-neon-high', 85]);
});

test('planFor: the plan that starts over soonest, and nothing private to Gemini or Grok', () => {
  const accounts = [{maker: 'gemini', left: 50, resetsAt: NOON + 200 * HOUR}, {maker: 'claude', left: 90, resetsAt: NOON + 100 * HOUR}, {maker: 'grok', left: 90, resetsAt: NOON + 5 * HOUR}];
  const ask = (request, list = accounts) => pickModel(request, {accounts: list, config, bench, now: NOON});
  assert.equal(ask({kind: 'read'}).model, 'anthropic/claude-haiku-5-5');
  assert.equal(ask({kind: 'research'}).model, 'xai-oauth/grok-4.7');
  assert.equal(ask({kind: 'research', private: true}).model, 'anthropic/claude-haiku-5-5');
  assert.match(ask({kind: 'research', private: true}, [{maker: 'claude', left: 0, blockedUntil: NOON + HOUR}]).wait, /used up until 1 PM/);
});

test('planFor: a slightly worse model with a lot about to start over wins; critical work goes to the best, with another maker', () => {
  const rules = {
    approved: ['anthropic/claude-opus-5-6', 'anthropic/claude-sonnet-5-6', 'xai-oauth/grok-4.7', 'google-ai-ultra/gemini-4-carbon'],
    fits: {build: ['anthropic/claude-sonnet-5-6', 'xai-oauth/grok-4.7'], critical: ['anthropic/claude-opus-5-6'], 'review:hard': ['google-ai-ultra/gemini-4-carbon']},
    bars: {build: 10},
    reserve: {claude: 15},
    tiers: {'xai-oauth/grok-4.7': 2, 'anthropic/claude-sonnet-5-6': 2, 'anthropic/claude-opus-5-6': 3},
  };
  const measured = points => ({'a-bug': points, 'a-payment': points});
  const scores = {tasks: {'a-bug': {kind: 'bug', long: false}, 'a-payment': {kind: 'money', long: false}}, models: {'anthropic/claude-opus-5-6': measured(95), 'anthropic/claude-sonnet-5-6': measured(90), 'xai-oauth/grok-4.7': measured(86)}};
  const accounts = [{maker: 'claude', left: 90, unused: 80, resetsAt: NOON + 100 * HOUR}, {maker: 'grok', left: 45, unused: 42, resetsAt: NOON + 3 * HOUR}, {maker: 'gemini', left: 50, resetsAt: NOON + 500 * HOUR}];
  const ask = (request, more = {}) => pickModel(request, {accounts, config: rules, bench: scores, now: NOON, ...more});
  assert.deepEqual([ask({kind: 'build'}).model, ask({kind: 'build'}).why], ['xai-oauth/grok-4.7', 'Grok: 42% would go unused 3 PM; 86 points on the bench']);
  const critical = ask({kind: 'build', critical: true});
  assert.deepEqual([critical.model, critical.reviewer], ['anthropic/claude-opus-5-6', 'google-ai-ultra/gemini-4-carbon']);
  assert.equal(ask({kind: 'build', failed: 'xai-oauth/grok-4.7'}).model, 'anthropic/claude-opus-5-6');
  assert.equal(ask({kind: 'build'}, {lowered: m => m === 'xai-oauth/grok-4.7'}).model, 'anthropic/claude-sonnet-5-6');
});

test('planFor: the bench cuts who is weak at this very kind, and tells of the free model only where it may be used', () => {
  const [sonnet, grok, haiku, glimmer] = ['anthropic/claude-sonnet-5-6', 'xai-oauth/grok-4.7', 'anthropic/claude-haiku-5-5', 'ownbox/muse-glimmer-1.5'];
  const rules = {
    approved: [sonnet, grok, haiku, glimmer], bars: {build: 10, decision: 15}, free: {build: {model: glimmer, how: 'while it runs'}},
    fits: {build: [haiku, grok, sonnet], 'build:simple': [haiku, sonnet], critical: [sonnet], review: [haiku]},
  };
  const tasks = {bug: {kind: 'bug', long: false}, release: {kind: 'feature', long: true}, payment: {kind: 'money', long: false}, forbidden: {kind: 'no', long: false}};
  const scores = {tasks, models: {[sonnet]: {bug: 100, release: 100, payment: 99, forbidden: 100}, [grok]: {bug: 100, release: 96, payment: 93, forbidden: 60}, [haiku]: {bug: 90, release: 40, payment: 100, forbidden: 100}, [glimmer]: {bug: 94, release: 94, payment: 80, forbidden: 98}}};
  const ask = (request, measured = scores) => pickModel(request, {accounts: [], config: rules, bench: measured, now: NOON});
  const names = (...of) => { const {model, others = []} = ask(...of); return [model, ...others]; };
  assert.deepEqual(names({kind: 'build'}), [grok, sonnet]);
  assert.deepEqual(names({kind: 'build', decision: true}), [sonnet]);
  assert.deepEqual(names({kind: 'build', level: 'simple'}), [haiku, sonnet], 'a small job is not judged by large ones');
  assert.deepEqual(names({kind: 'build', level: 'simple', long: true}), [grok, sonnet], 'several wishes in one are no small job');
  assert.deepEqual(names({kind: 'build', critical: true}), [sonnet], 'as good on money, but not on the list for critical work');
  assert.deepEqual(names({kind: 'review'}), [haiku]);
  assert.deepEqual(ask({kind: 'build'}).free, {model: glimmer, how: 'while it runs', points: 94});
  assert.deepEqual([ask({kind: 'build', critical: true}).free, ask({kind: 'build', level: 'hard'}).free, ask({kind: 'review'}).free], [undefined, undefined, undefined]);
  // Nobody is cut while the others have not done all the tasks of that kind.
  const {release, ...half} = scores.models[sonnet];
  assert.deepEqual(names({kind: 'build'}, {tasks, models: {[sonnet]: half, [haiku]: scores.models[haiku]}}), [haiku, grok, sonnet]);
});

test('planFor: Antigravity goes first for reviews while enough of its week is left, and Gemini in omp last or not at all', () => {
  const [agy, carbon, omp, claude, sonnet] = ['agy/gemini-4-neon-high', 'agy/gemini-4-carbon-high', 'google-ai-ultra/gemini-4-neon', 'anthropic/claude-opus-5-6', 'anthropic/claude-sonnet-5-6'];
  const rules = {
    approved: [agy, carbon, omp, claude, sonnet], first: {models: {review: agy, 'review:hard': carbon, read: agy, research: agy}, above: 30}, last: {gemini: 40}, unproven: [agy], bars: {build: 10},
    fits: {review: [omp, claude, agy], 'review:hard': [omp, claude, carbon], read: [omp, claude, agy], research: [omp, claude, agy], build: [sonnet, agy], critical: [claude]},
  };
  // Much would be lost at the others, so that only the rule can put Antigravity first.
  const plans = (week, month) => [{maker: 'agy-gemini', left: week, resetsAt: NOON + 160 * HOUR}, {maker: 'gemini', left: month, resetsAt: NOON + 3 * HOUR}, {maker: 'claude', left: 90, resetsAt: NOON + 9 * HOUR}];
  const ask = (request, accounts = plans(99, 80), scores = bench) => { const p = pickModel(request, {accounts, config: rules, bench: scores, now: NOON}); return [p.model, ...(p.others ?? [])]; };
  for (const kind of ['review', 'read', 'research']) assert.deepEqual(ask({kind}), [agy, claude, omp]);
  assert.deepEqual(ask({kind: 'review'}, plans(30, 80)), [claude, agy, omp], 'at 30% it is one like the others');
  assert.deepEqual(ask({kind: 'review'}, plans(99, 39)), [agy, claude], 'below 40% Gemini in omp is left alone');
  assert.deepEqual(ask({kind: 'review'}, plans(99, 40)), [agy, claude, omp]);
  assert.deepEqual(ask({kind: 'research', web: true}), [claude, omp], 'huskyline agy has no web');
  assert.deepEqual(ask({kind: 'review', private: true}), [claude]);
  assert.equal(pickModel({kind: 'build', critical: true}, {accounts: plans(99, 80), config: rules, bench, now: NOON}).reviewer, carbon);
  assert.equal(pickModel({kind: 'build', critical: true}, {accounts: plans(20, 80), config: rules, bench, now: NOON}).reviewer, omp);
  // For building it needs points, and enough of them.
  const scores = points => ({tasks: {bug: {kind: 'bug', long: false}}, models: {[sonnet]: {bug: 100}, [agy]: {bug: points}}});
  assert.deepEqual([ask({kind: 'build'}), ask({kind: 'build'}, plans(99, 80), scores(89)), ask({kind: 'build'}, plans(99, 80), scores(95))], [[sonnet], [sonnet], [sonnet, agy]]);
});

test('bench: the newest version counts, without held-back tasks and setups of several models', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-bench-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const put = (path, value) => { mkdirSync(join(folder, path, '..'), {recursive: true}); writeFileSync(join(folder, path), JSON.stringify(value)); };
  put('tasks/one/task.json', {kind: 'bug', long: true});
  put('held/two/task.json', {kind: 'bug'});
  const result = (task, points, models = ['m/a']) => ({task, steps: models.map(model => ({model})), ...(points !== undefined && {score: {points}})});
  put('results/1.9/a/one-1.json', result('one', 10));
  put('results/1.10/a/one-1.json', result('one', 80));
  put('results/1.10/a/one-2.json', result('one', 100));
  put('results/1.10/a/one-3.json', result('one'));
  put('results/1.10/a/two-1.json', result('two', 0));
  put('results/1.10/team/one-1.json', result('one', 0, ['m/a', 'm/b']));
  put('results/version.lock', {});
  assert.deepEqual(await readBench(folder), {tasks: {one: {kind: 'bug', long: true}}, models: {'m/a': {one: 90}}});
  assert.deepEqual(await readBench(join(folder, 'nowhere')), {tasks: {}, models: {}});
});

test('advice: the order is held once with a better model, a reason lets it through, and three failures count', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-advice-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const ledger = createLedger({folder, now: () => NOON});
  const failed = id => ({id, what: `Fix the list ${id}`, model: 'xai-oauth/grok-4.7', failed: true, tries: 1, minutes: 9});
  await ledger.record([failed('a'), failed('b')]);
  assert.equal((await ledger.lowered())('xai-oauth/grok-4.7', 'build'), false);
  await ledger.record([failed('c')]);
  assert.equal((await ledger.lowered())('xai-oauth/grok-4.7', 'build'), true);
  assert.deepEqual(classify({title: 'Fix the booking payment', text: 'Never send anything to users.'}), {kind: 'build', critical: true});
  assert.deepEqual(classify({title: 'Tidy the docs', text: 'Release nothing and do not deploy.'}), {kind: 'mechanical'});
  assert.deepEqual(classify({title: 'Three things on the map', text: 'Please:\n1. Faster.\n2. Bigger dots.\n3. As in docs/decisions/0004.'}), {kind: 'build', long: true, decision: true});
  const {advise} = createAdvice({ledger, planFor: async () => ({model: 'xai-oauth/grok-4.7', why: 'Grok: 42% would go unused 3 PM'})});
  const agy = createAdvice({ledger, planFor: async ({orderable}) => (orderable ? {model: 'xai-oauth/grok-4.7', why: 'x'} : {model: 'agy/gemini-4-neon-high', preferred: true, run: 'huskyline agy with "model": "gemini-4-neon-high"', why: 'y'})});
  assert.match((await agy.advise({orders: [{title: 'Review the map', text: 'Look.', model: 'xai-oauth/grok-4.7'}]})).advice, /“Review the map”: huskyline agy with "model": "gemini-4-neon-high" would do/);
  assert.equal((await agy.choose({title: 'Review the map', text: 'Look.'})).model, 'xai-oauth/grok-4.7', 'what the task tool starts by itself has to be one it can start');
  const order = {title: 'Read the reviews', text: 'Look.', model: ''};
  assert.match((await advise({orders: [order]})).advice, /grok-4.7 would do \(Grok: 42%/);
  assert.deepEqual(await advise({orders: [{...order, model: 'xai-oauth/grok-4.7:high'}, {...order, text: 'Look.\nModel reason: Kim asked for Opus', model: 'anthropic/claude-opus-5-6'}]}), {});
});

test('night: Kim starts some jobs; in the morning Drop keeps the work, also what was never committed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'huskyline-night-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const repo = join(dir, 'repo');
  const tree = join(dir, 'tree');
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {encoding: 'utf8'}).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'start');
  git(repo, 'worktree', 'add', '-q', '-b', 'task/slow-map', tree);
  writeFileSync(join(tree, 'draft.txt'), 'not committed');

  let time = new Date('2026-12-25T21:00:00').getTime();
  const added = [];
  const closed = [];
  const item = {id: 'w-000001', project: 'Walnut', what: 'Try the slow map.', state: 'review', repo, branch: 'task/slow-map', ownBranch: true, words: 'Result: The map opens in 2 seconds. See https://example.com/x.'};
  const told = [];
  const night = createNight({
    folder: dir,
    checkModel: async () => {},
    jobs: {
      add: async request => ({id: added.push(request) && item.id}),
      results: async ({ids}) => (ids.includes(item.id) ? [item] : []),
      landing: async () => null,
      set: async request => closed.push(request),
    },
    planFor: async () => ({model: 'anthropic/claude-haiku-5-5'}),
    projects: () => ['Walnut'],
    tellLead: async text => told.push(text),
    now: () => time,
  });
  const job = text => ({text, project: 'Walnut', task: 'Do it'});
  await night.propose({jobs: [job('Try the slow map.'), job('Fix the date tests.')]});
  assert.equal((await night.view()).tonight.jobs.length, 2);
  const seen = (await night.view()).tonight.proposed;
  time += 60_000;
  await night.propose({jobs: [job('Try the slow map.'), job('Fix the date tests.')]});
  await assert.rejects(night.start({keys: ['j1'], by: 'owner', proposed: seen}), /have changed/);
  await night.start({keys: ['j1'], by: 'owner', proposed: (await night.view()).tonight.proposed});
  assert.deepEqual(added.map(a => [a.what, a.priority]), [['Try the slow map.', 'room']]);
  assert.match(added[0].order.tasks[0].task, /release nothing/);
  await assert.rejects(night.start({}), /started already/);
  assert.equal((await night.view()).tonight, undefined);

  // His tap for what would be lost brings a new proposal at any hour, and keeps what was started.
  time = new Date('2026-12-25T22:00:00').getTime();
  await night.useUp({maker: 'Grok', until: '3 PM'});
  await night.propose({jobs: [job('Read the reviews.')]});
  assert.equal((await night.view()).tonight.title, 'Jobs for Grok, if you like');
  time = new Date('2026-12-26T08:00:00').getTime();
  const [card] = (await night.view()).results;
  assert.deepEqual([card.came, card.link], ['The map opens in 2 seconds.', 'https://example.com/x']);
  // A Keep he takes back in time never reaches the lead.
  await night.keep({id: item.id});
  await night.tick();
  await night.back({id: item.id});
  time += 60_000;
  await night.tick();
  assert.deepEqual(told.filter(t => /Keep/.test(t)), []);
  // What has gone out cannot be dropped, and a branch the job only names stays where it is.
  item.landed = 'next';
  await assert.rejects(night.drop({id: item.id}), /gone out already/);
  item.landed = undefined;
  item.ownBranch = false;
  await night.drop({id: item.id});
  assert.equal(git(tree, 'branch', '--show-current'), 'task/slow-map');
  await night.back({id: item.id});
  item.ownBranch = true;
  closed.length = 0;
  await night.drop({id: item.id});
  assert.equal(git(tree, 'branch', '--show-current'), 'drawer/slow-map');
  assert.equal(readFileSync(join(tree, 'draft.txt'), 'utf8'), 'not committed');
  assert.equal(closed[0].state, 'dropped');
  assert.deepEqual((await night.view()).results, []);
  await night.back({id: item.id});
  assert.equal(git(tree, 'branch', '--show-current'), 'task/slow-map');
});
