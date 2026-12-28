import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createPostHogWatch} from '../src/posthog-watch.mjs';
import {postHogVerdict, sentryVerdict} from '../src/release-watch.mjs';
import {appStore, playStore} from '../src/stores.mjs';
import {createSentences} from '../src/release-sentences.mjs';
import {gist, numbersIn, sorted, unnumbered} from '../src/release-words.mjs';
import {createTimeline} from '../src/timeline.mjs';
import {createTrain, stepOf, yoursOf} from '../src/train.mjs';

const MINUTE = 60_000;
const NOW = Date.parse('2027-01-20T12:00:00Z');

const world = (t, more = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'train-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const git = (minutesAgo, ...args) => {
    const date = `${Math.floor((NOW - minutesAgo * MINUTE) / 1000)} +0000`;
    return execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {env: {...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date}, encoding: 'utf8'});
  };
  const commit = (minutesAgo, subject) => {
    writeFileSync(join(dir, `f${Math.random()}`), subject);
    git(minutesAgo, 'add', '.');
    git(minutesAgo, 'commit', '-qm', subject);
  };
  git(0, 'init', '-qb', 'live');
  const w = {dir, git, commit, time: NOW, releases: [], ended: [], ps: '', verdicts: 0, stores: {apple: async () => ({live: '1.0', next: {version: '1.1', says: 'waits for Apple to review it'}}), play: async () => ({live: '1.0', since: NOW - 5000 * MINUTE})}, ...more};
  const area = {name: 'Walnut', sentry: {org: 'o', projects: ['w-app', 'w-api']}, stores: {apple: '1', play: 'x'}, branches: [{name: 'App', repo: dir, live: 'live', next: 'next', tags: 'ota/production/', errors: 'app', back: 'The update before it is published again.'}, {name: 'Broken', repo: join(dir, 'none'), live: 'live', next: 'next', tags: 'api/prod/'}]};
  w.train = createTrain({
    folder: join(dir, '.git/data'), areas: () => [area], now: () => w.time, releases: async () => w.releases, ended: async () => w.ended, queue: async () => [{kind: 'release', what: 'Next one', waiting: 'a release runs alone'}, {kind: 'suite', what: 'x'}],
    processes: async () => w.ps, stores: {apple: () => w.stores.apple(), play: () => w.stores.play()}, sentry: async ({at}) => {
      w.verdicts++;
      if (w.down) throw new Error('Sentry is down');
      return {state: w.time - at > 30 * MINUTE ? 'fine' : 'watching', text: 'ok'};
    },
  });
  return w;
};

test('each change is built, on staging or live, said for people, with the way back and the stores', async t => {
  const w = world(t);
  w.commit(900, 'start');
  w.git(890, 'tag', '-a', 'ota/production/1/a', '-m', 'ota publish\n\nmessage: The first one');
  w.git(880, 'tag', '-a', 'app/ios-1.0-1', '-m', 'x');
  w.git(880, 'tag', '-a', 'app/android-1.0-1', '-m', 'x');
  w.commit(100, 'fix(map): the map opens again');
  w.git(50, 'tag', '-a', 'ota/production/1/b', '-m', 'ota publish\n\nmessage: The map opens again and faster');
  w.git(40, 'tag', '-a', 'app/ios-1.1-2', '-m', 'x');
  w.git(40, 'tag', '-a', 'app/android-1.1-2', '-m', 'x');
  w.git(0, 'checkout', '-qb', 'next');
  w.commit(30, 'test: more of them');
  w.commit(20, '12: fix(pay): a refund shows at once (#7)');
  w.commit(10, 'feat(walk): share a walk');
  w.git(0, 'checkout', '-qb', 'task/one');
  w.commit(5, 'feat: a garden can have two owners');
  const {projects: [walnut], coming} = await w.train.view();
  const [app, broken] = walnut.parts;
  assert.equal(app.problem, undefined);
  assert.equal(app.live.text, 'The map opens again and faster');
  assert.deepEqual([app.staging.count, app.staging.text, app.staging.inner, app.staging.list], [3, 'Share a walk', 1, ['Share a walk', 'A refund shows at once']]);
  assert.equal(app.built.text, 'A garden can have two owners');
  assert.match(app.back, /^The update before it is published again\. That was the one from Jan 1/);
  assert.ok(broken.problem, 'one that cannot be read is named and hides none of the others');
  const [apple, play] = walnut.stores;
  assert.deepEqual([apple.version, apple.next.version, apple.next.text], ['1.0', '1.1', 'The map opens again']);
  assert.match(play.next.says, /not live yet/);
  assert.deepEqual(coming.map(c => [c.title, c.waits]), [['Next one', 'waits for its turn'], ['Version 1.1 for iPhone: The map opens again', 'waits for Apple to review it'], ['Version 1.1 for Android: The map opens again', 'was sent to Google and is not live yet'], ["Walnut's next version: Share a walk", 'on the test server, no day is set']]);
});

