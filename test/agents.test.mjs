import './setup.mjs';
import assert from 'node:assert/strict';
import {appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';
import {agentState, createAgents, plainName} from '../src/agents.mjs';
import {mask} from '../src/mask.mjs';
import {openAgentsPane, PANE_URL} from '../src/pane.mjs';
import {LEAD_FOLDER} from '../src/lead.mjs';
import {agentsCheck, releasesCheck, watchStuck} from '../src/routine-checks.mjs';
import {createRoutines} from '../src/routines.mjs';
import {plainModel} from '../src/session.mjs';
import {assignment, details, line, list, maker, RECENT_FAILED_MS} from '../web/agents.js';

const NOW = Date.parse('2030-01-01T12:00:00Z');
const at = minutesAgo => new Date(NOW - minutesAgo * 60_000).toISOString();
const folders = [];
after(() => Promise.all(folders.map(f => rm(f, {recursive: true, force: true}))));

const said = (minutes, text, stopReason = 'stop') => ({type: 'message', timestamp: at(minutes), message: {role: 'assistant', content: [{type: 'text', text}], stopReason}});
const did = (minutes, i, name = 'bash', args = {}) => ({type: 'message', timestamp: at(minutes), message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'toolCall', id: `call-${minutes}-${name}`, name, arguments: {i, ...args}}]}});
const header = (id, cwd, minutes) => ({type: 'session', id, cwd, timestamp: at(minutes)});
const lines = entries => entries.map(e => `${JSON.stringify(e)}\n`).join('');

/** A lead chat with its subagents, and any batches, as omp would have left them. */
const world = async ({subs = {}, lead = [], batches = {}, open = ['lead'], now = () => NOW, phonesTaken = async () => false} = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'huskyline-agents-'));
  folders.push(root);
  const sessions = join(root, 'sessions');
  const leadFolder = join(root, 'lead');
  const tasks = join(root, 'tasks');
  const subFolder = join(sessions, 'lead', '2030_lead');
  await mkdir(subFolder, {recursive: true});
  await writeFile(join(sessions, 'lead', '2030_lead.jsonl'), lines([header('lead', leadFolder, 200), ...lead]));
  for (const [name, {task = `# Target\nDo ${name}.`, entries, start = 60}] of Object.entries(subs)) {
    await writeFile(join(subFolder, `${name}.jsonl`), lines([header(name, leadFolder, start), {type: 'session_init', task, context: '', agent: 'task', timestamp: at(start)}, ...entries]));
  }
  for (const [name, {brief, chat}] of Object.entries(batches)) {
    await mkdir(join(tasks, name), {recursive: true});
    await writeFile(join(tasks, name, 'TASK.md'), brief);
    if (!chat) continue;
    await mkdir(join(sessions, name), {recursive: true});
    await writeFile(join(sessions, name, `2030_${name}.jsonl`), lines([header(name, join(tasks, name), 90), ...chat]));
  }
  const agents = createAgents({
    sessions,
    lead: leadFolder,
    areas: () => [{name: 'ORB', folders: ['/Users/x/orb'], tasks}],
    held: async ids => new Set(ids.filter(id => open.includes(id))),
    handledFile: join(root, 'agents-handled.json'),
    gemini: join(root, 'gemini'),
    benchRooms: '/rooms',
    phonesTaken,
    now,
  });
  const byName = async () => Object.fromEntries((await agents.list()).agents.map(a => [a.name, a]));
  return {agents, byName, subFolder, root};
};

const receipt = (minutes, name, status) => ({type: 'custom_message', customType: 'fleet-receipt', timestamp: at(minutes), content: '', details: {kind: 'agent', name, status}});

test('tells running, finished, failed and stuck agents apart', async () => {
  const {byName} = await world({
    lead: [receipt(4, 'Broke', 'failed'), receipt(20, 'Again', 'done')],
    subs: {
      Busy: {entries: [did(1, 'Running the tests')]},
      Quiet: {entries: [did(25, 'Fixing the build'), answered(25, 'call-25-bash'), waits(24, 'w')]},
      Done: {entries: [did(9, 'Committing'), said(8, '**All three fixes** are committed. More detail follows.')]},
      Broke: {entries: [did(5, 'Installing packages')]},
      Crashed: {entries: [said(3, '', 'error')]},
      Closed: {entries: [did(30, 'Editing'), {type: 'custom', customType: 'session_exit', timestamp: at(29), data: {}}]},
      // Finished once, then woken again: the old receipt no longer counts.
      Again: {entries: [said(21, 'First answer is ready.'), did(2, 'Fixing the review findings')]},
    },
  });
  const all = await byName();
  assert.deepEqual([all.Busy.state, all.Busy.stuck, all.Busy.doing], ['working', false, 'Running the tests']);
  assert.deepEqual([all.Quiet.state, all.Quiet.stuck], ['working', true]);
  assert.deepEqual([all.Done.state, all.Done.doing], ['finished', 'All three fixes are committed.']);
  assert.deepEqual([all.Broke.state, all.Crashed.state, all.Closed.state], ['failed', 'failed', 'failed']);
  assert.equal(all.Again.state, 'working');
});

/** One message with several calls, `{id: name}` or `{id: [name, arguments]}`, and the marks omp writes as each is handed out. */
const calls = (minutes, tools) => {
  const content = Object.entries(tools).map(([id, tool]) => ({type: 'toolCall', id, name: [tool].flat()[0], arguments: [tool].flat()[1] ?? {}}));
  return [
    {type: 'message', timestamp: at(minutes), message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'thinking', thinking: ''}, ...content]}},
    ...content.map(({id, name}) => ({type: 'custom', customType: 'tool_execution_start', timestamp: at(minutes), data: {toolCallId: id, toolName: name}})),
  ];
};
const waits = (minutes, id) => calls(minutes, {[id]: 'wait'})[0];
const stuckIn = async (subs, more) => {
  const {byName} = await world({subs: Object.fromEntries(Object.entries(subs).map(([name, entries]) => [name, {entries: entries.flat()}])), ...more});
  return Object.entries(await byName()).filter(([, a]) => a.stuck).map(([name]) => name).sort();
};

test('an agent is stuck when it waits for a command that was over before the wait began', async () => {
  const keepAlive = {type: 'model_usage', timestamp: at(1), purpose: 'keep-alive'};
  assert.deepEqual(await stuckIn({
    // The command answered in front, so there was nothing left that could end the wait. omp's own upkeep is not activity.
    Trap: [calls(12, {a: 'bash', b: 'wait'}), answered(11.5, 'a'), keepAlive],
    // omp hands out everything at once, but runs nothing behind a wait until that returns.
    Behind: [calls(12, {a: 'eval', b: 'wait', c: 'bash', d: 'wait'}), answered(12, 'a')],
    // Its background command ended, and it went back to waiting.
    Ended: [calls(40, {a: 'bash', b: 'wait'}), backgrounded(39, 'a', 'npm-test'), jobResult(20, 'a', 'npm-test'), answered(20, 'b', {op: 'wait', jobs: [{id: 'npm-test', type: 'bash', status: 'completed'}]}), waits(19, 'c')],
    // omp ended this one at its limit.
    Limit: [calls(30, {a: 'bash'}), answered(29, 'a', {backgroundJobs: [{id: 'jest-1', deadlineAt: NOW - 10 * 60_000}]}), waits(28, 'b')],
    Lately: [calls(3, {a: 'bash', b: 'wait'}), answered(2, 'a')],
  }), ['Behind', 'Ended', 'Limit', 'Trap']);
});

test('a command that ended in any other way no longer counts as running', async () => {
  const start = [calls(40, {a: 'bash', b: 'wait'}), backgrounded(39, 'a', 'npm-test')];
  assert.deepEqual(await stuckIn({
    Waited: [...start, answered(20, 'b', {op: 'wait', jobs: [{id: 'npm-test', status: 'timed_out'}]}), waits(19, 'c')],
    Told: [...start, answered(21, 'b', {op: 'wait', jobs: []}), jobEnded(20, 'npm-test', 'timed_out', 1200), waits(19, 'c')],
  }), ['Told', 'Waited']);
});

test('last words written as plain text finish an agent', async () => {
  const {byName} = await world({subs: {Plain: {entries: [...calls(62, {a: 'bash'}), answered(61, 'a'), {type: 'message', timestamp: at(60), message: {role: 'assistant', stopReason: 'stop', content: 'All three fixes are in.'}}]}}});
  const {state, stuck, doing} = (await byName()).Plain;
  assert.deepEqual([state, stuck, doing], ['finished', undefined, 'All three fixes are in.']);
});

