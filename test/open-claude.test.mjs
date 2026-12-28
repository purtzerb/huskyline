import './setup.mjs';
import assert from 'node:assert/strict';
import {chmodSync, mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {openClaude} from '../src/claude-chats.mjs';

test('the open chats of Claude count with their agents, and one that cannot be read is an error, not a closed one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'open-claude-'));
  assert.deepEqual(await openClaude({root}), {live: [], folders: []});
  for (const folder of ['sessions', 'projects/p/open/subagents', 'projects/p/closed/subagents']) mkdirSync(join(root, folder), {recursive: true});
  for (const file of ['projects/p/open.jsonl', 'projects/p/open/subagents/a.jsonl', 'projects/p/closed.jsonl']) writeFileSync(join(root, file), '{}\n');
  writeFileSync(join(root, 'sessions/1.json'), JSON.stringify({sessionId: 'open', pid: process.pid, cwd: '/x'}));
  writeFileSync(join(root, 'sessions/2.json'), JSON.stringify({sessionId: 'closed', pid: 99999999, cwd: '/y'}));
  assert.deepEqual(await openClaude({root}), {live: ['open.jsonl', 'open/subagents/a.jsonl'].map(f => join(root, 'projects/p', f)), folders: ['/x']});
  chmodSync(join(root, 'projects/p/open'), 0);
  await assert.rejects(openClaude({root}), /EACCES/);
  chmodSync(join(root, 'projects/p/open'), 0o700);
  writeFileSync(join(root, 'sessions/3.json'), '{"sessionId":');
  await assert.rejects(openClaude({root}), /JSON/);
});
