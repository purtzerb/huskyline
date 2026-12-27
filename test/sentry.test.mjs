import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {productionCheck, watchNew} from '../src/routine-checks.mjs';
import {createSentryWatch} from '../src/sentry-watch.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.parse('2026-03-02T12:00:00Z');

/** An issue as Sentry lists it, old and ongoing unless said otherwise. `hours` are the events of the last 24, oldest first. */
const issue = (shortId, more = {}) => ({
  shortId, title: `TypeError in ${shortId}`, culprit: 'GET /api/things', logger: null, level: 'error', issueType: 'error', substatus: 'ongoing',
  count: '3', firstSeen: new Date(START - MINUTE).toISOString(), lifetime: {firstSeen: new Date(START - 30 * DAY).toISOString()}, permalink: `https://sentry.example/${shortId}`,
  stats: {'24h': (more.hours ?? Array(24).fill(0)).map((n, i) => [i, n])}, ...more,
});
const fresh = (shortId, more) => issue(shortId, {lifetime: {firstSeen: new Date(START - MINUTE).toISOString()}, substatus: 'new', ...more});

/** `began`: when the watch began to look for crashes; null for one that begins with its first look. */
const world = async (t, {began = START - 30 * DAY} = {}) => {
  const folder = await mkdtemp(join(tmpdir(), 'sentry-'));
  t.after(() => rm(folder, {recursive: true, force: true}));
  const w = {time: START, production: [], staging: [], releasing: [], down: null, activity: [], firstCrashes: [], crashesDown: null, asked: [], folder};
  if (began) await writeFile(join(folder, 'sentry.json'), JSON.stringify({Walnut: {issues: {}, crashesSince: began}}));
  const watch = createSentryWatch({
    source: () => [{area: 'Walnut', org: 'o', projects: ['app', 'api']}], folder, now: () => w.time, releases: async () => w.releasing,
    fetching: async path => {
      if (w.down) throw new Error(w.down);
      w.asked.push(path);
      if (/issues\/[^?]+\/$/.test(path)) return {status: w.status, activity: w.activity};
      if (path.includes('/events/?')) {
        if (w.crashesDown) throw new Error(w.crashesDown);
        return {data: w.firstCrashes};
      }
      return path.includes('environment=staging') ? w.staging : w.production;
    },
  });
  const check = productionCheck(async () => [{area: 'Walnut', check: 'crashes', what: 'errors', ...(await watch.ask('Walnut'))}]);
  return Object.assign(w, {watch, check, later: (ms = 2 * MINUTE) => (w.time += ms)});
};

test('a new error is told once, staging or production first, and only production wakes at night', async t => {
  const w = await world(t);
  w.production = [fresh('P-1')];
  w.staging = [fresh('S-1')];
  const {events} = await w.check();
  assert.match(events[0].text, /^Production \(Walnut\): “TypeError in P-1”/);
  assert.match(events[1].text, /^Staging \(Walnut\): /);
  assert.deepEqual(events.map(e => Boolean(e.night)), [true, false]);
  assert.ok(events.every(e => !e.urgent), 'Kim is not notified');
  w.later();
  assert.deepEqual((await w.check()).events.map(e => e.key), events.map(e => e.key));
});

test('an old ongoing error says nothing until it is resolved and comes back', async t => {
  const w = await world(t);
  w.production = [issue('P-1')];
  assert.deepEqual((await w.check()).events, []);
  w.production = [];
  w.later();
  await w.check();
  w.production = [issue('P-1', {substatus: 'regressed'})];
  w.later();
  const [first] = (await w.check()).events;
  assert.match(first.text, /Regressed/);
  w.later();
  assert.deepEqual((await w.check()).events.map(e => e.key), [first.key]);
  w.production = [];
  w.later();
  assert.deepEqual((await w.check()).events, [], 'resolved again');
  w.production = [issue('P-1', {substatus: 'regressed'})];
  w.later();
  assert.deepEqual((await w.check()).events.map(e => e.key), [first.key], 'only quiet for a while: nothing anew');
  w.production = [];
  w.later(2 * DAY);
  await w.check();
  w.production = [issue('P-1', {substatus: 'regressed'})];
  w.later();
  w.activity = [{type: 'set_regression', dateCreated: new Date(w.time).toISOString()}];
  assert.notEqual((await w.check()).events[0].key, first.key);
});

test('a crash that goes on stays listed after a day, and wakes nobody again', async t => {
  const w = await world(t);
  w.production = [issue('P-1', {level: 'fatal'})];
  assert.equal((await w.check()).events.length, 1);
  w.later(2 * DAY);
  const {events, sections} = await w.check();
  assert.deepEqual(events, []);
  assert.match(sections[0].lines[0], /Still crashing/);
});

