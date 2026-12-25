import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createIdleServers, portsOf} from '../src/idle-servers.mjs';
import {leaveNote, takeMessages, takeNotes} from '../src/talk.mjs';

const HOUR = 3_600_000;
const CHAT = '01a29bba-a819-7588-bbf3-1cab0cb9dc30';

const world = (t, more = {}) => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-idle-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  writeFileSync(join(folder, 'package.json'), JSON.stringify({scripts: {lint: 'next dev-lint', build: 'next build', dev: 'API_KEY=hunter2 next dev -p 3004'}}));
  const w = {
    groups: [{kind: 'dev', pid: 11, tool: 'next dev', name: 'Dev server (next dev) for ORB', owner: 'chat “Subs”', folder, proven: true, chat: CHAT, listening: true, connected: false, quietSince: 0}],
    processes: [
      {pid: 10, ppid: 1, command: 'npm run dev', age: 20 * HOUR, cpu: 0, memory: 1}, {pid: 11, ppid: 10, command: 'node next dev --token hunter2', age: 20 * HOUR, cpu: 0, memory: 1},
      {pid: 12, ppid: 11, command: 'next-server (v16)', age: 20 * HOUR, cpu: 0, memory: 1}, {pid: 13, ppid: 1, command: 'node next dev', age: 20 * HOUR, cpu: 0, memory: 1},
    ],
    use: {ports: [3004], connected: false}, sessions: {10: {chat: CHAT}}, now: 12 * HOUR, killed: [], notes: [], ...more,
  };
  w.look = createIdleServers({
    groups: async () => w.groups, list: async () => w.processes, sessions: async pids => Object.fromEntries(pids.flatMap(pid => (w.sessions[pid] ? [[pid, w.sessions[pid]]] : []))), ports: async () => w.use, wait: 0, now: () => w.now,
    note: async (chat, text) => w.notes.push([chat, text]), kill: (pid, signal) => w.killed.push([pid, signal]),
  });
  return w;
};

test('a chat\'s server ends after 12 idle hours, and its chat reads how to start it again without the command\'s secrets', async t => {
  const w = world(t);
  assert.equal((await w.look()).length, 1);
  assert.deepEqual(w.killed.filter(([, signal]) => signal === 'SIGTERM').map(([pid]) => pid), [11, 12]);
  const [[chat, text]] = w.notes;
  assert.equal(chat, CHAT);
  assert.match(text, /next dev\) for ORB, port 3004\).*12 hours/);
  assert.match(text, /heavy '\{"kind":"server".*-- npm run dev$/);
  assert.doesNotMatch(text, /hunter2/);
});

test('a server is left alone that is used, younger, not a chat\'s, or another program by now', async t => {
  const other = [{pid: 11, ppid: 1, command: 'node next dev', age: HOUR, cpu: 0, memory: 1}];
  for (const more of [{now: 11 * HOUR}, {use: {ports: [3004], connected: true}}, {sessions: {}}, {sessions: {10: {chat: 'another'}}}, {processes: other}, {processes: []}]) {
    const w = world(t, more);
    assert.deepEqual([await w.look(), w.killed, w.notes], [[], [], []], JSON.stringify(more).slice(0, 60));
  }
  const w = world(t);
  delete w.groups[0].chat;
  assert.deepEqual(await w.look(), []);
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