test('an entry without a time does not make an agent look long silent', async () => {
  const {timestamp, ...untimed} = answered(1, 'a');
  const {byName} = await world({subs: {Fresh: {entries: [...calls(1, {a: 'bash', b: 'wait'}), untimed]}}});
  const {stuck, lastAt} = (await byName()).Fresh;
  assert.deepEqual([stuck, lastAt], [false, NOW - 60_000]);
});

test('an agent that thinks, runs something long or is finished is not stuck', async () => {
  const service = {type: 'custom_message', customType: 'launch-completion', timestamp: at(30), content: '', details: {daemons: [{key: 'old', state: 'exited'}]}};
  assert.deepEqual(await stuckIn({
    Thinking: [calls(22, {a: 'bash'}), answered(20, 'a')],
    Front: [calls(55, {a: 'bash'})],
    Beside: [calls(55, {a: 'bash', b: 'wait'})],
    Background: [calls(55, {a: 'bash', b: 'wait'}), backgrounded(54, 'a', 'npm-test')],
    // Started with `&`: the call itself has ended.
    Detached: [calls(55, {a: 'bash'}), answered(54, 'a', {backgroundJobs: [{id: 'node-6', deadlineAt: null}]}), waits(50, 'b')],
    // Only the list a wait gives back names this one.
    Listed: [calls(56, {a: 'wait'}), answered(26, 'a', {op: 'wait', expired: true, jobs: [{id: 't-1', status: 'running'}]}), waits(25, 'b')],
    Service: [calls(55, {a: 'bash'}), answered(54, 'a', {service: {name: 'tests', state: 'ready'}}), service, waits(29, 'b')],
    Finished: [calls(42, {a: 'bash', b: 'wait'}), answered(41, 'a'), answered(41, 'b', {op: 'wait', jobs: []}), said(40, 'All done.')],
    // The command has just ended, and the wait is about to return.
    Returning: [calls(40, {a: 'bash', b: 'wait'}), backgrounded(39, 'a', 'npm-test'), jobResult(0, 'a', 'npm-test')],
  }), []);
});

test('an agent whose model has not answered for very long is stuck', async () => {
  assert.deepEqual(await stuckIn({Silent: [calls(52, {a: 'bash'}), answered(50, 'a')]}), ['Silent']);
});

test('waiting for an answer is not being stuck while whoever owes it gets on', async () => {
  const asks = (minutes, to) => calls(minutes, {a: ['write', {path: `agent://${to}`, content: 'Please check task/x again.'}], b: 'wait'});
  const reviewing = [calls(30, {a: 'bash', b: 'wait'}), backgrounded(29, 'a', 'node-10')];
  const answer = {type: 'custom_message', customType: 'irc:incoming', timestamp: at(9), content: '<irc>\nIncoming IRC message from agent `Reviewer`:\n\nGo.\n</irc>'};
  assert.deepEqual(await stuckIn({
    Reviewer: reviewing,
    Asker: [asks(20, 'Reviewer'), answered(20, 'a')],
    // Waits for one that itself waits for the reviewer.
    Second: [asks(20, 'Asker'), answered(20, 'a')],
    // Asked too, but this wait was for a command that is over.
    Trap: [asks(20, 'Reviewer'), answered(20, 'a'), answered(19, 'b', {op: 'wait', jobs: []}), calls(18, {c: 'bash', d: 'wait'}), answered(18, 'c')],
    // Has its answer.
    Answered: [asks(20, 'Reviewer'), answered(20, 'a'), answered(9, 'b', {op: 'wait', jobs: [], interrupted: true}), answer, waits(8, 'c')],
    // The lead has its question, which is told as a question.
    ToLead: [asks(20, 'Main').map(e => JSON.parse(JSON.stringify(e).replace('again.', 'again?'))), answered(20, 'a')],
    Parent: [calls(20, {a: 'wait'})],
    'Parent.Child': reviewing,
  }), ['Answered', 'Trap']);
  const done = [calls(30, {a: 'bash'}), answered(29, 'a'), said(19, 'My verdict is with the lead.')];
  assert.deepEqual(await stuckIn({Reviewer: done, Asker: [asks(20, 'Reviewer'), answered(20, 'a')]}), ['Asker']);
});

/** A message to another agent and the wait for its answer, in one go, as agents send them. */
const asksThenWaits = (minutes, to, i = 'Waiting for the review') => [
  calls(minutes, {a: ['write', {path: `agent://${to}`, content: 'Please review.'}], b: ['wait', {i}]}),
  answered(minutes, 'a'),
];

test('one that waits for a reviewer at work is waiting, also while the reviewer itself hangs, which is the news', async () => {
  // An admin agent was told as stuck while its reviewer had the review.
  const hangs = [calls(9, {a: 'bash', b: 'wait'}), answered(8, 'a')];
  assert.deepEqual(await stuckIn({Access: hangs, Admin: asksThenWaits(12, 'Access?progress')}), ['Access']);
});

test('after the one it asked has ended, it has ten minutes to go on', async () => {
  // Links waited, and the reviewer had ended with its verdict two minutes before.
  const verdict = ago => [calls(30, {a: 'bash'}), answered(29, 'a'), said(ago, 'No-go as it stands.')];
  const links = asksThenWaits(17, 'Access');
  assert.deepEqual(await stuckIn({Access: verdict(9), Links: links}), []);
  assert.deepEqual(await stuckIn({Access: verdict(11), Links: links}), ['Links']);
  // Asked again after it had ended, and not stirred yet: that is waiting too.
  assert.deepEqual(await stuckIn({Access: verdict(20), Links: links}), []);
});

test('one that waits for a phone slot is waiting while a release holds the phones, and ten minutes on', async () => {
  // Photos waited for the next slot while the app update ran.
  let [time, taken] = [NOW, true];
  const {byName} = await world({now: () => time, phonesTaken: async () => taken, subs: {
    Photos: {entries: [did(8, 'Waiting for the next slot', 'wait')]},
    // The command beside its wait was refused, so the wait was for nothing, release or not.
    Ideas: {entries: [...calls(7, {a: 'bash', b: ['wait', {i: 'Waiting for the next slot'}]}), answered(7, 'a')]},
  }});
  const stuck = async () => Object.values(await byName()).filter(a => a.stuck).map(a => a.ref);
  assert.deepEqual(await stuck(), ['Ideas']);
  taken = false;
  time += 9 * 60_000;
  assert.deepEqual(await stuck(), ['Ideas']);
  time += 2 * 60_000;
  assert.deepEqual((await stuck()).sort(), ['Ideas', 'Photos']);
});

test('after ninety minutes of nothing but waiting it is told, whatever it waits for', async () => {
  const again = [...asksThenWaits(95, 'Access').flat(), answered(65, 'b', {op: 'wait', jobs: []}), did(65, 'Waiting for the review', 'wait'), did(5, 'Waiting for the review', 'wait')];
  const {agents} = await world({subs: {Access: {entries: [did(1, 'Reviewing')]}, Admin: {entries: again}}});
  const {events} = await agentsCheck(agents.list)({now: NOW});
  assert.equal(events.length, 1);
  assert.match(events[0].text, /Agent “Admin” is stuck: it has done nothing but wait for 95 min/);
});

test('a try of the model comparison that broke off is on the agents page and not in the wake', async () => {
  const {agents, root} = await world();
  await mkdir(join(root, 'gemini'));
  const job = {kind: 'build', goal: 'You are working in this repository, Windmill', model: 'gemini-4-neon-high', state: 'working', startedAt: NOW - 3 * 3_600_000, lastAt: NOW - 3 * 3_600_000, deadline: NOW - 2 * 3_600_000, pid: process.pid};
  await writeFile(join(root, 'gemini', 'gemini-a.json'), JSON.stringify({...job, id: 'gemini-a', folder: '/rooms/r1/windmill'}));
  await writeFile(join(root, 'gemini', 'gemini-b.json'), JSON.stringify({...job, id: 'gemini-b', folder: '/work/app'}));
  assert.deepEqual((await agents.list()).agents.filter(a => a.kind === 'agent').map(a => [a.id, a.state]).sort(), [['gemini-a', 'failed'], ['gemini-b', 'failed']]);
  const {sections, events} = await agentsCheck(() => agents.list({all: true}))({now: NOW});
  assert.deepEqual(events.map(e => e.key), ['agent:gemini-b:failed']);
  assert.equal(sections.flatMap(s => s.lines).length, 1);
});

