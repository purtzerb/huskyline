import './setup.mjs';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {join} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {createFocus} from '../src/focus.mjs';
import {covers, MAIN} from '../src/lead.mjs';
import {createLeadMemory} from '../src/lead-memory.mjs';
import {createLeads, ownerOf, writesMainLead} from '../src/leads.mjs';
import {createNeeds, START_HOLD} from '../src/needs.mjs';
import {createRoutines} from '../src/routines.mjs';
import {ROOT} from '../src/util.mjs';
import {lines, MINUTE, temp, world} from './helpers/leads-world.mjs';

test('two leads never start the same work: by its words, ticket or branch, and also within the same seconds', async t => {
  const w = world(t);
  w.mainChat.orders('Fixer', 'Fix ticket #812 in Cards on task/crate-label');
  const other = async text => (await w.work.may({texts: [text]}, w.cards)).wait;
  assert.match(await other('Look at #812 and repair it'), /main lead is on this already/);
  assert.match(await other('Finish task/crate-label'), /main lead is on this already/);
  assert.match(await other('Fix ticket #812 in Cards on task/crate-label'), /already/);
  assert.equal(await other('Fix ticket #813 in Cards'), undefined);
  const {id} = await w.item('#812');
  assert.equal(await other(`Write the release notes, beside ${id}, which is about #812`), undefined, 'one that only stands beside it');
  assert.equal((await w.work.may({texts: ['Go on with #812']}, w.main)).wait, undefined, 'the one that has it may go on');
  // Neither record shows it yet.
  const both = await Promise.all([w.work.may({texts: ['Build the search']}, w.main), w.work.may({texts: ['Build the search']}, w.cards)]);
  assert.equal(both.filter(b => b.go).length, 1);
});

test('a lead for some projects sees and changes only theirs, and is told to pass the rest on', async t => {
  const w = world(t);
  w.mainChat.orders('Walks', 'Make the walks in Pets faster');
  w.mainChat.orders('Tax', 'Sort the papers for Personal');
  w.cardsChat.orders('Crates', 'Count the crates in Cards');
  await w.work.look();
  const page = await w.work.page({lead: w.cards});
  assert.match(page, /crates/);
  assert.doesNotMatch(page, /walks|papers/);
  assert.match(await w.work.page({lead: w.main}), /\(Cards lead\)[^\n]*crates/);
  const walks = await w.item('walks');
  await assert.rejects(w.work.set({id: walks.id, state: 'dropped', why: 'x'}, w.cards), /not for the Cards lead chat.*Pass it on yourself/s);
  await assert.rejects(w.work.add({what: 'Faster', project: 'Pets'}, w.cards), /Pass it on yourself/);
  await assert.rejects(w.work.handOver({to: 'Cards', id: walks.id}, w.cards), /Pass it on/);
  assert.equal((await w.work.one({id: walks.id}, w.cards)).project, 'Pets', 'another project with code may be read when asked for');
  await assert.rejects(w.work.one({id: (await w.item('papers')).id}, w.cards), /Pass it on/);
});

test('why Kim is away stays with the main lead, also when an order named it', async t => {
  const w = world(t);
  w.mainChat.orders('Labels', 'Print the Cards labels before Tuesday. Kim has his knee surgery at the hospital then.');
  await w.work.look();
  const {id} = await w.item('Cards labels');
  const one = JSON.stringify(await w.work.one({id}, w.cards));
  assert.match(one, /Print the Cards labels/);
  assert.doesNotMatch(`${one}${await w.work.page({lead: w.cards})}`, /surgery|hospital|knee/);
  await w.work.handOver({to: 'Cards', id}, w.main);
  const later = await w.work.add({what: 'Cut the Cards boxes. Kim has knee surgery.', project: 'Cards', order: {tasks: [{name: 'Boxes', task: 'Cut the boxes for #77. Kim has his knee surgery then.'}]}, for: ['lead']}, w.main);
  await w.work.handOver({to: 'Cards', id: later.id}, w.main);
  const answer = await w.work.set({id: later.id, for: []}, w.cards);
  assert.match(w.told.at(-1)[1], /Free now.*Cut the boxes/s);
  w.mainChat.orders('Ring', 'Order the ring for Nadia for Personal #900, before the knee surgery');
  const refusal = (await w.work.may({texts: ['Look at #900']}, w.cards)).wait;
  assert.match(refusal, /main lead is on this already/);
  assert.doesNotMatch(`${JSON.stringify(answer)}${refusal}${w.told.map(([, text]) => text).join()}`, /surgery|hospital|knee|Nadia/);
  assert.match(JSON.stringify(await w.work.one({id}, w.main)), /surgery/);
});

