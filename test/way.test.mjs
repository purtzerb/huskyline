import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {COUNTS_FOR, createEvidence, readMinimum, readPeople, readSwitches} from '../src/evidence.mjs';
import {labelOf, standing} from '../src/requests.mjs';
import {createWays} from '../src/way.mjs';
import {world as leadsWorld} from './helpers/leads-world.mjs';

const MINUTE = 60_000;
const T0 = Date.parse('2026-06-01T10:00:00Z');

/** A project with a server and an app, each a repo of its own, whose releases are tags, and made-up answers of all that is asked. */
const world = t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'huskyline-way-')));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 5}));
  const w = {dir, at: T0};
  const repo = name => {
    const path = join(dir, name);
    mkdirSync(path);
    const git = (...args) => execFileSync('git', ['-C', path, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, GIT_COMMITTER_DATE: new Date(w.at).toISOString(), GIT_AUTHOR_DATE: new Date(w.at).toISOString()},
    }).toString().trim();
    const write = (file, text) => {
      mkdirSync(join(path, file, '..'), {recursive: true});
      writeFileSync(join(path, file), text);
    };
    git('init', '-q', '-b', 'main');
    const self = {
      path, git, write,
      commit: (files, message = 'x') => {
        for (const [file, text] of Object.entries(files)) write(file, text);
        git('add', '-A');
        git('commit', '-q', '--allow-empty', '-m', message);
        return git('rev-parse', 'HEAD');
      },
      /** Work on a branch of its own, joined into main. */
      work: (branch, files) => {
        git('checkout', '-q', '-b', branch);
        w.at += MINUTE;
        const commit = self.commit(files);
        git('checkout', '-q', 'main');
        git('merge', '-q', '--no-ff', '-m', `Merge ${branch}`, branch);
        return {repo: path, commit, branch};
      },
      tag: (name, body = 'x') => {
        w.at += MINUTE;
        git('tag', '-a', name, '-m', body);
      },
    };
    return self;
  };
  w.server = repo('api');
  w.app = repo('app');
  const switches = keys => `export const SWITCHES = {\n${keys.map(k => `  ${k}: "What ${k} does",`).join('\n')}\n};\n`;
  w.server.commit({'shared/switches.ts': switches(['v2_old'])});
  w.app.commit({'app.json': '{"expo":{"runtimeVersion":"1.6.0"}}', 'shared/switches.ts': switches(['v2_old'])});
  w.server.tag('api/prod/2026-06-01-1000');
  for (const p of ['ios', 'android']) w.app.tag(`app/${p}-1.6.0-9`);
  w.switchFile = switches;
  w.ask = {
    switches: async () => ({v2_old: {on: true, row: true, at: T0 - 9e8}, v2_winter: {on: false, row: false, at: null}}),
    apple: async () => ({live: '1.6.0', since: T0, everyone: true}), play: async () => ({live: '1.6.0', since: T0}),
    people: async () => ({ios: {'1.6.0': 10}, android: {'1.6.0': 10}}), minimum: async () => ({ios: '1.5.0', android: '1.5.3', js: 0}),
  };
  w.area = {
    name: 'Walnut', stores: {apple: '1', play: 'x'}, switches: {repo: 'api', file: 'shared/switches.ts'}, people: {versions: {}}, minimum: {},
    branches: [{name: 'App', repo: w.app.path, live: 'main', next: 'main', tags: 'ota/production/'}, {name: 'Website', repo: w.server.path, live: 'main', next: 'main', tags: 'api/prod/', tests: 'api/staging/'}],
  };
  w.evidence = createEvidence({folder: join(dir, 'data'), areas: () => [w.area], now: () => w.at, readers: Object.fromEntries(Object.keys(w.ask).map(k => [k, area => w.ask[k](area)]))});
  w.of = async (code, more = {}) => {
    // Another look, after what was read before is due again.
    w.at += 30 * MINUTE;
    await w.evidence.refresh();
    return createWays({areas: () => [w.area], evidence: w.evidence, now: () => w.at}).of({code: [code].flat(), ...more});
  };
  w.step = (way, place) => way.steps.find(s => s.place.startsWith(place))?.text;
  return w;
};
const OTA = (runtime, phones = ['ios', 'android']) => `ota publish\nruntime: ${runtime}\n${phones.map(p => `update: ${p} group=g`).join('\n')}`;

