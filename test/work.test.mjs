import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createPlans, planOf, readPlans} from '../src/plans.mjs';
import {HOME} from '../src/util.mjs';
import {createWork} from '../src/work.mjs';
import {holdOf, KEPT, SENT} from '../src/work-orders.mjs';

const MINUTE = 60_000;
/** Files carry the real time, so the made-up clock starts there. */
const START = Date.now();
const temp = t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'huskyline-work-')));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
};

/** A lead chat as omp writes it down, line by line, with its agents beside it. */
const world = (t, more = {}) => {
  const root = temp(t);
  const lead = '/w/lead';
  const sessions = join(root, 'sessions');
  const folder = join(sessions, lead.replace(HOME, '').replaceAll('/', '-'));
  mkdirSync(folder, {recursive: true});
  const w = {
    root, folder, minute: 0, open: new Set(), needs: [], releases: [], tickets: [], plans: {}, critical: false, told: [], listening: true, calls: 0,
    now: () => START + w.minute * MINUTE,
    chat: (id = 'lead-1') => {
      const file = join(folder, `2030_${id}.jsonl`);
      const agents = file.slice(0, -'.jsonl'.length);
      mkdirSync(agents, {recursive: true});
      const write = (path, entry) => appendFileSync(path, `${JSON.stringify({timestamp: new Date(w.now()).toISOString(), ...entry})}\n`);
      const put = entry => write(file, entry);
      const call = (name, args) => {
        const callId = `call-${++w.calls}`;
        put({type: 'message', message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'toolCall', id: callId, name, arguments: args}]}});
        return callId;
      };
      const answer = (toolCallId, text, details = {}, isError = false) => put({type: 'message', message: {role: 'toolResult', toolCallId, isError, content: [{type: 'text', text}], details}});
      const chat = {
        file, put, call, answer,
        owner: text => put({type: 'message', message: {role: 'user', attribution: 'user', content: text}}),
        says: text => put({type: 'message', message: {role: 'assistant', stopReason: 'stop', content: [{type: 'text', text}]}}),
        agent: (ref, entry) => write(join(agents, `${ref}.jsonl`), entry),
        does: (ref, intent, command = 'ls') => chat.agent(ref, {type: 'message', message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'toolCall', id: `c${++w.calls}`, name: 'bash', arguments: {i: intent, command}}]}}),
        orders: (name, task, args = {}) => {
          const id = call('task', {context: args.context ?? '', i: args.i ?? `Ordering ${name}`, tasks: [{name, task, agent: args.agent ?? 'task', ...(args.model && {model: args.model})}]});
          answer(id, `Spawned agent \`${name}\` (job \`${name}\`).`, {progress: [{index: 0, id: name, status: 'pending'}]});
          chat.agent(name, {type: 'session', id: `id-${name}`, cwd: lead});
          chat.agent(name, {type: 'session_init', task, context: '', agent: 'task'});
          chat.does(name, 'Beginning');
        },
        writes: (ref, content, i = `Telling ${ref}`) => answer(call('write', {path: `agent://${ref}`, content, i}), `Delivered to ${ref}.`),
        ends: (ref, report, status = 'completed') => {
          chat.agent(ref, {type: 'message', message: {role: 'assistant', stopReason: 'stop', content: [{type: 'text', text: report}]}});
          put({type: 'custom_message', customType: 'fleet-receipt', content: '', details: {kind: 'agent', name: ref, status: status === 'completed' ? 'done' : status, summary: report.slice(0, 60)}});
          put({type: 'custom_message', customType: 'async-result', content: `<task-result id="${ref}" agent="task" status="${status}">\n<output>\n${report}\n</output>\n</task-result>`, details: {}});
        },
      };
      put({type: 'session', id, cwd: lead});
      w.open.add(id);
      return chat;
    },
    make: () => createWork({
      folder: join(root, 'data'), sessions, lead, now: w.now, areas: () => w.areas ?? [], own: w.own ?? {name: 'Huskyline', repo: join(root, 'none')},
      held: async ids => new Set(ids.filter(id => w.open.has(id))), tickets: async () => w.tickets, releases: async () => w.releases, room: async () => ({critical: w.critical}), plans: async () => w.plans,
      needs: async () => w.needs, listening: async () => (w.listening && w.open.size ? {id: [...w.open][0]} : null), tellLead: async text => (w.told.push(text), {file: 'x'}),
    }),
    ...more,
  };
  w.list = async work => {
    await work.look();
    return Object.fromEntries((await work.items()).map(i => [i.what, i]));
  };
  return w;
};

