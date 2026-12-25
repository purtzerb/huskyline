import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {askModel} from '../src/claude.mjs';
import {standing} from '../src/inbox.mjs';
import {createNeeds} from '../src/needs.mjs';
import {needsCheck} from '../src/routine-checks.mjs';
import {checkAll, messageBehind, promiseIn} from '../src/settled.mjs';
import {isAutomatic, lookAround, ownRecords} from '../src/settled-look.mjs';
import {runSync, syncMethods} from '../src/sync.mjs';
import {readList} from '../src/todos.mjs';
import {at, CASES, NOW} from './fixtures/settled-cases.mjs';

const DAY = 86_400_000;
const usage = {runs: 1, input: 0, output: 0, dollars: 0};
const me = {
  names: ['Kim'], addresses: ['kim@orb.test'], about: 'Kim Stone is a developer who runs the website of ORB, a garden shop.',
  others: [{name: 'Kim Ashdown', who: "ORB's garden designer", about: 'Design work addressed to "Kim" (planting plans, terraces, drawings, sketches, plans to sign off) is usually hers.'}],
};
const settings = {me, integrations: [{name: 'Blue Door', people: ['Hugo Fenn'], match: ['fenn.test']}], sources: [{key: 'slack:a', type: 'slack', label: 'Slack'}, {key: 'mail:b', type: 'mail', label: 'Mail', address: 'kim@orb.test'}]};

/** Only these write from an address Kim knows; everybody else is a stranger. */
const mailOf = name => (name === 'Kim' ? 'kim@orb.test' : `${name.toLowerCase().replace(/\W+/g, '.')}@${['Tomas Rill', 'Arlo Finch', 'Ines Moor'].includes(name) ? 'orb.test' : `${name.split(' ').at(-1).toLowerCase()}.test`}`);
const idOf = name => `U${name.replace(/\W/g, '').toUpperCase()}`;