test('a running release has its step and its usual time, counted over a script that hands over to another', async t => {
  const w = world(t);
  w.commit(900, 'start');
  const run = (pid, kind, what, from, to) => ({key: `${kind}:${pid}:${from}`, kind, what, since: NOW - from * MINUTE, at: NOW - to * MINUTE});
  w.git(700, 'tag', '-a', 'api/prod/a', '-m', 'x');
  // The third made no tag, so it did not go out and says nothing about how long one takes.
  w.ended = [run(1, 'promote', 'abc1234 --yes', 730, 710), run(1, 'deploy', 'prod --timeout 20', 710, 700), run(2, 'promote', 'abc1234 --yes', 500, 497)];
  w.releases = [{pid: 10, kind: 'deploy', what: 'prod --timeout 20', minutes: 12}];
  w.ps = '10 1 12:00 bash scripts/release/deploy.sh prod --message npm ci\n11 10 01:00 npm run smoke:routes\n12 1 01:00 npm run gate';
  const {running} = await w.train.view();
  assert.deepEqual(running, [{project: 'Walnut', what: 'Website', where: 'production', step: 'Asking every address of the server', minutes: 12, usual: 30}]);
  assert.equal(stepOf('10 1 1:00 bash scripts/release/deploy.sh prod\n11 10 1:00 sleep 5', 10, 'deploy'), 'Waiting for Vercel to build it');
});

test('one release is kept once, however often it is looked at', async t => {
  const w = world(t);
  w.commit(900, 'start');
  w.git(25, 'tag', '-a', 'api/prod/a', '-m', 'x');
  // A production deploy is kept as a promotion, under which it has to be found again.
  w.ended = [{key: 'deploy:7:1', kind: 'deploy', what: 'prod', since: NOW - 30 * MINUTE, at: NOW - 20 * MINUTE}];
  w.releases = [{pid: 10, kind: 'deploy', what: 'prod', minutes: 1}];
  for (let i = 0; i < 3; i++, w.time += MINUTE) await w.train.view({fresh: true});
  assert.equal(JSON.parse(readFileSync(join(w.dir, '.git/data/train.json'), 'utf8')).runs.length, 1);
});

test('production is watched for an hour, then asked seldom until a day is over', async t => {
  const w = world(t);
  w.commit(900, 'start');
  w.git(0, 'branch', 'next');
  w.git(10, 'tag', '-a', 'ota/production/1/a', '-m', 'message: One');
  const look = async minutes => {
    w.time = NOW + minutes * MINUTE;
    return (await w.train.view({fresh: true})).projects[0].parts[0].watch?.state;
  };
  assert.deepEqual([await look(0), await look(5), await look(70), await look(80), w.verdicts], ['watching', 'watching', 'fine', 'fine', 3]);
  assert.equal(await look(1500), undefined, 'a day later it is no news');
});

test('what could not be looked at is said, and never passes for no trouble', async t => {
  const w = world(t);
  w.commit(900, 'start');
  w.git(0, 'branch', 'next');
  w.git(5, 'tag', '-a', 'ota/production/1/a', '-m', 'message: One');
  const look = async () => (await w.train.view({fresh: true})).projects[0].parts[0].watch;
  assert.equal((await look()).state, 'watching');
  w.down = true;
  w.time += 60 * MINUTE;
  const {state, text} = await look();
  assert.equal(state, 'unknown');
  assert.match(text, /^Not checked since \d+:\d\d [AP]M; until then there were no new errors\.$/);
  w.down = false;
  w.time += 3 * MINUTE;
  assert.equal((await look()).state, 'fine', 'it is made up for');
});

test('the watch begins when the version was made, not when all was checked and tagged, or fetched here', async t => {
  const w = world(t);
  w.commit(900, 'start');
  w.git(0, 'branch', 'next');
  w.git(10, 'tag', '-a', 'ota/production/1/2027-01-20-1145', '-m', 'message: One');
  assert.equal((await w.train.view()).projects[0].parts[0].live.at, NOW - 15 * MINUTE);
});