test('a failed agent is in one wake and not again in the next', async () => {
  const rows = [{id: 'f', kind: 'agent', name: 'Broke', project: 'P', goal: 'g', state: 'failed', doing: 'It failed', lastAt: NOW}];
  const sent = [];
  let time = NOW;
  const routines = createRoutines({
    folder: await mkdtemp(join(tmpdir(), 'huskyline-once-')), now: () => time, checks: {agents: {run: agentsCheck(async () => ({agents: rows}))}},
    lead: {listening: async () => ({id: 'lead'}), openButDeaf: async () => false, open: async () => {}, send: async (c, text) => (sent.push(text), {chat: 'lead', file: 'f'}), check: async () => 'taken', busy: async () => false, turn: async () => null},
    notify: async () => {}, needs: {add: async () => {}}, releases: async () => [], outcome: async () => ({}), online: async () => true,
  });
  await routines.set({quiet: null});
  const wake = async () => {
    time += 2 * 3_600_000;
    await routines.run({name: 'watch'});
    await routines.tick();
  };
  await wake();
  rows.push({id: 'g', kind: 'agent', name: 'Other', project: 'P', goal: 'g', state: 'asked', question: 'Which one?', doing: '', lastAt: NOW});
  await wake();
  assert.equal(sent.length, 2);
  assert.match(sent[0], /“Broke”/);
  assert.match(sent[1], /“Other”/);
  assert.doesNotMatch(sent[1], /“Broke”/);
});

test('a batch is stuck like an agent, unless an agent of its own is busy', async () => {
  const waiting = [calls(30, {a: 'bash', b: 'wait'}), answered(29, 'a')].flat();
  const batch = {brief: '- [ ] 7. Fix the total\n\nStage: building\n', chat: waiting};
  const lead = [did(50, 'Starting', 'bash', {command: 'node cli.mjs taskStart {}'}), answered(50, 'call-50-bash', {}, false, '{\n  "name": "batch-7"\n}')];
  const make = async (entries, more = []) => {
    const w = await world({lead, batches: {'batch-7': {...batch, chat: [...more, ...waiting]}}, open: ['lead', 'batch-7']});
    const folder = join(w.subFolder, '../../batch-7/2030_batch-7');
    await mkdir(folder, {recursive: true});
    const file = join(folder, 'Tester.jsonl');
    await writeFile(file, lines([header('Tester', 'x', 40), ...entries.flat()]));
    await utimes(file, new Date(NOW - 28 * 60_000), new Date(NOW - 28 * 60_000));
    return (await w.byName())['Todo 7'];
  };
  assert.equal((await make([calls(29, {a: 'bash', b: 'wait'}), backgrounded(28, 'a', 'suite')])).stuck, false);
  assert.equal((await make([said(28, 'Tested.')])).stuck, true);
  // Stopped in the middle of a command, which only the batch's own chat recorded.
  assert.equal((await make([calls(32, {a: 'bash'})], [receipt(31, 'Tester', 'aborted')])).stuck, true);
});

test('at night an agent asking or stuck and an ended release cannot wait, one that asks the owner can', async () => {
  const agent = (id, more) => ({id, kind: 'agent', name: id, project: 'Walnut', goal: 'x', state: 'working', doing: 'x', lastAt: NOW, ...more});
  const {events} = await agentsCheck(async () => ({agents: [agent('asks', {state: 'asked', question: 'Which?'}), agent('stuck', {stuck: true}), agent('owners', {state: 'waiting', question: 'Ok?'})]}))({now: NOW});
  assert.deepEqual(events.filter(e => e.night).map(e => e.key.split(':')[1]), ['asks', 'stuck']);
  const released = await releasesCheck(async () => [])({ended: [{key: 'r', kind: 'ota', what: 'production', shipped: true}]});
  assert.equal(released.events[0].night, true);
});

test('an agent whose result reached the lead stays told when it has only answered a message since', () => {
  const state = workedAt => ({turn: 'ended', report: 'Understood.', lastAt: NOW, workedAt, background: new Map(), unanswered: new Map(), approvals: new Map(), asks: new Map()});
  const ended = {ok: true, at: NOW - 3_600_000};
  const told = workedAt => Boolean(agentState(state(workedAt), {ended, parentOpen: true, now: NOW}).told);
  assert.deepEqual([told(ended.at - 1000), told(NOW - 60_000)], [true, false], 'work done since is a new result');
});

test('a stuck agent wakes the lead by name within minutes, at night too, once for each time', async () => {
  const {subFolder, agents: seen} = await world({subs: {WalnutWalks: {entries: calls(12, {a: 'bash', b: 'wait'})}}});
  const file = join(subFolder, 'WalnutWalks.jsonl');
  let time = NOW;
  const listed = createAgents({sessions: join(subFolder, '../..'), lead: JSON.parse((await readFile(file, 'utf8')).split('\n')[0]).cwd, areas: () => [], held: async ids => new Set(ids), gemini: join(subFolder, 'gemini'), now: () => time});
  assert.equal((await seen.list()).agents.some(a => a.stuck), false);
  const [sent, notified] = [[], []];
  const quiet = {from: '00:00', to: '23:59'};
  const routines = createRoutines({
    folder: await mkdtemp(join(subFolder, 'data-')), now: () => time, checks: {agents: {run: agentsCheck(listed.list)}},
    lead: {listening: async () => ({id: 'lead'}), openButDeaf: async () => false, open: async () => {}, send: async (c, text) => (sent.push(text), {chat: 'lead', file: 'f'}), check: async () => 'taken', busy: async () => false, turn: async () => null},
    notify: async text => void notified.push(text), needs: {add: async () => {}}, releases: async () => [], outcome: async () => ({}), online: async () => true,
  });
  await routines.set({quiet});
  const look = watchStuck(listed.list, () => routines.soon('agents'));
  const minutes = async n => {
    for (let i = 0; i < n; i++) {
      time += 60_000;
      await look();
      await routines.tick();
    }
  };
  await minutes(3);
  assert.equal(sent.length, 0, 'its command is still running');
  const later = ago => new Date(time - ago * 60_000).toISOString();
  await appendFile(file, lines([{...answered(0, 'a'), timestamp: later(0)}]));
  await minutes(5);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Agent “WalnutWalks” is stuck: nothing has happened for 4 min and none of its commands is running.*write to agent:\/\/WalnutWalks/);
  await minutes(40);
  assert.equal(sent.length, 1, 'told once');
  // Woken, it went on, and fell for the same thing again.
  await appendFile(file, lines([{...answered(0, 'b', {op: 'wait', jobs: [], interrupted: true}), timestamp: later(0)}, ...calls(0, {c: 'bash', d: 'wait'}).map(e => ({...e, timestamp: later(0)})), {...answered(0, 'c'), timestamp: later(0)}]));
  await minutes(6);
  assert.equal(sent.length, 1, 'one wake an hour in the quiet hours');
  await minutes(14);
  assert.equal(sent.length, 2);
  assert.deepEqual(notified, []);
});

test('one that waits for the lead, for a job of the lead or for a named agent is not stuck', async () => {
  const waits = (i, more = []) => ({entries: [...more, did(12, i, 'wait')]});
  const {byName} = await world({subs: {
    LeadMemory: waits("Waiting for Main's mail round"), DryRun: waits("Waiting for Main's dry run"), Held: waits('Waiting for go on'),
    Asleep: waits('Waiting for the tests'), Behind: waits('Waiting for Asleep and its commit'), Third: waits("Waiting for Behind's branch"),
    RingOne: waits('Waiting for RingTwo'), RingTwo: waits('Waiting for RingOne'), Gone: waits('Waiting for Finished'), Finished: {entries: [said(30, 'Done.')]},
  }});
  const stuck = Object.values(await byName()).filter(a => a.stuck).map(a => a.ref).sort();
  // The one all others wait behind is the news; a ring and a wait for one that is done would else last for ever.
  assert.deepEqual(stuck, ['Asleep', 'Gone', 'RingOne', 'RingTwo']);
});

test('lists nothing from a lead chat that is closed', async () => {
  const {agents} = await world({open: [], subs: {Busy: {entries: [did(1, 'Running')]}}});
  assert.deepEqual(await agents.list(), {now: NOW, leadOpen: false, agents: []});
});

