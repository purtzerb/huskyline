import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {ROOT} from '../src/util.mjs';

/** What `util.mjs` makes of these with a name of the owner's own; settings are read once, so each has a program of its own. */
const withName = (t, settings, code) => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-name-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const file = join(folder, 'config.json');
  writeFileSync(file, JSON.stringify({areas: [], ...settings}));
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import * as u from ${JSON.stringify(join(ROOT, 'src/util.mjs'))}; console.log(JSON.stringify(${code}))`], {encoding: 'utf8', env: {...process.env, HUSKYLINE_CONFIG: file}}));
};

test('the owner sees their own name for it; what others call by the old one, and what is stored, stays', t => {
  assert.deepEqual(withName(t, {appName: 'Husky'}, `[
    u.shown('Huskyline did it, in Huskyline’s way'), u.shown('Look at the app Huskyline reader'), u.shown('Open ~/huskyline'), u.storedName('husky'), u.storedName('Huskyline'), u.storedName('Garden'),
  ]`), ['Husky did it, in Husky’s way', 'Look at the app Huskyline reader', 'Open ~/huskyline', 'Huskyline', 'Huskyline', 'Garden']);
  assert.equal(withName(t, {}, `u.shown('Huskyline did it')`), 'Huskyline did it');
});

test('whichever name somebody types, a text with one of them is looked through', t => {
  const [old, other] = withName(t, {appName: 'Husky'}, `[u.underAllNames('Huskyline in the pane'), u.underAllNames('The garden')]`);
  assert.match(old, /husky/i);
  assert.equal(other, 'The garden');
});