test('every order gets an entry by itself, and one given in several parts stays one', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.owner('Make the map faster');
  chat.orders('MapSpeed', 'Make the map faster', {i: 'Making the map faster'});
  chat.says('On it.');
  w.minute = 5;
  chat.writes('MapSpeed', 'Also look at the pins.', 'Adding the pins');
  let list = await w.list(work);
  assert.deepEqual(Object.keys(list), ['Making the map faster']);
  assert.deepEqual([list['Making the map faster'].state, list['Making the map faster'].priority], ['running', 'owner']);
  assert.equal((await work.one({id: list['Making the map faster'].id})).orders.length, 2);
  w.minute = 10;
  chat.ends('MapSpeed', 'Twice as fast now.');
  w.minute = 11;
  chat.writes('MapSpeed', 'Now the search.', 'Making the search faster');
  chat.does('MapSpeed', 'Reading the search');
  list = await w.list(work);
  assert.equal(list['Making the search faster'].state, 'running');
  assert.equal(list['Making the map faster'].state, 'done', 'its answer was read, and led to the next order');
});

test('a result nobody used stands out until the lead does something with it, and naming the agent beside other work is not that', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('Prices', 'Compare the prices', {i: 'Comparing prices'});
  w.minute = 5;
  chat.ends('Prices', 'The second one is cheaper. Report: Prices-july.md');
  w.minute = 6;
  chat.orders('Other', 'Do this. Prices works in the same folder.', {i: 'Ordering something else'});
  let list = await w.list(work);
  assert.equal(list['Comparing prices'].state, 'review');
  assert.match(await work.page(), /result is not used yet[^#]*Comparing prices/);
  chat.call('read', {path: '/r/Prices-july.md'});
  assert.equal((await w.list(work))['Comparing prices'].state, 'review', 'only looked at');
  w.minute = 7;
  chat.writes('Other', 'Take the numbers from Prices-july.md');
  list = await w.list(work);
  assert.equal(list['Comparing prices'].state, 'done');
});

test('one that ended while its report never reached the lead is not lost', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('Quiet', 'Count', {i: 'Counting'});
  w.minute = 3;
  chat.agent('Quiet', {type: 'message', message: {role: 'assistant', stopReason: 'stop', content: [{type: 'text', text: 'There are 12.'}]}});
  w.minute = 6;
  const {Counting} = await w.list(work);
  assert.deepEqual([Counting.state, Counting.why], ['review', 'Finished, but the lead never heard of it']);
});