test('after a release: new errors, more crashes and slow answers against before, as one verdict', async () => {
  const at = NOW - 20 * MINUTE;
  const settings = {org: 'o', projects: ['w-app', 'w-api']};
  const ask = ({issues = [], fatal = 0, slow = 60, slowest = 900, answers = 900}) => async path => {
    const url = new URL(path, 'https://x');
    if (url.pathname.endsWith('/issues/')) return issues;
    const after = Date.parse(`${url.searchParams.get('start')}Z`) === at;
    if (url.searchParams.get('dataset') === 'spans') return {data: [{'p75(span.duration)': after ? slow : 60, 'p95(span.duration)': after ? slowest : 300, 'count()': answers}]};
    return {data: [{level: 'fatal', 'count()': after ? fatal : 48}]};
  };
  const verdict = (given, part = 'api', now = NOW) => sentryVerdict({at, part, settings}, {fetching: ask(given), now});
  assert.deepEqual(await verdict({}), {state: 'watching', text: 'No new errors or crashes so far, and not much slower than before. Watched for 40 more min.', until: at + 60 * MINUTE});
  const late = await sentryVerdict({at, heard: NOW - 5 * MINUTE, part: 'app', settings}, {fetching: ask({}), now: NOW + 15 * MINUTE});
  assert.match(late.text, /Watched for 40 more min/, 'the hour counts from when it was surely live');
  assert.equal((await verdict({}, 'app', NOW + 45 * MINUTE)).text, 'No new errors or crashes in the hour after.');
  assert.match((await verdict({answers: 3, slow: 9000})).text, /too few visitors/);
  const bad = await verdict({issues: [{title: 'Null in pay', level: 'error', permalink: 'https://s.test/1'}, {title: 'N+1', level: 'info'}], fatal: 6, slow: 200});
  assert.deepEqual([bad.state, bad.url], ['bad', 'https://s.test/1']);
  assert.match(bad.text, /^1 new error since then: Null in pay\. Crashes went up: 6, usually 1 in that time\. The server got slower: 0\.20 s, 0\.06 s before\.$/);
  assert.equal((await verdict({slowest: 2500})).text, 'The slowest answers got much slower: 2.5 s, 0.30 s before.');

  const rows = ['what|own|issue|state|described|people|failures|refused|unreachable|times', 'PayError|x|i-1|active||2|3|0|0|4', 'Odd|x|i-2|active||1|0|0|0|1', 'Typo|x|i-3|active||5|0|9|0|9', 'Muted|x|i-4|suppressed||9|9|0|0|9'];
  const watch = createPostHogWatch({asking: async ({query}) => {
    assert.match(query, /HAVING times > 0 AND before = 0/);
    return JSON.stringify({results: rows.join('\n')});
  }});
  const orb = await postHogVerdict({at, settings: {project: 1, environment: 'production', ignore: [{answer: '4xx'}]}}, {began: watch.began, now: NOW});
  assert.deepEqual([orb.state, orb.text, orb.url], ['bad', '1 new error since then, for 2 people: PayError.', 'https://us.posthog.com/project/1/error-tracking/i-1']);
});

test('an app update answers only for the version it reaches; a known error with its fix on the way is said calmly', async () => {
  const at = NOW - 80 * MINUTE;
  const crash = {id: '34', shortId: 'APP-34', title: 'report', level: 'fatal', firstSeen: new Date(at + 20 * MINUTE).toISOString(), permalink: 'https://s.test/34', project: {slug: 'w-app'}};
  const old = {...crash, id: '7', shortId: 'APP-7', title: 'Old one', lifetime: {firstSeen: new Date(at - 9000 * MINUTE).toISOString()}};
  const ask = (its, fatal) => async path => {
    const url = new URL(path, 'https://x');
    const only = /release\.version:1\.6\.0/.test(url.searchParams.get('query'));
    return url.pathname.endsWith('/issues/') ? (only ? its : [crash, ...its.filter(i => i.id !== crash.id)]) : {data: only ? [] : [{level: 'fatal', 'count()': fatal}]};
  };
  const given = {at, part: 'app', version: '1.6.0', settings: {org: 'o', projects: ['w-app', 'w-api']}};
  const verdict = (its, fixing) => sentryVerdict(given, {fetching: ask(its, 40), now: NOW, fixing: async id => fixing && id === 'APP-34'});
  assert.deepEqual([(await verdict([old], false)).state, (await verdict([old], false)).text], ['fine', 'No new errors or crashes in the hour after.']);
  assert.equal((await verdict([], true)).text, 'No new errors or crashes in the hour after. 1 known error in another version, with the fix on the way.');
  const its = await verdict([crash], true);
  assert.deepEqual([its.state, its.text], ['bad', '1 new error since then: the app closed by itself.'], 'one that is new in it counts');
});

