import './setup.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {connect, readAccounts} from '../src/accounts.mjs';
import {createAlerts, pushProblemsIn} from '../src/alerts.mjs';
import {productionCheck} from '../src/routine-checks.mjs';
import {createPostHogWatch} from '../src/posthog-watch.mjs';
import {askAll, failedDeploys, problemRows} from '../src/watch.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-23T12:00:00-08:00');
const ALERTS = 'C0ALERTS';
const DEPLOYS = 'C0DEPLOYS';
const SOURCE = {address: 'kim@example.com', channels: [{id: ALERTS, name: 'alerts', kind: 'alerts'}, {id: DEPLOYS, name: 'deploys', kind: 'deploys'}]};

const until = async (what, holds) => {
  for (let i = 0; i < 400; i++) {
    if (await holds()) return;
    await new Promise(done => setTimeout(done, 10));
  }
  assert.fail(`Never happened: ${what}`);
};

/** Slack as far as Socket Mode goes: a real WebSocket server on this Mac, and the two calls that are made to its API. */
const fakeSlack = async t => {
  const slack = {opened: 0, sockets: [], acks: [], posted: {[ALERTS]: [], [DEPLOYS]: []}, refuse: null, down: null, asked: []};
  const server = createServer();
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('error', () => {});
    let held = Buffer.alloc(0);
    socket.on('data', data => {
      held = Buffer.concat([held, data]);
      while (held.length >= 6) {
        const size = held[1] & 127;
        if (held.length < 6 + size) return;
        const body = held.subarray(6, 6 + size).map((b, i) => b ^ held[2 + (i % 4)]);
        if ((held[0] & 15) === 8) socket.end();
        else if ((held[0] & 15) === 1) slack.acks.push(JSON.parse(Buffer.from(body).toString()).envelope_id);
        held = held.subarray(6 + size);
      }
    });
    const connection = {
      closed: false, end: () => socket.destroy(),
      send: value => {
        const body = Buffer.from(JSON.stringify(value));
        const head = Buffer.from([129, 126, 0, 0]);
        head.writeUInt16BE(body.length, 2);
        socket.write(body.length < 126 ? Buffer.concat([Buffer.from([129, body.length]), body]) : Buffer.concat([head, body]));
      },
    };
    socket.on('close', () => (connection.closed = true));
    slack.sockets.push(connection);
    connection.send({type: 'hello', num_connections: 1});
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    for (const s of slack.sockets) s.end();
    server.close();
  });
  slack.fetching = async (url, {body, headers}) => {
    const json = value => new Response(JSON.stringify(value));
    if (url.endsWith('apps.connections.open')) {
      assert.equal(headers.authorization, 'Bearer xapp-1');
      if (slack.refuse) return json({ok: false, error: slack.refuse});
      slack.opened++;
      return json({ok: true, url: `ws://127.0.0.1:${server.address().port}`});
    }
    if (slack.down) throw new Error(slack.down);
    slack.asked.push(body.get('channel'));
    return json({ok: true, messages: slack.posted[body.get('channel')].filter(m => Number(m.ts) > Number(body.get('oldest')))});
  };
  let n = 0;
  slack.push = (event, id = `e${n++}`) => slack.sockets.at(-1).send({type: 'events_api', envelope_id: id, payload: {event: {type: 'message', ...event}}});
  return slack;
};

const tsOf = time => (time / 1000).toFixed(6);
const alert = (time, {name = 'Email errors (production)', id = 'a-1', size = 5, ...more} = {}) => ({
  ts: tsOf(time), bot_id: 'B1', text: `Insight alert ‘${name}’ triggered`,
  attachments: [{blocks: [{elements: [{type: 'link', url: `https://us.posthog.com/project/1/insights/x/alerts?alert_id=${id}`, text: name}, {type: 'text', text: 'Reached '}, {type: 'text', text: String(size)}, {type: 'text', text: ', beyond the limit. Customer jane@example.com'}]}]}], ...more,
});
const deploy = (time, from = 'aaa') => ({ts: tsOf(time), bot_id: 'B2', text: `<!subteam^S1> Deploying *Production* (<https://github.com/org/orb/compare/${from}...bbb|changes>)\n ◦ Something`});
const finished = time => ({ts: tsOf(time), bot_id: 'B2', text: 'Deploy finished.'});