test('a question to the lead is not a question to Kim until the lead or a batch asks him', async () => {
  const ask = did(3, 'Asking about the branch', 'write', {path: 'agent://Main', content: 'Should I rebase or merge?'});
  const answer = {type: 'custom_message', customType: 'irc:incoming', timestamp: at(2), content: '<irc>\nIncoming IRC message from agent `Main`:\n\nRebase.\n\nIf response expected, reply.\n</irc>'};
  const start = {...did(50, 'Starting the todos', 'bash', {command: 'node cli.mjs taskStart {}'})};
  const result = {type: 'message', timestamp: at(50), message: {role: 'toolResult', toolCallId: start.message.content[0].id, content: [{type: 'text', text: '{\n  "name": "batch-7"\n}'}]}};
  const {byName} = await world({
    lead: [start, result, did(1, 'Asking Kim', 'ask', {questions: [{question: 'Deploy tonight?'}]})],
    subs: {Unanswered: {entries: [ask]}, Answered: {entries: [ask, answer]}},
    batches: {
      'batch-7': {brief: '# Your task\n\n- [ ] 7. Fix the invoice total\n\nStage: waiting on Kim: Round up or down?\n', chat: [said(10, 'I need an answer.')]},
      'not-the-leads': {brief: '- [ ] 8. Other\n\nStage: building\n'},
      'started-by-kim': {brief: '- [ ] 9. Theirs\n\nStage: waiting on Kim: Which colour?\n'},
    },
  });
  const all = await byName();
  assert.deepEqual([all.Unanswered.state, all.Unanswered.question], ['asked', 'Should I rebase or merge?']);
  assert.equal(all.Answered.state, 'working');
  assert.deepEqual([all['Todo 7'].state, all['Todo 7'].question, all['Todo 7'].project], ['waiting', 'Round up or down?', 'ORB']);
  assert.deepEqual([all['Lead chat'].state, all['Lead chat'].question], ['waiting', 'Deploy tonight?']);
  // A batch Kim started himself shows only while it needs him.
  assert.deepEqual([all['Todo 9'].state, all['Todo 9'].question], ['waiting', 'Which colour?']);
  assert.equal(Object.keys(all).length, 5);
});

test('reads only what was added, including a line that was half written', async () => {
  const {agents, byName, subFolder} = await world({subs: {Busy: {entries: [did(5, 'First step')]}}});
  const {id} = (await byName()).Busy;
  const before = await agents.view({id});
  const next = JSON.stringify(did(1, 'Second step'));
  await appendFile(join(subFolder, 'Busy.jsonl'), next.slice(0, 40));
  assert.equal((await byName()).Busy.doing, 'First step');
  await appendFile(join(subFolder, 'Busy.jsonl'), `${next.slice(40)}\n`);
  assert.equal((await byName()).Busy.doing, 'Second step');
  const more = await agents.view({id, since: before.total, generation: before.generation});
  assert.deepEqual(more.items.map(i => i.text), ['Second step']);
  // A rewritten, shorter file starts over.
  await writeFile(join(subFolder, 'Busy.jsonl'), lines([header('Busy', 'x', 60), did(0, 'Fresh start')]));
  const again = await agents.view({id, since: more.total, generation: more.generation});
  assert.notEqual(again.generation, more.generation);
  assert.deepEqual(again.items.map(i => i.text), ['Fresh start']);
});

test('a structured result does not break the list, and no entry takes later ones with it', async () => {
  const handed = did(5, 'Handing back the review', 'yield', {result: {data: {title: 'Verdict', body: 'Fix first.'}}});
  const {byName} = await world({
    subs: {
      Reviewer: {entries: [handed, said(4, 'Two things need fixing.')]},
      Odd: {entries: [{type: 'message', timestamp: at(6), message: null}, said(4, 'Finished all the same.')]},
    },
  });
  const all = await byName();
  assert.deepEqual([all.Reviewer.state, all.Reviewer.doing], ['finished', 'Two things need fixing.']);
  assert.deepEqual([all.Odd.state, all.Odd.doing], ['finished', 'Finished all the same.']);
});

test('keeps only the batches of a closed lead chat, and reads it again only when it changes', async () => {
  const start = (minutes, name) => {
    const call = did(minutes, 'Starting todos', 'bash', {command: 'node cli.mjs taskStart {}'});
    const result = {type: 'message', timestamp: at(minutes), message: {role: 'toolResult', toolCallId: call.message.content[0].id, content: [{type: 'text', text: `{"name": "${name}"}`}]}};
    return [call, result];
  };
  const brief = '- [ ] 7. Fix it\n\nStage: building\n';
  const {agents, subFolder} = await world({
    open: [],
    lead: start(50, 'batch-7'),
    subs: {Old: {entries: [said(40, 'Done.')]}},
    batches: {'batch-7': {brief, chat: [said(10, 'Working.')]}, 'batch-8': {brief: brief.replace('7.', '8.'), chat: [said(10, 'Working.')]}},
  });
  const names = async () => (await agents.list()).agents.map(a => a.name).sort();
  assert.deepEqual(await names(), ['Todo 7']);
  assert.deepEqual(agents.holding().filter(f => f.includes('/lead/')), []);
  await appendFile(`${subFolder}.jsonl`, lines(start(2, 'batch-8')));
  assert.deepEqual(await names(), ['Todo 7', 'Todo 8']);
  assert.deepEqual(agents.holding().filter(f => f.includes('/lead/')), []);
});

test('masks the ways passwords are usually written', () => {
  const pw = 'Hunter2pass';
  const hidden = [
    `**Password:** ${pw}`,
    `**Password**: ${pw}`,
    `| password | ${pw} |`,
    `{\\"password\\": \\"${pw}\\"}`,
    `"password": "my ${pw}"`,
    `DB_PASS=${pw}`,
    `SMTP_PASS: ${pw}`,
    `AUTH_KEY = '${pw}'`,
    `password => "${pw}"`,
    `PASSWORD := ${pw}`,
    `curl -u admin:${pw} https://example.com`,
    `curl --user 'admin:my ${pw}' https://example.com`,
    `mysql -u root -p${pw} shop`,
    `tool --password  ${pw}`,
    `Set-Cookie: session=${pw}; Path=/`,
    `Authorization: Token ${pw}`,
    `https://files.example.com/a?x=1&sig=${pw}`,
    `https://hooks.slack.com/services/T000/B000/${pw}`,
    `postgres://app:${pw}@db.internal:5432/shop`,
    `postgresql://app:p@ss/${pw}@db.internal/shop`,
    `mongodb+srv://app:${pw}@cluster.example.net/?retryWrites=true`,
    `redis://:${pw}@cache:6379`,
    `Server=db;Database=shop;User Id=app;Password=${pw};`,
    `jdbc:postgresql://db/shop?user=app&password=${pw}`,
    `host=db user=app password='${pw}' dbname=shop`,
  ];
  assert.deepEqual(hidden.filter(text => mask(text).includes(pw)), []);
  const address = 'Open http://localhost:4737/agents and mail kim@example.com about it.';
  assert.equal(mask(address), address);
});

test('a long awkward text does not hold the server up', () => {
  const started = Date.now();
  for (const piece of ['a.', 'eyJ-', 'KEY', 'password_', 'a://', '-u ', 'mysql ']) mask(piece.repeat(Math.ceil(100_000 / piece.length)));
  // Well under a second when every rule is bounded; many seconds when one is not.
  assert.ok(Date.now() - started < 5000);
});

test('masks passwords, keys and tokens but leaves ordinary text', () => {
  for (const [secret, text] of [
    ['hunter2secret', 'DATABASE_URL=postgres://app:hunter2secret@db.local/x'],
    [`sk-ant-${'api03'}-abcdefghijklmnop`, `use sk-ant-${'api03'}-abcdefghijklmnop now`],
    [`ghp_${'0123456789'}abcdefghij`, `token ghp_${'0123456789'}abcdefghij`],
    ['abc123def456ghi789', 'Authorization: Bearer abc123def456ghi789'],
    ['correct-horse', '{"password": "correct-horse"}'],
    ['s3cr3tvalue', 'export STRIPE_SECRET_KEY=s3cr3tvalue'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig', 'cookie eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig'],
    ['MIIEowIBAAKCAQEA', '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----'],
    ['Zq8vN2kLm4Pt7RxWc9YbHs3JdFg6Ta1Ue', 'the value Zq8vN2kLm4Pt7RxWc9YbHs3JdFg6Ta1Ue worked'],
  ]) {
    assert.ok(!mask(text).includes(secret), `${text} -> ${mask(text)}`);
  }
  const ordinary = 'Committed e74493a0c0d1b2e3f4a5b6c7d8e9f0a1b2c3d4e5 on task/coordination; see src/copies.mjs and reset the password page. Token usage was high.';
  assert.equal(mask(ordinary), ordinary);
});

test('secrets in a session never reach the list or the view', async () => {
  const key = 'sk-live-ABCDEFGHIJKLMNOPQRST';
  const {agents} = await world({subs: {Busy: {task: `Use password=${key} to log in.`, entries: [said(3, `The key is ${key}.`, 'toolUse'), did(1, `Trying ${key}`)]}}});
  const listed = await agents.list();
  const view = await agents.view({id: 'Busy'});
  assert.ok(!JSON.stringify([listed, view]).includes(key));
});

/** A document that only takes text: any attempt to set HTML fails the test. */
const textOnly = () => ({
  createElement: tag => {
    const node = {tag, kids: [], append: (...kids) => node.kids.push(...kids)};
    for (const sink of ['innerHTML', 'outerHTML']) Object.defineProperty(node, sink, {set: () => assert.fail(`${sink} was used`)});
    return node;
  },
});
const textsOf = node => (typeof node === 'string' ? [node] : [node.textContent ?? '', ...node.kids.flatMap(textsOf)]);

test('text from a session is only ever shown as text', () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const el = maker(textOnly());
  const agent = {id: '"><script>', name: hostile, project: hostile, goal: hostile, doing: hostile, state: 'working', startedAt: NOW, lastAt: NOW};
  const nodes = [...list(el, {leadOpen: true, agents: [agent]}, NOW), line(el, {kind: 'said', text: hostile}), line(el, {kind: 'did', text: hostile}), ...assignment(el, {task: hostile, background: hostile})];
  assert.equal(nodes.flatMap(textsOf).filter(t => t === hostile).length, 9);
  const link = nodes.flatMap(function find(n) {
    return typeof n === 'string' ? [] : [...(n.tag === 'a' ? [n] : []), ...n.kids.flatMap(find)];
  })[0];
  assert.equal(link.href, '#%22%3E%3Cscript%3E');
});

