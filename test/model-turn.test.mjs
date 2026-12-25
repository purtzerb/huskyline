import './setup.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createTurns} from '../src/model-turn.mjs';

const later = ms => new Promise(done => setTimeout(done, ms));
const world = (t, more = {}) => {
  const folder = join(mkdtempSync(join(tmpdir(), 'turns-')), 'turns');
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const w = {folder, release: false, now: 0, most: 0, done: 0};
  w.turns = () => createTurns({folder, releasing: async () => w.release, pause: 2, waitFor: 5, ...more});
  w.work = async () => {
    w.most = Math.max(w.most, ++w.now);
    await later(40);
    w.now--;
    w.done++;
  };
  return w;
};

test('no more than four run at once, however many programs ask, and one that failed gives its place back', async t => {
  const w = world(t);
  const programs = [w.turns(), w.turns(), w.turns()];
  await Promise.all(programs.flatMap(p => [...Array.from({length: 6}, () => p.inTurn(w.work)), assert.rejects(p.inTurn(async () => { throw new Error('gone'); }), /gone/)]));
  assert.deepEqual([w.most, w.done], [4, 18]);
  assert.deepEqual(readdirSync(w.folder), []);
});

test('beside a release two go on for whoever waits, and what nobody waits for stays away', async t => {
  const w = world(t);
  w.release = true;
  const p = w.turns();
  let behind = 0;
  const quiet = p.inTurn(async () => behind++, {background: true});
  await Promise.all(Array.from({length: 6}, () => p.inTurn(w.work)));
  assert.deepEqual([w.most, w.done, behind], [2, 6, 0]);
  w.release = false;
  await quiet;
  assert.equal(behind, 1);
});

test('a place is free again when its program is gone, its number is now another program\'s, or it was held for too long', async t => {
  const gone = spawn('/usr/bin/true');
  await new Promise(done => gone.on('exit', done));
  // 1 is the Mac's own first program, which nobody here may touch.
  for (const [holder, minutes] of [[gone.pid, 0], [1, 0], [process.pid, 11]]) {
    const w = world(t);
    mkdirSync(w.folder, {recursive: true});
    for (let i = 0; i < 4; i++) {
      writeFileSync(join(w.folder, String(i)), `${holder} x`);
      utimesSync(join(w.folder, String(i)), new Date(), new Date(Date.now() - minutes * 60_000));
    }
    await w.turns().inTurn(w.work);
    assert.equal(w.done, 1, `${holder}`);
  }
});

test('one that overstayed gives back only its own place', async t => {
  const w = world(t, {tooLong: 10});
  let end;
  const slow = w.turns().inTurn(() => new Promise(done => (end = done)));
  while (!end) await later(1);
  await later(20);
  const others = Array.from({length: 4}, () => {
    const o = {};
    o.over = w.turns().inTurn(() => new Promise(done => (o.end = done)));
    return o;
  });
  while (!others.every(o => o.end)) await later(1);
  const held = readdirSync(w.folder).filter(n => /^\d$/.test(n)).length;
  end();
  await slow;
  assert.equal(readdirSync(w.folder).filter(n => /^\d$/.test(n)).length, held);
  others.forEach(o => o.end());
  await Promise.all(others.map(o => o.over));
});