const world = async (t, given = {}) => {
  const slack = await fakeSlack(t);
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-alerts-'));
  const w = {slack, folder, time: START, news: 0, token: {token: 'xapp-1'}};
  w.make = () => createAlerts({
    source: () => SOURCE, folder, now: () => w.time, fetching: slack.fetching, onNews: async () => void w.news++, push: {shortest: 5, lookEvery: 10},
    accounts: async () => ({google: {}, slack: {'kim@example.com': {token: 'xoxp-1'}}, push: {'kim@example.com': w.token}}), ...given,
  });
  w.alerts = w.make();
  w.keys = async () => (await w.alerts.ask()).items.map(i => i.key);
  w.file = () => JSON.parse(readFileSync(join(folder, 'alerts.json'), 'utf8'));
  /** Time goes by while the Mac is awake, so that nothing looks like sleep. */
  w.awake = async time => {
    for (const end = w.time + time; w.time < end;) {
      w.time = Math.min(end, w.time + 30_000);
      await new Promise(done => setTimeout(done, 40));
    }
  };
  w.up = () => until('connected', () => {
    try {
      return w.file().push?.up;
    } catch {
      return false;
    }
  });
  t.after(async () => {
    await w.alerts.stop();
    rmSync(folder, {recursive: true, force: true});
  });
  return w;
};

test('a pushed alert is answered and told at once, and nothing of other channels or people is kept', async t => {
  const w = await world(t);
  w.alerts.start();
  await w.up();
  w.slack.push({...alert(w.time), channel: 'C0OTHER', text: 'private words'}, 'other');
  w.slack.push({channel: ALERTS, user: 'U1', ts: tsOf(w.time + 1), text: 'words of a person'}, 'person');
  w.slack.push({...alert(w.time), channel: ALERTS}, 'real');
  await until('news', () => w.news === 1);
  assert.deepEqual(w.slack.acks, ['other', 'person', 'real'], 'also what is dropped is answered, or Slack sends it again');
  assert.doesNotMatch(JSON.stringify(w.file()), /private words|words of a person|jane@/);
  const {items: [item]} = await w.alerts.ask();
  assert.match(item.text, /Email errors \(production\)/);
  assert.match(item.url, /alert_id=a-1$/);
  assert.deepEqual([item.night, item.urgent], [true, undefined], 'also at night, without notifying Kim');
});

test('the same alert is one problem until it is back after a quiet time or grew much', async t => {
  const w = await world(t);
  const post = async (time, more) => {
    w.time = time;
    w.slack.posted[ALERTS].push(alert(time, more));
    return w.keys();
  };
  const [first] = await post(START);
  assert.deepEqual(await post(START + HOUR, {size: 15, subtype: 'thread_broadcast'}), [first], 'an hour later it still fires');
  const [grown] = await post(START + 2 * HOUR, {size: 25});
  assert.notEqual(grown, first);
  assert.deepEqual(await post(START + 3 * HOUR, {size: 30}), [grown], 'measured from what was last told');
  const [back] = await post(START + 10 * HOUR);
  assert.ok(![first, grown].includes(back));
  assert.equal((await post(START + 10 * HOUR + MINUTE, {id: 'a-2', name: 'SMS errors'})).length, 2, 'another alert is its own');
  w.time += 25 * HOUR;
  assert.deepEqual(await w.keys(), [], 'over after a day');
});