test('the stores say what is live and what waits', async () => {
  const versions = (...list) => async () => ({data: list.map(([versionString, appVersionState, releaseType]) => ({attributes: {versionString, appVersionState, releaseType}}))});
  const nobody = async () => { throw new Error('offline'); };
  const waiting = versions(['1.6.1', 'WAITING_FOR_REVIEW', 'AFTER_APPROVAL'], ['1.6.0', 'READY_FOR_DISTRIBUTION'], ['1.5', 'REPLACED_WITH_NEW_VERSION']);
  // Apple's list can be a day behind the store itself.
  assert.deepEqual(await appStore('1', waiting, async () => ({version: '1.6.1', since: 5})), {live: '1.6.1', since: 5});
  assert.deepEqual(await appStore('1', nobody, async () => ({version: '1.6.1', since: 5})), {live: '1.6.1', since: 5}, 'not said to be for everybody');
  await assert.rejects(appStore('1', nobody, nobody), /offline/);
  assert.deepEqual(await appStore('1', waiting, nobody), {live: '1.6.0', everyone: true, next: {version: '1.6.1', says: 'waits for Apple to review it, then it goes live by itself'}});
  assert.equal((await appStore('1', versions(['1.6.1', 'REJECTED'], ['1.6.0', 'READY_FOR_SALE']), nobody)).next.bad, true);
  const page = text => async () => ({ok: true, text: async () => text});
  assert.deepEqual(await playStore('x', page('Updated on</div><div class="a">Dec 24, 2026</div> [[["1.6.1"]]')), {live: '1.6.1', since: Date.parse('Dec 24, 2026')});
  await assert.rejects(playStore('x', page('nothing')), /does not say its version/);
});

test('only what somebody notices is told, without its kind and numbers', () => {
  assert.deepEqual([gist([{id: 'a', subject: 'chore: tidy'}]).text, gist([{id: 'a', subject: 'chore: tidy'}]).inner], ['', 1]);
  const {text, more} = gist([{id: 'a', subject: 'perf: faster'}, {id: 'b', subject: 'fix(x): faster'}, {id: 'c', subject: '#260 Order list: say when a photo is missing (#7)'}]);
  assert.deepEqual([text, more], ['Faster', 1]);
});

test('a sentence names no commits and tags; they are kept for the very end', () => {
  const text = 'Tried on both phones; server side passed on staging (abc12345, api/staging/2027-01-04-0900). 92 lines pass';
  assert.equal(unnumbered(text), 'Tried on both phones; server side passed on staging. 92 lines pass');
  assert.deepEqual(numbersIn(text), ['abc12345', 'api/staging/2027-01-04-0900']);
});