/** A feature with a switch of its own, in the app and on the server. */
const winterOf = w => {
  const server = w.server.work('task/winter-api', {'shared/switches.ts': w.switchFile(['v2_old', 'v2_winter']), 'winter.ts': 'if (flags.v2_winter) draw();\n'});
  // The app gets the whole list of switches as a copy, with whatever others there are.
  const app = w.app.work('task/winter', {'shared/switches.ts': w.switchFile(['v2_old', 'v2_winter', 'v2_someone_elses']), 'winter.tsx': "const on = useFlag('v2_winter');\n"});
  return [server, app];
};

test('out but switched off is never live, and its own code says which switch it is', async t => {
  const w = world(t);
  const code = winterOf(w);
  assert.equal((await w.of(code)).key, 'built', 'in no release yet');
  w.server.tag('api/prod/2026-06-01-1200');
  const half = await w.of(code);
  assert.deepEqual([half.key, /Website: out/.test(half.line), /App: iPhone and Android: built/.test(half.line)], ['built', true, true], 'the server alone is not enough');
  w.app.tag('ota/production/1.6.0/2026-06-01-1300', OTA('1.6.0'));
  const off = await w.of(code);
  assert.deepEqual([off.key, off.keys, w.step(off, 'Switch')], ['off', ['v2_winter'], 'Off for everybody']);
  const shown = standing({at: 1}, {work: [{state: 'done', branch: 'x', reached: 'live'}], way: off});
  assert.deepEqual([shown.state, labelOf(shown.state, off)], ['checked', 'Out, switched off']);
  w.ask.switches = async () => ({v2_winter: {on: true, row: true, at: w.at}});
  const on = await w.of(code);
  assert.deepEqual([on.key, on.line], ['everyone', '20 of 20 active people have it']);
  // Only chosen accounts have it.
  w.ask.switches = async () => ({v2_winter: {on: false, row: true, only: 2, at: w.at}});
  const chosen = await w.of(code);
  assert.deepEqual([chosen.key, chosen.line], ['some', 'For chosen accounts: winter. 20 of 20 active people have app version 1.6.0']);
  // And switched off again later.
  w.ask.switches = async () => ({v2_winter: {on: false, row: true, at: w.at}});
  assert.equal((await w.of(code)).key, 'off');
});

test('a switch that cannot be read, or was read too long ago, says so instead of the last good state', async t => {
  const w = world(t);
  const code = winterOf(w);
  w.server.tag('api/prod/2026-06-01-1200');
  w.app.tag('ota/production/1.6.0/2026-06-01-1300', OTA('1.6.0'));
  w.ask.switches = async () => ({v2_winter: {on: true, row: true, at: w.at}});
  assert.equal((await w.of(code)).key, 'everyone');
  const read = w.at;
  w.ask.switches = async () => { throw new Error('the database is away'); };
  const dark = await w.of(code);
  assert.deepEqual([dark.key, dark.since], ['unknown', read]);
  assert.match(w.step(dark, 'Switch'), /^Not checked since /);
  assert.match(labelOf('done', dark, {now: w.at}), /^Not checked since \d+:\d\d [AP]M$/);
  w.ask.switches = async () => ({v2_winter: {on: true, row: true, at: w.at}});
  assert.equal((await w.of(code)).key, 'everyone');
  // Nobody looks any more, as when the program stood still.
  w.at += COUNTS_FOR + MINUTE;
  assert.equal((await createWays({areas: () => [w.area], evidence: w.evidence, now: () => w.at}).of({code})).key, 'unknown');
});

test('an app update is live only for the version it was made for, and says how many people that is', async t => {
  const w = world(t);
  const code = w.app.work('task/faster', {'a.ts': 'x\n'});
  w.app.commit({'app.json': '{"expo":{"runtimeVersion":"1.6.1"}}'});
  for (const p of ['ios', 'android']) w.app.tag(`app/${p}-1.6.1-10`);
  w.app.tag('ota/production/1.6.1/2026-06-01-1300', OTA('1.6.1', ['android']));
  w.ask.people = async () => ({ios: {'1.6.0': 9, '1.6.1': 1}, android: {'1.6.0': 3, '1.6.1': 6, '': 1}});
  w.ask.play = async () => ({live: '1.6.1', since: T0});
  w.ask.apple = async () => ({live: '1.6.0', since: T0, next: {version: '1.6.1', says: 'waits for Apple to review it', submitted: T0}});
  const way = await w.of(code);
  // The update is there for iPhones as well, and Apple still looks at the version it is made for.
  assert.deepEqual([way.key, way.partly, way.line], ['some', true, '6 of 10 active people on Android have it: they need app version 1.6.1. iPhone: version 1.6.1 waits for Apple to review it']);
  assert.match(w.step(way, 'App, over the air'), /^Android since .*, only for version 1\.6\.1$/);
  assert.match(w.step(way, 'App Store'), /1\.6\.1 waits for Apple to review it; sent in /);
  assert.equal(way.steps.find(s => s.place === 'App Store').state, 'wait');
  assert.equal(w.step(way, 'People'), '6 of the 10 active in the last 14 days: Android 6 of 10');
  // Named for one phone only, the other does not count.
  assert.equal((await w.of(code, {places: ['android']})).line, '6 of 10 active people on Android have it: they need app version 1.6.1');
  w.ask.people = async () => { throw new Error('away'); };
  const blind = await w.of(code);
  assert.equal(blind.key, 'unknown');
  assert.match(blind.line, /Android: how many have it was not checked since/);
  assert.equal(w.step(blind, 'App, over the air'), w.step(way, 'App, over the air'), 'when it went out is not when it was last looked at');
});