test('a reviewer at work marks the finished work it is checking', async () => {
  const {byName} = await world({
    subs: {
      BuildIt: {entries: [said(20, 'Committed on `task/pane`.')]},
      Other: {entries: [said(20, 'Committed on `task/pane-two`.')]},
      PaneReview: {task: 'Review the branch `task/pane`.', entries: [did(1, 'Reading the diff')]},
    },
  });
  const all = await byName();
  assert.equal(all['Build it'].state, 'reviewing');
  assert.equal(all.Other.state, 'finished');
});

test('names read as words', () => {
  assert.deepEqual(['OrbBillingFixes', 'WalnutDbTimeout', 'Parent.APIFoundation'].map(plainName), ['ORB billing fixes', 'Walnut DB timeout', 'API foundation']);
});

test('the pane opens beside the lead once and gives the keyboard back', async () => {
  const calls = [];
  const open = [];
  const tern = {
    sessions: async () => [{shown: true, tabs: [{shown: true, blocks: [{id: 1, live: true, cwd: LEAD_FOLDER}, {id: 2, live: true, focused: true}]}]}],
    browser: async op => {
      calls.push(op.op);
      if (op.op === 'blocks') return {blocks: open};
      assert.equal(op.owner, 1);
      open.push({url: `${op.url}#some-agent`});
      return {};
    },
    focus: async id => calls.push(`focus ${id}`),
  };
  await openAgentsPane({tern});
  await openAgentsPane({tern});
  assert.deepEqual(calls, ['blocks', 'open', 'focus 2', 'blocks']);
  assert.ok(open[0].url.startsWith(PANE_URL));
});

test('a finished batch counts as told only when the lead’s own conversation shows it was', async () => {
  const brief = '# Your task\n\n- [x] 1. A thing\n\nStage: done\n';
  const start = did(50, 'Starting the todos', 'bash', {command: 'node cli.mjs taskStart {}'});
  const output = (minutes, id, text) => ({type: 'message', timestamp: at(minutes), message: {role: 'toolResult', toolCallId: id, content: [{type: 'text', text}]}});
  const started = ['batch-1', 'batch-2', 'batch-3'].flatMap(name => {
    const call = {...start, message: {...start.message, content: [{...start.message.content[0], id: `start-${name}`}]}};
    return [call, output(50, `start-${name}`, `{"name": "${name}"}`)];
  });
  const report = {type: 'custom_message', customType: 'huskyline.message', timestamp: at(30), content: `Message from the omp chat "x". Done.\n\nTo answer, run: node /w/src/cli.mjs tell '{"to":"batch-2","text":"your answer"}'.`};
  const listed = output(20, 'now', '{"tasks": [{\n "name": "batch-1",\n "folder": "/t/batch-1",\n "stage": "done"}]}');
  const chat = [said(31, 'All done.')];
  const {agents} = await world({
    lead: [...started, report, listed, said(1, 'Something else.')],
    batches: Object.fromEntries(['batch-1', 'batch-2', 'batch-3'].map(name => [name, {brief, chat}])),
  });
  const told = (await agents.list()).agents.filter(a => a.kind === 'batch').map(a => [a.id, a.told === true]).sort();
  assert.deepEqual(told, [['batch-1', true], ['batch-2', true], ['batch-3', false]]);
});

/** A command or code cell of the lead's, and what omp records about it. */
const ran = (minutes, id, intent, args = {}, name = 'bash') => ({type: 'message', timestamp: at(minutes), message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'toolCall', id, name, arguments: {...(name === 'eval' ? {title: intent} : {i: intent}), ...args}}]}});
const answered = (minutes, id, details = {}, isError = false, text = '') => ({type: 'message', timestamp: at(minutes), message: {role: 'toolResult', toolCallId: id, isError, details, content: [{type: 'text', text}]}});
const backgrounded = (minutes, id, jobId) => answered(minutes, id, {async: {state: 'running', jobId, type: 'bash'}});
const jobResult = (minutes, id, jobId) => ({type: 'custom', customType: 'job_result', timestamp: at(minutes), data: {toolCallId: id, toolName: 'bash', result: {content: [], details: {async: {state: 'completed', jobId, type: 'bash'}}}}});
const jobEnded = (minutes, jobId, status, seconds) => ({type: 'custom_message', customType: 'async-result', timestamp: at(minutes), content: `Background job ${jobId} has completed.`, details: {jobs: [{jobId, type: 'bash', status, durationMs: seconds * 1000, label: 'npm run secret-thing'}]}});
const marker = (minutes, customType) => ({type: 'custom', customType, timestamp: at(minutes), data: {}});

test('the lead’s running long jobs stay listed while failed and stopped steps are left out', async () => {
  const {agents} = await world({
    lead: [
      ran(40, 'a', 'Running the staging release checks'), backgrounded(39, 'a', 'npm-release'),
      ran(38, 'b', 'Building the website'), backgrounded(37, 'b', 'npm-build'), jobEnded(30, 'npm-build', 'completed', 480),
      ran(29, 'c', 'Testing the API'), backgrounded(28, 'c', 'npm-test'), jobEnded(25, 'npm-test', 'failed', 240),
      // Its end is told by waiting for it, and no message follows.
      ran(24, 'd', 'Merging the map', {}, 'eval'), backgrounded(23, 'd', 'merge'), ran(22, 'w', 'Waiting', {}, 'wait'), answered(20, 'w', {jobs: [{id: 'merge', type: 'eval', status: 'completed', durationMs: 240_000}]}),
      // A call that stayed in front and failed.
      ran(19, 'e', 'Deploying the preview'), answered(17, 'e', {}, true),
      // Too short to list, in front or behind.
      ran(16, 'f', 'Reading the log'), answered(15.8, 'f'),
      ran(15, 'g', 'Checking the disk'), backgrounded(15, 'g', 'df'), jobEnded(15, 'df', 'completed', 20),
      // Still in front.
      ran(3, 'h', 'Backing up the database'),
    ],
  });
  const listed = await agents.list();
  const rows = listed.agents.filter(a => a.kind === 'job').map(a => [a.name, a.state, a.minutes]).sort();
  assert.deepEqual(rows, [
    ['Backing up the database', 'working', 3],
    ['Running the staging release checks', 'working', 40],
  ]);
  const lead = listed.agents.find(a => a.kind === 'lead');
  assert.deepEqual([lead.state, lead.doing, lead.stuck], ['working', 'Backing up the database', false]);
});

test('a job that just started is not listed until it has run a while', async () => {
  const {agents} = await world({lead: [ran(0.25, 'a', 'Listing files')]});
  assert.deepEqual((await agents.list()).agents.map(a => a.kind), ['lead']);
});

test('a restarted lead leaves no job rows, and reads as idle', async () => {
  for (const restart of [[marker(20, 'session_exit'), marker(19, 'session_activation')], [marker(19, 'session_activation')]]) {
    const {agents} = await world({lead: [ran(40, 'a', 'Releasing the app'), backgrounded(39, 'a', 'release'), ran(30, 'b', 'Watching the release'), ...restart]});
    const {agents: rows} = await agents.list();
    assert.deepEqual(rows.filter(a => a.kind === 'job'), []);
    assert.equal(rows.find(a => a.kind === 'lead').state, 'idle');
  }
});