test('one line of time: parts that went out together are one entry, over midnight and two projects, and Huskyline too', async t => {
  const w = world(t);
  const orb = world(t);
  const own = world(t);
  own.git(0, 'checkout', '-qb', 'master');
  own.commit(3000, 'start');
  own.commit(1500, 'feat: a list of releases');
  const running = own.git(0, 'rev-parse', 'HEAD').trim();
  own.commit(100, 'feat: a line of time');
  w.commit(3000, 'start');
  orb.commit(3000, 'start');
  // 720 minutes before NOW is midnight in UTC.
  w.git(2900, 'tag', '-a', 'ota/production/1.0/a', '-m', 'message: One');
  w.git(2900, 'tag', '-a', 'api/prod/a', '-m', 'message: One');
  w.commit(800, 'feat(walk): share a walk');
  w.git(726, 'tag', '-a', 'api/prod/b', '-m', 'message: Walks');
  w.git(714, 'tag', '-a', 'ota/production/1.0/b', '-m', 'message: Walks');
  w.commit(300, 'chore: tidy the jobs');
  w.git(290, 'tag', '-a', 'jobs/prod/b', '-m', 'x');
  w.git(280, 'tag', '-a', 'ota/staging/1.0/x', '-m', 'x');
  orb.git(2800, 'tag', '-a', 'rails/prod/a', '-m', 'x');
  orb.commit(500, 'fix(bill): a paid bill stays paid');
  orb.git(490, 'tag', '-a', 'rails/prod/b', '-m', 'x');
  const area = (name, branches, workers) => ({name, branches, workers});
  const areas = () => [
    area('Walnut', [{name: 'App', repo: w.dir, live: 'live', next: 'live', tags: 'ota/production/', tests: 'ota/staging/'}, {name: 'API', say: 'Website', repo: w.dir, live: 'live', next: 'live', tags: 'api/prod/'}], [{name: 'Jobs', say: 'Background jobs', repo: w.dir, live: 'live', next: 'jobs/staging/', source: 'live', tags: 'jobs/prod/'}]),
    area('ORB', [{name: 'Rails', repo: orb.dir, live: 'live', next: 'live', tags: 'rails/prod/'}]),
  ];
  const train = createTrain({folder: join(w.dir, '.git/data'), areas, now: () => NOW, releases: async () => [], processes: async () => '', deployments: async () => [], ownRepo: own.dir, runningCommit: async () => running});
  const {entries, names, missing} = await train.view();
  assert.deepEqual([names, missing], [['Walnut', 'ORB', 'Huskyline'], []]);
  const [walks] = entries.filter(e => e.parts.length === 2 && e.at > NOW - 1000 * MINUTE);
  assert.deepEqual([walks.project, walks.title, walks.state, walks.parts.map(p => p.name).sort()], ['Walnut', 'Walks', 'live', ['App', 'Website']]);
  assert.equal(walks.at, NOW - 726 * MINUTE, 'it stands at the time of its first part');
  const jobs = entries.find(e => e.parts[0].name === 'Background jobs' && e.at > NOW - 300 * MINUTE);
  assert.ok(jobs.quiet, 'the jobs worker alone is nothing anybody notices');
  assert.equal(entries.find(e => e.test)?.project, 'Walnut');
  assert.deepEqual(entries.filter(e => e.project === 'Huskyline').map(e => e.state), ['merged', 'live'], 'what is merged runs after the next restart');
  assert.equal(entries.find(e => e.project === 'ORB').title, 'A paid bill stays paid');
  assert.deepEqual(entries.map(e => e.at), entries.map(e => e.at).toSorted((a, b) => b - a));
  const one = await train.one({id: walks.id});
  assert.deepEqual(one.changed, [{title: 'New', list: ['Share a walk'], more: 0}]);
  assert.ok(one.refs.some(r => r.includes('api/prod/b')));
  await assert.rejects(train.one({id: 'gone'}), /no longer on the list/);
});

test('a plan of the lead has its day, waits in his words, and goes once it is live', async t => {
  const w = world(t);
  w.commit(900, 'start');
  w.git(890, 'tag', '-a', 'ota/production/1/a', '-m', 'message: One');
  w.git(0, 'branch', 'next');
  w.git(0, 'checkout', '-qb', 'task/fix');
  w.commit(5, 'fix: a photo opens again');
  const need = {id: 'need-1', kind: 'approval', project: 'Walnut', question: 'May it go live?', covers: {commit: 'none', changes: 'x', tested: 'y', risk: 'z'}};
  const open = [need];
  const train = createTrain({folder: join(w.dir, '.git/data'), areas: () => [{name: 'Walnut', branches: [{name: 'App', repo: w.dir, live: 'live', next: 'next', tags: 'ota/production/'}]}], now: () => w.time, needs: async () => open, releases: async () => [], processes: async () => '', deployments: async () => [], ownRepo: join(w.dir, 'none')});
  await assert.rejects(train.plan({project: 'Walnut', title: 'x', time: '22:00'}), /needs a "day"/);
  await assert.rejects(train.plan({project: 'Nobody', title: 'x'}), /The project is one of/);
  const plan = await train.plan({project: 'walnut', title: 'Photos open again', day: '2027-01-22', earliest: true, waits: 'waits for its last test', branch: 'task/fix'});
  const read = async () => (await train.view({fresh: true})).coming;
  const [first] = (await read()).filter(c => c.id === plan.id);
  assert.deepEqual([first.title, first.when, first.waits, first.need], ['Photos open again', 'Fri, Jan 22 at the earliest', 'waits for its last test', undefined]);
  for (const c of await read()) assert.ok(Array.isArray((await train.one({id: c.id})).refs), `${c.id} says its refs, if none`);
  assert.deepEqual((await train.one({id: plan.id})).inside, [{title: 'Fixed', list: ['A photo opens again'], more: 0}]);
  await train.plan({id: plan.id, need: 'need-1'});
  const tied = await read();
  assert.deepEqual(tied.filter(c => c.need).map(c => [c.id, c.waits]), [[plan.id, 'waits for your yes']], 'his card stands once');
  w.git(0, 'branch', '-f', 'live', 'task/fix');
  assert.ok((await read()).some(c => c.id === plan.id), 'merged is not out');
  w.git(0, 'tag', '-a', 'ota/production/1/b', '-m', 'message: Two', 'task/fix');
  w.git(0, 'branch', 'task/begun', 'live');
  const begun = await train.plan({project: 'Walnut', title: 'Something new', branch: 'task/begun'});
  open.length = 0;
  const left = await read();
  assert.ok(!left.some(c => c.id === plan.id));
  assert.ok(left.some(c => c.id === begun.id), 'a branch with nothing of its own is only begun');
});