test('an update for one phone alone says for which, and that the other waits', async t => {
  const w = world(t);
  const code = w.app.work('task/fix', {'a.ts': 'x\n'});
  w.app.tag('ota/production/1.6.0/2026-06-01-1300', OTA('1.6.0', ['android']));
  const way = await w.of(code);
  assert.deepEqual([way.key, way.partly, way.line], ['some', true, '10 of 10 active people on Android have it: they need app version 1.6.0. iPhone: built, in no update yet']);
});

test('what a later release took back is not out any more', async t => {
  const w = world(t);
  const before = w.server.git('rev-parse', 'HEAD');
  const code = w.server.work('task/web', {'b.ts': 'x\n'});
  w.server.tag('api/prod/2026-06-01-1200');
  assert.equal((await w.of(code)).key, 'everyone');
  w.at += MINUTE;
  w.server.git('tag', '-a', 'api/prod/2026-06-01-1500', '-m', 'back', before);
  const way = await w.of(code);
  assert.deepEqual([way.key, w.step(way, 'Website')], ['built', 'It was out, and was taken back']);
});

test('a switch that was on before, one merely joined in, and what the lead names', async t => {
  const w = world(t);
  const [server] = winterOf(w);
  // Built upon an old switch, with somebody else's branch joined into it.
  w.server.git('checkout', '-q', '-b', 'task/other', 'HEAD~1');
  w.at += MINUTE;
  w.server.commit({'c.ts': "if (flags['v2_old']) go();\n"});
  w.server.git('merge', '-q', '--no-ff', '-m', 'join', 'main');
  const code = {repo: w.server.path, commit: w.server.git('rev-parse', 'HEAD'), branch: 'task/other'};
  w.server.git('checkout', '-q', 'main');
  w.server.git('merge', '-q', '--ff-only', 'task/other');
  w.server.tag('api/prod/2026-06-01-1200');
  assert.deepEqual([(await w.of(code)).key, (await w.of(code)).keys], ['everyone', []]);
  assert.equal((await w.of(code, {switches: ['v2_winter']})).key, 'off');
  assert.equal((await w.of(server)).key, 'off');
  assert.equal((await w.of(server, {switches: []})).key, 'everyone');
  assert.equal((await w.of(server, {switches: ['v2_nothing']})).key, 'unknown', 'one nobody knows is not taken for on');
});

test('a project without switches and tags: its live branch says it, also for what was joined as one commit', async t => {
  const w = world(t);
  const area = {name: 'Plain', branches: [{name: 'Site', repo: w.server.path, live: 'main', next: 'next'}]};
  const ways = createWays({areas: () => [area], evidence: w.evidence, now: () => w.at});
  w.server.git('checkout', '-q', '-b', 'task/one');
  w.server.commit({'d.ts': '1\n'});
  const commit = w.server.commit({'d.ts': '2\n'});
  const code = [{repo: w.server.path, commit, branch: 'task/one'}];
  w.server.git('branch', 'next');
  w.server.git('checkout', '-q', 'main');
  const before = await ways.of({code});
  assert.deepEqual([before.key, before.steps[0].text], ['built', 'On the test server']);
  w.server.git('merge', '-q', '--squash', 'task/one');
  w.server.git('commit', '-q', '-m', 'one');
  assert.equal((await createWays({areas: () => [area], evidence: w.evidence, now: () => w.at}).of({code})).key, 'everyone');
  assert.equal((await ways.of({code: [{repo: w.server.path, commit: 'f'.repeat(40), branch: 'task/gone'}]})).key, 'unknown', 'code nobody finds is not live');
});