test('open work of a project goes over in one step, and what comes back reaches its new lead once', async t => {
  const w = world(t);
  w.mainChat.orders('Titles', 'Write the titles for Cards');
  w.mainChat.orders('Walks', 'Make the walks in Pets faster');
  const waiting = await w.work.add({what: 'Check the grades', project: 'Cards', order: {tasks: [{name: 'Grades', task: 'Check the grades'}]}, for: ['lead']}, w.main);
  const done = await w.work.handOver({to: 'cards', project: 'Cards'}, w.main);
  assert.equal(done.handedOver, 2);
  assert.deepEqual(w.told.map(([to]) => to), ['cards-1'], 'the main lead did it itself, so only the new one is told');
  assert.equal((await w.work.handOver({to: 'cards', project: 'Cards'}, w.main)).handedOver, 0);
  w.minute = 3;
  w.mainChat.ends('Titles', 'All titles are written.');
  w.mainChat.ends('Walks', 'Twice as fast.');
  await w.work.look();
  await w.work.look();
  assert.equal(w.told.length, 2);
  assert.deepEqual([w.told[1][0], /titles are written/.test(w.told[1][1])], ['cards-1', true]);
  await w.work.set({id: waiting.id, for: []}, w.cards);
  assert.equal(w.told.at(-1)[0], 'cards-1', 'free work goes to whoever has it now');
  assert.match(w.told.at(-1)[1], /Free now/);
  // Started by its new lead, it is that chat's work, whatever the old record says.
  w.cardsChat.orders('Grades', `Check the grades (${waiting.id})`);
  await w.work.look();
  assert.deepEqual([(await w.item('Check the grades')).state, (await w.work.one({id: waiting.id}, w.main)).record.includes('cards-1')], ['running', true]);
});

test('a closed lead leaves its work to the main one, and nothing for the main one goes to another', async t => {
  const w = world(t);
  w.open.delete('cards-1');
  await w.work.add({what: 'Check the grades', project: 'Cards', order: {tasks: [{name: 'Grades', task: 'Check the grades'}]}}, w.cards);
  assert.deepEqual(w.told.map(([to]) => to), ['main-1']);
  w.open = new Set(['cards-1']);
  await w.work.add({what: 'Feed the cat', project: 'Personal', order: {tasks: [{name: 'Cat', task: 'Feed the cat'}]}}, w.main);
  assert.equal(w.told.length, 1, 'it waits for the main one');
});

test('each lead hears Kim\'s answers to its own questions, and cannot settle those of others', async t => {
  let time = Date.now();
  const sent = [];
  const leads = [MAIN, {id: 'cards', name: 'Cards', projects: ['Cards'], folder: '/c'}];
  const needs = createNeeds({folder: temp(t), lead: {send: async (text, {lead}) => (sent.push([lead.id, text]), {file: 'x'}), check: async () => 'waiting'}, notify: async () => {}, ownerOf: item => ownerOf(item, leads), now: () => time});
  const ask = (project, question, lead) => needs.add({project, question, background: 'Some words about it.', kind: 'question', choices: ['A', 'B'], recommended: 'A'}, {askedBy: 'x', lead});
  const [one, two, three] = [await ask('Cards', 'Which label?'), await ask('Pets', 'Which walk?'), await ask('Cards', 'Asked by the main lead?', 'main')];
  await needs.batch({items: [one, two, three].map(n => ({id: n.id, version: 1})), action: 'accept', submission: 's1'});
  time += START_HOLD + 1;
  await needs.tick();
  assert.deepEqual(sent.map(([to]) => to).sort(), ['cards', 'main']);
  const cards = sent.find(([to]) => to === 'cards')[1];
  assert.match(cards, /Which label/);
  assert.doesNotMatch(cards, /Which walk|main lead/);
  const four = await ask('Pets', 'And now?');
  const may = item => assert.ok(covers(leads[1], item.project), 'not its project');
  await assert.rejects(needs.record({id: four.id, words: 'yes'}, 'x', {may}), /not its project/);
  await assert.rejects(needs.close({id: four.id, reason: 'x'}, 'x', {may}), /not its project/);
});