/** Slack and Gmail as far as they are asked here, over the lines of a case. */
const services = ({slack = {}, mail = {}}, {broken = {}} = {}) => {
  const names = [...new Set(['Kim', ...Object.keys(slack).filter(n => n.includes(' ')), ...Object.values(slack).flat().map(l => l[1]), ...Object.values(mail).flat().map(l => l[1])])];
  const members = names.map(n => ({id: idOf(n), name: n, profile: {real_name: n, email: mailOf(n)}}));
  const channelOf = name => (name.includes(' ') ? `D${idOf(name)}` : 'CGROUP1');
  const lines = Object.entries(slack).flatMap(([chat, list]) => list.map(([when, who, text, {below} = {}]) => ({channel: channelOf(chat), user: idOf(who), ts: (at(when) / 1000).toFixed(6), text, ...(below && {thread_ts: (at(below) / 1000).toFixed(6)})})));
  const slackRoute = {
    about: async () => {
      if (broken.slack) throw new Error(broken.slack);
      return {owner: idOf('Kim'), base: 'https://x.slack.com', members, names: new Map(members.map(m => [m.id, m.profile.real_name]))};
    },
    pages: async (method, {channel, oldest}) => (method === 'users.conversations' ? Object.keys(slack).filter(n => n.includes(' ')).map(n => ({id: channelOf(n), is_im: true, user: idOf(n)}))
      : method === 'conversations.history' ? lines.filter(l => l.channel === channel && Number(l.ts) >= Number(oldest)) : []),
    api: async (_, {query}) => ({messages: {paging: {pages: 1}, matches: lines.filter(l => (query.startsWith('from:me') ? l.user === idOf('Kim') : query.startsWith('"') ? l.text.toLowerCase().includes(query.split('"')[1].toLowerCase()) : query.includes(l.user))).map(l => ({...l, channel: {id: l.channel}}))}}),
  };
  const threads = Object.entries(mail).map(([subject, list], t) => ({id: `t${t}`, list: list.map(([when, who, text, more = {}], m) => ({
    id: `t${t}m${m}`, internalDate: String(at(when)), subject, sender: `${who} <${mailOf(who)}>`, toRecipients: [mailOf(more.to ?? (who === 'Kim' ? list[0][1] : 'Kim'))], ccRecipients: [], plaintextBody: text, attachments: [], auto: more.auto,
    labelIds: who === 'Kim' ? ['SENT'] : [], viewUrl: `https://mail.google.com/mail/?authuser=kim@orb.test#all/t${t}m${m}`,
  }))}));
  const mailRoute = {
    ids: async query => {
      if (broken.mail) throw new Error(broken.mail);
      const term = query.match(/^\{from:("[^"]*"|\S+)/)[1].replaceAll('"', '').toLowerCase();
      return threads.filter(t => t.list.some(m => `${m.sender} ${m.toRecipients}`.toLowerCase().includes(term))).map(({id}) => ({id}));
    },
    whole: async id => {
      if (broken.mail) throw new Error(broken.mail);
      return threads.find(t => t.id === id).list;
    },
  };
  return async source => (source.type === 'slack' ? slackRoute : mailRoute);
};

/** The item a sync would have made of the line marked with `asks`. */
const itemOf = ({what, who, kind = 'ask', slack = {}, mail = {}}, id = 'ask-1') => {
  for (const [chat, list] of Object.entries(slack)) {
    const line = list.find(l => l[3]?.asks);
    if (!line) continue;
    const channel = chat.includes(' ') ? `D${idOf(chat)}` : 'CGROUP1';
    const ts = (at(line[0]) / 1000).toFixed(6);
    return {id, kind, what, who, project: 'ORB', at: at(line[0]), lastAt: at(line[0]), refs: [{source: 'slack:a', id: `${channel}:${ts}`, talk: `slack:${channel}`, at: at(line[0]), from: line[1], url: `https://x.slack.com/archives/${channel}/p${ts.replace('.', '')}`}]};
  }
  const [t, list] = Object.values(mail).entries().find(([, l]) => l.some(m => m[3]?.asks));
  const m = list.findIndex(l => l[3]?.asks);
  return {id, kind, what, who, sender: mailOf(list[m][1]), project: 'ORB', at: at(list[m][0]), lastAt: at(list[m][0]), refs: [{source: 'mail:b', id: `mail:t${t}m${m}`, talk: `mail:kim@orb.test:t${t}`, at: at(list[m][0]), from: list[m][1], url: `https://mail.google.com/mail/?authuser=kim@orb.test#all/t${t}m${m}`}]};
};

const messagesIn = prompt => prompt.split('\n').filter(l => l.startsWith('{"m":')).map(l => JSON.parse(l));
/** A model that always says the same about the one item, naming its proof by some of its words. */
const saying = ([state, words, how, until, news]) => async ({prompt}) => {
  const m = part => messagesIn(prompt).find(l => l.text.includes(part))?.m;
  return JSON.stringify({items: [{i: 0, state, how, until, new: news ? [m(news)] : [], ...(Array.isArray(words) ? {parts: words.map(w => ({what: w, m: m(w)}))} : words && {m: m(words)})}]});
};

const look = async (given, {ask = saying(given.says), state = {items: []}, records = async () => new Map(), now = NOW, broken, prompts = []} = {}) => {
  const item = given.item ?? itemOf(given);
  const pick = services(given, {broken});
  await checkAll({
    state, items: [item], me, now, records, look: items => lookAround(items, {settings, accounts: {}, now, left: () => 10_000, pick}),
    ask: question => (prompts.push(question.prompt), ask(question)),
  });
  return {check: state.checks[item.id], item, prompts, state};
};

for (const given of CASES) {
  test(`settled? ${given.name}`, async () => {
    const {check, prompts} = await look(given);
    assert.ok([given.expect].flat().includes(check.state), `${check.state}: ${check.why}`);
    if (given.proof) assert.equal(check.proof.text, given.proof);
    if (given.unseen) assert.ok(!prompts.join().includes(given.unseen), 'the model never sees it');
    if (check.state === 'unclear') assert.ok(check.why, 'the lead hears why');
  });
}

test('the real model gets the made-up conversations right', {skip: !process.env.HUSKYLINE_ASK_MODEL && 'asks a real model: set HUSKYLINE_ASK_MODEL=1'}, async () => {
  const wrong = [];
  await Promise.all(CASES.map(async given => {
    const {check} = await look(given, {ask: async question => (await askModel({...question, model: 'haiku', timeout: 120_000, dollars: 0.05})).text});
    // Unclear is never wrong, only more work. Asking Kim for nothing and closing what is open are.
    if (![given.expect, 'unclear'].flat().includes(check.state)) wrong.push(`${given.name}: ${check.state}, ${check.why}`);
    else if (![given.expect].flat().includes(check.state)) console.log(`unclear: ${given.name}: ${check.why}`);
  }));
  // Read and found open, and then the chat goes on: about something else, or about it.
  const named = await (async () => {
    const seen = [];
    const given = CASES.find(c => c.name === 'a promise is not done');
    const slack = {'Dana Reed': [...given.slack['Dana Reed'], ['23 13:15', 'Dana Reed', 'The show was great, I rented us a booth for March'], ['23 13:52', 'Kim', 'Wonderful, happy holidays to you all'], ['23 14:00', 'Dana Reed', 'By the way, the webhook address you owe me: only for the staging shop please']]};
    await look({...given, slack}, {ask: async q => (seen.push({system: q.system, prompt: q.prompt}), '{"items":[]}'), state: {items: [], checks: {'ask-1': {state: 'open', at: at('23 09:00'), looked: {at: at('23 09:00'), saw: 'x'}}}}});
    const {text} = await askModel({...seen[0], model: 'haiku', timeout: 120_000, dollars: 0.05});
    return messagesIn(seen[0].prompt).filter(l => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).items[0].new?.includes(l.m)).map(l => l.text.slice(0, 10));
  })();
  assert.deepEqual(named, ['By the way']);
  assert.deepEqual(wrong, []);
});

test('what cannot be read is called neither open nor settled', async () => {
  const [milo] = CASES;
  const down = await look({...milo, says: ['open']}, {broken: {mail: 'Google: quota'}});
  assert.equal(down.check.state, 'unclear');
  assert.match(down.check.why, /Mail: Google: quota/);
  const tomas = CASES.find(c => c.name === 'asked by mail, answered in Slack');
  assert.equal((await look(tomas, {broken: {mail: 'Google: quota'}})).check.state, 'unclear', 'what was not read may say that it broke again');
  const failing = await look(milo, {ask: async () => { throw new Error('spending limit'); }});
  assert.deepEqual([failing.check.state, failing.check.why], ['unclear', 'Huskyline could not look at it yet and tries again']);
});

test('something private Kim wrote there since is not read, and then the lead looks', async () => {
  const {check, prompts} = await look({what: 'Send Dana the shop login', who: 'Dana Reed', slack: {'Dana Reed': [['22 09:00', 'Dana Reed', 'Please help me get into the shop', {asks: true}], ['22 10:00', 'Kim', 'the password is hunter2']]}, says: ['open']});
  assert.equal(check.state, 'unclear');
  assert.ok(!prompts.join().includes('hunter2'));
});

test('the model is only asked again when something new was said', async () => {
  const state = {items: []};
  const given = CASES.find(c => c.name === 'a promise is not done');
  const prompts = [];
  await look(given, {state, prompts});
  await look(given, {state, prompts, now: NOW + 600_000});
  assert.equal(prompts.length, 1);
  assert.equal(state.checks['ask-1'].at, NOW + 600_000, 'but it was looked at');
  const later = {...given, slack: {'Dana Reed': [...given.slack['Dana Reed'], ['23 11:00', 'Kim', 'Here is the address: https://hooks.orb.test/dana']]}, says: ['settled', 'Here is the address', 'answered']};
  await look(later, {state, prompts});
  assert.deepEqual([prompts.length, state.checks['ask-1'].proof.text], [2, 'You answered in Slack on Dec 23']);
});

test('without a new word for a week the lead looks, and his look counts for a week', () => {
  const item = {at: NOW - 8 * DAY, lastAt: NOW - 8 * DAY};
  const open = {state: 'open', at: NOW};
  assert.deepEqual(standing(open, item, NOW), {to: 'quiet', why: 'Nobody wrote about it since Dec 16'});
  assert.equal(standing({...open, raised: NOW}, item, NOW).to, 'lead');
  assert.equal(standing({...open, looked: {at: NOW - DAY}}, item, NOW).to, 'show');
  assert.equal(standing({...open, signAt: NOW - DAY}, item, NOW).to, 'show');
  assert.equal(standing({...open, at: NOW - 3_600_000}, {...item, lastAt: NOW}, NOW).to, 'again', 'a look from an hour ago shows nothing');
  assert.equal(standing(undefined, item, NOW).to, 'again');
});

test('promises and automatic answers are known by their words', () => {
  for (const t of ["I'll do it tomorrow", 'On it', 'Will check and get back to you', 'Let me look into this', 'not fixed yet', "We haven't sent it", 'I can do that next week', "It won't be fixed until Monday", "It couldn't be fixed", 'Is this fixed?', 'Not yet', 'Almost done', 'We need it done by Friday', 'Please get this fixed', 'I want this resolved today', 'Can you confirm it is done', 'No', 'Nope, same error', 'Tried it, no luck']) assert.equal(promiseIn(t), 'promise', t);
  for (const t of ["I'll get it done tomorrow", 'It will be fixed next week', 'Sent it, the rest follows tomorrow']) assert.equal(promiseIn(t), 'partly', t);
  for (const t of ['Done', 'Sent it. I will follow up tomorrow', 'Yes, we have one', 'It is complete, the pots are here', 'Fixed and deployed']) assert.equal(promiseIn(t), null, t);
  for (const m of [{title: 'Automatic reply: API'}, {auto: 'auto-replied', text: 'x'}, {text: 'Thank you for your message. We will get back to you soon.'}, {text: "I'm on vacation and back on January 4. For urgent things contact Pim."}]) assert.ok(isAutomatic(m), JSON.stringify(m));
  for (const m of [{text: 'Yes, that works'}, {auto: 'no', text: 'Yes'}, {text: "I'm on it"}, {text: 'Thanks for your message, the answer is yes'}]) assert.ok(!isAutomatic(m), JSON.stringify(m));
});

test('our own records: what went live settles it, what is only built goes to the lead', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'repo-'));
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=x', '-c', 'user.email=x@x', ...args], {env: {...process.env, GIT_COMMITTER_DATE: new Date(at('22 12:00')).toISOString()}});
  git('init', '-q', '-b', 'live');
  git('commit', '-q', '--allow-empty', '-m', "The herbs page is now called 'Kitchen garden'");
  git('checkout', '-q', '-b', 'next');
  git('commit', '-q', '--allow-empty', '-m', 'Leaf pictures stand next to the plant names');
  const records = ownRecords({areas: () => [{name: 'ORB', branches: [{repo, live: 'live', next: 'next'}]}], answers: async () => [], decisions: async () => []});
  const of = what => look({what, who: 'Arlo Finch', slack: {group: [['20 10:00', 'Arlo Finch', what, {asks: true}]]}}, {
    records: items => records(items, {todos: []}), ask: async ({prompt}) => (assert.match(prompt, /"r":0/), '{"items":[{"i":0,"state":"settled","r":0,"how":"done"}]}'),
  });
  assert.match((await of("Rename the herbs page to 'Kitchen garden'")).check.proof.text, /^It went live on Dec 22/);
  git('checkout', '-q', 'live');
  git('commit', '-q', '--allow-empty', '-m', 'The shop shows 112% of the purchase price', '-m', 'Display only: what growers are paid is unchanged.');
  git('checkout', '-q', 'next');
  assert.equal((await of('Set the shop to 112% of the purchase price')).check.state, 'unclear', 'the same words, not the rate itself');
  const built = (await of('Add the leaf pictures next to the plant names')).check;
  assert.deepEqual([built.state, /built, Dec 22/.test(built.why)], ['unclear', true]);
});