test('a job of a lead chat that is closed is not shown as running', async () => {
  const {agents} = await world({open: [], lead: [ran(40, 'a', 'Releasing the app'), backgrounded(39, 'a', 'release')]});
  assert.deepEqual(await agents.list(), {now: NOW, leadOpen: false, agents: []});
});

test('the page does not say nothing is running while a job of an idle lead runs', async () => {
  const {agents} = await world({lead: [ran(10, 'a', 'Releasing the app'), backgrounded(9, 'a', 'release'), said(8, 'Started it.')]});
  const texts = list(maker(textOnly()), await agents.list(), NOW).flatMap(textsOf);
  assert.ok(texts.includes('Releasing the app') && texts.includes(' · running for 10 min'));
  assert.ok(texts.includes('The lead chat is idle.'));
  assert.ok(!texts.some(t => t.startsWith('Nothing is running')));
});

test('only the purpose of a job is shown, never its command, output or environment', async () => {
  const secret = 'fake-Zebra42-secret';
  const {agents} = await world({
    lead: [
      ran(40, 'a', 'Releasing the app', {command: `DEPLOY=${secret} npm run release`, env: {TOKEN_VALUE: secret}}), backgrounded(39, 'a', 'release'),
      ran(20, 'b', '', {command: `echo ${secret}`}), answered(10, 'b', {}, true, secret),
      ran(9, 'c', 'Running a script', {code: `print("${secret}")`}, 'eval'), answered(5, 'c', {}, false, secret),
    ],
  });
  const listed = await agents.list();
  assert.deepEqual(listed.agents.filter(a => a.kind === 'job').map(a => a.name).sort(), ['Releasing the app']);
  assert.ok(!JSON.stringify(listed).includes(secret));
});

const geminiMsg = (minutes, {model = 'gemini-4-neon', input = 13282, output = 708, totalCost = 0.050466, duration = 7140, stopReason = 'toolUse', text = 'Checking.'} = {}) => ({
  type: 'message',
  timestamp: at(minutes),
  message: {
    role: 'assistant',
    provider: 'google-ai-ultra',
    model,
    api: 'google-interactions',
    content: stopReason === 'toolUse' ? [{type: 'toolCall', id: `g-${minutes}`, name: 'read', arguments: {i: 'Reading file'}}] : [{type: 'text', text}],
    usage: {
      input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, reasoningTokens: 400,
      cost: {input: totalCost * 0.7, output: totalCost * 0.3, cacheRead: 0, cacheWrite: 0, total: totalCost},
    },
    stopReason,
    duration,
  },
});

const claudeMsg = (minutes, {model = 'claude-opus-5-6', input = 4, output = 419, cacheRead = 13859, cacheWrite = 3263, totalCost = 0.0372718, duration = 3838, stopReason = 'stop', text = 'Done.'} = {}) => ({
  type: 'message',
  timestamp: at(minutes),
  message: {
    role: 'assistant',
    provider: 'anthropic',
    model,
    api: 'anthropic-messages',
    content: stopReason === 'toolUse' ? [{type: 'toolCall', id: `c-${minutes}`, name: 'read', arguments: {i: 'Reading file'}}] : [{type: 'text', text}],
    usage: {
      input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite,
      cost: {input: 0.000016, output: 0.00838, cacheRead: 0.0027718, cacheWrite: 0.026104, total: totalCost},
      cttl: {ephemeral1h: cacheWrite},
      reasoningTokens: 14,
    },
    stopReason,
    duration,
  },
});

test('plain model names read cleanly', () => {
  assert.deepEqual(
    ['anthropic/claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-4-5-20251001', 'claude-fable-5-1', 'google-ai-ultra/gemini-4-neon:medium', 'google-ai-ultra/gemini-4-carbon', 'google-ai-ultra/gemini-helium', ''].map(plainModel),
    ['Opus', 'Sonnet', 'Haiku', 'Claude Fable', 'Gemini Neon', 'Gemini Carbon', 'Gemini Helium', null],
  );
});

test('records model, active time worked, tokens, list cost and 24h maker totals across real session shapes', async () => {
  const autoThink = minutes => ({
    type: 'model_usage', timestamp: at(minutes), purpose: 'auto-thinking', provider: 'anthropic', model: 'claude-haiku-5-5',
    usage: {input: 400, output: 4, cacheRead: 0, cacheWrite: 0, totalTokens: 404, cost: {total: 0.00004}},
  });
  const ircWake = minutes => ({type: 'custom_message', customType: 'irc:incoming', timestamp: at(minutes), content: '<irc>\nIncoming IRC message from agent `Main`:\n\nOne more check.\n</irc>'});

  const {agents, byName, subFolder} = await world({
    // Claude chat (lead): includes old (>24h) usage that must not count in 24h totals, plus model_usage noise.
    lead: [
      {type: 'model_change', timestamp: at(1600), model: 'anthropic/claude-opus-5-6'},
      claudeMsg(1500, {cacheRead: 90000, cacheWrite: 0, input: 10, output: 200, totalCost: 0.5, text: 'Yesterday.'}),
      {type: 'message', timestamp: at(25), message: {role: 'user', content: 'Check status.'}},
      autoThink(24),
      claudeMsg(20, {totalCost: 0.12, text: 'Checked.'}),
    ],
    subs: {
      // Normal Gemini subagent: worked 5 min, sat parked 40 min, revived and worked 3 more min -> 8 min worked (not 48).
      Normal: {
        start: 60,
        entries: [
          {type: 'session_init', task: 'Do Normal.', context: '', agent: 'task', resolvedModel: 'google-ai-ultra/gemini-4-neon:medium', timestamp: at(60)},
          geminiMsg(58, {input: 20000, output: 1000, totalCost: 0.08, stopReason: 'toolUse'}),
          answered(57, 'g-58'),
          geminiMsg(55, {input: 29000, output: 1000, totalCost: 0.12, stopReason: 'stop', text: 'First pass done.'}),
          ircWake(15),
          geminiMsg(12, {input: 19000, output: 1000, totalCost: 0.1, stopReason: 'stop', text: 'All done.'}),
        ],
      },
      // Model changed halfway: Gemini Neon -> Opus; latest model is Opus, 24h totals split tokens by maker.
      Switched: {
        start: 30,
        entries: [
          geminiMsg(28, {model: 'gemini-4-neon', input: 15000, output: 500, totalCost: 0.06, stopReason: 'toolUse'}),
          answered(27, 'g-28'),
          {type: 'model_change', timestamp: at(26), model: 'anthropic/claude-opus-5-6'},
          claudeMsg(24, {model: 'claude-opus-5-6', input: 5, output: 500, cacheRead: 20000, cacheWrite: 4495, totalCost: 0.24, stopReason: 'stop', text: 'Switched and finished.'}),
        ],
      },
      // No usage recorded: missing usage and zero usage stay empty, never 0.
      NoUsage: {
        start: 10,
        entries: [
          {type: 'message', timestamp: at(10), message: {role: 'assistant', stopReason: 'error', content: [], usage: {input: 0, output: 0, totalTokens: 0, cost: {total: 0}}}},
        ],
      },
    },
  });

  const listed = await agents.list();
  const all = await byName();

  // Lead (Claude chat): model is Opus (not overwritten by Haiku auto-thinking), all-time tokens include yesterday, 24h totals exclude yesterday.
  assert.equal(all['Lead chat'].model, 'Opus');
  assert.equal(all['Lead chat'].maker, 'Claude');
  assert.equal(all['Lead chat'].tokens, 90210 + 17545);
  assert.equal(all['Lead chat'].listCost, 0.62);
  assert.equal(all['Lead chat'].workedMs, 5 * 60_000 + 3838);

  // Normal Gemini subagent: 5 min + 3 min = 8 min worked, excluding 40 min idle gap.
  assert.equal(all.Normal.model, 'Gemini Neon');
  assert.equal(all.Normal.maker, 'Gemini');
  assert.equal(all.Normal.workedMs, 8 * 60_000);
  assert.equal(all.Normal.tokens, 71000);
  assert.equal(all.Normal.listCost, 0.3);

  // Model changed halfway: shows latest model, combined tokens & cost.
  assert.equal(all.Switched.model, 'Opus');
  assert.equal(all.Switched.tokens, 15500 + 25000);
  assert.equal(all.Switched.listCost, 0.3);

  // No usage recorded: unknown stays empty (undefined), never 0.
  assert.equal(all['No usage'].model, undefined);
  assert.equal(all['No usage'].tokens, undefined);
  assert.equal(all['No usage'].listCost, undefined);
  assert.equal(all['No usage'].workedMs, undefined);
  assert.equal(details(all['No usage']), '');

  // 24h per-maker totals: Claude (Lead + Switched, excluding Lead's >24h message) and Gemini (Normal + Switched).
  assert.deepEqual(listed.totals, [
    {maker: 'Claude', agents: 2, tokens: 17545 + 25000},
    {maker: 'Gemini', agents: 2, tokens: 71000 + 15500},
  ]);

  // Incremental append updates tokens, cost and totals without re-reading the file.
  await appendFile(join(subFolder, 'Normal.jsonl'), lines([ircWake(2), geminiMsg(1, {input: 9000, output: 1000, totalCost: 0.05, stopReason: 'stop', text: 'Updated.'})]));
  const afterAppend = await agents.list();
  const normalAfter = afterAppend.agents.find(a => a.name === 'Normal');
  assert.equal(normalAfter.tokens, 81000);
  assert.equal(normalAfter.listCost, 0.35);
  assert.equal(normalAfter.workedMs, 9 * 60_000);
  assert.deepEqual(afterAppend.totals, [
    {maker: 'Claude', agents: 2, tokens: 17545 + 25000},
    {maker: 'Gemini', agents: 2, tokens: 81000 + 15500},
  ]);

  // Rendered page shows list price label, 24h totals, and omits unknown values.
  const texts = list(maker(textOnly()), afterAppend, NOW, true).flatMap(textsOf);
  assert.ok(texts.includes('Last 24h, listed here · Claude: 2 agents, 43k tok · Gemini: 2 agents, 97k tok'));
  assert.ok(texts.includes('Gemini Neon · worked 9 min · 81k tok · $0.35 list price'));
  assert.ok(texts.includes('Opus · worked 6 min · 41k tok · $0.30 list price'));
  assert.ok(!texts.some(t => /\b0 tok\b|\$0\.00/.test(t)));
});

