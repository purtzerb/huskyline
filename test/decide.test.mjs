import './setup.mjs';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {noTern, openPane} from './helpers/pane.mjs';

/** What the card says, recorded from the page as it was before Decide. */
const CARD = ['Release the booking fix?', 'Walnut · Approval', 'Two customers could not book.', 'Your yes covers exactly this:', '·ProjectWalnut·Commita1b2c3d·Goes toproduction·What changesOnly the booking screen.·RiskLow. It can be taken back.·How it was testedOn both phones.', 'The lead asks you once more in the chat.', 'Asked by a terminal, today', 'Accept', 'Reject · not required', 'old, not needed', 'later', 'ask me tomorrow', 'Snooze', 'Talk about it'];
/** The Decide page against the real server: what asks something, a review with a line for each finding, and that an approval stays what it was. */

const PARTS = [{title: 'Keep private beds out of the list', line: 'Anybody can see them.'}, {title: 'Water only once a night', line: 'It runs twice.'}, {title: 'Lock the gate after dark?', line: 'It changes how people get in.'}, {title: 'Mend the third step', line: 'It is loose.'}];
const APPROVAL = {project: 'Walnut', kind: 'approval', question: 'Release the booking fix?', background: 'Two customers could not book.', covers: {commit: 'a1b2c3d', changes: 'Only the booking screen.', risk: 'Low. It can be taken back.', tested: 'On both phones.'}};
const ERRAND = {project: 'ORB', kind: 'todo', question: 'Sign the contract', background: 'It is in your mail.', onlyYou: 'your signature'};

const open = async (t, {needs = [], shows = [], ...options} = {}) => {
  const ids = [], shown = [];
  const pane = await openPane(t, 'needs', {phone: true, config: () => ({areas: ['Walnut', 'ORB'].map(name => ({name, folders: [], repos: []}))}), ...options, seed: async ({api, dir}) => {
    for (const one of needs) ids.push((await api('need', one)).id);
    writeFileSync(join(dir, 'report.md'), 'What was found.');
    for (const one of shows) shown.push((await api('show', {file: join(dir, 'report.md'), ...one})).id);
  }});
  const rests = async () => {
    await pane.tell('wait 900');
    await new Promise(done => setTimeout(done, 900));
    await pane.tell('wait 900');
  };
  return {...pane, ids, shown, rests, words: async at => (await pane.tell(`tree ${at}`)).nodes.map(n => n.text).filter(Boolean), work: async () => (await pane.api('requests')).open.map(r => [r.title, r.words.map(w => w.text)])};
};

test('a review waits with a line for each finding: Go is in Work with the tap, Hold comes back, Undo takes it back, and the lead hears no yes', {skip: noTern}, async t => {
  const {shown: [id], press, shows, rests, work, until, drawn, dir, tab} = await open(t, {shows: [{title: 'Four repairs in the garden', project: 'Walnut', ask: 'Get 4 repairs ready?', go: 'It is built and tried out.', parts: PARTS}]});
  await shows('1 waits for your word');
  await shows('4 parts, none answered yet');
  await rests();
  await press('answers.do.review');
  await shows('Anybody can see them.');
  await rests();
  await press('part-1.in.answers.do.go');
  await shows('Moved to Work');
  await shows('It runs twice.');
  await until(async () => (await work()).length === 1, 'it is a request');
  assert.deepEqual(await work(), [['Four repairs in the garden', ['Go: 1. Keep private beds out of the list']]]);
  await rests();
  await press('undo.1');
  await until(async () => !(await work()).length, 'Undo takes the request away');
  await shows('Anybody can see them.');
  await rests();
  await press('part-3');
  await shows('It changes how people get in.');
  await rests();
  await press('rest.go-rest');
  await shows('3 moved to Work');
  assert.deepEqual((await until(async () => (await work())[0], 'one request for all three'))[1], ['Go: 1. Keep private beds out of the list', 'Go: 2. Water only once a night', 'Go: 4. Mend the third step']);
  await rests();
  await press('part-3.in.answers.do.hold');
  await shows('Without a day');
  await rests();
  await press('part-3.in.answers.times.time2');
  await shows('On hold until');
  await shows('All of it is answered');
  await rests();
  // Another answer to a line that is in Work already takes it out of there again.
  await press('part-2');
  await shows('Your answer: In Work');
  await rests();
  await press('part-2.in.answers.do.no');
  await until(async () => (await work())[0][1].length === 2, 'it is out of the request');
  await rests();
  await press('back-row.back');
  await shows('Nothing needs you');
  await shows('On hold · 1');
  const talk = JSON.parse(readFileSync(join(dir, 'talks', readdirSync(join(dir, 'talks'))[0]), 'utf8')).talk;
  assert.ok(talk.every(m => m.judged && !/yes/i.test(m.text)) && /never a yes to a release/.test(talk.find(m => m.text.startsWith('Go')).tells));
  await tab('requests');
  await shows('Four repairs in the garden');
  assert.ok(!(await drawn()).includes('Nobody'), 'and stands in Work');
  assert.ok(id);
});