// ── The inbox and the needs list together ────────────────────────────────────────────────────────────────────────────

const TEXT = "Check whether delivery 10480 of 12 pots arrived complete (from a message: Ines Moor, Slack, Dec 17)";
/** Real lists and a real needs list; `talk.ends` is what the look finds: words somebody wrote after the request, or nothing. */
const world = async ({todo = TEXT, items, more = 0} = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'settled-'));
  const area = {name: 'ORB', addTo: 'TODO', todo: join(dir, 'orb.txt')};
  writeFileSync(area.todo, `==== TODO ====\n${todo ? `-[] ${todo}\n` : ''}`);
  const asked = Date.now() - 2 * DAY;
  const refs = [{source: 'slack', id: 'm1', talk: 'c', at: asked, from: 'Ines Moor', url: 'https://x.slack.com/archives/C1/p1'}];
  const list = createNeeds({folder: dir, lead: {send: async () => 'x', check: async () => 'waiting'}, notify: () => {}});
  const talk = {ends: null, asked: 0, hard: 0};
  const settings = {me, integrations: [], sources: [], off: [], pokeAfterWorkingDays: 3, maxNeedsPerDay: 5, maxAsidesPerDay: 3, maxNewTodos: 8, limitMinutes: 1, maxDollars: {run: 1, day: 5}, model: 'none', hardModel: 'better', hardDollars: 0.5, firstDays: 14};
  const readSettings = () => settings;
  const model = async ({system, model: name, prompt, dollars}) => {
    if (!system.startsWith('You check')) return {text: '{"same":[]}', usage};
    if (talk.limit) throw new Error(talk.limit);
    talk.asked++;
    if (name === 'better') {
      talk.hard++;
      talk.dollars = dollars;
      if (talk.breaks) throw new Error('Claude: error_max_budget_usd');
    }
    if (talk.unsure) return {text: JSON.stringify({items: prompt.split('\n').filter(l => l.startsWith('{"item":')).map((_, i) => ({i, state: 'unsure'}))}), usage};
    return {text: JSON.stringify({items: [{i: 0, state: talk.ends ? 'settled' : 'open', m: talk.ends ? 1 : 0, how: 'done'}]}), usage};
  };
  const message = (id, when, from, text) => ({id, talk: 'c', at: when, from, own: from === 'Kim', known: true, place: 'Slack, group chat', text, url: `https://x.test/${id}`, same: true, weight: 100});
  const again = (start = syncMethods) => start({
    areas: () => [area], readTodos: async () => [{area: 'ORB', ...(await readList(area.todo))}], backups: join(dir, 'b'), folder: join(dir, 'sync'), readSettings, model,
    needs: {add: list.fromInbox, items: list.inInbox, checked: list.checked, close: (id, reason, proof) => list.close({id, reason}, 'Huskyline', {proof})},
    look: async all => (await new Promise(done => talk.stuck || setTimeout(done, talk.slow ?? 0)), new Map(all.map(i => [i.id, {hidden: 0, notChecked: [], messages: [message('m1', asked, 'Ines Moor', 'Is it complete?'), ...(talk.ends ? [message(talk.id ?? 'm2', talk.when ?? asked + 3_600_000, 'Nora Hale', talk.ends)] : [])]}]))),
    runOne: given => runSync({...given, model, sources: {}}),
  });
  const methods = again();
  mkdirSync(join(dir, 'sync'));
  const file = join(dir, 'sync/state.json');
  const item = {id: 'ask-1', kind: 'ask', what: "Check whether delivery 10480 of 12 pots arrived complete", who: 'Ines Moor', priority: 'high', project: 'ORB', at: asked, lastAt: asked, refs, ...(todo ? {place: 'todo', todo: {area: 'ORB', number: null, text: todo}} : {place: 'check', doubt: 'Is this really something for you?'})};
  writeFileSync(file, JSON.stringify({sources: {}, integrations: {}, runs: [], items: items ?? [item, ...Array.from({length: more}, (_, i) => ({...item, id: `ask-more${i}`, what: `Thing number ${i}`}))], lastRun: Date.now()}));
  /** As if this much time had gone by since the last look. */
  const later = ms => {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    for (const c of Object.values(state.checks ?? {})) for (const k of ['at', 'triedAt']) c[k] -= ms;
    writeFileSync(file, JSON.stringify(state));
  };
  const change = edit => {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    edit(state);
    writeFileSync(file, JSON.stringify(state));
  };
  return {list, methods, again, talk, settings, later, change, state: () => JSON.parse(readFileSync(file, 'utf8')), file: () => readFileSync(area.todo, 'utf8'), write: text => writeFileSync(area.todo, text), open: async () => (await list.list()).open};
};
const SETTLED = '10480 is settled: the two broken pots were replaced.';
const LEADS = {project: 'ORB', question: 'Ines needs to know: did delivery 10480 arrive complete, all 12 pots?', background: 'She wants to pay for it.'};

