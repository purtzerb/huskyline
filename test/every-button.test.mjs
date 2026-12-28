import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {nightOf} from '../src/night.mjs';
import {ROOT} from '../src/util.mjs';

/**
 * Every button and every view of the pane, once, against the real server with a made-up data folder. Tests with made-up answers
 * do not see that a line behind a tap cannot run at all. Each step is [address, what is sent, what is refused]; a refusal has
 * to be this one. What is new in the pane or the server and has no step here fails.
 */

const freePort = () => new Promise(done => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(() => done(port));
  });
});
/** What only says that the code itself is broken. */
const FAULT = /(?:Type|Reference|Syntax|Range)Error|is not (?:a function|defined|iterable|a constructor)|Cannot (?:read|set|destructure|convert|access)|must be of type|Unexpected token/;
const NOBODY = /[Nn]o lead chat is open|lead chat is not open|lead chat.*open/;
const NO_PROGRAM = /Command failed: \/usr\/bin\/false/;
const CHAT = '11111111-1111-4111-8111-111111111111';

const luau = () => readdirSync(join(ROOT, 'tern'), {recursive: true}).filter(f => f.endsWith('.luau')).map(f => readFileSync(join(ROOT, 'tern', f), 'utf8')).join('\n');

test('every button and view of the pane goes through the real server', {timeout: 120_000}, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'huskyline-buttons-')));
  const [data, repo, todo, picture] = [join(home, 'data'), join(home, 'walnut/app'), join(home, 'walnut/todo.txt'), join(home, 'walnut/p.html')];
  for (const dir of [data, repo, join(home, 'other')]) mkdirSync(dir, {recursive: true});
  writeFileSync(todo, '==== NOW ====\n1. -[] Water the garden\n2. -[] Mend the fence\n   It leans\n');
  writeFileSync(picture, '<p>The garden</p>');
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Kim', '-c', 'user.email=kim@example.com', ...args], {stdio: 'ignore'});
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'Start');
  writeFileSync(join(home, 'config.json'), JSON.stringify({me: {name: 'Kim'}, appName: 'Husky', ownList: {todo: join(home, 'own.txt')}, areas: [{name: 'Walnut', todo, addTo: 'NOW', folders: [join(home, 'walnut')], repos: [repo]}, {name: 'ORB', folders: [], repos: []}], topics: [{name: 'Walnut', about: 'A garden', groups: ['Ground']}]}));
  // A Tern that does what it is told and writes it down.
  writeFileSync(join(home, 'tern'), `#!/bin/sh\necho "$*" >> '${join(home, 'tern.log')}'\nif [ "$1" = ls ]; then echo '{"sessions":[]}'; else echo '{"ok":{"blocks":[]}}'; fi\n`, {mode: 0o755});
  const night = nightOf(Date.now());
  const yesterday = nightOf(Date.now() - 86_400_000);
  const job = key => ({key, project: 'Walnut', text: 'Read the reviews', task: 'Read them all', model: 'x', plan: 'Grok', mac: 'light'});
  writeFileSync(join(data, 'night.json'), JSON.stringify({handled: {}, nights: {[night]: {jobs: [job('a')], proposedAt: 5}, [yesterday]: {jobs: [job('b')], proposedAt: 4, startedAt: 4}}}));
  const port = String(await freePort());
  const env = {
    PATH: process.env.PATH, HOME: home, USER: 'kim', HUSKYLINE_ENDS_WITH: process.env.HUSKYLINE_ENDS_WITH, LANG: 'en_US.UTF-8', HUSKYLINE_PORT: port, HUSKYLINE_TAPPER: process.execPath, HUSKYLINE_DATA: data, HUSKYLINE_CONFIG: join(home, 'config.json'),
    HUSKYLINE_TASKS: join(home, 'tasks'), HUSKYLINE_LEAD: join(home, 'lead'), HUSKYLINE_TERN: join(home, 'tern'),
  };
  const chats = join(home, '.claude/projects/walnut');
  mkdirSync(chats, {recursive: true});
  writeFileSync(join(chats, `${CHAT}.jsonl`), `${JSON.stringify({type: 'user', sessionId: CHAT, cwd: repo, timestamp: new Date().toISOString(), message: {role: 'user', content: 'Water the garden'}})}\n`);
  // What the lead noted: two people, one of them with something private, and how Kim wants things.
  const noted = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '--no-warnings', '-e', `
    const {createMemory} = await import(${JSON.stringify(join(ROOT, 'src/memory.mjs'))});
    const {createLessons} = await import(${JSON.stringify(join(ROOT, 'src/lessons.mjs'))});
    const memory = createMemory({keyOf: async () => Buffer.alloc(32, 7)});
    const out = {};
    for (const [name, value] of Object.entries({
      dana: () => memory.remember({name: 'Dana Fischer', who: 'Runs the shop', fact: 'Prefers mornings', source: 'chat'}),
      garden: () => memory.remember({name: 'The garden', kind: 'topic', fact: 'It is large', source: 'chat'}),
      yard: () => memory.remember({name: 'The yard', kind: 'topic', fact: 'It is paved', source: 'chat'}),
      lawn: () => memory.remember({name: 'Lawn', kind: 'topic', fact: 'It is green', source: 'chat'}),
      joined: async () => memory.store().merge('topic-lawn', 'topic-the-yard', {own: true}),
      wish: () => createLessons().prefer({text: 'Answers are short', words: 'keep it short'}),
    })) out[name] = await value();
    console.log(JSON.stringify(out));
  `], {env, encoding: 'utf8'}));

  const log = join(home, 'server.log');
  const out = openSync(log, 'a');
  const server = spawn(process.execPath, ['--import', join(ROOT, 'test/helpers/only-fakes.mjs'), join(ROOT, 'src/server.mjs')], {stdio: ['ignore', out, out], env});
  closeSync(out);
  t.after(() => {
    server.kill('SIGKILL');
    rmSync(home, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
  });
  const base = `http://127.0.0.1:${port}`;
  let key = '';
  const ask = async (address, body) => {
    const res = await fetch(base + (address.startsWith('/') ? address : `/api/${address}`), {method: 'POST', headers: {'content-type': 'application/json', origin: base, 'x-needs-key': key, connection: 'close'}, body: JSON.stringify(body)});
    return {status: res.status, value: await res.json()};
  };
  const ready = async work => {
    for (let i = 0; i < 300; i++) {
      const found = await Promise.resolve().then(work).catch(() => null);
      if (found) return found;
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error(`The server did not start:\n${readFileSync(log, 'utf8')}`);
  };
  await ready(() => ask('version', {}));
  await ask('needs', {});
  key = await ready(() => readFileSync(join(data, 'needs-page-key'), 'utf8').trim());


  const pressed = new Set();
  const broken = [];
  const press = async (address, body = {}, refused) => {
    pressed.add(address);
    const {status, value} = await ask(address, body);
    const said = `${address} ${JSON.stringify(body).slice(0, 200)} → ${status} ${JSON.stringify(value).slice(0, 300)}`;
    // All that is broken is named at once.
    if (FAULT.test(value?.error ?? '') || (refused ? !refused.test(value?.error ?? '') : status !== 200)) broken.push(said);
    return value;
  };

  // Needs
  const need = async (more = {}) => (await ask('need', {project: 'Walnut', kind: 'approval', question: `Release it, ${Math.random()}?`, background: 'It is ready.', covers: {commit: 'a1b2c3d', changes: 'All', risk: 'Low', tested: 'Yes'}, ...more})).value;
  const [one, two, three] = [await need(), await need(), await need()];
  await press('/needs/snooze', {id: one.id, version: one.version, until: '2099-01-01'});
  const {once} = await press('/needs/once', {id: two.id, version: two.version});
  await press('/needs/answer', {id: two.id, version: two.version, choice: 'Yes', submission: 's-1', once, device: 'phone'});
  await press('/needs/snooze', {id: two.id, version: two.version, until: '2099-01-01'});
  await press('/needs/undo', {submission: 's-1'});
  await press('/needs/put-off', {project: 'Walnut', until: '2099-01-01', submission: 's-0'});
  await press('/needs/put-off', {project: 'Walnut'});
  await press('/needs/batch', {items: [{id: three.id, version: three.version}], action: 'reject', submission: 's-2'});

  // Requests
  const wish = (await press('/requests/add', {text: 'A blue gate', project: 'Walnut'})).id;
  await press('/requests/add', {text: 'A red gate', project: 'Walnut'});
  for (const name of ['top', 'up', 'down', 'urgent', 'later', 'seen', 'unseen']) await press(`/requests/${name}`, {id: wish});
  await press('/requests/restore', {id: wish, before: {rank: 1}});
  await press('/requests/project', {id: wish, project: 'ORB'});
  await press('/requests/back', {id: wish, text: 'Rounder'});

  // What goes along. No program is asked here who taps, so nobody is taken for the pane; `along.test.mjs` presses them for real.
  await press('/along/look', {field: 'request-new', pane: 1});
  await press('/along/open', {id: picture}, /That file is gone/);
  for (const name of ['attach', 'pick', 'leave', 'take', 'back']) await press(`/along/${name}`, {field: 'request-new', pane: 1, text: picture, id: 'x'}, /Only the pane itself/);

  // Ideas
  const idea = (await press('/ideas/add', {text: 'A map of quiet walks', projects: ['Walnut']})).id;
  const other = (await press('/ideas/add', {text: 'A bench under the oak'})).id;
  await press('/ideas/seen', {id: idea});
  await press('/ideas/say', {id: idea, text: 'Also at night'});
  await press('/ideas/love', {id: idea, on: true});
  await press('/ideas/more', {id: idea});
  await press('/ideas/projects', {id: idea, projects: ['Walnut', 'ORB']});
  await press('/ideas/done', {id: other});
  await press('/ideas/back', {id: other});
  await press('/ideas/no', {id: other});
  await press('/ideas/reason', {id: other, text: 'Too much work'});
  await press('/ideas/back', {id: other});
  await press('/ideas/undo', {id: other});
  await press('/ideas/back', {id: other});
  await press('/ideas/later', {id: other, until: '2099-01-01', text: 'After the winter'});
  await press('/ideas/yes', {id: idea, asked: 't-000000'}, /That question is over/);
  const yes = await press('/ideas/yes', {id: idea, text: 'All of it at once'});
  assert.deepEqual([yes.covers, yes.undo > 50_000], ['A first small try. To build and try, nothing more.', true]);
  await press('/ideas/undo', {id: idea});
  await press('/ideas/no', {id: idea, text: 'Too early'});
  await press('/ideas/undo', {id: idea});
  await press('/ideas/yes', {id: idea, text: 'All of it at once'});
  await press('/ideas/spark', {id: idea, text: 'A bench at each quiet spot'});
  await press('/ideas/spark', {id: idea, offered: 't-000000'}, /not there any more/);
  assert.equal((await press('/ideas/subject', {id: idea})).subject, 'subject:a-map-of-quiet-walks');
  await press('/ideas/stop', {id: idea});
  await press('/ideas/yes', {id: idea});
  await press('/ideas/correct', {text: 'I like benches'});
  await press('/ideas/open', {id: 'show-00000000', pane: 7}, /is gone/);
  await press('/ideas/look', {id: 'show-00000000'}, /is gone/);
  await press('/ideas/draw', {id: idea, file: 'show-00000000', mime: 'image/png', data: 'eA=='}, /not there any more/);
  await press('ideaOne', {id: idea});
  await press('ideaSay', {id: idea, text: 'x'}, /Only the lead chat/);

  // What to look at
  const shown = await press('show', {file: picture, title: 'The garden', request: wish, nothing: 'only to see'});
  await press('/owner/shows');
  assert.match((await press('/owner/show-look', {id: shown.id})).at, new RegExp(`^${base}/look/${shown.id}/[0-9a-f]{32}$`));
  // The same button on what asks something: a Go is a request at once, and gone again with Undo.
  const asks = await ask('show', {file: picture, title: 'A fence', project: 'Walnut', ask: 'Mend the fence?', go: 'Two planks are cut.'});
  await press('/owner/show-answer', {id: asks.value.id, how: 'go', message: 'abcdef012340'});
  await press('/owner/show-unanswer', {id: asks.value.id, message: 'abcdef012340'});
  await press('/owner/show-answer', {id: asks.value.id, how: 'hold', message: 'abcdef012341'});
  await press('/owner/show-wake', {id: asks.value.id});
  await press('/owner/show-judge', {id: shown.id, how: 'good', message: 'abcdef012345'});
  const under = async () => (await press('/owner/shows')).shows.find(s => s.id === shown.id).gone;
  assert.equal(await under(), 'good');
  assert.equal((await press('/owner/talk', {id: `show:${shown.id}`})).talk.at(-1).text, 'Looks good');
  await press('/owner/show-back', {id: shown.id, message: 'abcdef012345'});
  assert.deepEqual([await under(), (await press('/owner/talk', {id: `show:${shown.id}`})).talk], [undefined, []]);
  assert.deepEqual(await press('/owner/show-offer', {id: shown.id}), {text: ''});
  assert.deepEqual(await press('/owner/show-open', {id: shown.id, pane: 7}), {open: true});
  assert.match(readFileSync(join(home, 'tern.log'), 'utf8'), new RegExp(`"op":"open","owner":7,"url":"${base}/look/${shown.id}/[0-9a-f]{32}"`), 'Tern is given the whole address');

  // The line on top, and what has been seen
  await press('/owner/search', {text: 'garden'});
  await press('/owner/tell', {id: '0123456789ab', text: 'Hello'}, NOBODY);
  await press('/owner/state');
  await press('/owner/page-fault', {page: 'Today', text: 'attempt to index nil'});
  for (const thing of [`show:${shown.id}`, 'todo:Walnut|Water the garden', `idea:${idea}`]) {
    await press('/owner/talk-say', {id: thing, message: '0123456789ab', text: `Something about ${thing}`});
    assert.equal((await press('/owner/talk', {id: thing})).talk.at(-1).text, `Something about ${thing}`);
    await press('/owner/talk-seen', {id: thing, at: Date.now()});
  }
  const {id: garden} = await press('/owner/subject-add', {name: 'The garden'});
  assert.equal((await press('/owner/subjects')).subjects.at(-1).name, 'The garden');
  assert.deepEqual((await press('/owner/subject', {id: garden})).blocks, []);
  assert.equal((await press('/owner/talk', {id: garden})).title, 'The garden');
  await press('/owner/talk', {id: 'request:r-ffffff'}, /There is no request:r-ffffff/);
  assert.deepEqual((await press('/owner/talk-list')).talks.map(t => t.id).sort(), [...[`show:${asks.value.id}`, `show:${shown.id}`].sort(), 'subject:a-map-of-quiet-walks', 'todo:Walnut|Water the garden']);
  await press('thingSay', {id: `idea:${idea}`, text: 'x'}, /Only the lead chat/);
  await press('/owner/seen', {at: Date.now(), problems: []});
  await press('/owner/out-seen', {at: Date.now()});
  await press('/owner/away', {id: '0123456789ab'});
  await press('/owner/decisions');

  // Memory

  const people = await press('/owner/memory-list', {kind: 'person'});
  const page = await press('/owner/memory-page', {id: people.pages[0].id});
  const topics = (await press('/owner/memory-list', {kind: 'topic'})).pages;
  await press('/owner/memory-topics');
  await press('/owner/memory-move', {id: topics[0].id, places: [{project: 'Walnut', group: 'Ground'}]});
  await press('/owner/memory-split', {joined: noted.joined});
  await press('/owner/memory-reveal', {fact: page.facts[0].id});

  // System
  const {sources} = await press('/owner/sources');
  await press('/owner/source', {key: sources[0].key, on: false}, /no such source/);
  await press('/machine/stop', {id: 'gone'}, /changed meanwhile/);
  await press('/routines/set', {name: 'morning', on: false});
  await press('/routines/run', {name: 'morning'});
  const reminder = await press('remindMe', {text: 'Water it', at: '2099-01-01T10:00', from: 'x'});
  await press('/routines/cancel', {id: reminder.id});
  await press('/routines/fix', {id: 'gone'}, /nothing here/);
  await press('/trust/set', {project: 'Walnut', level: 'prepare'});
  // Back to "ask" is more freedom, and nobody here has a phone or a finger.
  await press('/trust/undo', {project: 'Walnut'}, /without asking you/);
  await press('/trust/preference-undo', {id: noted.wish.id});

  // The first hour
  const view = await press('/first/view');
  await press('/first/look');
  await press('/first/allow', {id: 'github', on: false});
  await press('/first/prepare');
  await press('/first/answer', {id: 'trust', version: 'x', skip: true}, /no longer being asked/);
  await press('/first/memory', {do: 'view'});
  await press('/first/leave');
  assert.ok(view.step);

  // The night, and what is ready
  await press('/night/start', {night, keys: ['a'], proposed: 5});
  const [piece] = readdirSync(data).filter(f => /^work.*\.json$/.test(f)).flatMap(f => readFileSync(join(data, f), 'utf8').match(/\bw-[0-9a-f]{6}\b/) ?? []);
  await press('workOne', {id: piece});
  await press('/night/useup', {maker: 'Grok', until: 'Monday'}, NOBODY);
  await press('/ready/list');
  await press('/ready/seen', {keys: ['call:x']});
  await press('/ready/opened', {key: 'call:x'});
  await press('/ready/private', {key: 'call:x'}, /over, or it has moved/);

  // Todos and chats
  const [walnut] = await press('todos');
  const [water, fence] = walnut.items;
  await press('todoDetails', {area: 'Walnut', line: fence.line, raw: fence.raw, done: true, details: {before: fence.details, after: 'It fell'}});
  await press('todoDone', {area: 'Walnut', line: water.line, raw: water.raw, done: false});
  await press('todoAdd', {area: 'Walnut', text: 'Paint the door'});
  await press('/todos/add', {area: 'Walnut', text: 'Oil the hinge'});
  await press('todoAdd', {area: 'Husky', text: 'A small fault'});
  assert.match(readFileSync(join(home, 'own.txt'), 'utf8'), /TODO[\s\S]*A small fault/, 'the tool has a list of its own, made with its first todo');
  assert.deepEqual((await press('todos')).map(l => l.area), ['Walnut', 'Huskyline']);
  await press('todoAdd', {area: 'Shop', text: 'x'}, /no todo list for "Shop"\. There are lists for: Walnut, Huskyline/);
  await press('todoOpen', {area: 'Walnut'}, NO_PROGRAM);
  await press('taskStart', {area: 'Walnut', items: [{raw: water.raw, line: water.line}], repos: ['app'], demo: false});
  for (const name of ['chatOpen', 'chatArchive', 'chatRestore']) await press(name, {id: CHAT});
  await press('agentShow', {id: CHAT}, /no longer listed/);
  await press('leadNew', {name: 'Garden', projects: ['Walnut']});
  await press('leadOpen');
  await press('projectAdd', {name: 'Shed', folder: join(home, 'other'), about: 'A shed'});

  // Everything it only reads
  for (const name of ['needs', 'tabStarts', 'requests', 'ideas', 'workView', 'tasks', 'work', 'brief', 'agents', 'routines', 'mapStatus', 'machine', 'trustView', 'room', 'nightView', 'leads', 'projects', 'train']) await press(name);
  // It asks omp how much is left.
  await press('plansView', {}, NO_PROGRAM);
  await press('agentView', {id: 'gone'}, /no longer listed/);
  await press('releaseOne', {id: 'gone'}, /no longer on the list/);

  assert.deepEqual(broken, []);
  const {value: buttons} = await ask('buttons', {});
  assert.deepEqual(buttons.filter(b => !pressed.has(b)), [], 'every button of the server has a step here');
  const code = luau();
  const asked = [...code.matchAll(/h\.ask\("(\w+)"|rows\.run\(vs, h, [^,]+, "(\w+)"|change\(vs, h, [^,]+, "(\w+)"/g)].map(m => m[1] ?? m[2] ?? m[3]);
  assert.ok(asked.length > 40, 'what the pane asks for is found');
  assert.deepEqual([...new Set(asked)].filter(n => !pressed.has(n)), [], 'every view and command of the pane has a step here');
  const paths = [...code.matchAll(/["`](\/(?:owner|needs|requests|ideas|along|todos|machine|routines|trust|first|night|ready)\/[\w-]+)["`]/g)].map(m => m[1]);
  assert.ok(paths.length > 25);
  assert.deepEqual([...new Set(paths)].filter(p => !buttons.includes(p)), [], 'the pane presses nothing the server does not have');
  // Said to nobody, as what runs behind a tap goes on alone.
  await new Promise(done => setTimeout(done, 1500));
  assert.doesNotMatch(readFileSync(log, 'utf8'), FAULT);
  assert.equal(server.exitCode, null, 'it is still up');
});
