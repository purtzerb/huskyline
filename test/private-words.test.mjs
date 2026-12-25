// Before the setup below changes where settings are looked for: the words are those of whoever runs this.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {scan, wordsIn} from '../src/private-scan.mjs';

const ROOT = join(import.meta.dirname, '..');
const LIST = process.env.HUSKYLINE_PRIVATE_WORDS ?? join(process.env.HUSKYLINE_HOME ?? join(homedir(), '.config/huskyline'), 'private-words.txt');
// Somebody who keeps their settings beside the code has a private repository, where such words belong.
const skip = existsSync(join(ROOT, 'config.json')) ? 'the settings are in this repository, so it is a private one' : !existsSync(join(ROOT, '.git')) ? 'this is no git repository' : false;

test('nothing in this repository holds a word of your private list, somebody\'s folder, address or key', {skip}, () => {
  const words = existsSync(LIST) ? wordsIn(readFileSync(LIST, 'utf8')) : [];
  const files = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], {encoding: 'utf8'}).split('\0').filter(f => f && existsSync(join(ROOT, f)));
  // Made-up addresses and keys that somebody looked at.
  const looked = JSON.parse(readFileSync(join(ROOT, 'test/fixtures/looked-at.json'), 'utf8'));
  looked['test/fixtures/looked-at.json'] = Object.values(looked).flat();
  const hits = files.flatMap(f => [...scan(f, words), ...scan(readFileSync(join(ROOT, f), 'utf8'), words, {fine: looked[f]})].map(h => `${f}:${h.line} ${h.kind}`));
  assert.deepEqual(hits, []);
});

test('a private word is found alone, in a name and in capitals, and not inside another word', () => {
  const found = text => scan(text, ['acme', 'Kim', 'Blue Door']).map(h => h.found);
  assert.deepEqual(['see acme.', 'acme-web', 'ACME_KEY', 'theAcmeShop', 'acmeBilling', 'ask Kim', 'at Blue Door'].map(t => found(t).length), [1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(['pacmen', 'skim it', 'Kimono', 'a blue door'].flatMap(found), ['blue door']);
});

test('folders, addresses and keys are found by their shape, and those made for examples are not', () => {
  const key = `sk-ant-${'a1'.repeat(15)}`;
  const text = ['/Users/somebody/x', 'bob@company.io', '10.1.2.3', key].join('\n');
  assert.deepEqual(scan(text, []).map(h => [h.line, h.kind]), [[1, 'a home folder'], [2, 'a mail address'], [3, 'an address of a machine'], [4, 'a key']]);
  assert.deepEqual(scan('/Users/kim/x kim@example.com 127.0.0.1 203.0.113.7 git@github.com:org/repo', []), []);
  assert.deepEqual(scan('10.1.2.3', [], {fine: ['10.1.2.3']}), [], 'what was looked at may stay');
  for (const made of [key, ['sk', 'live', '0123456789abcdef'].join('_'), ['ghp', 'a1'.repeat(18)].join('_')]) assert.equal(scan(`x ${made}`, [], {fine: [made]})[0]?.kind, 'a key', 'a key never may');
});
