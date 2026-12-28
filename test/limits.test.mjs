import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {diskLine} from '../src/brief.mjs';
import {limitLines, limitProblems, measure, MEASURE_EVERY, readShares} from '../src/limits.mjs';

const world = (gb, disk = {now: 300, room: 400}) => {
  const folder = mkdtempSync(join(tmpdir(), 'limits-'));
  let measured = 0;
  const look = now => measure({
    folder, now, limits: {agents: 150, phones: 40, caches: 40, free: 150}, disk: async () => disk,
    things: async () => (measured++, {agents: new Map([['/x/a', 'a'], ['/x/b', 'b']]), phones: new Map([['/p', 'garden-x']]), caches: new Map()}),
    sizes: async paths => paths.map(path => ({path, gb: gb[path]})),
  });
  return {folder, look, times: () => measured};
};

test('over a limit the lead hears the name and size of what is largest, and nothing else happens', async () => {
  const {folder, look, times} = world({'/x/a': 20, '/x/b': 140.04, '/p': 39}, {now: 60, room: 90});
  await look(MEASURE_EVERY);
  const state = await readShares(folder);
  assert.deepEqual(limitLines(state).map(l => [l.used, l.over]), [[160, true], [39, false], [0, false]]);
  const [over, free, ...more] = limitProblems(state);
  assert.match(`${over.text} ${over.action}`, /up to 160 GB, and the limit is 150.*Nothing is deleted.*b 140 GB, a 20 GB/);
  assert.deepEqual([free.key, more], ['free', []]);
  await look(1.5 * MEASURE_EVERY);
  assert.equal(times(), 1, 'it is measured a few times a day only');
  await look(2 * MEASURE_EVERY);
  assert.equal(times(), 2);
});

test('the morning report says in one line what is free, what agents take and what went', () => {
  const shares = {free: 211.4, agents: 96, phones: 38.6, caches: 40, short: false};
  const line = diskLine(shares, {lately: [{builds: 1}, {builds: 2}]});
  assert.equal(line.text, 'Disk: 211 GB free; agents take up to 96 GB, their test phones 39, caches 40');
  assert.equal(line.meta, 'Packages and builds of finished agents went in 3 folders in the last day');
  assert.equal(diskLine(shares, null).meta, 'Nothing of finished agents had to go in the last day');
});