test('each commit gets its sentence once, and what nobody notices is only counted', async t => {
  const w = world(t);
  w.commit(20, 'fix(pay): idempotent refunds');
  w.commit(10, 'feat(core): Give every export a queue of its own');
  const list = w.git(0, 'log', '--format=%h%x1f%ct%x1f%s').trim().split('\n').map(l => l.split('\x1f')).map(([id, at, subject]) => ({id, at: at * 1000, subject}));
  let asked = 0;
  const ask = async ({prompt}) => {
    asked++;
    const lines = prompt.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l));
    return {text: JSON.stringify({commits: lines.map(l => (l.subject.includes('refunds') ? {n: l.n, text: 'A refund is paid only once.', sort: 'fixed', weight: 3} : {n: l.n, text: null}))}), usage: {}};
  };
  const folder = join(w.dir, '.git/data');
  const said = createSentences({folder, ask});
  assert.deepEqual((await said.worded(w.dir, list)).map(c => c.said), [undefined, undefined], 'nobody waits for the model');
  assert.equal(await said.write(), 2);
  const after = await createSentences({folder, ask}).worded(w.dir, list);
  assert.deepEqual([gist(after).text, gist(after).inner], ['A refund is paid only once', 1]);
  assert.deepEqual(sorted(after).map(g => [g.title, g.list.length]), [['Fixed', 1], ['Smaller things', 1]]);
  await said.worded(w.dir, list);
  assert.equal(await said.write(), 0);
  assert.equal(asked, 1, 'and it is never asked twice');
  assert.equal(await said.statement('App update: refunds', 'Walnut'), null);
  assert.equal(await said.write(), 1);
  assert.equal(await said.statement('App update: refunds', 'Walnut'), 'A refund is paid only once');
});

test('a lead for some projects plans and names only their releases', async t => {
  const w = world(t);
  w.commit(900, 'start');
  w.git(890, 'tag', '-a', 'ota/production/1/a', '-m', 'message: One');
  w.git(0, 'branch', 'next');
  w.commit(20, 'fix: two');
  w.git(10, 'tag', '-a', 'ota/production/1/b', '-m', 'message: Two');
  const branches = [{name: 'App', repo: w.dir, live: 'live', next: 'next', tags: 'ota/production/'}];
  const train = createTrain({folder: join(w.dir, '.git/data'), areas: () => [{name: 'Pets', branches}, {name: 'Cards'}], now: () => NOW, releases: async () => [], processes: async () => '', deployments: async () => [], ownRepo: join(w.dir, 'none')});
  const cards = {name: 'Cards lead', projects: ['Cards']};
  const plan = await train.plan({project: 'Pets', title: 'A walk'});
  await assert.rejects(train.plan({id: plan.id, project: 'Cards', title: 'Mine'}, cards));
  await assert.rejects(train.plan({id: plan.id, project: 'Cards', drop: true}, cards));
  await assert.rejects(train.plan({release: 'ota/production/1/b', title: 'All is fixed'}, cards));
  await assert.rejects(train.plan({release: 'ota/production/9/z', title: 'x'}), /No release on the list/);
  await train.plan({release: 'ota/production/1/b', title: 'Walks are kept'}, {name: 'Pets lead', projects: ['Pets']});
  const {entries, coming} = await train.view({fresh: true});
  assert.equal(entries.find(e => !e.test).title, 'Walks are kept');
  assert.equal(coming.find(c => c.id === plan.id).project, 'Pets');
});