test('time waiting for approval, an ask answer, or after a crash does not count as worked', async () => {
  const approvalReq = (minutes, id) => ({type: 'custom', customType: 'tool_approval_requested', timestamp: at(minutes), data: {toolCallId: id, toolName: 'bash'}});
  const approvalRes = (minutes, id) => ({type: 'custom', customType: 'tool_approval_resolved', timestamp: at(minutes), data: {toolCallId: id, toolName: 'bash'}});
  const {byName} = await world({
    subs: {
      // Worked 3 min, waited 7 hours for approval, worked 2 more min -> 5 min worked.
      ApprovalWait: {
        start: 430,
        entries: [
          did(428, 'Running command', 'bash'),
          approvalReq(427, 'call-428-bash'),
          approvalRes(7, 'call-428-bash'),
          answered(6, 'call-428-bash'),
          said(5, 'Done after approval.'),
        ],
      },
      // Worked 2 min, waited 1 hour on `ask`, worked 2 more min -> 4 min worked.
      AskWait: {
        start: 70,
        entries: [
          did(68, 'Asking Kim', 'ask', {question: 'Proceed?'}),
          answered(8, 'call-68-ask'),
          said(6, 'Done after answer.'),
        ],
      },
      // Worked 2 min, crashed with no session_exit, reopened 8 hours later -> 2 min worked.
      CrashReopen: {
        start: 500,
        entries: [
          did(498, 'Building'),
          marker(18, 'session_activation'),
        ],
      },
    },
  });
  const all = await byName();
  assert.equal(all['Approval wait'].workedMs, 5 * 60_000);
  assert.equal(all['Ask wait'].workedMs, 4 * 60_000);
  assert.equal(all['Crash reopen'].workedMs, 2 * 60_000);
});

test('agents list includes server clock, project attribution, and last-words view for the native block', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huskyline-native-data-'));
  folders.push(root);
  const sessions = join(root, 'sessions');
  const leadFolder = join(root, 'lead');
  const tasks = join(root, 'tasks');
  const subFolder = join(sessions, 'lead', '2030_lead');
  await mkdir(subFolder, {recursive: true});
  await writeFile(join(sessions, 'lead', '2030_lead.jsonl'), lines([header('lead', leadFolder, 120)]));
  const subs = {
    WalnutPush: {
      task: '# Target\nFix push tokens in /Users/x/walnut/app.',
      entries: [
        {type: 'model_change', timestamp: at(20), provider: 'anthropic', modelId: 'claude-opus-4-6'},
        {type: 'message', timestamp: at(18), message: {role: 'assistant', stopReason: 'toolUse', usage: {totalTokens: 12_400}, content: [{type: 'toolCall', id: 'c1', name: 'bash', arguments: {i: 'Running push tests'}}]}},
        {type: 'message', timestamp: at(17), message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'text', text: 'Found the race in token refresh.'}, {type: 'toolCall', id: 'c2', name: 'bash', arguments: {i: 'Checking iOS logs'}}]}},
      ],
    },
    OrbBilling: {
      task: '# Target\nCheck invoices in /Users/x/orb/api.',
      entries: [
        did(15, 'Editing invoice guard'),
        said(10, 'Committed the billing guard fix.'),
      ],
    },
    NativePane: {
      task: '# Target\nNative block in /Users/x/huskyline/tern/host.luau.',
      entries: [did(5, 'Writing host.luau')],
    },
    MiscCleanup: {
      task: '# Target\nTidy scratch files.',
      entries: [did(3, 'Removing temp files')],
    },
  };
  for (const [name, {task, entries}] of Object.entries(subs)) {
    await writeFile(join(subFolder, `${name}.jsonl`), lines([header(name, leadFolder, 30), {type: 'session_init', task, context: '', agent: 'task', timestamp: at(30)}, ...entries]));
  }
  const agents = createAgents({
    sessions,
    lead: leadFolder,
    areas: () => [
      {name: 'Walnut', folders: ['/Users/x/walnut'], tasks: join(tasks, 'walnut')},
      {name: 'ORB', folders: ['/Users/x/orb'], tasks: join(tasks, 'orb')},
    ],
    held: async ids => new Set(ids),
    gemini: join(leadFolder, 'gemini'),
    now: () => NOW,
  });

  const data = await agents.list();
  assert.equal(data.now, NOW);
  assert.equal(data.leadOpen, true);
  const byId = Object.fromEntries(data.agents.map(a => [a.id, a]));
  assert.equal(byId.WalnutPush.project, 'Walnut');
  assert.equal(byId.WalnutPush.model, 'Opus');
  assert.equal(byId.WalnutPush.tokens, 12_400);
  assert.equal(byId.WalnutPush.state, 'working');
  assert.equal(byId.OrbBilling.project, 'ORB');
  assert.equal(byId.OrbBilling.state, 'finished');
  assert.equal(byId.NativePane.project, 'Huskyline');
  assert.equal(byId.MiscCleanup.project, 'Other');

  const liveView = await agents.view({id: 'WalnutPush', since: 0});
  assert.equal(liveView.report, '');
  assert.ok(liveView.items.some(i => i.kind === 'said' && i.text.includes('Found the race')));

  const doneView = await agents.view({id: 'OrbBilling', since: 0});
  assert.equal(doneView.report, 'Committed the billing guard fix.');
  assert.equal(agents.chatOf('WalnutPush').chat, 'lead');
});

test('openAgentsPane opens nothing while the native pane is open, and leaves it at the tab he chose', async () => {
  const calls = [];
  const tern = {
    sessions: async () => [{shown: true, tabs: [{shown: true, blocks: [
      {id: 1, live: true, cwd: LEAD_FOLDER},
      {id: 2, live: true, program: 'huskyline.pane'},
    ]}]}],
    browser: async op => {
      calls.push(op.op);
      return {blocks: []};
    },
    focus: async id => calls.push(`focus ${id}`),
  };
  const result = await openAgentsPane({tern});
  assert.match(result.opened, /already open/);
  assert.deepEqual(calls, ['blocks']);
});