test('a lead killed in the middle of writing leaves its orders behind, and each can be taken up again', async t => {
  const w = world(t);
  w.now = Date.now;
  const chat = w.chat();
  chat.orders('Builder', 'Build the bridge from plan 7', {i: 'Building the bridge', model: 'anthropic/claude-opus'});
  chat.orders('Painter', 'Paint it', {i: 'Painting the bridge'});
  chat.ends('Painter', 'Painted.');
  // A real program that goes on writing until it is shot, once in the middle of a line.
  const child = spawn(process.execPath, ['-e', `
    const fs = require('fs');
    const put = o => fs.appendFileSync(${JSON.stringify(chat.file)}, JSON.stringify({timestamp: new Date().toISOString(), ...o}) + '\\n');
    const call = (id, name, args) => put({type: 'message', message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'toolCall', id, name, arguments: args}]}});
    call('k1', 'write', {path: 'agent://Painter', content: 'Paint the railing red as well', i: 'Painting the railing'});
    call('k2', 'task', {i: 'Testing the bridge', context: '', tasks: [{name: 'Tester', task: 'Walk over it'}]});
    fs.appendFileSync(${JSON.stringify(chat.file)}, '{"type":"message","message":{"role":"assist');
    console.log('ready');
    setInterval(() => {}, 1000);
  `], {stdio: ['ignore', 'pipe', 'inherit']});
  await once(child.stdout, 'data');
  child.kill('SIGKILL');
  await once(child, 'exit');
  w.open.clear();

  const work = w.make();
  let list = await w.list(work);
  assert.deepEqual(Object.fromEntries(Object.values(list).map(i => [i.what, i.state])), {
    'Building the bridge': 'broke', 'Painting the bridge': 'done', 'Painting the railing': 'broke', 'Testing the bridge': 'broke',
  });
  const page = await work.page();
  assert.match(page, /Broke off[^#]*Building the bridge/);
  assert.match(page, /Painting the railing.*nobody knows whether it arrived/);
  const again = await work.one({id: list['Building the bridge'].id});
  assert.equal(again.order.tasks[0].task, 'Build the bridge from plan 7');
  assert.equal(again.order.tasks[0].model, 'anthropic/claude-opus');
  assert.match(again.takeUp, /Start a new agent/);
  assert.equal((await work.one({id: list['Testing the bridge'].id})).order.tasks[0].task, 'Walk over it');

  // The chat is opened again: what ran before does not run now, whatever its record looks like.
  appendFileSync(chat.file, '\n');
  chat.put({type: 'custom', customType: 'session_activation'});
  w.open.add('lead-1');
  list = await w.list(work);
  assert.deepEqual([list['Building the bridge'].state, list['Testing the bridge'].state, list['Painting the railing'].state], ['broke', 'broke', 'broke']);
  assert.match((await work.one({id: list['Building the bridge'].id})).takeUp, /Write to agent:\/\/Builder/);
  await new Promise(done => setTimeout(done, 5));
  chat.writes('Builder', 'Go on where you were.', 'Taking the bridge up again');
  chat.does('Builder', 'Building on');
  assert.equal((await w.list(work))['Building the bridge'].state, 'running', 'the same work, not a second one');
});

test('a chat opened again after a crash that left no word: its agents count as cut off at once', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('Digger', 'Dig', {i: 'Digging'});
  assert.equal((await w.list(work)).Digging.state, 'running');
  w.minute = 9;
  await work.look({started: w.now(), session: 'lead-1'});
  assert.equal((await work.items())[0].state, 'broke');
  w.minute = 10;
  chat.does('Digger', 'Digging on');
  assert.equal((await w.list(work)).Digging.state, 'running', 'omp went on with it by itself');
});

test('nothing on the list is lost when the list is damaged or the server starts anew', async t => {
  const w = world(t);
  const chat = w.chat();
  chat.orders('A', 'One', {i: 'Doing one'});
  const first = w.make();
  await first.look();
  const added = await first.add({to: 'A', text: 'Then two', what: 'Doing two', project: 'Huskyline', for: ['release']});
  w.releases = [{kind: 'ota', minutes: 3}];
  const second = w.make();
  await second.look();
  assert.equal((await second.one({id: added.id})).text, 'Then two');
  writeFileSync(join(w.root, 'data/work.json'), '{"items": {"w-1');
  const third = w.make();
  assert.ok((await w.list(third))['Doing one']);
  assert.ok(existsSync(join(w.root, `data/work.json.damaged-${w.now()}`)));
});

test('what waits goes on by itself when it is free, the most important first, and is sent once', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  for (const name of ['A', 'B']) chat.orders(name, `Do ${name}`, {i: `Doing ${name}`});
  w.minute = 1;
  for (const name of ['A', 'B']) chat.ends(name, `Built. I wait for your "go on".`);
  w.minute = 2;
  let list = await w.list(work);
  assert.deepEqual([list['Doing A'].state, list['Doing A'].why], ['waiting', 'It waits for the lead\'s "go on"']);
  w.releases = [{kind: 'promote', minutes: 4}];
  await work.add({to: 'A', text: 'Go on with the suite.', what: 'Testing A', project: 'Huskyline', for: ['release']});
  await work.add({to: 'B', text: 'Go on with the suite.', what: 'Testing B', project: 'Huskyline', for: ['release'], priority: 'urgent'});
  list = await w.list(work);
  assert.deepEqual(Object.keys(list), ['Doing A', 'Doing B'], 'a word that one waits for belongs to its work');
  assert.match(list['Doing A'].why, /until the production API release is through/);
  assert.deepEqual(await work.due({from: 'lead-1'}), []);
  w.releases = [];
  w.minute = 3;
  await work.look();
  w.releases = [{kind: 'ota', minutes: 0}];
  assert.deepEqual(await work.due({from: 'lead-1'}), [], 'another one has begun since the last look');
  w.releases = [];
  assert.deepEqual(await work.due({from: 'somebody-else'}), []);
  const due = await work.due({from: 'lead-1'});
  assert.deepEqual(due.map(d => d.to), ['B', 'A']);
  assert.match(due[0].text, /^Go on with the suite\. \(w-[0-9a-f]{6}\)$/);
  assert.deepEqual(await work.due({from: 'lead-1'}), [], 'not twice while it is on its way');
  for (const d of due) {
    chat.put({type: 'custom', customType: SENT, data: d});
    await work.sent({from: 'lead-1', id: d.id, ok: true});
  }
  w.minute = 4;
  chat.does('A', 'Running the suite');
  list = await w.list(work);
  assert.equal(list['Doing A'].state, 'running');
  assert.deepEqual(w.told, [], 'nobody had to be asked');
  w.minute = 9;
  chat.ends('A', 'All green.');
  assert.equal((await w.list(work))['Doing A'].state, 'review');
});

