import './setup.mjs';
import assert from 'node:assert/strict';
import {PHONE, withPhone} from './helpers/phone.mjs';
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {LEAD_FOLDER} from '../src/lead.mjs';
import {noticeCommand} from '../src/needs-server.mjs';
import {createNeeds, START_HOLD} from '../src/needs.mjs';
import {handedOver, isListening, listen, sendToLead, stopListening, takeMessages} from '../src/talk.mjs';
import {ROOT} from '../src/util.mjs';

const HOUR = 3_600_000;
const temp = () => mkdtempSync(join(tmpdir(), 'needs-'));

/** A list with its own clock, and a lead chat that is closed until the test opens it. */
const setup = () => {
  const folder = temp();
  const inbox = temp();
  const clock = {now: Date.parse('2027-01-05T10:00:00')};
  const notices = [];
  const chats = async () => [{id: 'lead-1', agent: 'omp', folder: LEAD_FOLDER, title: 'Lead'}];
  const open = () =>
    createNeeds({
      folder,
      now: () => clock.now,
      lead: {send: text => sendToLead(text, {chats, inbox}), check: sent => handedOver(sent, inbox)},
      notify: async item => notices.push(item.question),
    });
  /** The time for Undo is over. */
  const over = () => (clock.now += START_HOLD);
  return {needs: open(), open, clock, over, inbox, folder, notices};
};

const QUESTION = {project: 'Walnut', question: 'Should new tours start with sound on?', background: 'The tour screen has a sound button. New users have asked both ways.', choices: ['On', 'Off'], recommended: 'Off'};
const APPROVAL = {
  project: 'Walnut', key: 'deploy api', kind: 'approval', question: 'May the API go to production?', background: 'The reminder fix is merged and reviewed. It only touches the cron job.',
  covers: {commit: 'abc1234', changes: 'Reminders go out at 9 local time', risk: 'A reminder could be sent twice', tested: 'Unit tests and one run on staging'},
};
const only = async needs => {
  const {open} = await needs.list();
  assert.equal(open.length, 1);
  return open[0];
};

test('asking the same question again updates it instead of adding another', async () => {
  const {needs} = setup();
  const first = await needs.add(QUESTION);
  const second = await needs.add({...QUESTION, question: 'should new tours  start with sound on', urgency: 'urgent'});
  assert.equal(second.id, first.id);
  assert.equal((await only(needs)).urgency, 'urgent');
  await needs.add({...QUESTION, project: 'ORB'});
  assert.equal((await needs.list()).count, 2);
});

test('the most important comes first: due today, then urgent, then what blocks work', async () => {
  const {needs} = setup();
  const ask = (question, more) => needs.add({...QUESTION, question, ...more});
  await ask('Plain?');
  await ask('Low?', {urgency: 'low'});
  await ask('Blocking?', {blocks: 'batch 4'});
  await ask('Urgent?', {urgency: 'urgent'});
  await ask('Due today?', {due: '2027-01-05'});
  assert.deepEqual((await needs.list()).open.map(i => i.question), ['Due today?', 'Urgent?', 'Blocking?', 'Plain?', 'Low?']);
});

test('a snoozed item is away until its time and then returns by itself', async () => {
  const {needs, clock} = setup();
  const {id} = await needs.add(QUESTION);
  await assert.rejects(needs.snooze({id, until: '2027-01-05T09:00:00'}), /not passed/);
  await needs.snooze({id, until: '2027-01-06'});
  let list = await needs.list();
  assert.deepEqual([list.count, list.snoozed.length], [0, 1]);
  clock.now = Date.parse('2027-01-06T08:00:00');
  list = await needs.list();
  assert.deepEqual([list.count, list.snoozed.length], [1, 0]);
});