test('what went wrong, was taken back, or is not known never stands as live or as nothing', async t => {
  const area = {name: 'ORB', branches: [], workers: []};
  const entriesOf = async (part, more = {}) => (await createTimeline({now: () => NOW, ...more}).ofArea({...area, watch: {vercel: {}}, branches: [part]}, {runs: [], failed: [], stores: [], titles: {}})).entries.filter(e => !e.test).reverse();
  const w = world(t);
  const shas = [60, 50, 40, 30].map((ago, i) => (w.commit(ago * 10, `fix: number ${i}`), w.git(0, 'rev-parse', 'HEAD').trim()));
  const [a, b, c, d] = shas;
  const rails = {name: 'Rails', repo: w.dir, live: 'moved', next: 'moved'};
  w.git(600, 'branch', 'moved', a);
  for (const [ago, to] of [[300, b], [200, c], [100, a]]) w.git(ago, 'update-ref', '-m', 'update by push', 'refs/heads/moved', to);
  assert.deepEqual((await entriesOf(rails)).map(e => [e.title, e.state]), [['Number 2', 'back'], ['Number 1', 'back']], 'a push back to the old commit takes both back');

  const deployed = (sha, ago, state = 'READY') => ({state, createdAt: NOW - ago * MINUTE, ready: NOW - ago * MINUTE + 1, meta: {githubCommitSha: sha}});
  const vercel = {name: 'Admin', repo: w.dir, live: 'live', next: 'live', deploys: 'vercel'};
  assert.deepEqual((await entriesOf(vercel, {deployments: async () => [deployed(a, 500), deployed(b, 300), deployed(a, 100)]})).map(e => e.state), ['back']);

  w.git(90, 'update-ref', '-m', 'update by push', 'refs/heads/moved', d);
  const kamal = [];
  const told = {...rails, deploys: 'kamal'};
  const top = async () => (await entriesOf(told, {kamal: async () => kamal}))[0].state;
  assert.equal(await top(), 'unknown', 'a branch that moved does not say that the server has it');
  const what = w.dir.split('/').at(-1);
  kamal.push({what, id: `x/compare/${a}`, at: NOW - 90 * MINUTE});
  assert.equal(await top(), 'failed');
  kamal[0].finished = true;
  assert.equal(await top(), 'live');

  const fails = await createTimeline({now: () => NOW, deployments: async () => [deployed(a, 500), deployed(b, 60, 'ERROR')]}).ofArea({...area, watch: {vercel: {}}, branches: [vercel, {name: 'App', repo: w.dir, live: 'live', next: 'live', tags: 'ota/x/'}]}, {runs: [], failed: [], titles: {}, stores: []});
  assert.equal(fails.entries.find(e => !e.test).state, 'failed');
});

test('a small release after which errors came is not among what nobody notices', async t => {
  const w = world(t);
  w.commit(900, 'start');
  w.git(890, 'tag', '-a', 'ota/production/1/a', '-m', 'x');
  w.git(0, 'branch', 'next');
  w.commit(20, 'chore: tidy');
  w.git(10, 'tag', '-a', 'ota/production/1/b', '-m', 'x');
  const verdict = {state: 'fine', text: 'ok'};
  const train = createTrain({folder: join(w.dir, '.git/data'), areas: () => [{name: 'Walnut', sentry: {}, branches: [{name: 'App', repo: w.dir, live: 'live', next: 'next', tags: 'ota/production/', errors: 'app'}]}], now: () => w.time, sentry: async () => ({...verdict}), releases: async () => [], processes: async () => '', deployments: async () => [], ownRepo: join(w.dir, 'none')});
  assert.equal((await train.view()).entries.find(e => !e.test).quiet, true);
  Object.assign(verdict, {state: 'bad', text: '5 new errors'});
  w.time += 3 * MINUTE;
  const [entry] = (await train.view({fresh: true})).entries.filter(e => !e.test);
  assert.deepEqual([entry.quiet, entry.watch.state], [undefined, 'bad']);
});