test('a word taken for sending and never confirmed is looked for before it goes out again; when it cannot be sent the lead is asked', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  for (const name of ['A', 'B']) {
    chat.orders(name, `Do ${name}`, {i: `Doing ${name}`});
    chat.ends(name, 'Done.');
  }
  w.minute = 1;
  await work.look();
  await work.add({to: 'A', text: 'More', what: 'More of A', project: 'Huskyline'});
  await work.add({to: 'B', text: 'More', what: 'More of B', project: 'Huskyline'});
  const [a] = await work.due({from: 'lead-1'});
  // A got it, and the program died before it could say so. B did not.
  chat.agent('A', {type: 'custom_message', customType: 'irc:incoming', content: `message\n${a.text}`});
  w.minute = 4;
  assert.deepEqual((await work.due({from: 'lead-1'})).map(d => d.to), ['B']);
  const list = await w.list(work);
  await work.sent({from: 'lead-1', id: list['More of B'].id, ok: false, why: 'omp changed'});
  w.minute = 5;
  await work.look();
  assert.equal(w.told.length, 1);
  assert.match(w.told[0], /write to agent:\/\/B this text[\s\S]*More \(w-/);
  await work.look();
  assert.equal(w.told.length, 1, 'not every few seconds');
  w.minute = 40;
  await work.look();
  assert.equal(w.told.length, 2, 'but again, until it is done');
  chat.writes('B', `More (${list['More of B'].id})`);
  assert.equal((await w.list(work))['More of B'].state, 'running');
});

test('a new agent whose plan is used up waits with its whole order, and the lead is told when it can start', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  w.plans = {claude: {free: false, until: w.now() + 60 * MINUTE}, grok: {free: true}};
  const {wait} = await work.may({models: ['']});
  assert.match(wait, new RegExp(KEPT));
  assert.deepEqual(await work.may({models: ['xai-oauth/grok-4.7']}), {go: true});
  const refused = chat.call('task', {i: 'Writing the guide', context: 'For Walnut', tasks: [{name: 'Guide', task: 'Write the guide'}]});
  chat.answer(refused, wait, {}, true);
  let list = await w.list(work);
  assert.deepEqual([list['Writing the guide'].state, list['Writing the guide'].why.slice(0, 26)], ['waiting', "Claude's plan is used up u"]);
  assert.equal(w.told.length, 0);
  w.plans.claude = {free: true};
  w.minute = 61;
  await work.look();
  assert.match(w.told[0], /Start it with the `task` tool[\s\S]*"task":"Write the guide"/);
  assert.match(w.told[0], /For Walnut/);
  w.minute = 62;
  chat.orders('Guide', `Write the guide (${list['Writing the guide'].id})`, {i: 'Starting the guide'});
  list = await w.list(work);
  assert.equal(Object.values(list).filter(i => i.state === 'running').length, 1);
  assert.equal(Object.values(list).filter(i => !['running', 'dropped'].includes(i.state)).length, 0, 'the one that waited is not left over');
});

test('nothing new starts while memory is critically short, and one release goes at a time', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  for (const name of ['A', 'B']) {
    chat.orders(name, 'Prepare', {i: `Preparing ${name}`});
    chat.ends(name, 'Prepared.');
  }
  w.minute = 1;
  await work.look();
  for (const name of ['A', 'B']) await work.add({to: name, text: 'Release it', what: `Releasing ${name}`, project: 'Walnut', for: ['release'], release: true});
  w.critical = true;
  assert.match((await w.list(work))['Releasing A'].why, /critically short/);
  assert.match((await work.may({models: ['x']})).wait, /critically short/);
  w.critical = false;
  await work.look();
  const [first, ...rest] = await work.due({from: 'lead-1'});
  assert.deepEqual([first.to, rest.length], ['A', 0]);
  await work.sent({from: 'lead-1', id: first.id, ok: true});
  chat.put({type: 'custom', customType: SENT, data: first});
  w.minute = 3;
  chat.does('A', 'Releasing');
  assert.match((await w.list(work))['Releasing B'].why, /until “Releasing A” is through/);
  assert.deepEqual(await work.due({from: 'lead-1'}), []);
  w.minute = 20;
  chat.ends('A', 'It is live.');
  await work.look();
  assert.deepEqual((await work.due({from: 'lead-1'})).map(d => d.to), ['B']);
});

test('work can come after other work or after an answer of Kim; what can never come is refused', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('A', 'First', {i: 'Doing the first'});
  const {id} = (await w.list(work))['Doing the first'];
  const second = await work.add({what: 'Doing the second', project: 'Walnut', order: {context: '', tasks: [{name: 'Second', task: 'Second'}]}, for: [id, 'need-1a']});
  assert.match(second.why, /Comes after “Doing the first”/);
  await assert.rejects(work.set({id: second.id, for: [second.id]}), /already waits for/);
  await assert.rejects(work.set({id: second.id, for: ['tomorrow']}), /"for" names what it waits for/);
  w.needs = [{id: 'need-1a', status: 'open', question: 'Which color?'}];
  chat.ends('A', 'Done.');
  w.minute = 1;
  let list = await w.list(work);
  assert.deepEqual([list['Doing the second'].state, list['Doing the second'].why], ['owner', 'Waits for your answer: Which color?']);
  w.needs[0].status = 'answered';
  list = await w.list(work);
  assert.match(list['Doing the second'].why, /Kim has answered.*the lead decides/);
  assert.equal(w.told.length, 0, 'the answer may have been a no');
  await work.set({id: second.id, for: []});
  assert.equal(w.told.length, 1);
  await work.set({id: second.id, state: 'dropped', why: 'Not needed any more'});
  list = await w.list(work);
  assert.deepEqual([list['Doing the second'].state, list['Doing the second'].why], ['dropped', 'Not needed any more']);
  await assert.rejects(work.set({id, state: 'done'}), /Say "why"/);
});