test('web page groups by project, folds finished and old failures per project newest first, and keeps recent failures open', () => {
  const el = maker(textOnly());
  const make = (id, project, state, minsAgo, extra = {}) => ({
    id, name: id, project, goal: id, doing: id, state,
    startedAt: NOW - (minsAgo + 5) * 60_000, lastAt: NOW - minsAgo * 60_000, ...extra,
  });
  const agents = [
    make('walnut-working', 'Walnut', 'working', 2),
    make('walnut-done-old', 'Walnut', 'finished', 120),
    make('walnut-done-new', 'Walnut', 'finished', 10),
    make('orb-failed-recent', 'ORB', 'failed', 60),
    make('orb-failed-old', 'ORB', 'failed', RECENT_FAILED_MS / 60_000 + 30),
    make('orb-done', 'ORB', 'finished', 30),
    make('huskyline-stuck', 'Huskyline', 'working', 20, {stuck: true}),
  ];
  const nodes = list(el, {leadOpen: true, agents}, NOW, new Set(['Walnut']));
  const headings = nodes.filter(n => n.tag === 'h2').map(n => n.textContent);
  assert.deepEqual(headings, ['ORB', 'Walnut', 'Tools']);

  const detailsNodes = nodes.filter(n => n.tag === 'details');
  assert.equal(detailsNodes.length, 2);
  // Folded items are newest first.
  const rowName = li => textsOf(li).find(Boolean);
  const [orb, walnut] = detailsNodes;
  assert.equal(orb.open, false);
  assert.equal(orb.kids[0].textContent, '1 finished today · 1 older failed');
  assert.deepEqual(orb.kids[1].kids.map(rowName), ['orb-done', 'orb-failed-old']);
  assert.equal(walnut.open, true);
  assert.equal(walnut.kids[0].textContent, '2 finished today');
  assert.deepEqual(walnut.kids[1].kids.map(rowName), ['walnut-done-new', 'walnut-done-old']);

  // Recent failure stays in the main ORB list, outside <details>.
  const topLists = nodes.filter(n => n.tag === 'ul');
  const topNames = topLists.flatMap(ul => ul.kids.map(rowName));
  assert.deepEqual(topNames, ['orb-failed-recent', 'walnut-working', 'huskyline-stuck']);
});

test('failed agents hide when taken over by a later agent or message, when marked handled, or after 4 hours', async () => {
  const {agents, byName, subFolder} = await world({
    lead: [
      receipt(60, 'PushOld', 'failed'),
      receipt(50, 'BillingOld', 'failed'),
      receipt(40, 'AloneFail', 'failed'),
      receipt(260, 'AncientFail', 'failed'),
      // Lead messages another agent to take over BillingOld's branch.
      did(30, 'Handing off billing fix', 'write', {path: 'agent://BillingHelper', content: 'Please finish task/orb-billing from BillingOld.'}),
    ],
    subs: {
      PushOld: {start: 70, task: '# Target\nFix push on task/walnut-push.', entries: [did(61, 'Testing')]},
      PushRetry: {start: 55, task: '# Target\nContinue task/walnut-push.', entries: [did(2, 'Finishing push fix')]},
      BillingOld: {start: 60, task: '# Target\nFix billing on task/orb-billing.', entries: [did(51, 'Checking')]},
      AloneFail: {start: 45, task: '# Target\nInvestigate Sentry alert.', entries: [did(41, 'Querying')]},
      Unrelated: {start: 20, task: '# Target\nUpdate README.', entries: [did(1, 'Editing')]},
      AncientFail: {start: 300, task: '# Target\nOld broken run.', entries: [did(261, 'Running')]},
    },
  });

  const before = await byName();
  // PushOld was taken over by PushRetry (same branch); BillingOld by lead's message; AncientFail is > 4h old.
  assert.equal(before['Push old'], undefined);
  assert.equal(before['Billing old'], undefined);
  assert.equal(before['Ancient fail'], undefined);
  // AloneFail was not taken over and is < 4h old.
  assert.equal(before['Alone fail']?.state, 'failed');

  // Marking AloneFail handled hides it (works by ref name too).
  const marked = await agents.markHandled({id: 'AloneFail', why: 'Fixed manually'});
  assert.equal(marked.handled, true);
  assert.equal((await byName())['Alone fail'], undefined);

  // If AloneFail is woken and fails again AFTER it was marked handled, it shows again.
  await appendFile(join(subFolder, 'AloneFail.jsonl'), lines([said(-1, '', 'error')]));
  assert.equal((await byName())['Alone fail']?.state, 'failed');
});

test('taken-over rules ignore reviewers, shared background, plain words, and keep full list for lead check', async () => {
  const {agents, byName} = await world({
    lead: [
      receipt(10, 'Builder', 'failed'),
      receipt(40, 'PushOne', 'failed'),
      receipt(30, 'Routines', 'failed'),
      receipt(300, 'OldFail', 'failed'),
    ],
    subs: {
      // 1. Reviewer started before Builder failed and mentions Builder's branch: must NOT hide Builder.
      Builder: {start: 60, task: '# Target\nBuild task/widget.', entries: [did(11, 'Coding')]},
      WidgetReview: {start: 20, task: '# Target\nReview task/widget.', entries: [did(2, 'Reviewing')]},
      // 2. Shared background mentions task/push, but later agent's own task is billing: must NOT hide PushOne.
      PushOne: {start: 50, task: '# Target\nFix task/push.', entries: [did(41, 'Pushing')]},
      BillingTwo: {start: 20, task: '# Target\nFix task/billing.', entries: [did(1, 'Billing')]},
      // 3. One-word ref "Routines" must NOT be hidden by ordinary prose "routines" in a later task.
      Routines: {start: 40, task: '# Target\nCheck cron.', entries: [did(31, 'Checking')]},
      DocsLater: {start: 10, task: '# Target\nDescribe how our routines work.', entries: [did(1, 'Writing')]},
      // 4. 5h-old failure hidden from Kim's list, but kept in full list for the lead's routine check.
      OldFail: {start: 310, task: '# Target\nOld task.', entries: [did(301, 'Running')]},
    },
  });
  const shown = await byName();
  assert.equal(shown.Builder?.state, 'failed');
  assert.equal(shown['Push one']?.state, 'failed');
  assert.equal(shown.Routines?.state, 'failed');
  assert.equal(shown['Old fail'], undefined);

  const full = Object.fromEntries((await agents.list({all: true})).agents.map(a => [a.name, a]));
  assert.equal(full['Old fail']?.state, 'failed');

  // 5. Misspelt name throws instead of returning handled: true.
  await assert.rejects(() => agents.markHandled({id: 'NoSuchAgent', why: 'done'}), /No failed agent matches/);
});

test('the chats of leads of the last days are found, closed ones too', async () => {
  const w = await world({subs: {}, batches: {pay: {brief: '# Todo\n- [ ] Pay\n', chat: [said(300, 'Done.')]}}, open: []});
  const file = join(w.root, 'sessions/lead/2030_lead.jsonl');
  await utimes(file, NOW / 1000 - 3600, NOW / 1000 - 3600);
  assert.deepEqual([await w.agents.leadFiles(NOW - 2 * 3_600_000), await w.agents.leadFiles(NOW)], [[file], []]);
});

test('who works: open chats and their agents, and apart from them an open lead\'s agents it recorded as done', async () => {
  const exit = minutes => ({type: 'custom', customType: 'session_exit', timestamp: at(minutes), data: {kind: 'normal'}});
  const asks = {type: 'message', timestamp: at(52), message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'toolCall', id: 'q', name: 'write', arguments: {path: 'agent://Main', content: 'May I release?'}}]}};
  const subs = {
    Busy: {entries: [did(1, 'Building')]}, Done: {entries: [said(50, 'Done.'), exit(43)]}, Again: {entries: [said(50, 'Done.'), exit(43), did(20, 'Looking'), said(19, 'It is so.'), exit(12)]},
    Resumed: {entries: [said(50, 'Done.'), exit(43), said(5, 'One more thing.')]}, Asked: {entries: [asks, said(50, 'I wait for the word.'), exit(43)]},
    Silent: {entries: [said(50, 'Done.'), exit(43)]}, Broken: {entries: [said(90, 'No answer', 'error'), exit(80)]},
  };
  const batch = {brief: '# Todo\n- [ ] Pay\n', chat: [said(300, 'May I release?')]};
  const w = await world({subs, lead: [...['Done', 'Again', 'Resumed', 'Asked'].map(name => receipt(49, name, 'done')), receipt(89, 'Broken', 'failed')], batches: {pay: batch}, open: ['lead', 'pay']});
  const who = await w.agents.whoWorks();
  const names = files => files.map(f => (f.file ?? f).split('/').at(-1)).sort();
  assert.deepEqual([names(who.leads), names(who.live), names(who.ended)], [['2030_lead.jsonl'], ['2030_pay.jsonl', 'Asked.jsonl', 'Broken.jsonl', 'Busy.jsonl', 'Resumed.jsonl', 'Silent.jsonl'], ['Again.jsonl', 'Done.jsonl']]);
  assert.deepEqual(who.folders.map(f => f.split('/').at(-1)).sort(), ['lead', 'pay']);
  assert.equal(await (await world({subs, open: []})).agents.whoWorks(), null, 'without a lead nobody can say');
});