/** A crash as Sentry lists it on its own, `ago` before the start. */
const crash = (id, ago, more = {}) => ({
  id, timestamp: new Date(START - ago).toISOString(), issue: 'APP-27', 'issue.id': 27, title: 'report', device: 'iPhone17,2', release: 'app@1.6.0+132', first_run: 'true', 'user.id': `user-of-${id}`, ...more,
});

test('a crash in a first session is told every time, though its issue is old and happens all the time', async t => {
  const w = await world(t);
  w.production = [issue('APP-27', {level: 'fatal'})];
  await w.check();
  w.later(2 * DAY);
  assert.deepEqual((await w.check()).events, [], 'the issue itself is no news');
  w.firstCrashes = [crash('e1', -2 * DAY)];
  w.later();
  const [first, ...rest] = (await w.check()).events;
  assert.deepEqual(rest, []);
  assert.match(first.text, /^Production \(Walnut\): “The app crashed in a new user's first session, [^:]+:\d\d: report”.*APP-27 · iPhone17,2 · 1\.6\.0\+132/);
  assert.deepEqual([first.night, first.exempt], [true, true]);
  w.later();
  assert.deepEqual((await w.check()).events.map(e => e.key), [first.key], 'told once');
  w.firstCrashes = [crash('e2', -2 * DAY - 60 * MINUTE), crash('e1', -2 * DAY)];
  w.later();
  assert.equal((await w.check()).events.length, 2, 'the next one is told as well');
  w.later(DAY);
  assert.deepEqual((await w.check()).events, []);
});

test('a crash of a new user that was solved since is not listed any more, until it happens to them again', async t => {
  const w = await world(t);
  const ann = {'user.id': 'ann'};
  w.firstCrashes = [crash('e1', 0, ann)];
  assert.equal((await w.check()).events.length, 1);
  Object.assign(w, {status: 'resolved', activity: [{type: 'set_resolved', dateCreated: new Date(START - DAY).toISOString()}]});
  w.later();
  assert.equal((await w.check()).events.length, 1, 'solved before this one was told, so it is not about this one');
  w.activity = [{type: 'set_resolved', dateCreated: new Date(w.time).toISOString()}];
  w.later();
  assert.deepEqual((await w.check()).events, []);
  // From before it was solved, and sent only now.
  w.firstCrashes = [crash('e2', MINUTE, ann), crash('e1', 0, ann)];
  w.later();
  assert.deepEqual((await w.check()).events, []);
  w.firstCrashes = [crash('e3', -30 * MINUTE, ann), ...w.firstCrashes];
  w.later(31 * MINUTE);
  assert.deepEqual((await w.check()).events.map(e => e.key.split(':').at(-1)), ['e3']);
});

test('one person crashing over and over is told once, everybody else apart, though the phones are the same', async t => {
  const w = await world(t);
  const ann = {'user.id': 'ann'};
  w.firstCrashes = [crash('b1', 4 * MINUTE, {'user.id': 'bob'}), crash('a2', 8 * MINUTE, ann), crash('a1', 12 * MINUTE, ann), crash('n1', 2 * MINUTE, {'user.id': ''}), crash('n2', MINUTE, {'user.id': ''})];
  const {events} = await w.check();
  assert.deepEqual(events.map(e => e.key.split(':').at(-1)), ['a1', 'b1', 'n1', 'n2'], 'without a person each stands alone');
  assert.match(events[0].text, /2 reports/);
  w.firstCrashes = [crash('a3', -2 * MINUTE, ann), ...w.firstCrashes];
  w.later();
  assert.deepEqual((await w.check()).events.map(e => e.key), events.map(e => e.key));
});

test('a crash without the tag may have been a first session, and is told as that', async t => {
  const w = await world(t);
  w.firstCrashes = [crash('e1', 0, {first_run: '', title: 'WatchdogTermination'})];
  assert.match((await w.check()).events[0].text, /crashed maybe in a new user's first session, [^:]+:\d\d: WatchdogTermination/);
});

test('only crashes from after the watch began are told, once, with when each happened, also when sent days later', async t => {
  const w = await world(t, {began: null});
  const before = crash('morning', 9 * 60 * MINUTE, {'user.id': 'ann'});
  w.firstCrashes = [before];
  assert.deepEqual((await w.check()).events, [], 'seen to before there was a watch');
  const after = crash('late', -MINUTE);
  w.firstCrashes = [after, crash('older', 3 * DAY), before];
  w.later(3 * DAY);
  const [late, ...rest] = (await w.check()).events;
  assert.deepEqual([late.key.split(':').at(-1), rest], ['late', []]);
  const happened = new Date(START + MINUTE);
  const two = n => String(n).padStart(2, '0');
  assert.ok(late.text.includes(`first session, Mar ${happened.getDate()}, ${two(happened.getHours())}:${two(happened.getMinutes())}: report`), late.text);
  w.later(DAY + MINUTE);
  assert.deepEqual((await w.check()).events, []);
  // The Mac slept for three days, and Sentry still lists it.
  w.later(3 * DAY);
  assert.deepEqual((await w.check()).events, [], 'not taken for a new one');
  w.firstCrashes = [crash('again', -8 * DAY, {'user.id': 'ann'}), ...w.firstCrashes];
  w.later();
  assert.deepEqual((await w.check()).events.map(e => e.key.split(':').at(-1)), ['again'], 'somebody known only from before crashes now');
});

test('only crashes of real people are asked for, and nothing that leads to one is kept', async t => {
  const w = await world(t);
  w.firstCrashes = [crash('e1', 0, {title: 'Failed for jane@example.com order 48213312', 'user.id': 'someone-1'})];
  await w.check();
  const asked = decodeURIComponent(w.asked.find(p => p.includes('/events/?')));
  for (const part of ['first_run:true', 'level:fatal', '!dist:1', 'environment=production']) assert.ok(asked.includes(part), part);
  assert.ok(!asked.includes('staging'));
  assert.match(asked, /project:\[app\]/, 'the API has no sessions');
  assert.doesNotMatch(await readFile(join(w.folder, 'sentry.json'), 'utf8'), /jane|48213312|someone-1/);
});

test('when only the crashes cannot be read, other errors are still told and the gap is named', async t => {
  const w = await world(t);
  w.crashesDown = 'no right to read events';
  w.production = [fresh('P-1')];
  const first = await w.check();
  assert.match(first.failed[0].why, /crashes of new users: no right/);
  assert.deepEqual(first.events.map(e => e.key.split(':')[3]), ['P-1']);
  w.later(6 * MINUTE);
  assert.match((await w.check()).events[1].text, /Crashes of new users cannot be read/);
  w.crashesDown = null;
  w.later();
  const back = await w.check();
  assert.deepEqual([back.failed, back.events.length], [[], 1]);
});

test('more crashes than one answer holds are named', async t => {
  const w = await world(t);
  w.firstCrashes = Array.from({length: 100}, (_, i) => crash(`e${i}`, i * 1000));
  const {sections} = await w.check();
  assert.ok(sections[0].lines.some(l => /More crashes in first sessions than are read/.test(l)));
});

test('an old error from staging is new when it reaches production', async t => {
  const w = await world(t);
  w.staging = [issue('S-1')];
  assert.deepEqual((await w.check()).events, []);
  w.production = [issue('S-1')];
  w.later();
  assert.match((await w.check()).events[0].text, /^Production .*Also in production/);
});

test('a sharp rise is told, again only when it grows much more', async t => {
  const w = await world(t);
  const at = last => [issue('P-1', {hours: [...Array(22).fill(1), 0, last]})];
  w.production = at(2);
  assert.deepEqual((await w.check()).events, []);
  w.production = at(30);
  w.later();
  const [risen] = (await w.check()).events;
  assert.match(risen.text, /Rising sharply/);
  w.production = at(60);
  w.later();
  assert.equal((await w.check()).events[0].key, risen.key);
  w.production = at(200);
  w.later();
  assert.notEqual((await w.check()).events[0].key, risen.key);
});

test('a job that fails every night is told as rising once, not every night', async t => {
  const w = await world(t);
  const quiet = [issue('P-1')];
  const busy = [issue('P-1', {hours: [...Array(22).fill(0), 0, 30]})];
  const told = new Set();
  w.production = quiet;
  await w.check();
  for (let night = 0; night < 3; night++) {
    w.production = busy;
    w.later(DAY / 2);
    for (const e of (await w.check()).events) told.add(e.key);
    w.production = quiet;
    w.later(DAY / 2);
    await w.check();
  }
  assert.equal(told.size, 1);
});

test('anvil containers, sign-in, payments and medicine are told however old, a signed-in route is not sign-in', async t => {
  const w = await world(t);
  w.production = [
    issue('F-1', {title: 'anvil: container mill-staging-1 is restarting', logger: 'anvil-health'}),
    issue('A-1', {culprit: 'POST /api/auth/apple'}), issue('M-1', {title: 'Checkout paid twice'}), issue('R-1', {title: 'Medication list failed'}),
    issue('X-1', {title: '[pages/api/garden/list/notes] Failed to list'}),
  ];
  const {events} = await w.check();
  assert.deepEqual(events.map(e => e.key.split(':')[3]), ['F-1', 'A-1', 'M-1', 'R-1']);
  assert.match(events[0].text, /^Staging /, 'a staging container, though tagged production');
  assert.equal(events[0].night, undefined);
});

test('a performance note is listed for the rundown and wakes nobody', async t => {
  const w = await world(t);
  w.production = [fresh('N-1', {title: 'N+1 Query', level: 'info', issueType: 'performance_n_plus_one_db_queries', culprit: '/api/checkout'})];
  const {events, sections} = await w.check();
  assert.deepEqual(events, []);
  assert.match(sections[0].lines[0], /N\+1 Query.*daily rundown/);
});

test('a release is named as the cause only of errors from where it went and the part it ships', async t => {
  const w = await world(t);
  const app = {project: {slug: 'walnut-app'}};
  const api = {project: {slug: 'walnut-api'}};
  w.releasing = [{kind: 'deploy', what: 'staging --sha d4e5f6a7'}, {kind: 'jobs', what: 'prod'}];
  w.production = [fresh('P-APP', app), fresh('P-API', api), fresh('P-JOBS', {...api, title: '[jobs-worker] Job attempt failed'})];
  w.staging = [
    fresh('S-API', api), fresh('S-APP', app), fresh('S-JOBS', {...api, title: '[jobs-worker] Job attempt failed'}),
    fresh('S-ANVIL', {...api, logger: 'anvil-health', title: 'anvil: container walnut-lamp-staging-1 is restarting'}),
  ];
  await w.check();
  w.releasing = [];
  w.later();
  const causes = Object.fromEntries((await w.check()).events.map(e => [e.key.split(':')[3], e.text.match(/likely cause: the ([^)]*\))/)?.[1]]));
  assert.deepEqual(causes, {
    'P-APP': undefined, 'P-API': undefined, 'P-JOBS': 'jobs worker release (production)',
    'S-API': 'website and API deploy (staging)', 'S-APP': undefined, 'S-JOBS': undefined, 'S-ANVIL': undefined,
  });
});