test('git says where finished work stands: open, joined into another branch, on staging, live', async t => {
  const w = world(t);
  const repo = join(w.root, 'app');
  mkdirSync(repo);
  const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'};
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], {env, encoding: 'utf8'}).trim();
  const commit = name => {
    writeFileSync(join(repo, name), name);
    git('add', name);
    git('commit', '-qm', `add ${name}`);
  };
  git('init', '-qb', 'main');
  commit('a');
  git('branch', 'staging');
  w.areas = [{name: 'Walnut', folders: [repo], repos: [repo], branches: [{repo, live: 'main', next: 'staging'}]}];
  const chat = w.chat();
  const work = w.make();
  const build = name => {
    chat.orders(name, `Build ${name}`, {i: `Building ${name}`});
    chat.does(name, 'Making a copy', `git worktree add -q ~/x -b task/${name.toLowerCase()} main`);
    git('checkout', '-q', '-b', `task/${name.toLowerCase()}`, 'main');
  };
  build('Empty');
  chat.ends('Empty', 'I could not begin.');
  build('Pins');
  commit('pins');
  chat.ends('Pins', 'The pins are built on task/pins.');
  const state = async what => {
    w.minute += 2;
    return (await w.list(work))[what];
  };
  assert.equal((await state('Building Empty')).why, 'Finished, but nobody has used its result yet', 'a branch without a commit is not live work');
  let pins = await state('Building Pins');
  assert.deepEqual([pins.state, pins.project, pins.branch], ['review', 'Walnut', 'task/pins']);
  assert.equal(pins.why, 'Finished, but not checked and merged yet');
  chat.writes('Empty', 'Leave it, task/pins goes first.');
  build('Bundle');
  git('merge', '-q', '--no-edit', 'task/pins');
  commit('more');
  chat.ends('Bundle', 'Joined on task/bundle. Review: go.');
  pins = await state('Building Pins');
  assert.deepEqual([pins.state, pins.why], ['done', 'Its changes went into “Building Bundle”']);
  assert.equal((await state('Building Bundle')).state, 'ready');
  // Squashed, so no commit of the branch is in staging by name.
  git('checkout', '-q', 'staging');
  git('merge', '-q', '--squash', 'task/bundle');
  git('commit', '-qm', 'Bundle');
  assert.match((await state('Building Bundle')).why, /On staging/);
  // Whoever starts from staging has all of it in their branch.
  git('checkout', '-q', '-b', 'task/search', 'staging');
  commit('search');
  chat.orders('Search', 'Search', {i: 'Searching'});
  chat.does('Search', 'Making a copy', 'git worktree add -q ~/x -b task/search staging');
  chat.ends('Search', 'Built on task/search.');
  assert.match((await state('Building Bundle')).why, /On staging/);
  git('checkout', '-q', 'staging');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-edit', 'staging');
  assert.equal((await state('Building Bundle')).why, 'It is merged into the version that is out, but nobody has used its last report yet');
  chat.says('The pins are live, from task/bundle.');
  assert.equal((await state('Building Bundle')).state, 'done');
  // What it is asked next is not done by what is live already. Git counts in seconds.
  w.minute += 2;
  chat.writes('Bundle', 'Now add the clinic.', 'Adding the clinic');
  assert.equal((await state('Adding the clinic')).state, 'running');
  chat.ends('Bundle', 'I could not do it.', 'failed');
  assert.equal((await state('Adding the clinic')).state, 'broke');
  chat.writes('Bundle', 'Then only tell me why.', 'Asking why');
  chat.ends('Bundle', 'The clinic has no address.');
  assert.equal((await state('Adding the clinic')).state, 'review', 'read, but nobody has used it');
});

test('files that were never committed stay on the list, whatever is asked next', async t => {
  const w = world(t);
  const repo = join(w.root, 'app');
  const copy = join(w.root, 'copy');
  mkdirSync(repo);
  const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'};
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], {env, encoding: 'utf8'});
  git('init', '-qb', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'start', '--date', '2020-01-01T00:00:00Z');
  git('worktree', 'add', '-q', '-b', 'task/a', copy, 'main');
  writeFileSync(join(copy, 'new'), 'work');
  w.areas = [{name: 'Walnut', folders: [repo], repos: [repo], branches: [{repo, live: 'main', next: 'main'}]}];
  const chat = w.chat();
  const work = w.make();
  chat.orders('A', 'Build', {i: 'Building'});
  chat.does('A', 'Making a copy', `git worktree add -q -b task/a ${copy} main`);
  chat.ends('A', 'Built on task/a.');
  w.minute = 1;
  assert.match((await w.list(work)).Building.why, /not committed yet/);
  w.minute = 10;
  chat.writes('A', 'How far are you?', 'Asking how far it is');
  chat.ends('A', 'Nearly there. Report: A-state.md');
  w.minute = 11;
  chat.says('Nearly there, see A-state.md.');
  assert.match((await w.list(work)).Building.why, /not committed yet/);
});