test('this program itself: joined in is not yet running', async t => {
  const w = world(t);
  let runs = w.server.git('rev-parse', 'HEAD');
  const ways = () => createWays({areas: () => [], evidence: w.evidence, own: {name: 'Huskyline', repo: w.server.path}, running: async () => runs});
  const code = [w.server.work('task/pane', {'e.ts': 'x\n'})];
  const before = await ways().of({code});
  assert.deepEqual([before.key, before.line], ['built', 'It comes with the next restart']);
  runs = w.server.git('rev-parse', 'HEAD');
  assert.equal((await ways().of({code})).key, 'everyone');
});

test('the oldest version let in: what raising it would do is counted, and nothing unknown is called safe', async t => {
  const w = world(t);
  w.app.tag('ota/production/1.6.0/2026-06-01-1300', OTA('1.6.0'));
  const says = async () => {
    w.at += 30 * MINUTE;
    await w.evidence.refresh();
    const {minimum} = await createWays({areas: () => [w.area], evidence: w.evidence, now: () => w.at}).releases(w.area);
    return minimum.map(m => `${m.phone} ${m.is}: ${m.says}`);
  };
  w.ask.people = async () => ({ios: {'1.6.0': 97, '1.5.0': 3}, android: {'1.6.0': 5, '1.5.3': 5}});
  assert.deepEqual(await says(), [
    'iPhone 1.5.0: Safe to raise to 1.6.0: it is in the store, and 3 of 100 active people run something older and would see only the update screen',
    'Android 1.5.3: Do not raise yet: 1.6.0 is in the store, whether for everybody is not known. Look in Play first. 5 of 10 active people run something older and would see only the update screen',
  ]);
  // Only the public page answered: a slow start would not show there.
  w.ask.apple = async () => ({live: '1.6.0', since: T0});
  assert.match((await says())[0], /^iPhone 1\.5\.0: Do not raise yet: 1\.6\.0 is in the store, whether for everybody is not known/);
  w.ask.apple = async () => ({live: '1.6.0', since: T0, phased: 'day 2 of 7'});
  w.ask.play = async () => { throw new Error('away'); };
  w.ask.minimum = async () => { throw new Error('no such tool'); };
  const [ios, android] = await says();
  assert.match(ios, /^iPhone not known: Do not raise: 1\.6\.0 is out for only a part of the people so far \(day 2 of 7\)/);
  assert.match(android, /^Android not known: Do not raise: Google Play was not checked since/);
});

test('switches, people and the oldest version as their sources give them', async () => {
  const area = {switches: {repo: 'api', file: 'f.ts', onWithout: ['v2_night']}, branches: [{repo: '/w/api', live: 'main'}], people: {versions: {collection: 'users', platform: 'c.p', version: 'c.v', active: 'at', not: {'c.test': true}}}};
  const code = async () => 'export const S = {\n  v2_a: "A \\"quoted\\" one",\n  v2_b:\n    "B",\n  v2_night: "Dark",\n  v2_c: \'C\',\n};\n';
  const found = await readSwitches(area, {code, rows: async () => [{key: 'v2_a', enabled: true, updatedAt: new Date(5)}, {key: 'v2_b', enabled: false, userOverrides: [{value: true}, {value: false}]}, {key: 'v2_c', enabled: true, audience: 'admins'}, {key: 'gone', enabled: true}]});
  assert.deepEqual(Object.entries(found).map(([k, s]) => [k, s.on, s.only, s.team]), [['gone', true, undefined, undefined], ['v2_a', true, undefined, undefined], ['v2_b', false, 1, undefined], ['v2_night', true, undefined, undefined], ['v2_c', false, undefined, true]]);
  let steps;
  assert.deepEqual(await readPeople(area, {count: async (_, s) => ((steps = s), [{_id: {platform: 'ios', version: '1.0'}, n: 2}, {_id: {platform: 'android', version: null}, n: 1}])}), {ios: {'1.0': 2}, android: {'': 1}});
  assert.deepEqual(steps[0].$match['c.test'], {$ne: true});
  assert.deepEqual(await readMinimum({minimum: {}}, {ask: async () => 'From the server:\n{"ios":"1.6.0","android":"1.6.0","js":0}\n'}), {ios: '1.6.0', android: '1.6.0', js: 0});
  await assert.rejects(readMinimum({minimum: {}}, {ask: async () => '{"code":"not_found"}'}), /did not say/);
});