test('a routine\'s reasons go to the lead of the project, once, and to the main one when that is closed', async t => {
  let time = new Date(2030, 0, 8, 12).getTime();
  const sent = [];
  let cardsOpen = true;
  let taken = true;
  let events = [];
  const engine = createRoutines({
    folder: temp(t), now: () => time, notify: async () => {}, needs: {add: async () => {}}, releases: async () => [], outcome: async () => ({}), online: async () => true,
    checks: Object.fromEntries(['needs', 'agents', 'releases', 'health', 'crashes', 'brief', 'inbox', 'mistakes'].map(n => [n, {run: async () => ({sections: [], events: n === 'agents' ? events : []})}])),
    lead: {
      listening: async () => ({id: 'main-1'}), owner: async item => (cardsOpen && item.project === 'Cards' ? {id: 'cards-1', title: 'Cards'} : null), openButDeaf: async () => false, open: async () => {},
      send: async (chat, text, wake) => (sent.push([chat.id, text]), {chat: chat.id, file: wake}), check: async () => (taken ? 'taken' : 'lost'), busy: async () => false, turn: async () => null,
    },
  });
  const pass = async minutes => {
    for (let i = 0; i < minutes; i += 5) {
      time += 5 * MINUTE;
      await engine.tick();
    }
  };
  await engine.tick();
  events = [{key: 'a:1', project: 'Cards', text: 'The labels agent failed'}, {key: 'a:2', project: 'Pets', text: 'The walks agent failed'}];
  await pass(60);
  const news = to => sent.filter(([id]) => id === to).map(([, text]) => text.split('What to do:')[0].split('With the lead chat of that project')[0]).join('\n');
  assert.match(news('cards-1'), /labels agent/);
  assert.doesNotMatch(news('cards-1'), /walks agent/);
  assert.match(news('main-1'), /walks agent/);
  assert.equal(sent.filter(([id]) => id === 'cards-1').length, 1);
  assert.doesNotMatch(news('main-1').split('\n').filter(l => l.startsWith('- ')).slice(0, 1).join(''), /labels agent/);
  // Its chat closes before it read the next one.
  taken = false;
  events = [{key: 'a:3', project: 'Cards', text: 'The titles agent failed'}];
  sent.length = 0;
  await pass(35);
  cardsOpen = false;
  await pass(5);
  taken = true;
  await pass(60);
  assert.ok(sent.some(([id]) => id === 'cards-1'));
  assert.ok(news('main-1').includes('titles agent'), 'it was never read there');
});

test('at night another lead is woken only for what cannot wait, also when something urgent woke the main one', async t => {
  let time = new Date(2030, 0, 8, 23, 30).getTime();
  const sent = [];
  let events = [];
  const engine = createRoutines({
    folder: temp(t), now: () => time, notify: async () => {}, needs: {add: async () => {}}, releases: async () => [], outcome: async () => ({}), online: async () => true,
    checks: Object.fromEntries(['needs', 'agents', 'releases', 'health', 'crashes', 'brief', 'inbox', 'mistakes'].map(n => [n, {run: async () => ({sections: [], events: n === 'agents' ? events : []})}])),
    lead: {
      listening: async () => ({id: 'main-1'}), owner: async item => (item.project === 'Cards' ? {id: 'cards-1', title: 'Cards'} : null), openButDeaf: async () => false, open: async () => {},
      send: async (chat, text, wake) => (sent.push([chat.id, text]), {chat: chat.id, file: wake}), check: async () => 'taken', busy: async () => false, turn: async () => null,
    },
  });
  const pass = async minutes => {
    for (let i = 0; i < minutes; i += 5) {
      time += 5 * MINUTE;
      await engine.tick();
    }
  };
  await engine.set({quiet: {from: '22:00', to: '08:00'}});
  await engine.tick();
  events = [{key: 'a:1', project: 'Cards', text: 'The labels agent failed'}];
  await pass(40);
  events = [...events, {key: 'a:2', project: 'Pets', urgent: true, text: 'The walks are down'}];
  await pass(120);
  assert.ok(sent.some(([id, text]) => id === 'main-1' && text.includes('walks are down')));
  assert.deepEqual(sent.filter(([id]) => id === 'cards-1'), []);
  await pass(8 * 60);
  assert.equal(sent.filter(([id, text]) => id === 'cards-1' && text.includes('labels agent')).length, 1);
});

