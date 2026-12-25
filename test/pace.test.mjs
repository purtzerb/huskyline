import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {openBudget} from '../src/budget.mjs';
import {createPace} from '../src/pace.mjs';
import {pickRoute} from '../src/routes.mjs';
import {SOURCES} from '../src/sync-sources.mjs';
import {runSync, syncMethods} from '../src/sync.mjs';
import {allOpen} from './helpers/looks.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 10, 10, 9, 0).getTime();
const KIM = 'kim@example.com';
const COST = {profile: 1, list: 10, metadata: 40, full: 120};
const accounts = {slack: {[KIM]: {token: 'xoxp-1'}}, google: {client: {id: 'i', secret: 's'}, accounts: {[KIM]: {refresh: 'r'}}}};
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {status, headers});
const refusal = () => json({error: {code: 403, message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com'", errors: [{reason: 'rateLimitExceeded'}]}}, 403);

/** Time that only passes when everybody waits: then it jumps to whoever wakes up first. */
const simulated = () => {
  const clock = {at: 0, now: () => clock.at};
  const asleep = [];
  let watching = false;
  const watch = async () => {
    watching = true;
    while (asleep.length) {
      for (let i = 0; i < 30; i++) await new Promise(setImmediate);
      asleep.sort((a, b) => a.at - b.at);
      const next = asleep.shift();
      if (next) {
        clock.at = Math.max(clock.at, next.at);
        next.done();
      }
    }
    watching = false;
  };
  clock.sleep = ms => new Promise(done => {
    asleep.push({at: clock.at + ms, done});
    if (!watching) watch();
  });
  return clock;
};

/** Gmail as documented: 6,000 units a minute for a mailbox, and a refusal above that. */
const gmail = (threads, clock, {limit = 6000} = {}) => {
  const g = {threads, calls: [], refused: 0, down: false};
  g.fetching = async url => {
    const {hostname, pathname, searchParams} = new URL(url);
    if (hostname === 'oauth2.googleapis.com') return json({access_token: 'a'});
    const kind = pathname.endsWith('/profile') ? 'profile' : pathname.endsWith('/threads') ? 'list' : searchParams.get('format');
    const at = clock.now();
    const used = g.calls.filter(c => at - c.at < MINUTE).reduce((sum, c) => sum + COST[c.kind], 0);
    g.calls.push({kind, at, id: pathname.split('/').at(-1), query: searchParams.get('q')});
    if (g.down || used + COST[kind] > limit) return g.refused++, refusal();
    if (kind === 'profile') return json({emailAddress: KIM});
    if (kind === 'list') {
      const from = Number(searchParams.get('pageToken') ?? 0);
      const most = Number(searchParams.get('maxResults'));
      return json({threads: g.threads.slice(from, from + most).map(({id, historyId}) => ({id, historyId, snippet: ''})), ...(g.threads.length > from + most && {nextPageToken: String(from + most)})});
    }
    const thread = g.threads.find(t => t.id === pathname.split('/').at(-1));
    return thread ? json(thread) : json({error: {message: 'Not Found'}}, 404);
  };
  g.read = kind => g.calls.filter(c => c.kind === kind).map(c => c.id);
  return g;
};
const letter = (id, text, {from = 'Dana <dana@example.org>', at = NOW - HOUR} = {}) => ({id, internalDate: String(at), labelIds: ['INBOX'], snippet: '', payload: {mimeType: 'text/plain', headers: [{name: 'From', value: from}, {name: 'Subject', value: `About ${id}`}], body: {data: Buffer.from(text).toString('base64url')}}});
const thread = (n, more = {}) => ({id: `t${n}`, historyId: `h${n}`, messages: [letter(`m${n}`, `Please look at thing ${n}`, {at: NOW - n * 20 * MINUTE, ...more})]});
const many = (count, more) => Array.from({length: count}, (_, i) => thread(i + 1, more));

const given = (g, clock, more = {}) => {
  const paces = new Map();
  const paceOf = (key, limits) => paces.get(key) ?? paces.set(key, createPace(limits, clock)).get(key);
  const end = clock.at + 15 * MINUTE;
  return {settings: {type: 'mail', address: KIM}, since: NOW - 14 * DAY, now: NOW, mine: [KIM], accounts, fetching: g.fetching, paceOf, background: true, left: () => end - clock.at, ...more};
};

test('two weeks of mail are read without passing Google\'s limit, and only once each', async () => {
  const clock = simulated();
  const g = gmail([...many(100), ...many(250, {from: 'no-reply@shop.test'}).map(t => ({...t, id: `a${t.id}`}))], clock);
  const got = await SOURCES.mail.fetch(given(g, clock));
  assert.equal(g.refused, 0);
  assert.deepEqual([got.conversations.length, got.leftOut], [100, 250]);
  assert.deepEqual([g.read('metadata').length, g.read('full').length], [350, 100], 'of automatic mail only the headers');
  assert.deepEqual(got.finish([]), {marker: {at: NOW}});
  assert.ok(clock.at > 3 * MINUTE && clock.at < 6 * MINUTE, `took ${clock.at / MINUTE} minutes`);
});

test('a first run that is too large goes on where it stopped, newest first, and what comes in meanwhile is new', async () => {
  const clock = simulated();
  const g = gmail(many(500), clock);
  const first = await SOURCES.mail.fetch(given(g, clock));
  const {marker, behind} = first.finish([]);
  assert.ok(clock.at <= 9 * MINUTE, 'half of the run is left for sorting');
  assert.ok(first.conversations.length > 200 && behind === 500 - first.conversations.length);
  assert.equal(first.conversations[0].id, `mail:${KIM}:t1`);
  assert.equal(marker.since, NOW - 14 * DAY);

  // One that was read gets an answer, one was only opened in Gmail, one is gone
  clock.at += 4 * HOUR;
  const read = first.conversations.length;
  g.threads[0] = {...g.threads[0], historyId: 'new', messages: [...g.threads[0].messages, letter('answer', 'Any news?', {at: NOW + HOUR})]};
  g.threads[1] = {...g.threads[1], historyId: 'opened'};
  const gone = g.threads.pop().id;
  g.calls = [];
  let shown = true;
  const listed = g.fetching;
  g.fetching = async url => {
    const res = await listed(url);
    if (!shown || !url.includes('/threads?') || g.calls.at(-1).kind !== 'list') return res;
    shown = false;
    const body = await res.json();
    return json({...body, threads: [...body.threads, {id: gone, historyId: 'x'}]});
  };
  const second = await SOURCES.mail.fetch(given(g, clock, {marker, since: marker.since, now: NOW + 4 * HOUR}));
  const again = second.conversations.find(c => c.id.endsWith(':t1'));
  assert.deepEqual(again.messages.map(m => m.old), [true, false]);
  assert.ok(!second.conversations.some(c => c.id.endsWith(':t2')), 'opening a mail makes it no news');
  const half = second.finish([]);
  assert.equal(half.behind, 499 - read - (second.conversations.length - 1));

  // This one was too large as well, so a third run ends it. By then only the time of the last run counts.
  clock.at += 4 * HOUR;
  const third = await SOURCES.mail.fetch(given(g, clock, {marker: half.marker, since: half.marker.since, now: NOW + 8 * HOUR}));
  assert.equal(third.conversations.length, half.behind);
  assert.equal(new Set([...first.conversations, ...second.conversations, ...third.conversations].map(c => c.id)).size, 499);
  assert.deepEqual(third.finish([]), {marker: {at: NOW + 8 * HOUR}});
  assert.equal(g.refused, 0);
});

test('when Google refuses all the same it waits longer each time, outlasts the minute, and keeps what it has', async () => {
  const clock = simulated();
  const g = gmail(many(40), clock);
  // Somebody else is using the same mailbox's minute
  g.calls = Array.from({length: 50}, () => ({kind: 'full', at: 0}));
  const got = await SOURCES.mail.fetch(given(g, clock));
  assert.ok(g.refused > 3 && g.refused < 12, `${g.refused} refusals`);
  assert.equal(got.conversations.length, 40);

  const later = simulated();
  const h = gmail(many(200), later);
  const run = SOURCES.mail.fetch(given(h, later));
  while (h.read('full').length < 20) await new Promise(setImmediate);
  h.down = true;
  const part = await run;
  assert.ok(part.conversations.length >= 16 && part.finish([]).behind > 100);
  await assert.rejects(SOURCES.mail.fetch(given(h, later)), /Quota exceeded/, 'nothing at all read is a failure');

  const daily = simulated();
  await assert.rejects(SOURCES.mail.fetch(given({fetching: async url => (url.includes('/token') ? json({access_token: 'a'}) : json({error: {message: 'Daily Limit Exceeded', errors: [{reason: 'dailyLimitExceeded'}]}}, 403))}, daily)), /Daily Limit/);
  assert.equal(daily.at, 0, 'waiting does not help there');
});

test('the lead is answered at once while the sync reads, and the sync steps aside', async () => {
  const clock = simulated();
  const g = gmail(many(300), clock);
  const all = given(g, clock);
  const sync = SOURCES.mail.fetch(all);
  while (clock.at < 2 * MINUTE) await new Promise(setImmediate);
  const live = await pickRoute({type: 'mail', address: KIM}, {...all, background: false, left: () => 45_000});
  const asked = clock.at;
  const {threads} = await live.list('in:inbox', 10);
  assert.equal(threads.length, 10);
  assert.ok(clock.at - asked < 1000, `took ${clock.at - asked} ms`);
  const mine = g.calls.length;
  await sync;
  assert.ok(g.calls[mine].at - asked >= 2000 || g.calls[mine].at - asked === 0);
  assert.equal(g.refused, 0);
});

test('Slack\'s chats are read at a pace that leaves room too', async () => {
  const clock = simulated();
  const calls = [];
  const chats = Array.from({length: 90}, (_, i) => ({id: `D${i}`, is_im: true, user: 'U1'}));
  const fetching = async url => {
    const method = url.split('/').at(-1);
    calls.push({method, at: clock.at});
    return json({ok: true, ...{'auth.test': {user_id: 'U2', url: 'https://x.slack.com/'}, 'users.info': {user: {profile: {email: KIM}}}, 'users.list': {members: []}, 'users.conversations': {channels: chats}, 'conversations.history': {messages: []}, 'search.messages': {messages: {paging: {pages: 1}, matches: []}}}[method]});
  };
  await SOURCES.slack.fetch(given({fetching}, clock, {settings: {type: 'slack', name: 'X', address: KIM}}));
  const reads = calls.filter(c => c.method === 'conversations.history');
  assert.equal(reads.length, 90);
  assert.ok(reads.every(r => reads.filter(o => o.at >= r.at && o.at < r.at + MINUTE).length <= 35));
});

const settings = {me: {names: ['Kim'], addresses: [KIM], about: ''}, firstDays: 14, limitMinutes: 1, maxNewTodos: 8, maxNeedsPerDay: 5, maxAsidesPerDay: 3, maxDollars: {run: 0.3, day: 5}, pokeAfterWorkingDays: 3, model: 'none', integrations: [], off: []};

test('when the money of a run is gone, sorted mail stays, the rest comes next time, and Slack goes first', async () => {
  const clock = simulated();
  const long = 'word '.repeat(300);
  const g = gmail(many(120).map((t, i) => ({...t, messages: [letter(`m${i}`, `${long}thing ${i + 1}`)]})), clock);
  const folder = join(mkdtempSync(join(tmpdir(), 'behind-')), 'sync');
  const sources = {
    mail: {...SOURCES.mail, fetch: more => SOURCES.mail.fetch({...given(g, clock), ...more, accounts, left: () => 15 * MINUTE})},
    slack: {fetch: async () => {
      for (let i = 0; i < 200; i++) await new Promise(setImmediate);
      return {conversations: [{id: 'slack:1', title: 'Chat', messages: [{id: 's1', at: NOW - HOUR, from: 'Dana', text: 'Please call'}]}], marker: {at: NOW}};
    }},
  };
  const order = [];
  const model = async ({system, prompt}) => {
    if (system.startsWith('You compare')) return {text: '{"same":[]}', usage: {runs: 1, input: 0, output: 0, dollars: 0.01}};
    order.push(prompt.includes('"source":"slack"') ? 'slack' : 'mail');
    const talks = prompt.split('\n').filter(l => l.startsWith('{"talk":')).map(l => JSON.parse(l));
    return {text: JSON.stringify({talks: talks.map(t => ({t: t.talk, items: [{kind: 'waiting', what: `Answer on ${t.title} for Dana`, who: 'Dana', m: [0], priority: 'normal', sure: true}]}))}), usage: {runs: 1, input: 0, output: 0, dollars: 0.05}};
  };
  const all = {...settings, sources: [{key: 'mail', label: 'Mail', type: 'mail', address: KIM}, {key: 'slack', label: 'Slack', type: 'slack'}]};
  const run = now => runSync({folder, settings: all, todos: async () => [], addTodo: async () => ({}), check: allOpen, now, sources, model});
  const state = () => JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8'));
  const first = await run(NOW);
  const [mail, slack] = first.sources;
  assert.deepEqual([mail.checked, slack.checked, order[0]], [true, true, 'slack']);
  assert.ok(mail.leftForNextRun > 0 && mail.leftForNextRun < 120);
  assert.deepEqual(first.inbox.catchingUp, [{source: 'Mail', conversationsLeft: mail.leftForNextRun}]);
  assert.deepEqual(first.inbox.notChecked, []);
  const waiting = () => state().items.filter(i => i.kind === 'waiting').length;
  assert.equal(waiting(), 120 - mail.leftForNextRun + 1);
  let runs = 1;
  while (state().sources.mail.behind && runs < 10) await run(NOW + runs++ * HOUR);
  assert.equal(waiting(), 121, 'every mail was sorted once');
  assert.deepEqual(state().sources.mail.marker, {at: NOW + (runs - 1) * HOUR});
});

test('money set aside for the end of a run is not spent before it', async () => {
  const run = await openBudget({folder: mkdtempSync(join(tmpdir(), 'keep-')), limits: {run: 0.2, day: 1}, now: NOW});
  const call = async () => ({usage: {dollars: 0.05}});
  let calls = 0;
  while (await run(call, {keep: 0.06}).then(() => true, () => false)) calls++;
  assert.equal(calls, 3);
  await run(call);
});

test('checking the sources is a quick look that does not wait for a sync', async () => {
  const clock = simulated();
  const g = gmail(many(30), clock);
  const quick = await SOURCES.mail.check(given(g, clock, {background: false}));
  assert.deepEqual([quick.lastDay, g.calls.map(c => c.kind)], [30, ['profile', 'list', 'full']]);

  const dir = mkdtempSync(join(tmpdir(), 'check-'));
  let finish;
  const methods = syncMethods({
    areas: () => [], readTodos: async () => [], backups: dir, needs: {items: async () => [], add: async () => {}, checked: async () => {}, close: async () => {}}, folder: join(dir, 'sync'),
    readSettings: () => ({...settings, sources: []}), runOne: () => new Promise(done => (finish = done)),
  });
  const sync = methods.sync();
  while (!finish) await new Promise(setImmediate);
  // Without a source there is nothing to look at, and it says so at once instead of waiting for its turn
  await assert.rejects(Promise.race([methods.syncCheck({}), new Promise(done => setTimeout(done, 3000, 'waited'))]), /No source/);
  finish({});
  await sync;
});
