import './setup.mjs';
// Words on the Chat page let nothing go. The card below them does, with a tap on Kim's own phone.
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createNeeds, Stale} from '../src/needs.mjs';
import {saysStop, saysYes, typedTurns} from '../src/own-words.mjs';
import {isAway} from '../src/tap-check.mjs';
import {leadChat} from './helpers/lead-chat.mjs';
import {noTern, openPane} from './helpers/pane.mjs';

const APPROVAL = {project: 'Huskyline', kind: 'approval', question: 'May I tidy the old folder?', background: 'Nobody used it since June.', covers: {command: 'rm -r /tmp/Huskyline/old', changes: 'The old folder goes', risk: 'Low', tested: 'On a copy'}};

const open = async (t, options) => {
  let lead;
  const pane = await openPane(t, 'today', {
    phone: true, theirs: true, ...options, config: {appName: 'Husky', features: {chatWindow: true}, areas: []}, more: dir => ({HUSKYLINE_LEAD: join(dir, 'home/lead')}),
    prepare: async dir => {
      lead = await leadChat(join(dir, 'home'), join(dir, 'inbox'));
      lead.answers('The old folder can go now.');
    },
  });
  await pane.tab('chat');
  await pane.shows('The old folder can go now.');
  const say = async text => {
    await pane.press('field-chat-say');
    await pane.tell(`type ${JSON.stringify(text)}`);
    await pane.press('write.row.send');
  };
  return {...pane, lead, say, item: () => JSON.parse(readFileSync(join(pane.dir, 'needs.json'), 'utf8')).items[0]};
};

test('a yes in words brings the card, letter for letter, and one tap on it counts', {skip: noTern}, async t => {
  const {api, say, shows, press, tell, until, drawn, lead, item} = await open(t);
  await api('need', APPROVAL);
  await say('Which folder?');
  await shows('Which folder?');
  assert.ok(!(await drawn()).includes('Your yes covers exactly this'), 'a question brings none');
  const taken = () => until(() => {
    const texts = lead.takes();
    return texts.length > 0 && texts;
  }, 'the lead gets the words');
  lead.reads(await taken());
  lead.answers('The one in the workshop.');
  await shows('The one in the workshop.');
  await tell('wait 1000');
  await say('yes, do it');
  await shows('Your yes covers exactly this');
  await shows('rm -r /tmp/Huskyline/old');
  for (const gone of ['Snooze', 'Talk about it', 'ask me tomorrow', 'Add a condition', 'Asked by a terminal', 'technically minded']) assert.ok(!(await drawn()).includes(gone), gone);
  const [message] = await taken();
  assert.match(message, /Words from their pane permit no release.*its card/s);
  lead.reads([message]);
  assert.deepEqual(typedTurns(readFileSync(lead.file, 'utf8').trim().split('\n')), []);
  assert.equal(item().status, 'open', 'the words did nothing');
  await tell('wait 1000');
  await press('choices.yes');
  await until(() => item().status === 'answered', 'the tap is taken');
  assert.deepEqual([item().answer.counts, item().answer.choice], [true, 'Yes']);
  assert.equal((await drawn()).includes('Your yes covers exactly this'), false, 'the card leaves with the tap');
  // A "stop" in words holds it at once.
  await tell('wait 1000');
  await say('wait, not yet');
  await until(() => item().status === 'open', 'the yes is taken back');
  // That comes before the message itself is through, and until then Send takes no other.
  await until(() => lead.takes().length > 0, 'the lead gets the stop');
  await tell('wait 1000');
  assert.ok(item().earlier[0].counts);
  // It stands there again after the next yes, says why, and No puts it away.
  await say('ok go');
  await shows('You wrote “stop” since');
  await tell('wait 1000');
  await press('choices.no');
  await until(() => item().status === 'closed', 'it is put away');
  assert.ok(item().closed.rejected);
});

test('a card that is made after the yes appears below it, and a tap in a window of this Mac does not count', {skip: noTern}, async t => {
  const {api, say, shows, press, tell, until, drawn, dir} = await open(t, {theirs: false});
  // The pane looks again every 10 seconds of its own time, and on a busy Mac one answer can come too late for it.
  const comes = text => until(async () => (await tell('wait 11000'), (await drawn()).includes(text)), `the pane shows “${text}”`, 30);
  await say('go');
  await shows('go');
  await api('need', APPROVAL);
  await comes('Your yes covers exactly this');
  await tell('wait 1000');
  await press('choices.yes');
  const all = () => JSON.parse(readFileSync(join(dir, 'needs.json'), 'utf8')).items.filter(i => i.status === 'answered');
  await until(() => all().length === 1, 'the tap is taken');
  assert.equal(all()[0].answer.counts, undefined);
  // Three stand there at most, and it says so when there are more.
  for (let i = 1; i < 5; i++) await api('need', {...APPROVAL, question: `May folder ${i} go?`, covers: {...APPROVAL.covers, command: `rm -r /tmp/folder-${i}`}});
  await comes('1 more on Needs');
});