test('a request that is out but off stays open, comes back when the switch goes on, and old words about it are told to the lead', async t => {
  let way = {key: 'off', partly: true, line: 'Out since 4:30 PM, but nobody can use it yet', steps: [], keys: ['v2_x']};
  const asked = [];
  const w = leadsWorld(t, {ways: {of: async given => (asked.push(given), {...way, at: w.now()})}});
  w.mainChat.kim('Please add winter to Cards');
  const {id} = await w.work.request({from: 'main-1', title: 'Winter', project: 'Cards', batch: 'winter', result: {text: 'It is live in the app'}});
  const row = async () => (({open, done}) => [...open, ...done].find(r => r.id === id))(await w.work.requests());
  const look = async () => {
    w.minute += 2;
    await w.work.look();
    await w.work.measured();
    return row();
  };
  const off = await look();
  assert.deepEqual([off.state, off.label, off.live, off.over], ['checked', 'Out, switched off', undefined, false]);
  assert.deepEqual((await w.work.disagreements({})).map(d => d.why), ['its text says it is out, but: Out, switched off. Out since 4:30 PM, but nobody can use it yet']);
  await w.work.requestSet({id, switches: ['v2_x'], places: ['android']});
  await assert.rejects(w.work.requestSet({id, places: ['moon']}), /server, iphone, android, jobs/);
  way = {key: 'some', line: '6 of 40 active people have it', steps: [], keys: ['v2_x']};
  const on = await look();
  assert.deepEqual([on.label, on.live, on.over, on.unseen], ['Live for some', true, true, true]);
  assert.deepEqual([asked.at(-1).switches, asked.at(-1).places], [['v2_x'], ['android']]);
  assert.deepEqual(await w.work.disagreements({}), []);
  // Its switch cannot be read: it is not opened again for that, and nothing calls it live.
  way = {key: 'unknown', since: null, line: 'x', steps: [], keys: []};
  const dark = await look();
  assert.deepEqual([dark.label, dark.live, dark.over], ['Not checked yet', undefined, true]);
  await w.work.requestSet({id, now: 'It waits for Apple'});
  const stores = [{project: 'Cards', name: 'apple', live: '1.6.1'}];
  assert.ok((await w.work.disagreements({stores, notes: [{project: 'Cards', title: 'Handover', text: 'iPhone 1.6.1 still in Apple review'}]})).filter(d => /waiting for a store/.test(d.why)).length === 2);
  assert.ok(!(await w.work.disagreements({stores: [{...stores[0], next: {version: '1.6.2'}}]})).some(d => /waiting for a store/.test(d.why)));
});

test('nothing in no store, refused, or with nobody seen on it is called live, and each kind of phone counts for itself', async t => {
  const w = world(t);
  const code = w.app.work('task/new', {'n.ts': 'x\n'});
  for (const p of ['ios', 'android']) w.app.tag(`app/${p}-1.7.0-11`);
  const waits = await w.of(code);
  assert.deepEqual([waits.key, waits.line], ['built', 'App: iPhone and Android: version 1.7.0 is not in the store yet']);
  w.ask.apple = async () => ({live: '1.6.0', next: {version: '1.7.0', says: 'was refused by Apple', bad: true}});
  assert.match((await w.of(code)).line, /iPhone: version 1\.7\.0 was refused by Apple/);
  w.ask.apple = w.ask.play = async () => { throw new Error('away'); };
  const blind = await w.of(code);
  assert.deepEqual([blind.key, blind.since !== null], ['unknown', true]);
  // In both stores, and nobody has fetched it.
  w.ask.apple = w.ask.play = async () => ({live: '1.7.0', since: T0});
  assert.deepEqual([(await w.of(code)).key, labelOf('done', await w.of(code))], ['out', 'Out, nobody seen with it yet']);
  // Nine of ten of all, and no iPhone among them.
  w.ask.people = async () => ({ios: {'1.6.0': 5}, android: {'1.7.0': 50}});
  const half = await w.of(code);
  assert.deepEqual([half.key, half.line], ['some', '50 of 55 active people have it: they need app version 1.7.0. 0 of 5 active people on iPhone have it']);
  w.ask.people = async () => ({ios: {'1.7.0': 5}, android: {'1.7.0': 50}});
  assert.equal((await w.of(code)).key, 'everyone');
});