test('an answer stays in history with his exact words, and the question is not asked twice', async () => {
  const {needs, over} = setup();
  const {id} = await needs.add(QUESTION);
  await needs.answer({id, version: 1, choice: 'On', words: 'but quiet,\nplease', submission: 's1'});
  over();
  assert.deepEqual((await needs.list()).doing.map(i => i.stand.says), ['The lead has it']);
  await needs.close({id, reason: 'Set to on'}, 'Lead');
  over();
  assert.equal((await needs.list()).doneToday[0].stand.note, 'Set to on');
  const {count, doneToday: [{answer}]} = await needs.list();
  assert.deepEqual([count, answer.by, answer.via, answer.choice, answer.words], [0, 'Kim', 'page', 'On', 'but quiet,\nplease']);
  assert.equal((await needs.add(QUESTION)).alreadyAnswered.choice, 'On');
  assert.equal((await needs.list()).count, 0);
  await needs.add({...QUESTION, again: true});
  assert.equal((await only(needs)).earlier[0].words, 'but quiet,\nplease');
});

test('an approval that changed is asked again and the old yes no longer counts', async () => {
  const {needs, over} = setup();
  const {id} = await needs.add(APPROVAL);
  await needs.answer({id, version: 1, choice: 'Yes', submission: 's1'});
  over();
  assert.equal((await needs.list()).doing[0].yesOnPage, true);
  assert.equal((await needs.add(APPROVAL)).alreadyAnswered.choice, 'Yes');

  const changed = await needs.add({...APPROVAL, covers: {...APPROVAL.covers, commit: 'def5678'}});
  assert.equal(changed.askedAgain, true);
  const item = await only(needs);
  assert.deepEqual([item.version, item.yesOnPage, item.earlier[0].covers.commit], [2, false, 'abc1234']);
  await assert.rejects(needs.answer({id, version: 1, choice: 'Yes', submission: 's2'}), /changed after you saw it/);
  await assert.rejects(needs.record({id, version: 1, words: 'yes go'}, 'Lead'), /version 2/);
});

test('a change before he answers also makes the page read it again', async () => {
  const {needs} = setup();
  const {id} = await needs.add(APPROVAL);
  await needs.add({...APPROVAL, covers: {...APPROVAL.covers, risk: 'Could also miss a reminder'}});
  await assert.rejects(needs.answer({id, version: 1, choice: 'Yes', submission: 's1'}), /changed after you saw it/);
  await assert.rejects(needs.add({...APPROVAL, covers: {changes: 'x'}}), /exactly what it covers/);
});

test('a chat’s record is marked as that chat’s and never settles an approval, which leaves what needs him all the same', async () => {
  const {needs, inbox, over} = setup();
  const approval = await needs.add(APPROVAL);
  await assert.rejects(needs.record({id: approval.id, version: 1}, 'Lead'), /exact words/);
  await needs.record({id: approval.id, version: 1, choice: 'Yes', words: 'yep ship it'}, 'Lead');
  const {count, doing: [item]} = await needs.list();
  assert.deepEqual([count, item.status, item.yesOnPage, item.said[0].recordedBy, item.said[0].words, item.stand.says], [0, 'open', false, 'Lead', 'yep ship it', 'The lead has it']);
  await needs.answer({id: approval.id, version: 1, choice: 'Yes', submission: 's1'});

  const question = await needs.add(QUESTION);
  await needs.record({id: question.id, words: 'off please'}, 'Lead');
  const past = (await needs.list()).history.find(i => i.id === question.id);
  assert.deepEqual([past.answer.via, past.answer.recordedBy, past.answer.words], ['chat', 'Lead', 'off please']);
  over();
  await listen('lead-1', inbox);
  await needs.tick();
  assert.equal((await takeMessages('lead-1', inbox)).length, 1, 'only the page answer is sent');
});

test('a yes that did not come out of Tern only marks an approval ready, and the lead is told it may not deploy on it', async () => {
  const {needs, inbox, over} = setup();
  const {id} = await needs.add(APPROVAL);
  await needs.answer({id, version: 1, choice: 'Yes', submission: 's1'});
  assert.deepEqual((await needs.list()).ready.map(i => i.id), [id]);
  over();
  await listen('lead-1', inbox);
  await needs.tick();
  assert.match((await takeMessages('lead-1', inbox))[0].text, /\nThis is not permission to deploy\. Ask Kim to confirm in this chat\.$/);
  await assert.rejects(needs.close({id, reason: 'done'}, 'Another chat'), /Only the lead/);
  await needs.close({id, reason: 'He confirmed and it is live'}, 'Lead', {isLead: true});
  assert.deepEqual((await needs.list()).ready, []);
});