test('a tap on Send right after the last letter counts, however late the page is drawn; with nothing written it sends nothing', {skip: noTern}, async t => {
  const {press, tell, until, lead, drawn} = await open(t);
  const send = async () => (await tell("tree [data-id$='write.row.send']")).nodes[0];
  assert.match((await send()).class, /disabled/);
  await press('field-chat-say');
  await until(async () => !/disabled/.test((await send()).class), 'it takes a tap from the moment they write');
  await press('write.row.send');
  await tell('wait 1000');
  assert.deepEqual([lead.takes().length, (await drawn()).includes('Not sent')], [0, false]);
});

const list = t => {
  const folder = mkdtempSync(join(tmpdir(), 'card-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const clock = {now: Date.now()};
  const needs = createNeeds({folder, now: () => (clock.now += 10), yesCounts: () => true, lead: {send: async () => null, check: async () => 'taken'}, notify: async () => {}});
  const phone = at => ({sure: true, phone: true, at: at ?? clock.now});
  return {needs, clock, phone};
};

test('a stop ends every yes from before, also one on its way, and one after it counts again', async t => {
  const {needs, clock, phone} = list(t);
  const [a, b] = [await needs.add(APPROVAL, {askedBy: 'Lead'}), await needs.add({...APPROVAL, question: 'And the older one?', covers: {...APPROVAL.covers, command: 'rm -r /tmp/older'}}, {askedBy: 'Lead'})];
  await needs.answer({id: a.id, version: 1, choice: 'Yes', submission: 's1'}, phone());
  const before = clock.now;
  await needs.stop(clock.now += 1000);
  const {open: [one]} = await needs.list();
  assert.equal((await needs.list()).open.length, 2);
  assert.match((await needs.list()).open.find(i => i.id === a.id).back, /You wrote “stop”/);
  assert.ok(one);
  await assert.rejects(needs.answer({id: b.id, version: 1, choice: 'Yes', submission: 's2'}, phone(before)), Stale);
  assert.ok((await needs.answer({id: b.id, version: 1, choice: 'Yes', submission: 's3'}, phone())).counts);
});

test('a card covers a commit or a command, and says where it goes', async t => {
  const {needs} = list(t);
  const add = covers => needs.add({...APPROVAL, question: `Q ${JSON.stringify(covers)}?`, covers: {changes: 'x', risk: 'y', tested: 'z', ...covers}}, {askedBy: 'Lead'});
  await assert.rejects(add({commit: '1a2b3c4', command: 'x'}), /not both/);
  for (const target of ['TestFlight', 'STAGE', 'production!']) await assert.rejects(add({commit: '1a2b3c4', target}), /"target" is/, target);
  for (const target of [undefined, 'Production', 'production and staging']) await add({commit: '1a2b3c4', target});
  assert.deepEqual((await needs.list()).open.map(i => i.covers.target).sort(), ['production', 'production', 'staging and production']);
});

test('undoing a reject opens the card again, and never brings the yes back', async t => {
  const {needs, phone} = list(t);
  const {id} = await needs.add(APPROVAL, {askedBy: 'Lead'});
  await needs.answer({id, version: 1, choice: 'Yes', submission: 's1'}, phone());
  await needs.answer({id, version: 1, reject: true, submission: 's2'}, phone());
  await needs.undo({submission: 's2'});
  const {open: [item], doing} = await needs.list();
  assert.deepEqual([item.id, item.answer, doing.length, item.earlier.at(-1).choice], [id, undefined, 0, 'Yes']);
});

test('several at once is no yes to an approval', async t => {
  const {needs, phone} = list(t);
  const {id} = await needs.add(APPROVAL, {askedBy: 'Lead'});
  const {done, failed} = await needs.batch({items: [{id, version: 1}], action: 'accept', submission: 'b1'}, phone());
  assert.deepEqual([done, failed[0].id], [[], id]);
});

test('a stop is an order of its own: the same words inside a longer sentence about something else hold nothing', () => {
  const stops = [
    'No.', 'no no no', 'Actually no', 'hmm, no', 'no thanks', 'No, red', 'Release Shop? no', 'no, don’t', 'no dont', "don't", 'please don’t', 'do not', 'let’s not', 'not that one',
    'stop', 'STOP STOP', 'wait, stop', 'please stop', 'can you stop that', 'stop the deploy', 'Wait', 'wait I saw a bug', 'ok wait don’t release that one', 'hold on', 'please hold off on that',
    'Looks good. Hold it until tomorrow.', 'that should wait', 'halt', 'abort', 'pause', 'cancel that', 'undo that', 'leave it', 'never mind', 'take it back', 'keep it back', 'I changed my mind',
    'yes, but not yet', 'not now', 'Do not deploy Shop', 'we should not ship this', 'don’t you dare', 'don’t let it go out', 'I don’t want that to go out', 'this must not go out', 'it can’t go out yet',
    'Actually I want to hold the release until Arlo has looked', 'fix the login and don’t release it', 'that looks wrong don’t push it', 'I think we can hold off', 'I said "stop"', '"stop all of it right now"',
    // In a few words the word counts wherever it stands, and at the end of a clause always.
    'stop Shop', 'stop immediately', 'oh stop', 'There is a bug stop', 'Dana says stop', 'cancel Shop', 'hold production', 'stop deployment', 'stop prod', 'stop pls', 'stop asap',
    'abort immediately', 'hold fire', 'oh oh wait', 'dude stop', 'omg stop', 'Everything looks broken so please stop', 'I found a bug wait',
    'Everything on the new page looks broken to me so please stop', 'I just found a really bad bug in the login page wait', 'make it stop', 'I’d like you to stop', 'this has to stop now',
    'the release should wait until Monday', 'it should wait until Monday', 'I looked at all of it and think the release should wait until Monday', 'no that’s wrong', 'no it’s broken',
    'no that is the wrong commit', 'no I said staging', 'ugh no', 'no release today', 'no production', 'I don’t want to release this', 'I do not approve', 'don’t roll it out',
    'don’t make it live', 'release can wait until tomorrow', 'revert it', 'kill the deploy', 'roll it back', 'scrap that', 'hang on', 'we can’t ship this', 'not to production', 'nooo', '🛑',
    '✋', 'I read the whole list on the phone this morning. Stop Shop.',
    // More words after it, without a comma, are its reason.
    'Stop Shop because the login page is broken on my phone', 'Stop immediately because the login page is broken on my phone', 'Please abort because the login page is broken on my phone',
    'Hold production until Dana has looked at the texts on the page', 'Damn stop the login page is broken on my phone and nobody gets in',
    'no that is the wrong commit, I meant the one with the payment links in it', 'rollback', 'postpone it', 'forget it', 'nvm', 'I take my yes back', 'I did not say yes', 'not production',
    `${'The garden is green and quiet there. '.repeat(9)}But hold the release.`,
  ];
  assert.deepEqual(stops.filter(t => !saysStop(t) || saysYes(t)), []);
  const others = [
    'yes', 'go', 'Do it', 'ok ship it', 'no rush', 'no problem, go ahead', 'it holds up well', 'put the calls on hold', 'the wait time is long', 'I read what they wrote, and can they really stop us from doing that?', 'We sent it on Friday and then they had to wait until Monday for an answer',
    'A list of new ideas, where I look at each and choose whether to start them or hold them', 'I don’t see why it needs me', 'don’t worry about it', 'I don’t want to scroll that far down each time I look for it',
    'The guide says "it only runs on a Mac, so stop here."', 'no it opens every file here, as far as I know', 'No that’s a good call, I had missed it when I looked at the page', 'an undo button would be nice below each of the cards there', 'lovely, with this I could cancel the old plan in May', 'as I told you last week, we don’t release on Fridays',
  ];
  assert.deepEqual(others.filter(saysStop), []);
  assert.ok(['yes', 'go', 'Do it', 'ok ship it', '👍'].every(saysYes));
});

test('what a card lets run is plain letters and signs', async t => {
  const {needs} = list(t);
  for (const command of ['rm -r \u0430', 'a\u3164b', 'a\u2800b', 'a\u200db', 'a \u05d0', 'a  b', 'a\nb', 'a\u00a0b']) await assert.rejects(needs.add({...APPROVAL, covers: {...APPROVAL.covers, command}}, {askedBy: 'Lead'}), /plain letters/, JSON.stringify(command));
});

test('only what Tern says comes from another device is their phone', () => {
  const is = (client, hop) => isAway({client: 7, clients: [{conn: 1, kind: 'window'}, {conn: 7, kind: 'remote', identity: {hops: [{method: 'ssh-key', from: 'relay'}, ...[].concat(hop ?? [])]}, ...client}], own: ['', 'here', '::1']});
  assert.ok(is() && is({}, {method: 'ssh-key', from: 'there:5000'}) && is({}, {method: 'tailscale', from: 'kims-iphone (there:1)'}));
  for (const [why, given] of Object.entries({window: [{kind: 'window'}], script: [{kind: 'cli'}], 'this Mac': [{}, {method: 'ssh-key', from: 'here:5000'}], 'this Mac again': [{}, {method: 'ssh-key', from: '[::1]:9'}], 'by its name': [{}, {method: 'tailscale', from: 'mac (here:1)'}], local: [{}, {method: 'local', from: 'x'}], nowhere: [{}, {method: 'ssh-key', from: ''}], 'nobody known': [{conn: 8}]})) assert.ok(!is(...given), why);
});