test('a lead for some projects hears when Kim is there, never why he is not, and nothing of his memory', async () => {
  const asked = [];
  const lead = createLeadMemory({
    memory: {always: async () => '# Memory\nNadia, his wife', availability: async () => [
      {how: 'away', from: new Date(2030, 0, 8, 10).getTime(), until: new Date(2030, 0, 8, 12).getTime(), why: 'divorce hearing'}, {how: 'off', from: new Date(2030, 0, 10).getTime(), until: new Date(2030, 0, 12).getTime(), allDay: true},
      {how: 'away for knee surgery', from: 1, until: 2},
    ]},
    recall: {forMessage: async (text, told, {agent} = {}) => (asked.push(agent), agent ? '' : 'All about Nadia')},
  });
  const said = await lead.update({told: '', prompt: 'What about Nadia?', lead: {id: 'cards', projects: ['Cards']}});
  assert.match(said, /- Tue, Jan 8, 10:00.AM to 12:00.PM: away\n- Thu, Jan 10 to Fri, Jan 11: day off$/);
  assert.doesNotMatch(said, /surgery|divorce|Nadia/);
  assert.deepEqual(asked, [true]);
  assert.equal(await lead.update({told: said, prompt: '', lead: {id: 'cards', projects: ['Cards']}}), '');
  assert.match(await lead.update({told: '', prompt: 'x', lead: MAIN}), /Nadia, his wife/);
});

test('leads are made, changed and removed; no two are for one project, and a damaged list is never written over', async t => {
  const folder = temp(t);
  const leads = createLeads({folder, known: () => ['Cards', 'Pets']});
  const made = await leads.create({name: 'Cards & more', projects: ['cards']});
  assert.deepEqual([made.id, made.projects], ['cards-more', ['Cards']]);
  await assert.rejects(leads.create({name: 'Second', projects: ['Cards']}), /belongs to the Cards & more lead/);
  await assert.rejects(leads.create({name: 'Main', projects: ['Pets']}), /already/);
  await assert.rejects(leads.create({name: 'Other', projects: ['Nothing']}), /There are: Cards, Pets/);
  await leads.set({lead: 'cards & more', notes: 'Answer in one line.'});
  const guide = readFileSync(join(made.folder, 'AGENTS.md'), 'utf8');
  assert.match(guide, /Answer in one line\./);
  assert.ok(guide.includes(`@${MAIN.folder}/AGENTS.md`));
  await leads.remove({lead: 'Cards & more'});
  const again = await leads.create({name: 'Cards & more', projects: ['Cards']});
  assert.equal(again.id, 'cards-more-2', 'the old chats stay with the old one');
  writeFileSync(join(folder, 'leads.json'), '{"leads": [');
  await assert.rejects(leads.create({name: 'Pets', projects: ['Pets']}));
  assert.equal(readFileSync(join(folder, 'leads.json'), 'utf8'), '{"leads": [');
});

test('only the main lead writes its rules and map', () => {
  const writes = (path, more = {}) => writesMainLead({cwd: '/c', input: {path, ...more}}, '/w/lead');
  assert.equal(writes('/w/lead/rules.md'), true);
  assert.equal(writes('../w/lead/map/a.md'), true);
  assert.equal(writes(undefined, {input: '@@:open /w/lead/rules.md\n@@:find\na\n@@:rep\nb'}), true);
  assert.equal(writes('/w/leads/cards/x.md'), false);
  assert.equal(writes('/w/src/lead.mjs'), false);
});

const freePort = () => new Promise(done => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(() => done(port));
  });
});