test('an approval he said yes to can be put off as well, and the yes still stands when it is back', async () => {
  const {needs, clock} = setup();
  const {id} = await needs.add(APPROVAL);
  await needs.answer({id, version: 1, choice: 'Yes', submission: 's1'});
  await needs.snooze({id, until: '2027-01-06'});
  let list = await needs.list();
  assert.deepEqual([list.ready.length, list.count, list.snoozed.map(i => i.id)], [0, 0, [id]]);
  clock.now = Date.parse('2027-01-06T08:00:00');
  list = await needs.list();
  assert.deepEqual([list.ready.map(i => i.id), list.snoozed.length], [[id], 0]);
  await needs.close({id, reason: 'live'}, 'Lead', {isLead: true});
  await assert.rejects(needs.snooze({id, until: '2027-01-08'}), /already closed/);
});

test('changed background voids an approval’s yes', async () => {
  const {needs} = setup();
  const {id} = await needs.add(APPROVAL);
  await needs.answer({id, version: 1, choice: 'Yes', submission: 's1'});
  await needs.add({...APPROVAL, background: 'It now drops the customers table.'});
  const item = await only(needs);
  assert.deepEqual([item.version, item.yesOnPage], [2, false]);
});

test('a yes with a condition is not a plain yes, and a no is not said to cover anything', async () => {
  const {needs, inbox, over} = setup();
  const {id} = await needs.add(APPROVAL);
  await needs.answer({id, version: 1, choice: 'Yes', words: 'not before Monday', submission: 's1'});
  assert.equal((await needs.list()).doing[0].yesOnPage, false);
  const other = await needs.add({...APPROVAL, key: 'other'});
  await needs.answer({id: other.id, version: 1, choice: 'No', submission: 's2'});
  over();
  await listen('lead-1', inbox);
  await needs.tick();
  const no = (await takeMessages('lead-1', inbox)).find(m => m.text.includes(other.id)).text;
  assert.doesNotMatch(no, /covers exactly/);
});

test('a snoozed approval stays away with a new commit, and comes back at once when it would do something else', async () => {
  const {needs} = setup();
  const {id} = await needs.add(APPROVAL);
  await needs.snooze({id, until: '2027-01-20'});
  const again = await needs.add({...APPROVAL, covers: {...APPROVAL.covers, commit: 'def5678', tested: 'Unit tests and two runs on staging'}});
  assert.match(again.putOff.note, /Do not mention it before/);
  assert.equal((await needs.list()).count, 0);
  await needs.add({...APPROVAL, covers: {...APPROVAL.covers, changes: 'The table of old customers is deleted'}});
  assert.equal((await only(needs)).back, 'You put this off until Jan 20. What it changes is different now.');
});

test('a chat whose process number another program now has is not listening', async () => {
  const inbox = temp();
  await listen('old-lead', inbox);
  assert.equal(await isListening('old-lead', inbox), true);
  // It said so long before the program that has this number now was started.
  utimesSync(join(inbox, 'old-lead/pid'), new Date('2000-01-01'), new Date('2000-01-01'));
  assert.equal(await isListening('old-lead', inbox), false);
});

test('one bad batch or a damaged file never blocks the list', async () => {
  const {needs, folder} = setup();
  const batch = (name, more) => ({area: 'ORB', name, folder: join(temp(), name), stage: 'waiting on Kim', question: `${name}?`, items: [], ...more});
  await needs.syncBatches([batch('broken', {items: null}), batch('long', {area: 'A project with a very long name, well past forty characters'}), batch('fine')]);
  assert.deepEqual((await needs.list()).open.map(i => i.question).sort(), ['fine?', 'long?']);

  writeFileSync(join(folder, 'needs.json'), '{"items": [');
  const list = await needs.list();
  const kept = readdirSync(folder).find(f => f.startsWith('needs.json.damaged-'));
  assert.match(list.problem, new RegExp(kept));
  assert.equal(readFileSync(join(folder, kept), 'utf8'), '{"items": [');
  await needs.add(QUESTION);
  assert.equal((await needs.list()).count, 1);
});