test('one that comes twice, by push and by reading, counts once, also after a restart', async t => {
  const w = await world(t);
  w.alerts.start();
  await w.up();
  const m = alert(w.time);
  w.slack.posted[ALERTS].push(m);
  w.slack.push({...m, channel: ALERTS});
  await until('news', () => w.news === 1);
  await w.alerts.ask();
  w.slack.push({...m, channel: ALERTS}, 'again');
  await until('answered', () => w.slack.acks.includes('again'));
  await w.alerts.stop();
  w.alerts = w.make();
  assert.match((await w.alerts.ask()).items[0].meta, /^Fired Wed/);
  assert.equal(w.news, 1);
});

test('it connects anew when Slack asks or hangs up and after sleep, and then reads what was missed once', async t => {
  const w = await world(t);
  w.alerts.start();
  await w.up();
  const first = w.slack.sockets[0];
  first.send({type: 'disconnect', reason: 'refresh_requested'});
  await until('a second connection', () => w.slack.sockets.length === 2);
  await until('the old one closed', () => first.closed);

  await until('read', () => w.slack.asked.length === 4);
  w.slack.posted[ALERTS].push(alert(w.time));
  w.slack.sockets[1].end();
  await until('news of what was missed', () => w.news === 1);
  assert.equal(w.slack.sockets.length, 3);

  w.time += 2 * HOUR;
  w.slack.posted[ALERTS].push(alert(w.time, {id: 'a-2'}));
  await until('news after sleep', () => w.news === 2);
  assert.equal(w.slack.sockets.length, 4);
  assert.equal((await w.alerts.ask()).items.length, 2);
  assert.equal(w.news, 2);
});