test('a place none of its code goes to is said, and never makes it live', async t => {
  const w = world(t);
  const code = w.server.work('task/web', {'b.ts': 'x\n'});
  const way = await w.of(code, {places: ['iphone']});
  assert.deepEqual([way.key, way.line], ['unknown', 'iphone was named, and none of its code goes there']);
  const both = winterOf(w);
  w.server.tag('api/prod/2026-06-01-1200');
  assert.equal((await w.of(both, {places: ['server'], switches: []})).key, 'everyone', 'the app is not asked for');
  assert.equal((await w.of(both, {places: ['server', 'jobs'], switches: []})).key, 'unknown');
});

test('what a phone runs is its newest update, else its store build: what that lacks is not live', async t => {
  const w = world(t);
  const before = w.app.git('rev-parse', 'HEAD');
  const code = w.app.work('task/fix', {'f.ts': 'x\n'});
  w.at += MINUTE;
  for (const p of ['ios', 'android']) w.app.tag(`app/${p}-1.6.0-10`);
  assert.equal((await w.of(code)).key, 'everyone', 'in the newest build of the version');
  w.at += MINUTE;
  w.app.git('tag', '-a', 'ota/production/1.6.0/2026-06-01-1500', '-m', OTA('1.6.0'), before);
  const back = await w.of(code);
  assert.deepEqual([back.key, /in no update yet|taken back/.test(back.line)], ['built', true], 'an update without it runs instead of the build');
  w.app.tag('ota/production/1.6.0/2026-06-01-1600', OTA('1.6.0'));
  assert.equal((await w.of(code)).key, 'everyone');
  // Taken out again by a commit of its own, and the same version built anew from that.
  w.app.git('revert', '--no-edit', code.commit);
  for (const p of ['ios', 'android']) w.app.tag(`app/${p}-1.6.0-11`);
  assert.equal((await w.of(code)).key, 'built', 'the rebuilt version lacks it');
  w.app.git('revert', '--no-edit', 'HEAD');
  w.app.tag('ota/production/1.6.0/2026-06-01-1700', OTA('1.6.0'));
  assert.equal((await w.of(code)).key, 'everyone', 'and here it is again');
});

test('work that went out under other numbers is found, also after git threw its own commits away', async t => {
  const w = world(t);
  w.server.git('checkout', '-q', '-b', 'task/one');
  w.at += MINUTE;
  w.server.commit({'d.ts': '1\n'}, 'first');
  const commit = w.server.commit({'d.ts': '2\n'}, 'second');
  const code = {repo: w.server.path, commit, branch: 'task/one'};
  w.server.git('checkout', '-q', 'main');
  w.server.commit({'other.ts': '1\n'});
  w.server.git('checkout', '-q', 'task/one');
  w.server.git('merge', '-q', '--no-ff', '-m', 'up to date', 'main');
  code.commit = w.server.git('rev-parse', 'HEAD');
  w.server.git('checkout', '-q', 'main');
  w.server.git('merge', '-q', '--squash', 'task/one');
  w.server.git('commit', '-q', '-m', 'one');
  w.server.tag('api/prod/2026-06-01-1200');
  // The same lines were changed again since.
  w.server.commit({'d.ts': '3\n'});
  w.server.tag('api/prod/2026-06-01-1300');
  const way = await w.of(code);
  assert.equal(way.key, 'everyone');
  w.server.git('branch', '-D', 'task/one');
  w.server.git('reflog', 'expire', '--expire=now', '--all');
  w.server.git('gc', '-q', '--prune=now');
  assert.equal((await w.of({...code, known: way.found[0]})).key, 'everyone');
  assert.equal((await w.of(code)).key, 'unknown', 'without what was found before, nobody knows');
});

test('a switch taken out of the code after it was on for everybody counts as on; one that never was does not', async t => {
  const w = world(t);
  const code = winterOf(w);
  w.server.tag('api/prod/2026-06-01-1200');
  w.app.tag('ota/production/1.6.0/2026-06-01-1300', OTA('1.6.0'));
  w.ask.switches = async () => ({v2_winter: {on: true, row: true, at: w.at}});
  assert.equal((await w.of(code)).key, 'everyone');
  w.ask.switches = async () => ({});
  for (let i = 0; i < 3; i++) assert.equal((await w.of(code)).key, 'everyone', 'however often it is read');
  const other = world(t);
  const its = winterOf(other);
  other.server.tag('api/prod/2026-06-01-1200');
  other.app.tag('ota/production/1.6.0/2026-06-01-1300', OTA('1.6.0'));
  other.ask.switches = async () => ({});
  assert.equal((await other.of(its)).key, 'unknown');
});