test('an agent whose job waits for room says so, in words', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('A', 'Test', {i: 'Testing'});
  w.tickets = [{kind: 'suite', chat: 'id-A', what: 'suite', waiting: 'it needs about 22 GB of memory and 14 GB can be given out (34 GB free). Most used by: Docker 13 GB'}];
  assert.deepEqual([(await w.list(work)).Testing.state, (await work.items())[0].why], ['slot', 'Waits for room on the Mac: it needs about 22 GB of memory and 14 GB can be given out (34 GB free).']);
  // Waiting for its turn it is right to stand still, and is not told to go on.
  assert.deepEqual([work.waits({ref: 'A', chat: chat.id ?? 'lead-1'}), work.waits({ref: 'B', chat: chat.id ?? 'lead-1'})], [true, false]);
});

test('a release is on the list whoever runs it, and how it ended comes from the command, not from what is said next', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  const ended = join(w.root, 'data/heavy-ended');
  mkdirSync(ended, {recursive: true});
  const state = async () => Object.fromEntries((await work.look(), await work.items()).map(i => [i.what, i.state]));
  const ticket = (name, what, by = 'lead-1') => ({name, kind: 'release', what, at: w.now(), chat: by, cwd: '/f'});
  const app = ticket('1-2.json', 'App update');
  w.tickets = [app];
  assert.deepEqual(await state(), {'App update': 'slot'});
  app.startedAt = w.now();
  w.tickets.push({...ticket('2-3.json', 'API release', 'id-of-an-agent'), startedAt: w.now()}, {...ticket('3-4.json', 'Jobs release'), startedAt: w.now()});
  assert.equal((await state())['App update'], 'running');
  writeFileSync(join(ended, '2-3.json'), '{"code":0}');
  writeFileSync(join(ended, '3-4.json'), '{"code":1}');
  w.tickets = [];
  w.minute = 5;
  chat.says('I am looking into the map now.');
  assert.deepEqual(await state(), {'App update': 'broke', 'API release': 'done', 'Jobs release': 'broke'});
});

test('a failed release is settled by a later one of its kind on the same or a later commit, and by no other', async t => {
  const w = world(t, {});
  const work = w.make();
  w.chat();
  const repo = join(w.root, 'repo');
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {encoding: 'utf8'}).trim();
  mkdirSync(repo);
  git('init', '-qb', 'main');
  const commit = name => {
    writeFileSync(join(repo, name), name);
    git('add', name);
    git('commit', '-qm', name);
    return git('rev-parse', 'HEAD');
  };
  const [first, second] = [commit('a'), commit('b')];
  const ended = join(w.root, 'data/heavy-ended');
  mkdirSync(ended, {recursive: true});
  let n = 0;
  const release = async (what, same, at, code) => {
    const name = `${++n}-1.json`;
    w.minute = n;
    w.tickets = [{name, kind: 'release', what, at: w.now(), chat: 'lead-1', cwd: repo, startedAt: w.now(), run: {same, repo: join(repo, '.git'), commit: at}}];
    await work.look();
    writeFileSync(join(ended, name), JSON.stringify({code}));
    w.tickets = [];
    await work.look();
  };
  await release('Staging', 'staging', second, 1);
  await release('Older staging', 'staging', first, 0);
  await release('Production', 'prod', second, 0);
  const states = async () => Object.fromEntries((await work.items()).map(i => [i.what, i.state]));
  assert.equal((await states()).Staging, 'broke', 'neither an earlier commit nor another kind makes up for it');
  await release('Staging again', 'staging', second, 0);
  assert.equal((await states()).Staging, 'done');
});

test('another message to an agent does not take the place of the word that waits for it', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('A', 'Build', {i: 'Building'});
  await work.look();
  w.releases = [{kind: 'ota', minutes: 1}];
  await work.add({to: 'A', text: 'Go on with the suite', what: 'x', project: 'Walnut', for: ['release']});
  w.minute = 1;
  chat.writes('A', 'By the way, the text is wrong.');
  await work.look();
  w.releases = [];
  w.minute = 2;
  await work.look();
  assert.equal((await work.due({from: 'lead-1'})).length, 1);
});