test('sending the same answer twice is one answer, and a different second one is refused', async () => {
  const {needs, inbox, over} = setup();
  const {id} = await needs.add(QUESTION);
  const sent = {id, version: 1, choice: 'Off', submission: 's1'};
  const [first, again] = await Promise.all([needs.answer(sent), needs.answer(sent)]);
  assert.deepEqual([first.already, again.already], [undefined, true]);
  await assert.rejects(needs.answer({...sent, choice: 'On', submission: 's2'}), /already answered/);
  over();
  await listen('lead-1', inbox);
  await Promise.all([needs.tick(), needs.tick()]);
  await needs.tick();
  assert.equal((await takeMessages('lead-1', inbox)).length, 1);
});

test('an answer given while the lead is closed is kept and delivered once when it opens', async () => {
  const {needs, open, inbox, over} = setup();
  const {id} = await needs.add(QUESTION);
  await needs.answer({id, version: 1, words: "off\nKim's own answer, given", submission: 's1'});
  over();
  await needs.tick();
  assert.equal((await needs.list()).undelivered, 1);

  const restarted = open();
  await listen('lead-1', inbox);
  await restarted.tick();
  // The chat closes before it picks the message up, so it has to be sent again.
  await stopListening('lead-1', inbox);
  await restarted.tick();
  assert.equal((await restarted.list()).undelivered, 1);
  await listen('lead-1', inbox);
  await restarted.tick();
  const [{text: message}, ...more] = await takeMessages('lead-1', inbox);
  assert.equal(more.length, 0);
  assert.match(message, /^Kim's own answer, given on the Needs page\.\n/);
  assert.match(message, new RegExp(`Item ${id} \\(Walnut, question, version 1\\)`));
  assert.match(message, /In their own words:\n> off\n> Kim's own answer, given$/);
  await restarted.tick();
  const list = await restarted.list();
  assert.equal(list.undelivered, 0);
  assert.ok(list.doing[0].answer.deliveredAt);
});

test('a batch that waits on Kim appears by itself and goes when it is answered or moves on', async () => {
  const {needs, over} = setup();
  const batch = {area: 'ORB', name: 'batch-4-7', folder: join(temp(), 'batch-4-7'), stage: 'waiting on Kim', question: 'Which layout?', items: [{text: 'Fix the report'}]};
  await needs.syncBatches([batch]);
  await needs.syncBatches([batch]);
  let item = await only(needs);
  assert.deepEqual([item.question, item.project, item.blocks], ['Which layout?', 'ORB', 'Batch batch-4-7']);

  await needs.answer({id: item.id, version: item.version, words: 'the wide one', submission: 's1'});
  await needs.syncBatches([batch]);
  assert.equal((await needs.list()).count, 0, 'the batch has not moved yet, so it is not asked again');

  await needs.syncBatches([{...batch, stage: 'building'}]);
  assert.deepEqual((await needs.list()).doneToday.map(i => i.stand.note), ['The batch goes on with your answer']);
  over();
  await needs.syncBatches([batch]);
  item = await only(needs);
  assert.equal(item.earlier[0].words, 'the wide one');

  await needs.syncBatches([{...batch, stage: 'reviewing'}]);
  const list = await needs.list();
  assert.equal(list.count, 0);
  assert.match(list.history[0].closed.reason, /went on/);

  await needs.syncBatches([batch]);
  await needs.syncBatches([]);
  assert.equal((await needs.list()).count, 0, 'its folder is gone');
});

test('the phone is told about urgent items only after it was turned on, once each', async () => {
  const {needs, notices} = setup();
  await needs.add({...QUESTION, urgency: 'urgent'});
  await needs.tick();
  assert.deepEqual(notices, []);
  await needs.setNotify({on: true});
  await needs.tick();
  await needs.tick();
  assert.deepEqual(notices, [QUESTION.question]);
});

test('a question cannot put control characters into the terminal that announces it', () => {
  const args = noticeCommand({project: 'Walnut', question: 'Ship?\x1b]52;c;aGk=\x07'});
  assert.ok(!/[\x00-\x1f]/.test(args.at(-1)));
});

const freePort = () => new Promise(done => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(() => done(port));
  });
});