test('where no releases are known that is said, and it is neither live nor waits for ever', async t => {
  const w = world(t);
  const code = w.server.work('task/web', {'b.ts': 'x\n'});
  const ways = areas => createWays({areas: () => areas, evidence: w.evidence, now: () => w.at});
  const none = await ways([{name: 'Bench', repos: [w.server.path]}]).of({code: [code]});
  assert.deepEqual([none.key, labelOf('done', none)], ['none', 'No releases are known here']);
  const tagless = await ways([{name: 'New', branches: [{name: 'Site', repo: w.server.path, live: 'main', next: 'main', tags: 'site/prod/'}]}]).of({code: [code]});
  assert.equal(tagless.key, 'none');
});

test('how old a state is comes from what it rests on; one source that hangs holds up no other; a clock put back makes nothing new', async t => {
  const w = world(t);
  const code = winterOf(w);
  w.server.tag('api/prod/2026-06-01-1200');
  w.app.tag('ota/production/1.6.0/2026-06-01-1300', OTA('1.6.0'));
  w.ask.switches = async () => ({v2_winter: {on: true, row: true, at: w.at}});
  await w.of(code);
  const read = w.at;
  w.at += 50 * MINUTE;
  const later = await createWays({areas: () => [w.area], evidence: w.evidence, now: () => w.at}).of({code});
  assert.deepEqual([later.key, later.at], ['everyone', read], 'not the time it was put together');
  const seen = [];
  const slow = createEvidence({folder: join(w.dir, 'slow'), areas: () => [w.area], now: () => w.at, patience: 60, readers: {...Object.fromEntries(['apple', 'play', 'minimum'].map(k => [k, async () => (seen.push(k), {live: '1'})])), people: () => new Promise(() => {}), switches: async () => ({})}});
  await slow.refresh();
  assert.deepEqual(seen.sort(), ['apple', 'minimum', 'play']);
  assert.deepEqual([slow.get(w.area, 'switches').counts, slow.get(w.area, 'people').counts, /No answer within/.test(slow.get(w.area, 'people').problem)], [true, false, true]);
  w.at -= 3 * MINUTE;
  assert.equal(slow.get(w.area, 'switches').counts, false);
  await slow.refresh();
  assert.equal(slow.get(w.area, 'switches').counts, true, 'and it is read again at once');
});

test('no word of what was written by hand as "hidden" goes, and the word itself is refused', async t => {
  const w = leadsWorld(t);
  w.mainChat.kim('Please add winter to Cards');
  const ids = [];
  for (const title of ['A', 'B', 'C']) ids.push((await w.work.request({from: 'main-1', title, project: 'Cards', words: 'add winter'})).id);
  await assert.rejects(w.work.requestSet({id: ids[0], hidden: 'Off'}), /"switches"/);
  await assert.rejects(w.work.request({from: 'main-1', title: 'D', project: 'Cards', hidden: 'Off'}), /"switches"/);
  await w.work.look();
  const file = join(w.root, 'data', 'requests.json');
  const kept = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(kept.requests[ids[0]], {now: 'The test comes next', hidden: 'It is switched on after that'});
  Object.assign(kept.requests[ids[1]], {hidden: 'It waits for your look'});
  Object.assign(kept.requests[ids[2]], {hidden: 'Kept too', result: {text: 'There', at: 1}});
  writeFileSync(file, JSON.stringify(kept));
  w.work = w.make();
  await w.work.look();
  const rows = (({open, done}) => [...open, ...done])(await w.work.requests());
  assert.deepEqual(ids.map(id => rows.find(r => r.id === id).line).slice(0, 2), ['The test comes next. It is switched on after that.', 'It waits for your look.']);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).requests[ids[2]].now, 'Kept too');
});

