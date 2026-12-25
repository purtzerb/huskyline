import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {openBudget} from '../src/budget.mjs';

const spend = dollars => async () => ({usage: {dollars}});

test('what several programs spend at once adds up, and each sees what the others spent', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'budget-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  // Left behind by one that was killed.
  mkdirSync(join(folder, 'spending.json.lock'));
  utimesSync(join(folder, 'spending.json.lock'), new Date(), new Date(Date.now() - 60_000));
  const open = () => openBudget({folder, limits: {run: 10, day: 10}, perCall: 1});
  const [a, b] = [await open(), await open()];
  await Promise.all([a(spend(4)), b(spend(3)), a(spend(1)), b(spend(1))]);
  assert.equal(JSON.parse(readFileSync(join(folder, 'spending.json'))).dollars, 9);
  assert.deepEqual(readdirSync(folder), ['spending.json']);
  await a(spend(1));
  await assert.rejects(b(spend(1)).then(() => b(spend(1))), /\$10 per day was reached/);
});