test('a release told to go and not confirmed holds back the next, and not knowing whether one runs holds back all', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  for (const name of ['A', 'B']) {
    chat.orders(name, 'Prepare', {i: `Preparing ${name}`});
    chat.ends(name, 'Prepared.');
  }
  w.minute = 1;
  await work.look();
  for (const name of ['A', 'B']) await work.add({to: name, text: 'Release it', what: `Releasing ${name}`, project: 'Walnut', for: ['release'], release: true});
  assert.deepEqual((await work.due({from: 'lead-1'})).map(d => d.to), ['A']);
  w.minute = 2;
  await work.look();
  assert.deepEqual(await work.due({from: 'lead-1'}), []);
  // Nobody can send it, so the lead is asked for A; B still waits.
  for (w.minute = 3; w.minute < 9; w.minute++) {
    await work.look();
    assert.ok((await work.due({from: 'lead-1'})).every(d => d.to === 'A'));
  }
  assert.deepEqual(w.told.map(text => text.match(/Releasing ./)[0]), ['Releasing A']);
  w.releases = null;
  const blind = createWork({folder: join(w.root, 'data'), sessions: join(w.root, 'sessions'), lead: '/w/lead', now: w.now, areas: () => [], own: {name: 'Huskyline', repo: '/none'}, held: async ids => new Set(ids), tickets: async () => [], releases: async () => { throw new Error('ps failed'); }, room: async () => ({}), plans: async () => ({}), listening: async () => null});
  await blind.look();
  assert.match((await blind.items()).find(i => i.what === 'Releasing B').why, /cannot be told whether a release runs/);
});

test('what is not finished never passes for done', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  // A common file name, and a commit that was given to it to start from.
  chat.orders('Reader', 'Look at b2c3d4e5', {i: 'Reading the code'});
  chat.ends('Reader', 'On b2c3d4e5 the README.md is wrong in three places.');
  w.minute = 1;
  chat.orders('Other', 'Fix a typo in README.md, on b2c3d4e5', {i: 'Fixing a typo'});
  // The same name after a restart, for other work.
  w.minute = 2;
  chat.put({type: 'custom', customType: 'session_activation'});
  w.minute = 3;
  chat.orders('Other', 'Draw a logo', {i: 'Drawing a logo'});
  // Never started, and then another task under the same name.
  chat.answer(chat.call('task', {i: 'Testing the phones', tasks: [{name: 'Tester', task: 'Test the phones'}]}), 'No room', {}, true);
  chat.orders('Tester', 'Test the website', {i: 'Testing the website'});
  const list = await w.list(work);
  assert.deepEqual(Object.fromEntries(Object.values(list).map(i => [i.what, i.state])), {
    'Reading the code': 'review', 'Fixing a typo': 'broke', 'Drawing a logo': 'running', 'Testing the phones': 'broke', 'Testing the website': 'running',
  });
});

test('dropped work stays away, also when it once waited for a plan', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  w.plans = {claude: {free: false, until: w.now()}};
  chat.answer(chat.call('task', {i: 'Writing', tasks: [{name: 'W', task: 'Write'}]}), (await work.may({models: ['']})).wait, {}, true);
  const {Writing} = await w.list(work);
  await work.set({id: Writing.id, state: 'dropped', why: 'Not needed'});
  w.plans = {claude: {free: true}};
  for (w.minute = 1; w.minute < 80; w.minute += 20) await work.look();
  assert.deepEqual([w.told.length, (await work.items())[0].state], [0, 'dropped']);
  // Forgotten after a month, but not found again in omp's record.
  w.minute = 40 * 24 * 60;
  await work.look();
  assert.deepEqual(await work.items(), []);
  await work.look();
  assert.deepEqual(await work.items(), []);
});

test('an agent that was cut off stands out although a word waits for it, and is sent nothing until it is taken up', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('A', 'Build', {i: 'Building'});
  await work.look();
  w.releases = [{kind: 'ota', minutes: 1}];
  await work.add({to: 'A', text: 'Go on with the suite', what: 'x', project: 'Walnut', for: ['release']});
  w.minute = 5;
  chat.put({type: 'custom', customType: 'session_activation'});
  await work.look();
  assert.match((await work.broke())[0].why, /cut off.*A word for it still waits/);
  w.releases = [];
  w.minute = 6;
  await work.look();
  assert.deepEqual(await work.due({from: 'lead-1'}), []);
  w.minute = 7;
  chat.writes('A', 'You were cut off. Take it up again.');
  chat.does('A', 'Building on');
  await work.look();
  assert.equal((await work.due({from: 'lead-1'})).length, 1);
});

test('an agent that fails while a word waits for it stands out, and gets no word', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('A', 'Build', {i: 'Building'});
  await work.look();
  w.releases = [{kind: 'ota', minutes: 1}];
  await work.add({to: 'A', text: 'Go on with the suite', what: 'x', project: 'Walnut', for: ['release']});
  w.minute = 1;
  chat.ends('A', 'I ran out of room.', 'failed');
  await work.look();
  assert.match((await work.broke())[0].why, /failed.*A word for it still waits/);
  w.releases = [];
  await work.look();
  assert.deepEqual(await work.due({from: 'lead-1'}), []);
});