test('a film without lines is answered on its card and in the sheet, one by one goes through all, and what only they can do stands below', {skip: noTern}, async t => {
  const {shown: [film], press, shows, rests, until, api, drawn, tell} = await open(t, {needs: [ERRAND, APPROVAL], shows: [{title: 'The film', project: 'Walnut', ask: 'Use this film?', go: 'It goes on the website.'}, {title: 'Three drawings', project: 'Walnut', nothing: 'only to see'}]});
  await shows('3 wait for your word');
  await shows('Only you can do · 1');
  await shows('Earlier');
  const at = async text => (await tell('tree .sf-text')).nodes.find(n => n.text === text).rect[1];
  assert.ok(await at('Release the booking fix?') < await at('Use this film?') && await at('Use this film?') < await at('Sign the contract'));
  await rests();
  await press(`ask-${film}.all.in.text`);
  await shows('What was found.');
  await rests();
  await press('tools.answers.do.no');
  await shows('It lies under Earlier');
  await until(async () => !(await drawn()).includes('Use this film?'), 'it is off the list');
  await rests();
  await press('undo.1');
  await shows('Use this film?');
  await rests();
  await press('end.deck');
  await shows('3 to go');
  await press('pass.next');
  await rests();
  await press('pass.next');
  await shows('The last one');
  await rests();
  await press(`ask-${film}.all.answers.do.go`);
  await until(async () => (await api('requests')).open.length === 1, 'it is a request');
  assert.equal((await api('needs')).open.length, 2, 'the questions are untouched');
});

test('all of a review is held at once, and with the server away a tap comes back and counts once', {skip: noTern}, async t => {
  const {shown: [id], press, shows, rests, stopServer, startServer, until, work} = await open(t, {shows: [{title: 'Four repairs', project: 'Walnut', ask: 'Get 4 repairs ready?', go: 'It is built.', parts: PARTS}]});
  await shows('4 parts, none answered yet');
  await rests();
  await press('answers.do.hold');
  await rests();
  await press('answers.times.none');
  await shows('On hold · 1');
  await rests();
  await press('undo.1');
  await shows('4 parts, none answered yet');
  await rests();
  await press('answers.do.review');
  await shows('Anybody can see them.');
  await rests();
  stopServer();
  await press('part-1.in.answers.do.go');
  await shows('Anybody can see them.');
  await startServer();
  await rests();
  await rests();
  await press('part-1.in.answers.do.go');
  await until(async () => (await work())[0]?.[1].length === 1, 'one Go');
  assert.ok(id);
});

for (const phone of [true, false]) test(`an approval on Decide is letter for letter the card it was, ${phone ? 'on the phone' : 'on the Mac'}`, {skip: noTern}, async t => {
  const {ids: [id], shows, words} = await open(t, {phone, needs: [{...APPROVAL, confirm: 'chat'}]});
  await shows('Your yes covers exactly this:');
  // The time is the only thing that changes from one day to the next.
  const card = async () => (await words(`[data-id$='open-${id}'] .sf-text, [data-id$='open-${id}'] .sf-button, [data-id$='open-${id}'] .sf-kv`)).map(w => w.replace(/today \d+:\d\d [AP]M/, 'today').replaceAll(id, 'ID'));
  const now = await card();
  assert.deepEqual(now, CARD);
});