/** A real server on its own port and data, with one lead chat in its own home folder. */
const serve = async (t, prepare, tapper = process.execPath, phone) => {
  const dir = temp();
  const port = await freePort();
  writeFileSync(join(dir, 'config.json'), JSON.stringify({me: {name: 'Kim'}, yesOnPage: 'counts', ...(phone && {phones: phone.phones}), areas: []}));
  // A cleanup that just ran keeps the server from starting one.
  writeFileSync(join(dir, 'last-tidy.json'), JSON.stringify({at: Date.now()}));
  mkdirSync(join(dir, 'home/.omp/agent/sessions/lead'), {recursive: true});
  writeFileSync(join(dir, 'home/.omp/agent/sessions/lead/1_lead-1.jsonl'), `${JSON.stringify({type: 'session', id: 'lead-1', cwd: LEAD_FOLDER, title: 'Lead'})}\n`);
  prepare?.(dir);
  const server = spawn(process.execPath, [join(ROOT, 'src/server.mjs')], {stdio: 'ignore', env: {...process.env, HOME: join(dir, 'home'), HUSKYLINE_PORT: String(port), HUSKYLINE_DATA: dir, HUSKYLINE_CONFIG: join(dir, 'config.json'), HUSKYLINE_TASKS: join(dir, 'tasks'), HUSKYLINE_TAPPER: tapper, ...phone?.env}});
  t.after(() => {
    server.kill('SIGKILL');
    rmSync(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 50});
  });
  const origin = `http://127.0.0.1:${port}`;
  const call = (path, {method = 'POST', headers = {}, body} = {}) => new Promise((done, fail) => {
    const req = request({host: '127.0.0.1', port, path, method, headers: {'content-type': 'application/json', ...headers}}, res => {
      let text = '';
      res.on('data', chunk => (text += chunk));
      res.on('end', () => done({status: res.statusCode, text}));
    });
    req.on('error', fail);
    // As bytes, so that Node does not re-encode the headers along with a text body.
    req.end(body && Buffer.from(JSON.stringify(body)));
  });
  for (let i = 0; !(await call('/api/version').catch(() => null)); i++) {
    assert.ok(i < 100, 'the server did not start');
    await new Promise(r => setTimeout(r, 50));
  }
  const api = async (method, body = {}) => {
    const res = await call(`/api/${method}`, {body});
    return {status: res.status, value: JSON.parse(res.text)};
  };
  const keyOfPage = async () => (await call('/needs', {method: 'GET'})).text.match(/name="needs-key" content="([0-9a-f]{48})"/)?.[1];
  return {dir, port, origin, call, api, keyOfPage};
};

test('a phone reaching the page through a forwarded port can read and answer it, another local page cannot', async t => {
  const {port, call, api, keyOfPage} = await serve(t);
  const through = `127.0.0.1:${port === 65535 ? 1 : port + 1}`;
  assert.equal((await call('/needs', {method: 'GET', headers: {host: through}})).status, 200);
  const key = await keyOfPage();
  const {id} = (await api('need', QUESTION)).value;
  const body = {id, version: 1, choice: 'On', submission: 'phone'};
  const headers = {host: through, origin: `http://${through}`, 'x-needs-key': key};
  assert.equal((await call('/needs/answer', {headers: {...headers, origin: `http://127.0.0.1:${port}`}, body})).status, 403);
  assert.equal((await call('/needs/answer', {headers, body})).status, 200);
});