test('nothing from a message reaches Kim before it was looked at', async () => {
  const t = await world();
  await t.methods.settle();
  assert.deepEqual(await t.open(), []);
  await t.methods.sync();
  assert.deepEqual((await t.open()).map(i => i.question), ["Ines Moor: Check whether delivery 10480 of 12 pots arrived complete"]);
});

test('settled at the sync: it never reaches him, and its line is ticked with the proof', async () => {
  const t = await world();
  t.talk.ends = SETTLED;
  const {settled} = await t.methods.sync();
  assert.deepEqual(settled.map(s => s.proof.replace(/\w+ \d+$/, 'DAY')), ['Nora Hale settled it in Slack on DAY']);
  const list = await t.list.list();
  assert.deepEqual([list.open.length, list.checking.length, list.history.length, list.reachedHimSettled.all], [0, 0, 0, 0]);
  assert.match(t.file(), /-\[x\] Check whether delivery 10480.*\n\s+Nora Hale settled it in Slack on/);
  assert.equal((await t.methods.quiet()).settled.length, 1);
});

test('settled later: it closes itself on his list with the proof, and counts when it was settled before he was asked', async () => {
  const t = await world();
  await t.methods.sync();
  assert.equal((await t.open()).length, 1);
  t.talk.ends = SETTLED;
  t.later(11 * 60_000);
  await t.methods.settle();
  const list = await t.list.list();
  assert.deepEqual([list.open.length, list.reachedHimSettled.lastWeek], [0, 1], 'the proof was there before he was asked');
  assert.match(list.history[0].closed.reason, /^Nora Hale settled it in Slack on/);
});

test('what was last looked at too long ago is not shown, and looked at again before the lead repeats it', async () => {
  const t = await world();
  await t.methods.sync();
  await t.list.checked([{about: 'ask-1', at: Date.now() - 3_600_000, to: 'show'}]);
  const hidden = await t.list.list();
  assert.deepEqual([hidden.count, hidden.checking.length], [0, 1]);
  t.later(3_600_000);
  await t.methods.freshen();
  assert.equal((await t.open()).length, 1);
});

test('a line Kim opens again stays open: the same proof is not taken twice', async () => {
  const t = await world();
  t.talk.ends = SETTLED;
  await t.methods.sync();
  t.write(t.file().replace('-[x]', '-[]'));
  await t.methods.sync();
  await t.methods.sync();
  assert.match(t.file(), /-\[\] Check whether delivery 10480/);
  assert.equal(t.state().items[0].closed, undefined);
  assert.equal((await t.open()).length, 1);
});

