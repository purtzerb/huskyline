import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createIdleServers, portsOf} from '../src/idle-servers.mjs';
import {createToldLinks, linkSources} from '../src/told-links.mjs';
import {leaveNote, takeMessages, takeNotes} from '../src/talk.mjs';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const CHAT = '01a00000-0000-7000-8000-000000000001';

const world = (t, more = {}) => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-idle-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  writeFileSync(join(folder, 'package.json'), JSON.stringify({scripts: {lint: 'next dev-lint', build: 'next build', dev: 'API_KEY=hunter2 next dev -p 3004'}}));
  const w = {
    groups: [{kind: 'dev', pid: 11, tool: 'next dev', name: 'Dev server (next dev) for ORB', owner: 'chat “Subs”', folder, proven: true, chat: CHAT, listening: true, connected: false, quietSince: 0, memory: 2 * 1024 ** 3}],
    processes: [
      {pid: 10, ppid: 1, command: 'npm run dev', age: 20 * HOUR, cpu: 0, memory: 1}, {pid: 11, ppid: 10, command: 'node next dev --token hunter2', age: 20 * HOUR, cpu: 0, memory: 1},
      {pid: 12, ppid: 11, command: 'next-server (v16)', age: 20 * HOUR, cpu: 0, memory: 1}, {pid: 13, ppid: 1, command: 'node next dev', age: 20 * HOUR, cpu: 0, memory: 1},
    ],
    use: {ports: [3004], connected: false}, sessions: {10: {chat: CHAT}}, now: 20 * MINUTE, killed: [], notes: [], told: new Set(), ...more,
  };
  w.look = createIdleServers({
    groups: async () => w.groups, told: async () => w.told, list: async () => w.processes, sessions: async pids => Object.fromEntries(pids.flatMap(pid => (w.sessions[pid] ? [[pid, w.sessions[pid]]] : []))), ports: async () => w.use, wait: 0, now: () => w.now,
    note: async (chat, text) => w.notes.push([chat, text]), kill: (pid, signal) => w.killed.push([pid, signal]), over: w.over ?? (async () => false),
  });
  return w;
};

test('a chat\'s server ends after 20 idle minutes, and its chat reads how to start it again without the command\'s secrets', async t => {
  const w = world(t);
  assert.equal((await w.look()).length, 1);
  assert.deepEqual(w.killed.filter(([, signal]) => signal === 'SIGTERM').map(([pid]) => pid), [11, 12]);
  const [[chat, text]] = w.notes;
  assert.equal(chat, CHAT);
  assert.match(text, /next dev\) for ORB, port 3004\).*20 minutes/);
  assert.match(text, /heavy '\{"kind":"server".*-- npm run dev$/);
  assert.doesNotMatch(text, /hunter2/);
});

test('a server is left alone that is used, younger, not a chat\'s, or another program by now', async t => {
  const other = [{pid: 11, ppid: 1, command: 'node next dev', age: 10 * MINUTE, cpu: 0, memory: 1}];
  for (const more of [{now: 19 * MINUTE}, {use: {ports: [3004], connected: true}}, {sessions: {}}, {sessions: {10: {chat: 'another'}}}, {processes: other}, {processes: []}]) {
    const w = world(t, more);
    assert.deepEqual([await w.look(), w.killed, w.notes], [[], [], []], JSON.stringify(more).slice(0, 60));
  }
  const w = world(t);
  delete w.groups[0].chat;
  assert.deepEqual(await w.look(), []);
});

test('a small server whose link the owner has stays, a big one or one of nobody ends, and nothing when nobody can say', async t => {
  const small = {memory: 20 * 1024 ** 2};
  const run = async (group, told) => {
    const w = world(t, {told});
    Object.assign(w.groups[0], group);
    return [(await w.look()).length, w];
  };
  const [ended, w] = await run(small, new Set([3004]));
  assert.deepEqual([ended, w.killed], [0, []]);
  w.told = new Set();
  w.now += HOUR;
  assert.equal((await w.look()).length, 0, 'it is not asked about every few minutes');
  w.groups[0].memory = 2 * 1024 ** 3;
  assert.equal((await w.look()).length, 1, 'unless it has grown');
  Object.assign(w.groups[0], small);
  w.now += 6 * HOUR;
  assert.equal((await w.look()).length, 1, 'once the link is a week old it ends');
  assert.equal((await run(small, new Set([4000])))[0], 1);
  assert.equal((await run({}, null))[0], 0);
  const [big, {notes: [[, text]]}] = await run({}, new Set([3004]));
  assert.equal(big, 1);
  assert.match(text, /was given its link/);
});