test('a page from elsewhere can neither bring the server down nor load a part of it, and a link to it still opens', async t => {
  const {call} = await serve(t);
  // `new URL('//')` throws, and any page can ask for a picture there.
  for (const path of ['//', '//[', '/%', '/api/__proto__']) assert.equal((await call(path, {method: 'GET'})).status, 404, path);
  const from = (site, dest) => ({method: 'GET', headers: {'sec-fetch-site': site, 'sec-fetch-dest': dest}});
  for (const site of ['cross-site', 'same-site']) assert.equal((await call('/agents.js', from(site, 'script'))).status, 403, site);
  assert.equal((await call('/needs', from('cross-site', 'iframe'))).status, 403);
  for (const site of ['cross-site', 'none', 'same-origin']) assert.equal((await call('/needs', from(site, 'document'))).status, 200, site);
});


test('only the page itself can answer: other origins, other hosts and keyless programs are refused', async t => {
  const {dir, port, origin, call, api, keyOfPage} = await serve(t);
  const key = await keyOfPage();
  const {id} = (await api('need', QUESTION)).value;
  const answer = {id, version: 1, choice: 'On', submission: 's1'};
  const good = {origin, 'x-needs-key': key};
  for (const headers of [
    {...good, origin: 'https://evil.example'},
    {...good, origin: 'null'},
    {...good, host: `evil.example:${port}`},
    {'x-needs-key': key},
    {origin},
    {origin, 'x-needs-key': 'f'.repeat(48)},
    // The right number of characters, one of them two bytes long once read again.
    {origin, 'x-needs-key': `\xe9${'f'.repeat(47)}`},
  ]) assert.equal((await call('/needs/answer', {headers, body: answer})).status, 403, JSON.stringify(headers));
  assert.equal((await call('/needs', {method: 'GET', headers: {host: `evil.example:${port}`}})).status, 403);
  assert.equal((await call('/needs/answer', {headers: {...good, 'content-type': 'text/plain'}, body: answer})).status, 415);
  assert.equal((await api('needs')).value.count, 1);
  assert.equal((await call('/needs/answer', {headers: good, body: answer})).status, 200);
  assert.equal((await call('/needs/answer', {headers: good, body: {...answer, submission: 's2'}})).status, 409);
  assert.ok(existsSync(join(dir, 'needs.json')));
  assert.equal(JSON.parse(readFileSync(join(dir, 'needs.json'), 'utf8')).items[0].answer.by, 'Kim');
});