test('two words for an agent at work both go out, and end with that work', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('A', 'Build', {i: 'Building'});
  await work.look();
  await work.add({to: 'A', text: 'First the suite', what: 'The suite', project: 'Walnut'});
  await work.add({to: 'A', text: 'Then the phones', what: 'The phones', project: 'Walnut'});
  const due = await work.due({from: 'lead-1'});
  assert.equal(due.length, 2);
  w.minute = 1;
  for (const d of due) {
    chat.put({type: 'custom', customType: SENT, data: d});
    await work.sent({from: 'lead-1', id: d.id, ok: true});
  }
  chat.does('A', 'Testing');
  w.minute = 2;
  chat.ends('A', 'Both are green. Report: A-tests.md');
  w.minute = 3;
  chat.says('All tested, see A-tests.md.');
  await work.look();
  assert.deepEqual((await work.items()).map(i => i.state), ['done', 'done']);
});

test('a review is used once the branch it judged is acted on', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('Judge', 'Review task/pins at b2c3d4e5', {i: 'Checking the pins', agent: 'reviewer'});
  chat.ends('Judge', 'Go for task/pins.');
  w.minute = 1;
  assert.equal((await w.list(work))['Checking the pins'].state, 'review');
  chat.call('bash', {command: 'git merge task/pins'});
  assert.equal((await w.list(work))['Checking the pins'].state, 'done');
});

test('looks do not pile up behind a slow one', async t => {
  const w = world(t);
  let looks = 0;
  const work = createWork({folder: join(w.root, 'data'), sessions: join(w.root, 'sessions'), lead: '/w/lead', areas: () => [], held: async () => new Set(), releases: async () => [], room: async () => ({}), plans: async () => ({}), listening: async () => null,
    tickets: async () => (looks++, await new Promise(done => setTimeout(done, 50)), [])});
  await Promise.all(Array.from({length: 20}, () => work.look()));
  assert.equal(looks, 1);
});

test('Kim sees plain sentences without the names of agents, and the questions once', async t => {
  const w = world(t);
  const chat = w.chat();
  const work = w.make();
  chat.orders('MapSpeed', 'x', {i: 'Making the map faster'});
  chat.orders('Judge', 'x', {i: 'Checking what MapSpeed built'});
  await work.look();
  await work.add({what: 'Printing the cards', project: 'Walnut', for: ['need-1a']});
  await work.add({what: 'The new version', project: 'Walnut', why: 'Waits for Apple'});
  w.needs = [{id: 'need-1a', status: 'open', project: 'Walnut', question: 'Print 100 or 500?', kind: 'question', askedAt: START}];
  await work.look();
  const view = await work.view({open: w.needs, batches: [{name: 'b1', area: 'ORB', stage: 'building', items: [{text: 'Fix the label'}, {text: 'And more'}]}], todos: [{area: 'Walnut', open: 3}]});
  assert.deepEqual(view.now.map(r => r.text), ['Fix the label (and 1 more).']);
  assert.equal(view.more.now, 2, 'what is written for agents is only counted');
  assert.deepEqual(view.needsYou.map(r => [r.text, r.need]), [['Print 100 or 500?', 'need-1a']]);
  assert.deepEqual(view.waiting.map(r => [r.text, r.state]), [['The new version.', 'Waits for Apple.']]);
  assert.ok(!JSON.stringify([view.now, view.waiting]).includes('MapSpeed'));
  assert.deepEqual(view.todos, [{area: 'Walnut', open: 3}]);
});

test('"go on" is only a wait when somebody is told to wait for it', () => {
  assert.ok(holdOf('Good. No heavy runs until I write "go on". Then test.'));
  assert.ok(holdOf('Built. It waits for your "go on".'));
  assert.equal(holdOf('Go on with the tests.'), null);
});

test('a plan is free while one of its accounts is, and not knowing never holds work back', async () => {
  const report = (provider, used, resetsAt, id = 'x:7d') => ({provider, limits: [{id, amount: {used, unit: 'percent'}, window: {resetsAt}}]});
  const plans = readPlans(JSON.stringify({reports: [report('anthropic', 100, 50), report('anthropic', 20, 90), report('xai-oauth', 99, 70), report('xai-oauth', 98, 60), report('google-ai-ultra', 52, 9), report('anthropic', 100, 9, 'anthropic:7d:fable')]}));
  assert.deepEqual(plans, {claude: {free: true}, grok: {free: false, until: 60}, gemini: {free: true}});
  assert.deepEqual(['google-ai-ultra/gemini-4-neon', 'xai-oauth/grok-4.7', '', 'anthropic/claude-opus-5-6', 'local/deepseek'].map(planOf), ['gemini', 'grok', 'claude', 'claude', null]);
  assert.deepEqual(await createPlans({read: async () => { throw new Error('offline'); }})(), {});
});