test('the lead cannot ask Kim again about a message that is settled, and one that is open stays the same item', async () => {
  const t = await world();
  await t.methods.sync();
  const [need] = await t.open();
  await t.list.close({id: need.id, reason: 'Replaced by the same item marked as only for Kim'}, 'Lead');
  await t.methods.settle();
  await assert.rejects(t.methods.relist(LEADS), /was closed on .*Replaced by the same item/);
  const message = await t.methods.relist({...LEADS, looked: 'Read the group to its end on Dec 25: nobody answered Ines'});
  await t.list.add({...LEADS, onlyYou: 'you write to her', check: {at: Date.now(), to: 'show'}}, {askedBy: 'Lead', message});
  await t.methods.settle();
  const [again] = await t.open();
  assert.deepEqual([again.id, again.closings.map(c => c.reason), again.askedBy], [need.id, ['Replaced by the same item marked as only for Kim'], 'Lead']);

  t.talk.ends = SETTLED;
  t.talk.when = Date.now(); // Said after the lead had looked
  t.later(11 * 60_000);
  await t.methods.settle();
  assert.deepEqual(await t.open(), []);
  await assert.rejects(t.methods.relist(LEADS), /ticked on the ORB list: Nora Hale settled it/);
  assert.equal(await t.methods.relist({project: 'Huskyline', question: 'May the pane get a new colour?', background: 'It is grey.'}), null, 'his own question is his own');
  await assert.rejects(t.methods.relist({project: 'ORB', question: 'What shall I tell Ola?', background: 'See https://x.slack.com/archives/C9/p999'}), /nobody has checked/);
});

test('what Kim answered is not asked again in other words', async () => {
  const t = await world();
  await t.methods.sync();
  const [need] = await t.open();
  await t.list.answer({id: need.id, version: need.version, words: 'I think we already did this?', submission: 's1'});
  await t.methods.settle();
  await assert.rejects(t.methods.relist(LEADS), /Kim answered this on .*already did this/);
});

test('unclear goes to the lead, whose look decides', async () => {
  const t = await world({todo: null});
  t.talk.ends = 'About the delivery question of Ines: there are several things to look at here, the pots, the date and the supplier. I will go over them with Pim and Arlo in the next days.';
  await t.methods.sync();
  assert.deepEqual(await t.open(), []);
  const [first] = await t.methods.lookFirst();
  assert.match(first.lookFirst, /perhaps only that it will be done/);
  const {sections, events} = await needsCheck(async () => ({open: [], lookFirst: {count: 1, items: [first]}}))({now: Date.now(), settings: {urgentAfter: 60}});
  assert.ok(sections.some(s => s.lines.some(l => l.includes('ask-1'))) && events.length === 1);
  await t.methods.needLooked({id: 'ask-1', is: 'open', saw: 'Only a promise, Dec 23'});
  assert.equal((await t.open()).length, 1);
  await t.methods.needLooked({id: 'ask-1', is: 'settled', saw: 'Pim confirmed it by phone', on: '2026-12-01'});
  const list = await t.list.list();
  assert.match(list.history[0].closed.reason, /^Settled on Dec 1: Pim confirmed/);
});

test('a line from a message that was reworded by hand is still looked after', async () => {
  const t = await world({todo: 'Delivery 10480: ask Pim (from a message: Ines Moor, Slack, Dec 17)', items: []});
  t.talk.ends = SETTLED;
  await t.methods.sync();
  const [item] = t.state().items;
  assert.deepEqual([item.what, item.who], ['Delivery 10480: ask Pim', 'Ines Moor']);
});

test('how many reached Kim although they were settled is counted from his own words too', async () => {
  const list = createNeeds({folder: mkdtempSync(join(tmpdir(), 'count-')), lead: {send: async () => 'x', check: async () => 'waiting'}, notify: () => {}});
  const said = ['I think we already did this? Verify this.', 'I also think this is old. Verify it is up to date.', 'This is a different Kim, the lawyer.', 'old, not needed', 'Yes, go ahead', 'Tell him the old price still holds'];
  for (const [i, words] of said.entries()) {
    const {id, version} = await list.add({project: 'ORB', question: `Question ${i}?`, background: 'x'}, {askedBy: 'Lead'});
    await list.answer({id, version, words, submission: `s${i}`});
  }
  assert.equal((await list.list()).reachedHimSettled.lastWeek, 4);
});

test('a question of the lead is known by what it is about', () => {
  const items = [{id: 'a', what: "Reply to Milo's Dec 17 API answers, including whether ORB has a plant-number lookup", who: 'Milo Tarn', project: 'ORB'}, {id: 'b', what: "Check whether delivery 10480 of 12 pots arrived complete", who: 'Ines Moor', project: 'ORB'}];
  const of = question => messageBehind({question, project: 'ORB'}, items)?.id ?? null;
  assert.equal(of('Milo asks whether ORB has a plant-number lookup. What shall he hear?'), 'a');
  assert.equal(of('Did the 12 pots of delivery 10480 arrive complete?'), 'b');
  assert.equal(of('May the vault page go live tonight?'), null);
  assert.equal(of('Which plan does Tailscale fall back to?'), null);
});

test('put off: hidden until the day, then it comes back by itself', async () => {
  const state = {items: []};
  const given = CASES.find(c => c.name === 'put off until January');
  const {check, item} = await look(given, {state});
  assert.equal(standing(check, item, NOW + 5 * DAY).to, 'later');
  const back = Date.parse('2027-01-05T09:00:00');
  assert.equal(standing(check, item, back).to, 'again');
  const after = await look(given, {state, now: back, ask: async () => assert.fail('nothing new was said')});
  assert.deepEqual([after.check.state, standing(after.check, item, back).to], ['open', 'show']);

  const t = await world();
  await t.methods.sync();
  await t.methods.needLooked({id: 'ask-1', is: 'later', saw: 'Ines: after the holidays', until: new Date(Date.now() + 12 * DAY).toLocaleDateString('en-CA')});
  const list = await t.list.list();
  assert.deepEqual([list.open.length, list.checking.length, list.snoozed.length], [0, 0, 1]);
  assert.match(t.file(), /-\[\] Check whether/, 'it is not ticked');
});

test('unclear ones stay quiet until one would be the next for Kim; then a better model reads it, and only then the lead', async () => {
  const t = await world({todo: null, more: 20});
  t.talk.unsure = true;
  await t.methods.sync();
  const all = await t.methods.inbox({all: true});
  assert.equal(all.leadLooks.length, 1, 'one, not all');
  assert.equal(t.talk.hard, 1);
  for (let i = 0; i < 10; i++) await t.methods.settle();
  assert.equal((await t.methods.lookFirst()).length, 5, 'no more than five a day');
  assert.deepEqual(await t.open(), []);
});

