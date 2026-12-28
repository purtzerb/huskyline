import './setup.mjs';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {connectedTo} from '../src/leftovers.mjs';
import {clearTemp, openNow} from '../src/tidy-temp.mjs';
import {runWhole} from '../src/util.mjs';

const DAY = 86_400_000;

test('of the temporary folder only what is known, old and open nowhere goes, and nothing a link leads to', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'temp-'));
  const kept = mkdtempSync(join(tmpdir(), 'kept-'));
  writeFileSync(join(kept, 'mine.txt'), 'x');
  const put = (path, days) => {
    const file = join(folder, path);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, 'x');
    const at = new Date(Date.now() - days * DAY);
    for (let one = file; one !== folder; one = dirname(one)) utimesSync(one, at, at);
  };
  for (const name of ['wbp-abc123/a', 'wbp-abc124/open', 'letter-abc123/a', 'tmp123.apk']) put(name, 3);
  put('jest_dx/jest-transform-cache-old/a/b', 1);
  put('wbp-abc125/a', 1);
  put('wbp-abc126/old', 3);
  writeFileSync(join(folder, 'wbp-abc126/new'), 'x');
  put('jest_dx/jest-transform-cache-new/a/b', 0);
  symlinkSync(kept, join(folder, 'wbp-abc127'));
  const open = async () => `n${join(folder, 'wbp-abc124/open')}\n`;
  assert.deepEqual(await clearTemp({folder, open: async () => null}), {removed: 0, gb: 0}, 'nothing goes when nobody can say what is open');
  assert.equal((await clearTemp({folder, open, now: Date.now()})).removed, 3);
  assert.deepEqual(readdirSync(folder).sort(), ['jest_dx', 'letter-abc123', 'wbp-abc124', 'wbp-abc125', 'wbp-abc126', 'wbp-abc127']);
  assert.deepEqual(readdirSync(join(folder, 'jest_dx')), ['jest-transform-cache-new']);
  assert.equal((await clearTemp({folder, all: true, open, now: Date.now()})).removed, 1, 'in a folder of our own any name goes');
  assert.ok(!existsSync(join(folder, 'letter-abc123')));
  await clearTemp({folder, open, now: Date.now() + 9 * DAY});
  assert.ok(existsSync(join(kept, 'mine.txt')), 'a link goes, not what it leads to');
});

test('a listing of what is open counts only when whole', async () => {
  const mine = `p1\nn/a\np${process.pid}\nn/b\n`;
  assert.equal(await openNow(async () => ({code: 1, out: mine})), mine, 'it answers 1 over a single thing it may not see');
  assert.equal(await openNow(async () => ({code: 0, out: 'p1\nn/a\n'})), null, 'this very process is missing');
  assert.equal(await openNow(async () => ({code: 2, out: mine})), null);
  assert.equal(await openNow(async () => Promise.reject(new Error('cut short'))), null);
  await assert.rejects(runWhole('/bin/sh', ['-c', 'echo a; kill -9 $$']), /cut short/);
  await assert.rejects(runWhole('/bin/sh', ['-c', 'echo a; sh -c "kill -9 \\$\\$"']), /cut short/, 'also when a shell in between tells of it');
  await assert.rejects(runWhole('/bin/sleep', ['5'], {timeout: 50}), /cut short/);
});

test('whether somebody is connected: only lsof\'s own "none" is a no', async () => {
  const answer = given => connectedTo(1, async () => given);
  assert.equal(await answer({code: 1, out: '', err: ''}), false);
  assert.equal(await answer({code: 0, out: '1\n', err: ''}), true);
  assert.equal(await answer({code: 1, out: '', err: 'lsof: no memory'}), true);
  assert.equal(await connectedTo(1, async () => Promise.reject(new Error('cut short'))), true);
});