test('code nobody has looked at yet is "Not checked yet", also when the look breaks off, and no page waits for it', async t => {
  let answer = () => new Promise(() => {});
  const w = leadsWorld(t, {ways: {of: () => answer()}});
  w.mainChat.kim('Please add winter to Cards');
  const {id} = await w.work.request({from: 'main-1', title: 'Winter', project: 'Cards', batch: 'winter', result: {text: 'There'}});
  const plain = await w.work.request({from: 'main-1', title: 'Words', project: 'Cards', words: 'add winter', result: {text: 'Written'}});
  await w.work.look();
  const all = async () => (({open, done}) => [...open, ...done])(await w.work.requests());
  const label = async which => (await all()).find(r => r.id === which).label;
  // The look at the code never comes back here.
  assert.deepEqual([await label(id), await label(plain.id)], ['Not checked yet', 'Finished']);
  assert.equal((await all()).find(r => r.id === id).live, undefined);

  // The first start: nothing of it is known, and the list itself is being read just then.
  let go;
  const held = new Promise(done => (go = done));
  const kept = JSON.parse(readFileSync(join(w.root, 'data', 'requests.json'), 'utf8'));
  delete kept.requests[id].code;
  delete kept.requests[id].way;
  writeFileSync(join(w.root, 'data', 'requests.json'), JSON.stringify(kept));
  const fresh = leadsWorld(t, {folder: join(w.root, 'data'), tickets: async () => (await held, []), ways: {of: async () => { throw new Error('git is away'); }}});
  const looking = fresh.work.look();
  const first = (({open, done}) => [...open, ...done])(await fresh.work.requests()).find(r => r.id === id);
  assert.equal(first.label, 'Not checked yet', 'answered while the look still runs');
  go();
  await looking;
  await fresh.work.measured();
  assert.equal((({open, done}) => [...open, ...done])(await fresh.work.requests()).find(r => r.id === id).label, 'Not checked yet', 'the look broke off');
});

test('what people can use decides: what is still added to it, or was thrown away, never takes it back', async t => {
  const w = world(t);
  const app = w.app.work('task/pets', {'pets.tsx': 'draw();\n'});
  const waits = w.server.work('task/pets-api', {'pets.ts': 'one();\n'});
  w.app.tag('ota/production/1.6.0/2026-06-01-1300', OTA('1.6.0'));
  assert.equal((await w.of([app, waits])).key, 'built', 'a server part made before the app went out may be what it needs');

  // Something more for it, made after people had it.
  const later = w.server.work('task/more', {'more.ts': 'two();\n'});
  const live = await w.of([app, later]);
  assert.deepEqual([live.key, live.more, live.found.length], ['everyone', 1, 2]);
  const work = [{state: 'done', branch: 'task/more', reached: 'open'}];
  const shown = standing({at: 1}, {work, way: live});
  assert.deepEqual([labelOf(shown.state, live), shown.line], ['Live for everyone', 'An improvement is built, and not out yet']);
  const busy = standing({at: 1}, {work: [{state: 'running'}], way: live});
  assert.deepEqual([busy.state, labelOf(busy.state, live), busy.line], ['built', 'Live for everyone', 'An improvement is being built']);

  // Thrown away: its branch is gone, and no other holds it.
  w.app.git('checkout', '-q', '-b', 'task/hero');
  const hero = {repo: w.app.path, commit: w.app.commit({'hero.tsx': 'fly();\n'}), branch: 'task/hero'};
  w.app.git('checkout', '-q', 'main');
  assert.equal((await w.of([app, hero])).more, 1);
  w.app.git('branch', '-q', '-D', 'task/hero');
  const gone = await w.of([app, hero]);
  assert.deepEqual([gone.key, gone.more], ['everyone', undefined]);
  assert.equal(standing({at: 1}, {work, way: gone}).state, 'done');

  // Taken back is not "an improvement to come".
  w.server.tag('api/prod/2026-06-01-1500');
  w.server.git('revert', '--no-edit', later.commit);
  w.server.tag('api/prod/2026-06-01-1600');
  assert.match((await w.of([app, later])).line, /taken back/);
});

test('a part of a branch that went out by itself is out, and only in a version that is in a store', async t => {
  const w = world(t);
  w.app.git('checkout', '-q', '-b', 'task/crash');
  w.at += MINUTE;
  const fix = w.app.commit({'map.ts': 'safe();\n'}, 'fix(map): no crash');
  w.at += MINUTE;
  const commit = w.app.commit({'first.ts': 'safer();\n'}, 'fix(map): also the first time');
  w.app.git('checkout', '-q', 'main');
  const code = {repo: w.app.path, commit, branch: 'task/crash'};
  w.app.git('cherry-pick', fix);
  assert.equal((await w.of(code)).key, 'built');
  w.app.tag('ota/production/1.6.0/2026-06-01-1300', OTA('1.6.0'));
  const part = await w.of(code);
  assert.deepEqual([part.key, part.more], ['everyone', 1]);
  // The rest is in a version no store has.
  w.app.git('merge', '-q', '--no-ff', '-m', 'Merge', 'task/crash');
  w.app.commit({'app.json': '{"expo":{"runtimeVersion":"1.6.2"}}'});
  for (const p of ['ios', 'android']) w.app.tag(`app/${p}-1.6.2-11`);
  assert.deepEqual([(await w.of(code)).key, (await w.of(code)).more], ['everyone', 1]);
});