test('an important ask that is unclear when it comes in is not lost: it is read harder and then given to the lead', async () => {
  const t = await world();
  t.talk.unsure = true;
  t.change(s => Object.assign(s.items[0], {place: 'check', doubt: 'x', wants: 'ORB', todo: undefined}));
  t.write('==== TODO ====\n');
  await t.methods.sync();
  assert.deepEqual([t.talk.hard, (await t.methods.lookFirst()).map(i => i.id)], [1, ['ask-1']]);
  await t.methods.needLooked({id: 'ask-1', is: 'open', saw: 'Ines still waits, Dec 24'});
  await t.methods.settle();
  assert.match(t.file(), /-\[\] Check whether delivery 10480/, 'then it goes on the list it was meant for');
});

const LIVE = [{key: 'commit:1', kind: 'live', commit: 'shop 1', at: at('21 12:00'), text: 'Customers see one delivery fee'}];
const SMALL_TALK = Array.from({length: 300}, (_, i) => [`${String(18 + Math.floor(i / 100)).padStart(2, '0')} ${String(8 + Math.floor((i % 100) / 10)).padStart(2, '0')}:${String((i % 10) * 5 + 1).padStart(2, '0')}`, 'Arlo Finch', `Number ${i}: ${'about the show and the new booth we rent there '.repeat(10)}`]);
const fee = more => ({what: 'Show customers one delivery fee', who: 'Arlo Finch', slack: {'Arlo Finch': [['18 07:00', 'Arlo Finch', 'Customers should see one delivery fee', {asks: true}], ...SMALL_TALK, ...more]}});
const byRelease = ({prompt}) => {
  const again = messagesIn(prompt).find(m => m.text.includes('two fees again'));
  return JSON.stringify({items: [again ? {i: 0, state: 'open', m: again.m} : prompt.includes('{"r":0') ? {i: 0, state: 'settled', r: 0, how: 'done'} : {i: 0, state: 'unsure'}]});
};

test('a release is proof enough after a long conversation, unless something newer opens it again', async () => {
  const given = {records: async () => new Map([['ask-1', LIVE]]), ask: async q => byRelease(q)};
  const live = await look(fee([]), given);
  assert.equal(live.check.proof.text, 'It went live on Dec 21: Customers see one delivery fee (shop 1)');
  const again = await look(fee([['22 09:00', 'Arlo Finch', 'I see two fees again on the page']]), given);
  assert.notEqual(again.check.state, 'settled');
});

test('what has its proof does not lose it because the model is less sure the next time', async () => {
  const given = CASES.find(c => c.name === 'put off until January');
  const state = {items: []};
  await look(given, {state});
  const later = {...given, slack: {'Arlo Finch': [...given.slack['Arlo Finch'], ['23 12:00', 'Arlo Finch', 'Otis Falk was at the show, the seed database access came up too']]}, says: ['unsure']};
  const {check, prompts} = await look(later, {state});
  assert.deepEqual([prompts.length, check.state], [1, 'later']);
});

test('what was put off comes back when it is asked again, whatever else could not be read', async () => {
  const given = CASES.find(c => c.name === 'put off until January');
  const urgent = ['24 08:00', 'Otis Falk', 'The database access is urgent after all, please look at it today'];
  const mail = {'Seed database': [...given.mail['Seed database'], urgent]};
  const after = async (more, options = {}) => {
    const state = {items: []};
    await look(given, {state});
    return (await look({...given, mail, ...more}, {state, ...options})).check.state;
  };
  const secret = {'Seed database': [...mail['Seed database'], ['24 08:10', 'Kim', 'the password is hunter2']]};
  assert.equal(await after({says: ['open', 'urgent after all'], mail: secret}), 'unclear', 'he wrote something private there');
  assert.equal(await after({says: ['open', 'We take it up again']}, {broken: {mail: 'Google: quota'}}), 'unclear', 'mail is down');
  const item = itemOf({...given, mail});
  item.refs.push({...item.refs[0], id: 'mail:t0m1', at: at('24 08:00')});
  assert.equal(await after({says: ['unsure'], item}), 'unclear', 'it was joined as a new request');
  assert.equal(await after({says: ['unsure'], item: {...itemOf(given), by: '2026-12-27'}}), 'unclear', 'and it is due before');
});

test('what was added to the request before the release is not forgotten', async () => {
  const seen = [];
  const {check} = await look({what: 'Show customers one delivery fee', who: 'Dana Reed', slack: {'Dana Reed': [['20 09:00', 'Dana Reed', 'Customers should see one delivery fee', {asks: true}], ['20 09:05', 'Dana Reed', 'It also has to work on Android']]}}, {
    records: async () => new Map([['ask-1', LIVE]]),
    ask: async ({prompt}) => (seen.push(prompt.includes('Android')), JSON.stringify({items: [prompt.includes('Android') ? {i: 0, state: 'open', m: 1} : {i: 0, state: 'settled', r: 0, how: 'done'}]})),
  });
  assert.deepEqual([check.state, seen.every(Boolean)], ['open', true]);
});

test('what somebody puts off is not handed over, though the model says so', async () => {
  const given = CASES.find(c => c.name === 'put off until January');
  assert.equal((await look({...given, says: ['settled', 'We take it up again', 'taken']})).check.state, 'unclear');
});

test('put off needs a time in the words, and not one after it is due', async () => {
  const given = CASES.find(c => c.name === 'put off until January');
  const item = {...itemOf(given), by: '2026-12-29'};
  assert.equal((await look({...given, item})).check.state, 'unclear');
  const thanks = {what: 'Send Dana the price list', who: 'Dana Reed', slack: {'Dana Reed': [['20 09:00', 'Dana Reed', 'Send me the price list?', {asks: true}], ['21 09:00', 'Dana Reed', 'ok thanks']]}, says: ['later', 'ok thanks', undefined, '2027-03-01']};
  assert.equal((await look(thanks)).check.state, 'unclear');
});

