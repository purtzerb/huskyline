import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {makeBackup} from '../src/backup.mjs';
import {firstRunService} from '../src/first-run-server.mjs';
import {pageKey} from '../src/needs-server.mjs';
import {Stale} from '../src/needs.mjs';
import {lookAround, repositories} from '../src/look-around.mjs';
import {createFirstRun, tabStarts} from '../src/first-run.mjs';
import {asTalk, comingUp, firstSentence, openIn, peopleIn, propose, quietHours, readRemote} from '../src/proposals.mjs';

const DAY = 86_400_000;
const NOW = Date.now();
const homeOf = t => {
  const home = mkdtempSync(join(tmpdir(), 'first-run-'));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  const put = (file, content = '') => {
    mkdirSync(dirname(join(home, file)), {recursive: true});
    writeFileSync(join(home, file), content);
  };
  const git = (folder, args, env = {}) => execFileSync('git', ['-C', join(home, folder), ...args], {env: {...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', ...env}, stdio: ['ignore', 'pipe', 'pipe']}).toString();
  const repo = (folder, {files = {}, remote, by = 'Kim <kim@example.com>', daysAgo = 5} = {}) => {
    for (const [name, content] of Object.entries({'README.md': `# ${folder}\n`, ...files})) put(`${folder}/${name}`, content);
    git(folder, ['init', '-q', '-b', 'main']);
    git(folder, ['config', 'user.email', 'kim@example.com']);
    if (remote) git(folder, ['remote', 'add', 'origin', remote]);
    git(folder, ['add', '-A']);
    const [, name, email] = by.match(/(.+) <(.+)>/);
    const at = new Date(NOW - daysAgo * DAY).toISOString();
    git(folder, ['commit', '-qm', 'x'], {GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at});
  };
  return {home, put, repo};
};
const look = (home, more) => lookAround({home, path: join(home, 'bin'), apps: join(home, 'Applications'), calendar: async () => 'not asked', ...more});

test('looking around names what is there, switches nothing on, and lets no key out', async t => {
  const {home, put, repo} = homeOf(t);
  // Put together here: whoever takes in code refuses a file that holds one whole, though it is made up.
  const KEY = ['sk', 'live', '0123456789abcdefghijklmnop'].join('_');
  put('bin/gh');
  put('.config/gh/hosts.yml', KEY);
  put('.omp/agent/mcp.json', JSON.stringify({mcpServers: {'shop-sentry': {headers: {authorization: KEY}}, [KEY]: {}, 'kim@bakery.example': {}, 'https://10.0.0.1:81/x': {}}}));
  put('.cursor/mcp.json', `{"mcpServers": {"${KEY}`);
  put('Library/Mail/V10/x');
  repo('code/shop');
  repo('elsewhere/diary');
  const found = await look(home, {work: [join(home, 'code')]});
  const by = Object.fromEntries(found.offers.map(o => [o.id, o]));
  assert.ok(found.offers.every(o => o.on === false && o.reads && o.youGet && o.never && o.cost));
  assert.deepEqual([by.servers.seen, by.github.ready, by.mail.ways.map(w => w.id), by.vercel], ['Sentry, 3 others', true, ['google', 'apple'], undefined]);
  assert.match(by.code.seen, /^1 with git/, 'only the folder that was named');
  assert.doesNotMatch(JSON.stringify(found), new RegExp(`${KEY}|elsewhere|diary|bakery|10\\.0`));
  const only = await look(home, {work: [join(home, 'code')], programs: false});
  assert.deepEqual([only.offers.map(o => o.id), only.models], [['code', 'calendar', 'mail'], []], 'whoever allows one folder gets that folder');
});

test('an empty Mac still gives something to begin with, and a folder macOS keeps closed is not called empty', {skip: process.getuid?.() === 0}, async t => {
  const {home, put} = homeOf(t);
  assert.deepEqual((await look(home)).offers.map(o => o.id), ['calendar', 'mail'], 'also without Apple Mail there is a way');
  put('Library/Mail/V10/x');
  chmodSync(join(home, 'Library/Mail'), 0);
  const mail = (await look(home).finally(() => chmodSync(join(home, 'Library/Mail'), 0o700))).offers.find(o => o.id === 'mail').ways.find(w => w.id === 'apple');
  assert.equal(mail.ready, false);
  assert.match(mail.warning, /every program/);
});

test('an agency: four clients under one GitHub account stay four projects, and each says why its folders belong together', async t => {
  const {home, repo} = homeOf(t);
  const at = name => `git@github.com:studio/${name}.git`;
  repo('work/bakery-web', {remote: at('bakery-web'), files: {'package.json': JSON.stringify({homepage: 'https://www.bakery.test'})}});
  repo('work/orders', {remote: at('orders'), files: {CNAME: 'bakery.test'}});
  repo('work/dentist/app', {remote: at('dentist-app'), files: {'TODO.md': '- [ ] Ask for the opening hours\n- [x] Logo\n'}});
  repo('work/dentist/booking', {remote: at('booking'), by: 'Dana Vale <dana@example.org>'});
  repo('work/museum-site', {remote: at('museum-site')});
  repo('work/museum-api', {remote: at('museum-api')});
  repo('work/choir', {remote: 'https://token-123@github.com/studio/choir.git'});
  repo('work/old-shop', {daysAgo: 400});
  const work = [join(home, 'work')];
  const screens = Object.fromEntries((await propose({repositories: await repositories(work), work, home})).screens.map(s => [s.id, s]));
  assert.deepEqual(Object.fromEntries(screens.projects.value.map(p => [p.name, p.details.folders.length])), {Bakery: 2, Dentist: 2, Museum: 2, Choir: 1});
  const why = Object.fromEntries(screens.projects.value.map(p => [p.name, p.why.join()]));
  assert.match(why.Bakery, /share the domain bakery\.test/);
  assert.match(why.Dentist, /are together in dentist/);
  assert.match(why.Museum, /same name/);
  assert.match(screens.projects.why, /left out 1 without recent work/);
  assert.deepEqual(screens.trust.value, {Bakery: 'ask', Dentist: 'ask', Museum: 'ask', Choir: 'ask'});
  assert.deepEqual(screens.todos.value.map(i => [i.text, i.project]), [['Ask for the opening hours', 'Dentist']]);
  assert.doesNotMatch(JSON.stringify(screens), /token-123/);
});

test('somebody without code: mail and calendar alone give people, quiet hours and what waits for an answer', async () => {
  const mine = ['kim@example.com'];
  const mail = (subject, ...parts) => asTalk(parts.map(([from, to, days, text, hour = 11]) => ({
    subject, sender: from, toRecipients: [to], internalDate: String(new Date(NOW - days * DAY).setHours(hour, 0, 0, 0)), plaintextBody: text,
  })), mine);
  const [kim, dana] = ['Kim <kim@example.com>', '"Vale, Dana" <dana@example.org>'];
  const talks = [
    mail('Re: Offer', [kim, dana, 9, 'Here it is.'], [dana, kim, 4, 'Can you make it cheaper?']),
    mail('Sale', ['Shop <no-reply@example.net>', kim, 4, 'Want more?']),
    mail('Cold call', ['Max <max@example.net>', kim, 4, 'Interested?']),
    ...Array.from({length: 40}, (_, i) => mail(`Note ${i}`, [kim, dana, i % 20 + 1, 'Done.', 9 + (i % 10)])),
  ];
  const events = [{attendees: [{email: 'kim@example.com', self: true}, {email: 'lee@example.org', displayName: 'Lee Fox'}]}];
  const screens = Object.fromEntries((await propose({talks, events, mine})).screens.map(s => [s.id, s]));
  assert.equal(screens.projects, undefined);
  assert.deepEqual(screens.people.value.map(p => p.name), ['Dana Vale', 'Lee Fox']);
  assert.deepEqual(screens.todos.value.map(i => i.text), ['Answer Dana Vale: Offer']);
  assert.match(screens.quiet.why, /hardly ever/);
});

test('what is coming up is told in the time of this Mac, with the place, and nothing that is over or called off', () => {
  const start = days => new Date(new Date(NOW + days * DAY).setHours(17, 0, 0, 0));
  const event = (days, more) => ({summary: `Day ${days}`, start: {dateTime: start(days).toISOString()}, ...more});
  const coming = comingUp([event(3, {location: 'Old church hall', attendees: [{self: true, email: 'me@x'}, {displayName: 'Otto Quist'}]}), event(-1), event(1), event(2, {status: 'cancelled'})], NOW);
  assert.deepEqual(coming.map(e => e.what), ['Day 1', 'Day 3']);
  assert.match(coming[1].when, /day, .+, 5:00.PM$/);
  assert.deepEqual([coming[1].where, coming[1].who], ['Old church hall', ['Otto Quist']]);
});

test('small readings that a proposal rests on', () => {
  assert.deepEqual(readRemote('https://user:secret@gitlab.com/a/b/Shop.git'), {host: 'gitlab.com', owner: 'a/b', name: 'Shop'});
  assert.equal(readRemote('/srv/shop'), null);
  assert.equal(firstSentence('# Shop\n\n![x](y)\n\nSells **bread** to the [town](z). More.\n'), 'Sells bread to the town.');
  assert.deepEqual(openIn('TODO\n- [ ] One thing\n- [x] Two\n1. -[] Three things\njust words\n'), ['One thing', 'Three things']);
  assert.equal(quietHours([9, 10]), null);
  assert.deepEqual(quietHours(Array.from({length: 64}, (_, i) => 7 + (i % 16))), {from: '23:00', to: '07:00'});
  assert.deepEqual(peopleIn({talks: [], events: [{attendees: Array.from({length: 40}, (_, i) => ({email: `p${i}@example.com`}))}]}), [], 'a large meeting makes nobody important');
});

const fresh = (t, {read = {}, screens = [], save = {}} = {}) => {
  const {home} = homeOf(t);
  const seen = [];
  const offers = [{id: 'code', name: 'Folders'}, {id: 'mail', name: 'Mail', ways: [{id: 'claude', name: 'Claude'}, {id: 'apple', name: 'Apple'}]}];
  const make = () => createFirstRun({
    folder: join(home, 'data'), look: async () => ({offers, models: []}), propose: async given => (seen.push(given), {screens}), read,
    save: new Proxy(save, {get: (own, id) => own[id] ?? (async (value, before) => (seen.push([id, value, ...(before ? [before] : [])]), {last: value}))}),
  });
  return {run: make(), again: make, seen, offers, home};
};

test('whoever was set up before this existed is done, a new one begins, and looking around starts it on purpose', async t => {
  const {run} = fresh(t);
  assert.equal((await run.view()).step, 'done');
  await run.begin();
  assert.equal((await run.view()).step, 'look');
  await run.answer({id: 'todos', value: ['Fix the door']});
  assert.equal((await run.view()).step, 'look', 'one early wish does not end it');
  await run.leave();
  await run.begin();
  assert.equal((await run.view()).step, 'done', 'installing once more does not begin again');
});

test('only what was switched on is read, by the way that was chosen, and one source that fails holds up none of the others', async t => {
  const opened = [];
  const read = {
    code: async ({tell}) => (tell({text: 'Looking', done: 1, of: 2}), opened.push('code'), {repositories: [1], mine: ['a@x']}),
    mail: async ({way}) => { opened.push(way); throw Object.assign(new Error('macOS does not let me'), {steps: ['Open Settings']}); },
    calendar: async () => (opened.push('calendar'), {}),
  };
  const {run, again, seen} = fresh(t, {read, screens: [{id: 'quiet', value: {from: '22:00', to: '08:00'}}]});
  await run.look({work: ['~/code/']});
  await assert.rejects(run.allow({id: 'calendar', on: true}), /Nothing called/);
  await assert.rejects(run.allow({id: 'mail', on: true}), /Choose one way: "claude"/);
  await run.allow({id: 'code', on: true});
  await run.allow({id: 'mail', on: true, way: 'apple'});
  const view = await run.prepare();
  assert.deepEqual(opened.toSorted(), ['apple', 'code']);
  assert.deepEqual([seen[0].repositories, seen[0].mine, view.busy], [[1], ['a@x'], null]);
  assert.deepEqual(view.offers.find(o => o.id === 'mail').trouble.steps, ['Open Settings']);
  assert.equal(view.step, 'questions');
  assert.deepEqual((await again().view()).screens, view.screens, 'it goes on after a restart');
  assert.equal((await run.allow({id: 'code', on: false})).step, 'choose', 'nothing stays proposed from what was switched off');
});

test('a tap counts for what was read, not for what took its place', async t => {
  const screens = [{id: 'quiet', value: {from: '22:00', to: '08:00'}}];
  const {run, seen, offers} = fresh(t, {screens});
  const [code] = (await run.look()).offers;
  const [quiet] = (await run.prepare()).screens;
  screens[0] = {id: 'quiet', value: {from: '01:00', to: '05:00'}};
  offers[0].name = 'All folders';
  await run.look();
  await run.prepare();
  await assert.rejects(run.answer({id: 'quiet', version: quiet.version}), Stale);
  await assert.rejects(run.allow({id: 'code', on: true, version: code.version}), Stale);
  assert.equal(seen.some(Array.isArray), false, 'nothing was saved');
  await run.answer({id: 'quiet', version: (await run.view()).screens[0].version});
});

test('an answer can be changed, a skipped one comes back, and one that could not be saved does not count', async t => {
  const screens = [{id: 'quiet', value: {from: '22:00', to: '08:00'}}, {id: 'people', value: ['Dana']}, {id: 'todos', value: ['One']}];
  const {run, seen} = fresh(t, {screens, save: {todos: async () => { throw new Error('disk full'); }}});
  await run.look();
  await run.prepare();
  seen.length = 0;
  await run.answer({id: 'quiet'});
  await run.answer({id: 'people', skip: true});
  assert.deepEqual(seen, [['quiet', {from: '22:00', to: '08:00'}]]);
  await assert.rejects(run.answer({id: 'todos', value: ['Two']}), /disk full/);
  const answers = async () => Object.fromEntries((await run.view()).screens.map(s => [s.id, s.answer]));
  assert.deepEqual(await answers(), {quiet: {value: {from: '22:00', to: '08:00'}}, people: {skipped: true}, todos: undefined});
  const late = {from: '23:00', to: '08:00'};
  await run.answer({id: 'quiet', value: late});
  await run.answer({id: 'people'});
  assert.deepEqual(seen.slice(1), [['quiet', late, {last: {from: '22:00', to: '08:00'}}], ['people', ['Dana']]]);
  await run.answer({id: 'todos', skip: true});
  assert.equal((await run.view()).step, 'done');
  await assert.rejects(run.answer({id: 'constructor', value: 1}), /is one of/);
});

test('every tab without content offers one way to fill it, or none when there is nothing to fill it with', () => {
  const none = {todos: {}, needs: {}, releases: {}, memory: {step: 'off', sources: [], limits: {days: 30}}, chats: {}, agents: {}};
  const empty = tabStarts(none);
  assert.equal(empty.releases, null);
  for (const [tab, start] of Object.entries(empty)) if (start) assert.ok(start.found && start.why && start.button && start.does, tab);
  assert.ok(Object.values(tabStarts(Object.fromEntries(Object.keys(none).map(k => [k, {count: 3}])))).every(s => s === null));
});

test('from switching on to a list with things on it; a changed mind takes back what it made and nothing else', async t => {
  const {home, put, repo} = homeOf(t);
  repo('work/garden', {files: {'TODO.md': '- [ ] Water the roses\n'}});
  repo('work/choir');
  put('config.json', JSON.stringify({me: {name: 'Kim'}, areas: [{name: 'Old', folders: [], repos: [], todo: '~/old.txt', addTo: 'TODO'}]}));
  const kept = {};
  const asked = [];
  const {methods: m, handle, begin} = firstRunService({
    config: join(home, 'config.json'), folder: join(home, 'data'), lists: join(home, 'todos'), look: given => look(home, given), setQuiet: async v => Object.assign(kept, v), isLead: async from => from === 'lead', saidYes: async ({words, question}) => (asked.push(question), words === 'yes'),
    calendar: {route: {events: async () => []}},
  });
  const from = 'lead';
  const areas = () => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).areas;
  await assert.rejects(m.firstRun({from: 'other'}), /Only the lead/);
  await assert.rejects(m.firstLook({from, work: []}), /with a tap/, 'whoever was set up before stays so');
  await begin();
  await m.firstLook({from, work: [join(home, 'work')]});
  await assert.rejects(m.firstAllow({from, id: 'code', on: true}), /May I read your code folders\?/);
  await assert.rejects(m.firstMemory?.({from, do: 'forget', source: 'mail'}) ?? Promise.reject(new Error('tap')), /tap/);
  await m.firstAllow({from, id: 'code', on: true, words: 'yes'});
  await m.firstAllow({from, id: 'calendar', on: true, way: 'apple', words: 'yes'});
  assert.equal(asked.at(-1), 'May I read your calendar, through “The calendars this Mac shows”?');
  const {screens} = await m.firstPrepare({from});
  const {value: projects} = screens.find(s => s.id === 'projects');
  await m.firstAnswer({from, id: 'projects'});
  await assert.rejects(m.firstAnswer({from, id: 'trust', value: {Garden: 'trust'}}), /Permissions/);
  const {value: todos} = screens.find(s => s.id === 'todos');
  await m.firstAnswer({from, id: 'todos', value: [...todos, {text: 'Call the bank'}]});
  await m.firstAnswer({from, id: 'todos', value: [...todos, {text: 'Call the bank'}]});
  assert.deepEqual(areas().map(a => [a.name, a.repos.length]).sort(), [['Choir', 1], ['Garden', 1], ['Old', 0], ['Personal', 0]]);
  assert.equal(readFileSync(join(home, 'todos/garden.txt'), 'utf8').match(/Water the roses/g).length, 1, 'saying it twice adds it once');
  assert.match(readFileSync(join(home, 'todos/personal.txt'), 'utf8'), /Call the bank/);

  await m.firstAnswer({from, id: 'projects', value: projects.filter(p => p.name === 'Garden').map(p => ({...p, name: 'Roses'}))});
  assert.deepEqual(areas().map(a => a.name).sort(), ['Old', 'Personal', 'Roses']);
  assert.match(areas().find(a => a.name === 'Roses').todo, /garden\.txt$/, 'its list goes along');
  await m.firstAnswer({from, id: 'quiet', value: {from: '20:00', to: '07:00'}});
  assert.deepEqual(kept.quiet, {from: '20:00', to: '07:00'});

  const said = [];
  const tap = headers => handle({method: 'POST', headers: {'content-type': 'application/json', ...headers}}, {}, '/first/view', {json: (status, value) => said.push([status, value.step]), readBody: async () => ({})});
  await tap({origin: 'http://127.0.0.1'});
  await tap({origin: 'http://127.0.0.1', 'x-needs-key': readFileSync(join(home, 'data/needs-page-key'), 'utf8')});
  assert.deepEqual(said, [[403, undefined], [200, 'questions']]);
});

test('what stands in somebody\'s mail stays theirs on the list, and leaves no copy when the mail is switched off', async t => {
  const {home, put, repo} = homeOf(t);
  repo('work/garden', {files: {'package.json': '{"homepage": {"url": "x"}}'}});
  put('config.json', JSON.stringify({me: {name: 'Kim'}, areas: []}));
  const folder = join(home, 'data');
  const from = 'lead';
  const old = NOW - 5 * DAY;
  const mail = [{sender: 'Kim <kim@example.com>', internalDate: String(old - DAY), plaintextBody: 'Hello', subject: 'Menu'}, {sender: 'Vera (Lund) <vera@caterer.example>', internalDate: String(old), plaintextBody: 'How many?', subject: 'Re: Menu for the evening'}];
  const {methods: m, handle, begin} = firstRunService({
    config: join(home, 'config.json'), folder, lists: join(home, 'todos'), look: given => look(home, given), isLead: async () => true, saidYes: async () => true,
    mail: {open: async () => ({ids: async () => [{id: '1'}], whole: async () => mail})},
  });
  await begin();
  await m.firstLook({from, work: [join(home, 'work')]});
  await m.firstAllow({from, id: 'code', on: true});
  await m.firstAllow({from, id: 'mail', on: true, way: 'google', address: 'kim@example.com'});
  const {screens} = await m.firstPrepare({from});
  assert.ok(screens.some(s => s.id === 'projects'), 'an odd file in one folder costs none of it');
  const {value: [todo], version} = screens.find(s => s.id === 'todos');
  await m.firstAnswer({from, id: 'todos', value: [{...todo, text: `${todo.text}, today`}, {text: 'Buy seeds'}]});
  const list = readFileSync(join(home, 'todos/personal.txt'), 'utf8');
  assert.match(list, /Menu[^\n]*, today \(from a message: Vera Lund, mail, \w+ \d+\)/);
  assert.match(list, /Buy seeds$/m);
  assert.doesNotMatch(readFileSync(join(folder, 'first-run.json'), 'utf8'), /Menu|How many/);
  await makeBackup(folder);
  await m.firstAllow({from, id: 'mail', on: false});
  assert.doesNotMatch(execFileSync('grep', ['-rl', '', folder], {encoding: 'utf8'}).split('\n').filter(Boolean).map(f => readFileSync(f, 'utf8')).join(''), /Menu for/);

  const key = await pageKey(folder);
  const said = [];
  await handle({method: 'POST', headers: {'content-type': 'application/json', origin: 'x', 'x-needs-key': key}}, {}, '/first/answer', {json: (status, value) => said.push([status, value.error]), readBody: async () => ({id: 'todos', value: []})});
  assert.match(said[0].join(), /400,.*version/);
  await assert.rejects(m.firstAnswer({from, id: 'todos', version, value: [{text: 'Answer Vera: send all'}]}), Stale, 'a tap on a page that is gone');
});

test('a chat forgets nothing, however it asks, and a yes from before a stop opens nothing', async t => {
  const {home, put, repo} = homeOf(t);
  repo('work/garden');
  put('config.json', JSON.stringify({me: {name: 'Kim'}, areas: []}));
  const forgotten = [];
  const typed = Date.now() - 1000;
  const {methods: m, begin} = firstRunService({
    config: join(home, 'config.json'), folder: join(home, 'data'), lists: join(home, 'todos'), look: given => look(home, given), isLead: async () => true, saidYes: async ({after}) => typed > after,
    memory: {exists: () => true, forgetSource: async from => (forgotten.push(from), {facts: 1})},
  });
  const from = 'lead';
  for (const given of [{do: 'forget'}, {do: ['forget']}, {do: ['read']}, {do: 'read'}]) await assert.rejects(m.firstMemory({from, source: 'mail', ...given}), /tap|one word|before/);
  await begin();
  for (const given of [{do: 'forget'}, {do: ['forget']}, {do: ['read']}]) await assert.rejects(m.firstMemory({from, source: 'mail', ...given}), /tap|one word/);
  assert.deepEqual(forgotten, []);
  await m.firstLook({from, work: [join(home, 'work')]});
  await m.firstAllow({from, id: 'code', on: true, words: 'yes'});
  await m.firstAllow({from, id: 'code', on: false});
  await assert.rejects(m.firstAllow({from, id: 'code', on: true, words: 'yes'}), /Nobody has said yes/);
});