test('a yes on the page counts only with a tap on their own phone: every other way is refused, or stays without weight', async t => {
  const approval = {...APPROVAL, question: 'May the map open faster?', covers: {...APPROVAL.covers, changes: 'The map'}};
  // Here Tern is the program that runs this test.
  const {dir, origin, call, api, keyOfPage} = await serve(t, undefined, undefined, await withPhone(t));
  const headers = {origin, 'x-needs-key': await keyOfPage(), 'user-agent': 'Tern'};
  const post = async (path, given, client = PHONE) => {
    const body = {client, ...given};
    return (({status, text}) => ({status, ...JSON.parse(text)}))(await call(`/needs/${path}`, {headers, body}));
  };
  const made = async key => (await api('need', {...approval, key})).value;
  const stored = id => JSON.parse(readFileSync(join(dir, 'needs.json'), 'utf8')).items.find(i => i.id === id);

  const one = await made('one');
  const {once} = await post('once', one);
  assert.deepEqual([(await post('answer', {...one, choice: 'Yes', submission: 'a1', once, device: 'phone'})).counts, stored(one.id).answer.from], [true, 'phone']);
  // The value of one tap is good for that card, once.
  const [two, three, four] = [await made('two'), await made('three'), await made('four')];
  assert.equal((await post('answer', {...two, choice: 'Yes', submission: 'a2', once})).counts, undefined, 'used already');
  const other = await post('once', four);
  assert.equal((await post('answer', {...three, choice: 'Yes', submission: 'a3', once: other.once})).counts, undefined, 'given for another card');
  assert.equal((await post('answer', {...four, choice: 'Yes', submission: 'a4', once: 'f'.repeat(48), counts: true, sure: true, from: 'phone'})).counts, undefined, 'made up');
  // The same tap in the window of this Mac, by nobody, from a browser, and several at once.
  for (const [n, client, more] of [[6, 1, {}], [7, null, {}], [8, PHONE, {'accept-encoding': 'gzip'}]]) {
    const card = await made(`${n}`);
    const {once: value} = await post('once', card);
    const {text} = await call('/needs/answer', {headers: {...headers, ...more}, body: {...card, client, once: value, choice: 'Yes', submission: `a${n}`}});
    assert.equal(JSON.parse(text).counts, undefined, `${client} ${JSON.stringify(more)}`);
  }
  const nine = await made('nine');
  await post('batch', {items: [nine], action: 'accept', submission: 'a9', once: (await post('once', {id: 'batch', version: 'a9'})).once});
  assert.equal(stored(nine.id).status, 'open');
  // More freedom for a project takes the same: their phone, not the window here, and no script that has the key.
  const set = async (client, more = {}) => (await call('/trust/set', {headers: {...headers, ...more}, body: {project: 'Huskyline', level: 'trust', client}})).status;
  assert.deepEqual([await set(1), await set(undefined), await set(PHONE, {'user-agent': 'node'}), await set(PHONE)], [400, 400, 400, 200]);
  // What the command line and agents can call.
  const five = await made('five');
  for (const method of ['answer', 'needsAnswer', 'needs/answer']) assert.equal((await api(method, {...five, choice: 'Yes', submission: 'a5'})).status, 404, method);
  assert.equal((await api('needAnswer', {...five, choice: 'Yes', words: 'yes', from: 'someone'})).status, 400);
  assert.equal((await api('needSet', {id: five.id, working: true, from: 'someone'})).status, 400);
  assert.equal(stored(five.id).status, 'open');

  // The same with the right key, from a program that is not Tern: neither the page with the key nor an answer.
  const real = await serve(t, undefined, '/Applications/Tern.app/Contents/MacOS/tern');
  assert.equal((await real.call('/needs', {method: 'GET'})).status, 403);
  await real.api('needs');
  await new Promise(done => setTimeout(done, 300));
  const key = readFileSync(join(real.dir, 'needs-page-key'), 'utf8').trim();
  const {id, version} = (await real.api('need', approval)).value;
  for (const [path, body] of [['once', {id, version}], ['answer', {id, version, choice: 'Yes', submission: 'b1'}], ['batch', {items: [{id, version}], action: 'accept', submission: 'b2'}], ['undo', {id}], ['snooze', {id, version, until: '2099-01-01'}], ['put-off', {project: 'Walnut', until: '2099-01-01', submission: 'b3'}]]) {
    const {status, text} = await real.call(`/needs/${path}`, {headers: {origin: real.origin, 'x-needs-key': key}, body});
    assert.deepEqual([status, /with a tap in Tern/.test(text)], [403, true], path);
  }
  assert.equal((await real.api('needs')).value.open[0].status, 'open');
});

test('an empty key file is replaced, never taken as no key at all', async t => {
  const {origin, call, api, keyOfPage} = await serve(t, dir => writeFileSync(join(dir, 'needs-page-key'), ''));
  const {id} = (await api('need', QUESTION)).value;
  assert.equal((await call('/needs/answer', {headers: {origin}, body: {id, version: 1, choice: 'On', submission: 's1'}})).status, 403);
  assert.match(await keyOfPage(), /^[0-9a-f]{48}$/);
});

test('only the lead records his words or closes an approval, and the asker is not what a request says', async t => {
  const {api} = await serve(t);
  const {id} = (await api('need', {...APPROVAL, from: 'someone', askedBy: 'Kim'})).value;
  const said = {id, version: 1, words: 'yes'};
  assert.equal((await api('needAnswer', {...said, from: 'someone'})).status, 400);
  assert.equal((await api('needAnswer', said)).status, 400);
  assert.equal((await api('needClose', {id, reason: 'gone', from: 'someone'})).status, 400);
  assert.equal((await api('needs')).value.open[0].askedBy, 'chat someone');
  assert.equal((await api('needAnswer', {...said, from: 'lead-1'})).value.stillOpen, true);
  assert.equal((await api('needClose', {id, reason: 'He confirmed', from: 'lead-1'})).status, 200);
});