test('a line he had ticked himself and opens again is not ticked again', async () => {
  const t = await world();
  await t.methods.sync();
  t.talk.ends = SETTLED;
  // Settled and closed, but the line was already ticked by hand when Huskyline came to it.
  t.change(s => Object.assign(s.items[0], {closed: Date.now(), proof: {id: 'm2', at: Date.now(), text: 'x'}}));
  t.write(t.file().replace('-[]', '-[x]'));
  await t.methods.sync();
  t.write(t.file().replace('-[x]', '-[]'));
  await t.methods.sync();
  await t.methods.sync();
  assert.match(t.file(), /-\[\] Check whether/);
});

test('the better model gets enough for a question; when it breaks, the next sync tries once more, and no error is given as a reason', async () => {
  const t = await world({todo: null});
  Object.assign(t.talk, {unsure: true, breaks: true});
  await t.methods.sync();
  assert.deepEqual([t.talk.hard, t.talk.dollars], [1, 0.5]);
  for (let i = 0; i < 3; i++) await t.methods.settle();
  assert.deepEqual([t.talk.hard, (await t.methods.lookFirst()).length], [1, 0], 'not again before the next sync, and not the lead yet');
  await t.methods.sync();
  await t.methods.settle();
  const [first] = await t.methods.lookFirst();
  assert.deepEqual([t.talk.hard, first.id], [2, 'ask-1']);
  assert.equal(first.lookFirst, 'It cannot be told from the messages whether it is settled');
  assert.ok(!JSON.stringify([await t.methods.inbox({all: true}), await t.list.list(), t.state()]).includes('error_max'));
});

test('a poke is settled when somebody else has taken it over, also in the last message before it went quiet', async () => {
  const poke = {id: 'poke-blue-door', kind: 'poke', integration: 'Blue Door', what: 'Decide whether to run a booth at the Blue Door garden show', who: 'Hugo Fenn', since: at('10 11:20'), at: at('10 11:20')};
  const mail = {'A booth in Elmsworth': [['09 09:00', 'Hugo Fenn', 'Would ORB like a booth at our show in Elmsworth?'], ['10 11:20', 'Arlo Finch', 'Iris is in the lead on this, she will be in touch with you.', {to: 'Kim'}]]};
  const {check, state} = await look({item: poke, mail, says: ['settled', 'Iris is in the lead', 'taken']});
  assert.equal(check.proof?.text, 'Arlo Finch wrote that somebody else has it by mail on Dec 10');
  assert.equal(state.checks['poke-blue-door'].state, 'settled');
  if (process.env.HUSKYLINE_ASK_MODEL) {
    const real = await look({item: poke, mail}, {ask: async question => (await askModel({...question, model: 'haiku', timeout: 120_000, dollars: 0.05})).text});
    assert.equal(real.check.state, 'settled', real.check.why);
  }
  const owner = await look({item: poke, mail: {x: [mail['A booth in Elmsworth'][0], ['10 11:20', 'Kim', "I'll deal with them next week"]]}, says: ['settled', "I'll deal with them", 'taken']});
  assert.notEqual(owner.check.state, 'settled', 'his own promise is no take-over');
});

test('since when it is quiet is the day it really is, and never one ahead', () => {
  const poke = {since: NOW - 14 * DAY};
  assert.equal(standing({state: 'open', at: NOW}, poke, NOW).why, 'Nobody wrote about it since Dec 10');
  assert.equal(standing({state: 'open', at: NOW, signAt: NOW + 30 * DAY}, poke, NOW).to, 'show');
});

test('a sync that takes long says what it waits for and when it ends', async () => {
  let go;
  const methods = syncMethods({
    areas: () => [], readTodos: async () => [], backups: tmpdir(), folder: join(mkdtempSync(join(tmpdir(), 'long-')), 'sync'), wait: 20, readSettings: () => ({...settings, limitMinutes: 15}),
    needs: {items: async () => [], checked: async () => {}, close: async () => {}}, runOne: ({onStep}) => (onStep('for Slack ORB, Email'), new Promise(done => (go = done))),
  });
  const said = await methods.sync({dryRun: true});
  assert.deepEqual([said.running, said.waitsFor], [true, 'Slack ORB, Email']);
  assert.match(said.note, /after 15 minutes/);
  go({dryRun: true});
  assert.deepEqual(await methods.sync({dryRun: true}), {dryRun: true});
});

test('at its limit a sync stops asking and ends, and what was not looked at waits for the next one', async () => {
  const t = await world({more: 3});
  t.settings.limitMinutes = 0.001;
  t.talk.slow = 100;
  const started = Date.now();
  await t.methods.sync();
  assert.ok(Date.now() - started < 5000);
  const {runs, checks} = t.state();
  assert.equal(runs.length, 1, 'it ended as a run');
  assert.ok(Object.values(checks).filter(c => c.failed && c.state === 'unclear').length >= 3);
  assert.ok((await t.open()).length <= 1, 'only what was looked at by itself afterwards');
});