test('through the command line: a second lead is made, gets less, and everything for the main one alone is closed to it', {timeout: 90_000}, async t => {
  const home = temp(t);
  const data = join(home, 'data');
  mkdirSync(data);
  for (const repo of ['cards/web', 'pets/app']) mkdirSync(join(home, repo), {recursive: true});
  writeFileSync(join(home, 'cards/todo.txt'), '==== NOW ====\n1. -[] Labels\n');
  writeFileSync(join(home, 'own.txt'), '==== NOW ====\n1. -[] Call the clinic\n');
  writeFileSync(join(home, 'config.json'), JSON.stringify({areas: [
    {name: 'Cards', todo: '~/cards/todo.txt', addTo: 'NOW', folders: ['~/cards'], repos: ['~/cards/web']},
    {name: 'Pets', folders: ['~/pets'], repos: ['~/pets/app'], data: true},
    {name: 'Personal', todo: '~/own.txt', addTo: 'NOW', folders: ['~/own'], repos: []},
  ], me: {name: 'Kim'}, features: {data: true, map: true, memory: true, printer: true}}));
  const env = {
    PATH: process.env.PATH, HOME: home, USER: 'test', NODE_OPTIONS: `--import ${join(ROOT, 'test/helpers/no-programs.mjs')}`,
    HUSKYLINE_PORT: String(await freePort()), HUSKYLINE_DATA: data, HUSKYLINE_CONFIG: join(home, 'config.json'), HUSKYLINE_TASKS: join(home, 'tasks'), HUSKYLINE_LEAD: join(home, 'lead'), HUSKYLINE_TERN: '/usr/bin/false',
  };
  const run = async (from, ...args) => promisify(execFile)(process.execPath, [join(ROOT, 'src/cli.mjs'), args[0], ...(args[1] ? [JSON.stringify(args[1])] : [])], {env: {...env, ...(from && {PI_SESSION_ID: from})}, cwd: home, timeout: 30_000});
  const huskyline = async (...args) => JSON.parse((await run(...args)).stdout);
  const refused = (from, method, given, why) => assert.rejects(run(from, method, given), error => (assert.match(error.stderr, why, method), true));
  let pid;
  t.after(() => pid && process.kill(pid, 'SIGKILL'));
  assert.deepEqual(await huskyline(null, 'restart'), {restarted: true});
  ({pid} = await huskyline(null, 'version'));

  const MAIN_CHAT = '11111111-1111-4111-8111-111111111111';
  const CARDS_CHAT = '22222222-2222-4222-8222-222222222222';
  const chat = (folder, id) => {
    const sessions = join(home, '.omp/agent/sessions', folder.replace(home, '').replaceAll('/', '-'));
    mkdirSync(sessions, {recursive: true});
    writeFileSync(join(sessions, `2030_${id}.jsonl`), lines([{type: 'session', id, cwd: folder, timestamp: new Date().toISOString()}]));
  };
  chat(join(home, 'lead'), MAIN_CHAT);
  assert.deepEqual((await huskyline(MAIN_CHAT, 'leadNew', {name: 'Cards', projects: ['Cards']})).projects, ['Cards']);
  assert.ok(existsSync(join(data, 'leads/cards/AGENTS.md')));
  chat(join(data, 'leads/cards'), CARDS_CHAT);

  assert.deepEqual((await huskyline(CARDS_CHAT, 'todos')).map(l => l.area), ['Cards'], 'Kim\'s own list is not shown');
  await refused(CARDS_CHAT, 'todoAdd', {area: 'Personal', text: 'x'}, /Pass it on yourself/);
  await refused(CARDS_CHAT, 'decide', {project: 'Pets', title: 'a', what: 'b', why: 'c', who: 'd'}, /Pass it on yourself/);
  await refused(CARDS_CHAT, 'decide', {project: 'All', title: 'a', what: 'b', why: 'c', who: 'd'}, /Pass it on yourself/);
  for (const method of ['googleAdmin', 'routineSet', 'syncConnect', 'syncDisconnect', 'brief', 'leadNew', 'mapSync', 'recall', 'serviceOff', 'restart', 'printer', 'dataLogin', 'thenShow', 'workView', 'calendarDay']) await refused(CARDS_CHAT, method, {}, /main lead's, not the Cards lead chat's/);
  await refused(CARDS_CHAT, 'dataPlan', {target: 'staging'}, /Pass it on yourself/);
  assert.match((await run(CARDS_CHAT, 'memory')).stdout, /how Kim is available/);
  await refused(CARDS_CHAT, 'leadSet', {lead: 'Cards', projects: ['Pets']}, /only its own "notes"/);
  assert.equal((await huskyline(CARDS_CHAT, 'leadSet', {lead: 'Cards', notes: 'Short.'})).notes, 'Short.');
  await refused(CARDS_CHAT, 'workAdd', {what: 'Walks', project: 'Pets'}, /Pass it on yourself/);
  const {leads: all} = await huskyline(CARDS_CHAT, 'leads');
  assert.deepEqual(all.map(l => [l.name, l.main, l.waits]), [['Main', true, 0], ['Cards', false, 0]]);
  assert.equal((await huskyline(CARDS_CHAT, 'need', {project: 'Cards', question: 'Which label?', background: 'Two fit.', choices: ['A', 'B']})).added, true);
  await huskyline(null, 'need', {project: 'Personal', question: 'Move the clinic visit?', background: 'It is on Tuesday.', choices: ['Yes', 'No']});
  assert.deepEqual((await huskyline(CARDS_CHAT, 'needs')).open.map(i => i.question), ['Which label?']);
  await refused(CARDS_CHAT, 'needs', {project: 'Personal'}, /Pass it on yourself/);
  assert.deepEqual((await huskyline(null, 'leads')).leads.map(l => l.waits), [1, 1]);
  const everywhere = await huskyline(MAIN_CHAT, 'decide', {project: 'All', title: 'Short texts', what: 'Texts are short', why: 'Easier to read', who: 'Kim', ends: []});
  await refused(CARDS_CHAT, 'decide', {project: 'Cards', title: 'Long texts', what: 'Texts are long', why: 'More room', who: 'Kim', ends: [], replaces: everywhere.id}, /Pass it on yourself/);
  await refused(CARDS_CHAT, 'startPage', {project: 'Personal'}, /Pass it on yourself/);
  assert.equal((await huskyline(CARDS_CHAT, 'now')).machine, undefined);
  // An agent of that lead is held to the same.
  const AGENT = '33333333-3333-4333-8333-333333333333';
  const agents = join(home, '.omp/agent/sessions', join(data, 'leads/cards').replace(home, '').replaceAll('/', '-'), `2030_${CARDS_CHAT}`);
  mkdirSync(agents);
  writeFileSync(join(agents, 'Labels.jsonl'), lines([{type: 'session', id: AGENT, cwd: '/x', timestamp: new Date().toISOString()}]));
  assert.deepEqual((await huskyline(AGENT, 'todos')).map(l => l.area), ['Cards']);
  await refused(AGENT, 'workAdd', {what: 'Labels', project: 'Cards'}, /Only the lead chat/);
  await refused(AGENT, 'taskStart', {area: 'Pets', items: []}, /Pass it on yourself/);
  const list = readFileSync(join(data, 'leads.json'), 'utf8');
  writeFileSync(join(data, 'leads.json'), '{"leads');
  await refused(CARDS_CHAT, 'todos', {}, /no lead chat any more/);
  writeFileSync(join(data, 'leads.json'), list);
  assert.equal((await huskyline(null, 'leadRemove', {lead: 'Cards'})).workBackToMain, 0);
  for (const method of ['todos', 'startPage', 'memory']) await refused(CARDS_CHAT, method, {}, /no lead chat any more/);
  await refused(CARDS_CHAT, 'read', {chat: 'lead'}, /no lead chat any more/);
  await refused(CARDS_CHAT, 'workAdd', {what: 'Labels', project: 'Cards'}, /no lead chat any more/);
  assert.doesNotMatch(readFileSync(join(data, 'server.log'), 'utf8'), /(?:Type|Reference|Syntax)Error|is not (?:a function|defined|iterable)/);
});

test('the list of agents tells another lead what is done, and not why Kim is away', async () => {
  const cards = {id: 'cards', name: 'Cards', projects: ['Cards'], folder: '/c'};
  const focus = createFocus({areas: () => [{name: 'Cards', repos: ['/x']}, {name: 'Personal', repos: []}], needs: async () => ({}), chats: async () => []});
  const agents = [{project: 'Cards', goal: 'Print the labels. Kim has his knee surgery then.', lastAt: 5}, {project: 'Personal', goal: 'Find a clinic'}];
  assert.deepEqual((await focus.call(cards, 'agents', async () => ({agents}), {})).agents, [{project: 'Cards', goal: 'Print the labels. (left out: Kim\'s own)', lastAt: 5}]);
});