test('an app update is the likely cause in the app only, on its own channel', async t => {
  const w = await world(t);
  w.releasing = [{kind: 'ota', what: 'production --message "Fix"'}];
  w.production = [fresh('P-APP', {project: {slug: 'walnut-app'}}), fresh('P-API', {project: {slug: 'walnut-api'}})];
  w.staging = [fresh('S-APP', {project: {slug: 'walnut-app'}})];
  const {events} = await w.check();
  assert.deepEqual(events.map(e => e.text.includes('likely cause')), [true, false, false]);
});

test('people and the count since the first time are told, not only the day', async t => {
  const w = await world(t);
  w.production = [issue('P-1', {title: 'x'.repeat(120), substatus: 'regressed', count: '3', lifetime: {count: '84', userCount: 6, firstSeen: '2025-11-03T12:00:00Z'}})];
  const [event] = (await w.check()).events;
  // Within the length the wake message keeps of a line.
  assert.match(event.text.slice(0, 260), /84 times, 6 people since Nov 3, 2025, 3 in a day/);
});

test('Sentry that cannot be read is never fine, and is reported once after some minutes', async t => {
  const w = await world(t);
  w.production = [fresh('P-1')];
  const [known] = (await w.check()).events;
  w.down = 'fetch failed';
  w.later();
  const first = await w.check();
  assert.deepEqual(first.failed, [{check: 'Walnut errors', why: 'fetch failed'}]);
  assert.deepEqual(first.events.map(e => e.key), [known.key], 'one bad answer is not yet told');
  w.later(6 * MINUTE);
  const [, down] = (await w.check()).events;
  assert.match(down.text, /Sentry cannot be read/);
  assert.equal(down.night, true);
  w.later();
  assert.equal((await w.check()).events[1].key, down.key);
  w.down = null;
  w.later();
  const back = await w.check();
  assert.deepEqual([back.failed, back.events.map(e => e.key)], [[], [known.key]]);
});

test('the quick look calls only for what was not there before', async t => {
  const w = await world(t);
  let calls = 0;
  const look = watchNew(w.watch.news, () => calls++);
  await look();
  w.production = [fresh('P-1')];
  await look();
  await look();
  w.staging = [fresh('S-1')];
  await look();
  assert.equal(calls, 2);
});