test('what was found open holds until something newer is said about it, however much is said in that chat', async () => {
  const t = await world();
  await t.methods.sync();
  await t.methods.needLooked({id: 'ask-1', is: 'open', saw: 'Slack read to Dec 24, nobody answered'});
  // Something older turns up elsewhere, and the model is not sure of anything.
  t.talk.unsure = true;
  t.talk.ends = 'Something about it from before the look';
  await t.methods.sync();
  await t.methods.sync();
  assert.equal(t.state().checks['ask-1'].state, 'open');
  assert.deepEqual([(await t.methods.lookFirst()).length, (await t.open()).length], [0, 1]);

  const given = CASES.find(c => c.name === 'a promise is not done');
  const state = {items: [], checks: {'ask-1': {state: 'open', at: at('23 09:00'), looked: {at: at('23 09:00'), saw: 'Only a promise'}}}};
  assert.equal((await look({...given, says: ['unsure']}, {state})).check.state, 'open');
  assert.equal((await look({...given, says: ['unsure']}, {state, broken: {mail: 'Google: quota'}})).check.state, 'open');
  // Both write there again, about other things: that alone changes nothing, whatever the model makes of it.
  const chat = (...lines) => ({...given, slack: {'Dana Reed': [...given.slack['Dana Reed'], ...lines]}});
  const small = [['23 13:15', 'Dana Reed', 'The show was great, I rented us a booth for March'], ['23 13:52', 'Kim', 'Wonderful, happy holidays to you all']];
  const copy = () => ({items: [], checks: {'ask-1': {state: 'open', at: at('23 09:00'), looked: {at: at('23 09:00'), saw: 'Only a promise'}}}});
  for (const says of [['unsure'], ['settled', "I'll do it tomorrow", 'answered'], ['open']]) assert.equal((await look({...chat(...small), says}, {state: copy()})).check.state, 'open', says[0]);
  const prompts = [];
  const kept = copy();
  await look({...chat(...small), says: ['unsure']}, {state: kept, prompts});
  await look({...chat(...small), says: ['unsure']}, {state: kept, prompts, now: NOW + 600_000});
  assert.equal(prompts.length, 1, 'and it is asked about once');
  // A line about it, or a reply below the very message, opens the question again.
  const about = ['23 14:00', 'Dana Reed', 'About the webhook address: hm'];
  assert.equal((await look({...chat(...small, about), says: ['unsure', undefined, undefined, undefined, 'About the webhook']}, {state: copy()})).check.state, 'unclear');
  assert.equal((await look({...chat(...small, ['23 14:00', 'Dana Reed', 'hm', {below: '22 09:00'}]), says: ['unsure']}, {state: copy()})).check.state, 'unclear');
  // And an answer counts, also when it does not say to what.
  assert.equal((await look({...chat(...small, ['23 15:00', 'Kim', 'Sent it']), says: ['settled', 'Sent it', 'done']}, {state: copy()})).check.state, 'settled');
});

test('a limit is no reason to pass an item on: it waits for the next sync, however often', async () => {
  const t = await world({todo: null});
  t.talk.limit = 'The spending limit of $1 per day was reached';
  for (let i = 0; i < 4; i++) {
    const {notLookedAt} = await t.methods.sync();
    assert.match(notLookedAt, /^1 open things/);
    t.later(3_600_000);
    await t.methods.settle();
  }
  assert.deepEqual([await t.methods.lookFirst(), await t.open()], [[], []]);
  assert.ok(!JSON.stringify([await t.methods.inbox({all: true}), t.state().checks]).includes('limit'));
  // As the version before left it: with the limit as its reason, and given to the lead.
  t.change(s => (s.checks['ask-1'] = {state: 'unclear', why: 'Could not be checked: The spending limit of $1 per day was reached', failed: 'x', at: Date.now(), triedAt: Date.now(), raised: Date.now()}));
  await t.methods.sync();
  assert.deepEqual(await t.methods.lookFirst(), []);
  t.talk.limit = null;
  await t.methods.sync();
  assert.equal((await t.open()).length, 1, 'with room again it is looked at and asked');
});

test('the answer of the lead outlives a sync that is cut off by a restart, and the one that runs again', async () => {
  const t = await world();
  await t.methods.sync();
  await t.methods.needLooked({id: 'ask-1', is: 'open', saw: 'Slack read to Dec 24, nobody answered'});
  Object.assign(t.talk, {unsure: true, ends: 'The booth is rented', when: Date.now()});
  // Cut off while it reads: what it had in hand is gone, and nothing of it was written.
  t.talk.stuck = true;
  t.methods.sync();
  await new Promise(done => setTimeout(done, 50));
  t.talk.stuck = false;
  // A new server, which knows nothing of the old one but its files.
  const after = t.again((await import('../src/sync.mjs?restarted')).syncMethods);
  await after.sync();
  t.later(11 * 60_000);
  await after.settle();
  const {state, looked, raised} = t.state().checks['ask-1'];
  assert.deepEqual([state, looked.saw, raised], ['open', 'Slack read to Dec 24, nobody answered', undefined]);
  assert.deepEqual([(await after.lookFirst()).length, (await t.open()).length], [0, 1]);
});

test('a look noted before the names of the fields changed counts as it did', async () => {
  const given = CASES.find(c => c.name === 'a promise is not done');
  // As it stood in the file on Dec 25, 2026, with the owner's name in it.
  const old = {state: 'open', at: at('23 09:00'), triedAt: at('23 09:00'), seen: 'e04c7ff0f6cf', hard: true, looked: {at: at('23 09:00'), saw: 'Slack read to Dec 23: Kim only promised it'}};
  const more = {...given, slack: {'Dana Reed': [...given.slack['Dana Reed'], ['23 13:52', 'Kim', 'Happy holidays']]}, says: ['unsure']};
  const {check} = await look(more, {state: {items: [], checks: {'ask-1': old}}});
  assert.deepEqual([check.state, check.looked, standing(check, itemOf(given), NOW).to], ['open', old.looked, 'show']);
});

test('the newest request counts, in whatever order its messages were found', async () => {
  const given = {what: 'Fix the total on order 20417', who: 'Nora Hale', slack: {'Nora Hale': [['18 10:00', 'Nora Hale', 'Order 20417 shows the wrong total', {asks: true}], ['19 10:00', 'Kim', 'Fixed, 20417 is right now'], ['24 08:00', 'Nora Hale', '20417 is broken again']]}, says: ['settled', 'Fixed, 20417', 'done']};
  const item = itemOf(given);
  const [first] = item.refs;
  item.refs = [{...first, id: `${first.id}-later`, at: at('24 08:00')}, first];
  assert.notEqual((await look({...given, item})).check.state, 'settled');
});

test('his own answers are records without what is private, and never about the item itself', async () => {
  const answer = (words, more) => ({id: 'need-1', question: 'Send Dana the price list for January?', answer: {words, at: NOW - 1000}, ...more});
  const of = async answers => (await ownRecords({areas: () => [], answers: async () => answers, decisions: async () => []})([{id: 'ask-1', what: 'Send Dana the price list for January', at: NOW - DAY}], {todos: []})).get('ask-1').length;
  assert.equal(await of([answer('She has it since Monday')]), 1);
  assert.equal(await of([answer('She has it', {about: 'ask-1'})]), 0);
  assert.equal(await of([answer('After my knee surgery, the alarm code is 4711')]), 0);
});