test('without a connection the health page says so, and the channels are still read', async t => {
  const w = await world(t);
  assert.match((await pushProblemsIn(w.folder, SOURCE, w.time))[0].text, /never connected/);
  assert.deepEqual(await pushProblemsIn(w.folder, null, w.time), [], 'not wanted, so nothing is wrong');
  w.token = null;
  w.alerts.start();
  await until('noted', () => {
    try {
      return w.file().push?.up === false;
    } catch {
      return false;
    }
  });
  assert.deepEqual(await pushProblemsIn(w.folder, SOURCE, w.time + 9 * MINUTE), [], 'a short gap is normal');
  assert.match((await pushProblemsIn(w.folder, SOURCE, w.time + 10 * MINUTE))[0].text, /since Wed.*no app token.*#alerts and #deploys are read/);
  w.slack.posted[ALERTS].push(alert(w.time));
  assert.equal((await w.keys()).length, 1);
  w.token = {token: 'xapp-1'};
  w.alerts.again();
  await w.up();
  assert.deepEqual(await pushProblemsIn(w.folder, SOURCE, w.time + HOUR), []);
});

test('a connection that brings nothing is found out by reading', async t => {
  const w = await world(t);
  w.alerts.start();
  await w.up();
  await until('read', () => w.slack.asked.length === 2);
  w.slack.posted[ALERTS].push(alert(w.time + MINUTE));
  await w.awake(3 * MINUTE);
  assert.equal((await w.keys()).length, 1);
  assert.match((await pushProblemsIn(w.folder, SOURCE, w.time))[0].text, /connected but does not push/);
  await until('connected anew', () => w.slack.sockets.length > 1);
  await until('settled', () => w.file().push.up);
  assert.equal(w.file().push.deaf, true, 'connecting alone proves nothing');
  w.slack.push({channel: 'C0OTHER', ts: tsOf(w.time)});
  await until('proved', () => !w.file().push.deaf);
});

test('a Rails deploy that never says it is done is a problem, once for all tries, until one works', async t => {
  const w = await world(t);
  const list = w.slack.posted[DEPLOYS];
  list.push(deploy(START));
  assert.deepEqual(await w.keys(), [], 'still running');
  w.time = START + 20 * MINUTE;
  const [first] = await w.keys();
  assert.match(first, /^deploy:/);
  list.push(deploy(w.time));
  w.time += 20 * MINUTE;
  assert.deepEqual(await w.keys(), [first]);
  list.push(deploy(w.time), finished(w.time + 5 * MINUTE));
  w.time += 20 * MINUTE;
  assert.deepEqual(await w.keys(), []);
});

test('a source that cannot be asked is named, and hides none of the others', async t => {
  const w = await world(t);
  w.slack.down = 'fetch failed';
  const sources = [
    {area: 'Walnut', check: 'crashes', what: 'errors', ask: async () => ({items: []})},
    {area: 'ORB', check: 'alerts', what: 'alerts', ask: w.alerts.ask},
    {area: 'ORB', check: 'alerts', what: 'deploys', ask: () => failedDeploys({project: 'p'}, {list: async () => [{id: 'd1', url: 'x', state: 'ERROR', createdAt: START}], now: START + MINUTE})},
    {area: 'ORB', check: 'errors', what: 'errors', ask: () => createPostHogWatch({asking: async () => { throw new Error('MCP failure\nserver: posthog\nmessage: HTTP 401 Unauthorized'); }}).ask({project: 1, environment: 'production', ignore: []})},
  ];
  const {events, failed, sections} = await productionCheck(() => askAll(sources))();
  assert.deepEqual(events.map(e => e.key), ['deploy:d1']);
  assert.deepEqual(failed, [{check: 'ORB alerts', why: '#alerts: fetch failed; #deploys: fetch failed'}, {check: 'ORB errors', why: 'omp is no longer signed in to PostHog', yours: failed[1].yours}]);
  assert.equal(failed[1].yours.fix.what, 'lead', 'only Kim can sign in');
  assert.ok(!sections.some(s => /ORB (alerts|errors)/.test(s.title)), 'not shown as "none"');
  const all = problemRows(await askAll(sources), [{name: 'Walnut'}, {name: 'ORB', watch: {nobody: ['hermes']}}, {name: 'Personal'}]);
  const rows = all.map(r => r.text);
  assert.deepEqual([all.filter(r => r.real).length, all.filter(r => r.unchecked).length], [1, 2], 'good news is no problem');
  assert.ok(rows.includes('Walnut: nothing new in errors'));
  assert.ok(rows.includes('ORB: alerts could not be checked'));
  assert.ok(!rows.some(r => /ORB: nothing new/.test(r)));
});

test('a pushed alert reaches the lead when Slack cannot be read, together with that failure', async t => {
  const w = await world(t);
  w.alerts.start();
  await w.up();
  await until('read', () => w.slack.asked.length === 2);
  w.slack.down = 'token_revoked';
  w.slack.push({...alert(w.time), channel: ALERTS});
  await until('news', () => w.news === 1);
  const {events, failed, sections} = await productionCheck(() => askAll([{area: 'ORB', what: 'alerts', ask: w.alerts.ask}]))();
  assert.equal(events.length, 1);
  assert.match(failed[0].why, /#alerts: token_revoked; #deploys: token_revoked/);
  assert.equal(sections[0].lines.length, 1);
});

test('settings that cannot be read for a moment neither stop the server nor the push', async t => {
  let broken = true;
  const w = await world(t, {source: () => {
    if (broken) throw new SyntaxError('Unexpected end of JSON input');
    return SOURCE;
  }});
  t.mock.method(console, 'error', () => {});
  w.alerts.start();
  broken = false;
  await w.up();
  broken = true;
  w.slack.push({...alert(w.time), channel: ALERTS}, 'while saving');
  await until('answered', () => w.slack.acks.includes('while saving'));
  await new Promise(done => setTimeout(done, 30));
  broken = false;
  w.slack.push({...alert(w.time + 1), channel: ALERTS});
  await until('news', () => w.news === 1);
});

test('of a message that is no PostHog alert only its channel is kept, and many are one problem', async t => {
  const w = await world(t);
  for (const [i, who] of ['Jane Smith jane@example.com order 48213312', 'John Doe order 48213313'].entries()) w.slack.posted[ALERTS].push({ts: tsOf(START + i * MINUTE), bot_id: 'B9', text: `Refund failed for ${who}`});
  w.time += 5 * MINUTE;
  const {items} = await w.alerts.ask();
  assert.deepEqual(items.map(i => i.text), ['Alert: Message from another program in #alerts']);
  assert.match(items[0].meta, /Fired 2 times/);
  assert.doesNotMatch(JSON.stringify([items, w.file()]), /Jane|John|4821/);
});

test('a deploy that hangs is not settled by one of another repo', async t => {
  const w = await world(t);
  const other = deploy(START + 5 * MINUTE);
  w.slack.posted[DEPLOYS].push(deploy(START), {...other, text: other.text.replace('org/orb', 'org/photo-service')}, finished(START + 9 * MINUTE));
  w.time += 20 * MINUTE;
  assert.deepEqual((await w.alerts.ask()).items.map(i => i.text), ['Production deploy of orb did not finish']);
});

test('what was posted during sleep is not blamed on the connection, and an old end does not close a newer alert', async t => {
  const w = await world(t, {push: {shortest: 5, lookEvery: 60_000}});
  w.alerts.start();
  await w.up();
  await until('read', () => w.slack.asked.length === 2);
  w.time += 3 * HOUR;
  w.slack.posted[ALERTS].push(alert(w.time - HOUR));
  assert.equal((await w.keys()).length, 1);
  assert.deepEqual(await pushProblemsIn(w.folder, SOURCE, w.time), []);

  const [first] = await w.keys();
  w.slack.push({...alert(w.time), channel: ALERTS});
  await until('counted', () => w.file().alerts['a-1'].times === 2);
  w.slack.posted[ALERTS].push({ts: tsOf(w.time - MINUTE), bot_id: 'B1', text: 'Insight alert ‘Email errors (production)’ resolved', attachments: alert(w.time).attachments});
  await w.keys();
  w.time += HOUR;
  w.slack.posted[ALERTS].push(alert(w.time));
  assert.deepEqual(await w.keys(), [first]);
});

test('failed Vercel deploys are one problem until one works', async () => {
  const at = (id, minutes, state) => ({id, url: `${id}.vercel.app`, state, createdAt: START + minutes * MINUTE});
  const ask = list => failedDeploys({project: 'p'}, {list: async () => list, now: START + HOUR}).then(f => f.items.map(i => i.key));
  const failed = [at('d0', 0, 'READY'), at('d1', 1, 'ERROR')];
  assert.deepEqual(await ask(failed), ['deploy:d1']);
  assert.deepEqual(await ask([...failed, at('d2', 2, 'ERROR'), at('d3', 3, 'BUILDING')]), ['deploy:d1']);
  assert.deepEqual(await ask([...failed, at('d4', 4, 'READY')]), []);
  assert.deepEqual(await ask([...failed, at('d4', 4, 'READY'), at('d5', 5, 'ERROR')]), ['deploy:d5']);
});

test('errors are told when new, back or much more, and known noise is not', async () => {
  const rows = [];
  const row = (what, given) => rows.push({what, own: '', issue: 'i-1', state: 'active', described: '(null)', times: 5, people: 3, fresh: 0, failures: 0, refused: 0, unreachable: 0, recent: 0, week: 0, month: 0, first: START / 1000 - 3600, ...given});
  row('new', {fresh: 2});
  row('one browser', {people: 1});
  row('server', {people: 1, failures: 3});
  row('back', {month: 9});
  row('usual', {times: 60, people: 20, week: 210, month: 900});
  row('grew', {times: 60, people: 6, week: 14, month: 60});
  row('sharp', {times: 60, people: 6, week: 168, month: 600, recent: 25});
  row('typo', {refused: 5});
  row('typo few', {times: 60, people: 6, refused: 60, week: 14, month: 60});
  row('typo many', {times: 60, people: 15, refused: 60, week: 14, month: 60});
  row('undefined is not an object •', {own: 'i-2', described: "undefined is not an object (evaluating 'window.ethereum')"});
  row('Order 4821-1234 of jane@example.com is stuck', {});
  row('put away', {state: 'suppressed'});
  const columns = Object.keys(rows[0]);
  const asked = [];
  let answer = JSON.stringify({results: [columns, ...rows.map(r => columns.map(c => r[c]))].map(cells => cells.join('|')).join('\n')});
  const watch = createPostHogWatch({asking: async question => asked.push(question) && answer, now: () => START});
  const settings = {project: 1, environment: 'production', hosts: ['x.com'], ignore: [{answer: '4xx'}, {text: 'window.ethereum'}]};
  const [{items, left}] = await Promise.all([watch.ask(settings), watch.ask(settings)]);
  assert.equal(asked.length, 1, 'one question for all who ask at the same time');
  assert.deepEqual(items.map(i => [i.text, i.meta.split(' · ')[0], Boolean(i.night)]), [
    ['new', 'New', false], ['server', 'New', true], ['back', 'Came back', false], ['grew', 'Grew much', false], ['sharp', 'Rising sharply', false], ['typo many', 'Grew much', false], ['Order • of • is stuck', 'New', false],
  ]);
  assert.match(items[0].meta, /3 people \(2 on their first visit\), first seen/);
  assert.equal(left, 3);
  answer = '{"results":"a|b\\n1"}';
  await assert.rejects(createPostHogWatch({asking: async () => answer}).ask(settings), /cannot be read/);
  await assert.rejects(watch.ask({...settings, hosts: ["x') OR 1"]}), /names of hosts/);
});

test('the push token is kept only when it can do no more than needed', async () => {
  const vault = {value: null, read: async () => structuredClone(vault.value), write: async (_, v) => void (vault.value = structuredClone(v))};
  const clipboard = {text: '', read: async () => clipboard.text, clear: async () => (clipboard.text = '')};
  const give = async (text, ask, body, headers) => {
    clipboard.text = text;
    return connect('/nowhere', ask, {vault, clipboard, fetching: async () => new Response(JSON.stringify(body), {headers})});
  };
  const push = {type: 'slack-push', address: 'kim@example.com'};
  await assert.rejects(give('xoxp-secret', push, {}), /starts with xapp-/);
  await assert.rejects(give('xapp-secret', push, {ok: true, url: 'wss://x'}, {'x-oauth-scopes': 'connections:write,authorizations:read'}), /authorizations:read/);
  await assert.rejects(give('xapp-secret', push, {ok: false, error: 'invalid_auth'}), e => /refuses/.test(e.message) && !e.message.includes('secret'));
  assert.equal(vault.value, null);
  await give('xapp-secret', push, {ok: true, url: 'wss://x'});
  assert.equal(clipboard.text, '');
  const held = await readAccounts('/nowhere', vault);
  assert.deepEqual(held.push, {'kim@example.com': {token: 'xapp-secret'}});
});

test('stopping this Slack closes the connection and reads no alert, and starting it reads what was missed', async t => {
  const w = await world(t);
  w.alerts.start();
  await w.up();
  const off = join(w.folder, 'sources-off.json');
  writeFileSync(off, JSON.stringify({[`slack:${SOURCE.address}`]: 1}));
  await w.alerts.follow();
  const [asked, opened] = [w.slack.asked.length, w.slack.opened];
  w.slack.posted[SOURCE.channels[0].id].push(alert(w.time - 60_000));
  assert.deepEqual(await w.alerts.ask(), {items: []});
  await new Promise(done => setTimeout(done, 100));
  assert.deepEqual([w.slack.asked.length, w.slack.opened], [asked, opened], 'Slack hears nothing from here');
  rmSync(off);
  await w.alerts.follow();
  assert.equal((await w.keys()).length, 1);
  assert.equal(w.slack.opened, opened + 1);
});