test('what a test or a finished worktree left running ends after two hours, and nothing else', async t => {
  const node = '/opt/bin/node --no-warnings';
  const left = (pid, command, more = {}) => ({pid, ppid: 1, command: `${node} ${command}`, age: 3 * HOUR, cpu: 0, memory: 1, ...more});
  const w = world(t, {
    over: async folder => folder === '/w/done',
    processes: [
      left(21, '/private/var/folders/ab/cd/T/views-x/huskyline/src/server.mjs'),
      left(22, '/w/open/src/chat-keeper.mjs /private/var/folders/ab/cd/T/wbc-x/d/chat/first'),
      left(23, '/w/done/src/server.mjs'),
      left(24, '/w/open/src/server.mjs'),
      left(25, '/w/done/src/server.mjs', {age: HOUR}),
      left(26, '/w/done/src/server.mjs', {ppid: 400}),
      left(27, '/w/done/other.mjs /private/var/folders/ab/cd/T/x'),
    ],
  });
  w.groups = [];
  assert.deepEqual((await w.look()).map(e => e.pid), [21, 22, 23]);
  assert.deepEqual(w.killed, [21, 22, 23].flatMap(pid => [[pid, 'SIGTERM']]).concat([21, 22, 23].map(pid => [pid, 'SIGKILL'])));
});

test('the owner has a link to what the lead said in a week, in its chat or on a thing, and to what an open thing holds', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-told-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const now = Date.parse('2030-01-20T12:00:00Z');
  const ago = days => now - days * 24 * HOUR;
  const line = (days, role, content) => `${JSON.stringify({type: 'message', timestamp: new Date(ago(days)).toISOString(), message: {role, content}})}\n`;
  const lead = join(folder, 'lead.jsonl');
  writeFileSync(lead, [
    line(6, 'assistant', [{type: 'text', text: 'Look at http://localhost:4001/'}, {type: 'toolCall', arguments: {command: 'curl localhost:4002'}}]),
    line(8, 'assistant', [{type: 'text', text: 'http://localhost:4003/'}]), line(1, 'toolResult', [{type: 'text', text: 'http://localhost:4004/'}]),
  ].join(''));
  const closed = join(folder, 'closed.jsonl');
  writeFileSync(closed, line(2, 'assistant', 'The wall: http://localhost:4011/'));
  const idea = {at: ago(30), sections: {questions: 'Which one? http://127.0.0.1:4005/wall'}, versions: [{at: ago(1), sections: {questions: 'localhost:4012'}}], talk: [{at: ago(2), text: 'localhost:4013'}]};
  const request = {title: 'A wall', result: {at: ago(20), link: 'http://LOCALHOST:4006'}};
  const said = [{at: ago(9), text: 'localhost:4008'}, {at: ago(2), text: 'http://my-mac.local:4007 or http://0.0.0.0:4009'}, {at: new Date(ago(1)).toISOString(), text: 'http://localhost:4010/'}];
  const sources = {open: [idea, request], said, leads: [lead, closed]};
  assert.deepEqual([...await createToldLinks({sources: async () => sources, now: () => now})()].sort(), [4001, 4005, 4006, 4007, 4009, 4010, 4011]);
  assert.equal(await createToldLinks({sources: async () => null})(), null);
});

test('a link counts in a question put off or being checked, not in a finished idea; nobody can say with a damaged talk or no lead chat', () => {
  const needs = {open: ['open'], snoozed: ['snoozed'], checking: ['checking'], ready: []};
  const ideas = [{stage: 'raw', talk: ['a']}, {stage: 'live', talk: ['b']}, {stage: 'no', talk: ['c']}, {stage: 'raw', into: 'x', talk: []}];
  const given = {needs, requests: {open: ['request'], done: ['done']}, ideas, said: ['said'], leads: ['/lead']};
  assert.deepEqual(linkSources(given), {open: ['open', 'snoozed', 'checking', 'request', ideas[0]], said: ['said', 'a', 'b', 'c'], leads: ['/lead']});
  assert.deepEqual([linkSources({...given, said: null}), linkSources({...given, leads: []})], [null, null]);
  assert.deepEqual(linkSources({...given, subjects: ['awake', {sleeps: true}]}).open.at(-1), 'awake', 'what a subject shows stays while it is awake');
});

test('only a connection to its own port is use; its database is not', () => {
  const mine = 'p11\nn*:3004\n';
  assert.deepEqual(portsOf(mine, 'tcp4 0 0 127.0.0.1.51000 127.0.0.1.27017 ESTABLISHED'), {ports: [3004], connected: false});
  assert.equal(portsOf(mine, 'tcp4 0 0 127.0.0.1.3004 127.0.0.1.51001 ESTABLISHED').connected, true);
});

test('a note waits for a closed chat and is no message', async t => {
  const inbox = mkdtempSync(join(tmpdir(), 'huskyline-notes-'));
  t.after(() => rmSync(inbox, {recursive: true, force: true}));
  await leaveNote(CHAT, 'ended', inbox);
  assert.deepEqual(await takeMessages(CHAT, inbox), []);
  assert.deepEqual(await takeNotes(CHAT, inbox), ['ended']);
  assert.deepEqual(await takeNotes(CHAT, inbox), []);
});