test('while Vercel cannot be read, its part is named and all else stays', async t => {
  const w = world(t);
  w.commit(900, 'start');
  w.git(0, 'branch', 'next');
  w.git(0, 'checkout', '-qb', 'task/bill');
  w.commit(5, 'fix: a bill is right');
  const covers = {commit: `shop ${w.git(0, 'rev-parse', '--short', 'HEAD').trim()}`, changes: 'Bills', tested: 'y', risk: 'low'};
  const train = createTrain({
    folder: join(w.dir, '.git/data'), areas: () => [{name: 'ORB', watch: {vercel: {}}, branches: [{name: 'Admin', repo: w.dir, live: 'live', next: 'next', deploys: 'vercel'}]}], now: () => NOW,
    needs: async () => [{id: 'need-1', kind: 'approval', project: 'ORB', question: 'May it go live?', covers}], deployments: async () => { throw new Error('Vercel is down'); }, releases: async () => [], processes: async () => '', ownRepo: join(w.dir, 'none'),
  });
  const {coming, missing, projects} = await train.view();
  assert.ok(coming.some(c => c.need === 'need-1'));
  assert.ok(missing.some(m => m.name === 'Admin'));
  assert.match(projects[0].parts[0].problem, /Vercel is down/);
});

test('what people notice is in the lead\'s words, never in the code\'s, and what is new counts from when he last looked', async t => {
  const w = world(t);
  w.commit(900, 'start');
  w.git(890, 'tag', '-a', 'ota/production/1/a', '-m', 'ota publish\n\nmessage: The first one');
  w.commit(100, 'fix(map): the map opens again');
  w.git(50, 'tag', '-a', 'ota/production/1/b', '-m', 'ota publish\n\nmessage: The map opens again');
  const release = 'ota/production/1/b';
  const newest = async () => (await w.train.view({fresh: true})).entries.find(e => !e.test);
  assert.equal((await newest()).notice, undefined);
  await w.train.plan({release, notice: ['The map opens again.', 'It is faster.'], for: 'none', wrong: 'It was white for an hour.', show: 'show-0a1b2c3d'});
  // What he sees next has the words, also when nothing asks for a new reading.
  assert.equal((await w.train.view()).entries.find(e => !e.test).notice[0], 'The map opens again.');
  const {notice, for: whom, wrong, show} = await newest();
  assert.deepEqual([notice, whom, wrong, show], [['The map opens again.', 'It is faster.'], 'Switched off: nobody sees it yet', 'It was white for an hour.', 'show-0a1b2c3d']);
  for (const code of ['fix(map): the map opens again', 'Sets v2_map to on', 'Reverts 0a1b2c3d4e']) await assert.rejects(w.train.plan({release, notice: code}), /plain sentence/, code);
  await assert.rejects(w.train.plan({release, notice: ['a', 'b', 'c', 'd']}), /one to three/);
  await w.train.plan({release, wrong: ''});
  assert.equal((await newest()).wrong, undefined, 'and can be taken away again');
  assert.equal(await w.train.news(), 0, 'before he ever looked nothing is called new');
  await w.train.looked({at: NOW - 60 * MINUTE});
  assert.equal(await w.train.news(), 1);
  await w.train.looked({at: NOW});
  assert.equal(await w.train.news(), 0);
});

test('of an update over the air it is never said that it is on his phone, only that the phone takes it', () => {
  const app = {name: 'App'};
  const area = {name: 'Walnut', stores: {apple: '1', play: 'x'}, branches: [app]};
  const air = [{part: app, state: 'live', body: 'runtime: 1.6.1'}];
  const shop = (state, version = '1.6.2') => [{part: {store: 'ios'}, state, version}];
  assert.match(yoursOf(air, area, {platform: 'ios', version: '1.6.1'}), /^Your iPhone has version 1\.6\.1, so it loads this by itself\. To see it now, close Walnut/);
  assert.match(yoursOf(air, area, {platform: 'ios', version: '1.5.0'}), /still has version 1\.5\.0\. Update Walnut in the App Store first/);
  assert.match(yoursOf(air, area, null), /^It loads by itself on version 1\.6\.1\./);
  assert.equal(yoursOf(shop('live'), area, {platform: 'ios', version: '1.6.2'}), 'It is on your iPhone already.');
  assert.equal(yoursOf(shop('live'), area, {platform: 'ios', version: '1.6.1'}), 'Your iPhone has version 1.6.1: update it in the App Store.');
  assert.match(yoursOf(shop('store'), area, {platform: 'ios', version: '1.6.1'}), /^Not in the App Store yet/);
  assert.equal(yoursOf([{part: {name: 'Website'}, state: 'live'}], area, null), 'It is there already. Nothing to do.');
  assert.equal(yoursOf([{part: {name: 'Website'}, state: 'failed'}], area, null), null);
});
