import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {clearBuilds} from '../src/tidy-builds.mjs';

const DAY = 86_400_000;
const LATER = Date.now() + 3 * DAY;

const makeRoot = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'builds-')));
  const put = (...paths) => {
    for (const path of paths) {
      mkdirSync(dirname(join(root, path)), {recursive: true});
      writeFileSync(join(root, path), 'x');
    }
  };
  const has = path => existsSync(join(root, path));
  const clear = more => clearBuilds({roots: [root], open: async () => 'n/elsewhere\n', free: async () => 100, now: LATER, ...more});
  return {root, put, has, clear};
};

test('a folder left alone for two days loses only what installing and building make again', async () => {
  const {root, put, has, clear} = makeRoot();
  const goes = ['job/node_modules/a/b.js', 'job/.next/x', 'job/ios/build/dd/Build/Intermediates.noindex/x', 'job/ios/build/dd/ModuleCache.noindex/x', 'job/android/app/build/intermediates/x', 'job/android/build/generated/x', 'job/android/.gradle/x', 'job/app/node_modules/x', 'job/android/app/.cxx/x', 'job/runs/1/code/node_modules/x', 'job/runs/1/tmp/jest_dx/x', 'job/rust/target/x'];
  const stays = ['job/package.json', 'job/src/new.js', 'job/runs/1/answer.md', 'job/runs/1/code/package.json', 'job/rust/Cargo.toml', 'job/build/mine.txt', 'job/target/mine.txt', 'job/loose/node_modules/mine.txt', 'job/app/package.json', 'job/android/app/build/outputs/apk/release/app-release.apk', 'job/android/app/build/outputs/mapping/release/mapping.txt', 'job/android/app/build/reports/tests.html', 'job/ios/build/Logs/Test/run.xcresult/x', 'job/ios/build/dd/Build/Products/App.app/x', 'job/lib/android/build/intermediates/apk/app.apk'];
  put(...goes, ...stays);

  await clear({now: Date.now()});
  assert.ok(goes.every(has), 'nothing goes while the folder is fresh');
  await clear({open: async () => null});
  assert.ok(goes.every(has), 'nothing goes when nobody can say what is open');
  await clear({open: async () => `n${join(root, 'job/src/new.js')}\n`});
  assert.ok(goes.every(has), 'nothing goes from a folder in use');
  assert.equal((await clear({dry: true})).removed.length, goes.length);
  assert.ok(goes.every(has), 'a dry run removes nothing');

  assert.deepEqual((await clear()).problems, []);
  assert.deepEqual(goes.filter(has), []);
  assert.deepEqual(stays.filter(path => !has(path)), []);
});

test('on a tight disk it stops once deleting takes room, and goes on while it gives room', async () => {
  const {put, has, clear} = makeRoot();
  const jobs = ['a', 'b', 'c'];
  put(...jobs.flatMap(job => [`${job}/package.json`, `${job}/node_modules/x`]));
  const left = () => jobs.filter(job => has(`${job}/node_modules`)).length;

  const falling = [16, 16, 13];
  const {problems} = await clear({free: async () => falling.shift()});
  assert.deepEqual([left(), problems.length], [2, 1]);
  await clear({free: async () => 16});
  assert.equal(left(), 0);
});

test('nothing goes while a folder that may borrow cannot be seen', async () => {
  const {root, put, has} = makeRoot();
  put('job/package.json', 'job/node_modules/x');
  symlinkSync('/nowhere/at/all', `${root}-away`);
  const {problems} = await clearBuilds({roots: [`${root}-away`, root], open: async () => 'n/elsewhere\n', free: async () => 100, now: LATER});
  assert.equal(problems.length, 1);
  assert.ok(has('job/node_modules/x'));
});

test('packages that somebody still needs stay', async () => {
  const {root, put, has, clear} = makeRoot();
  const jobs = ['lender', 'idle-lender', 'kept', 'edited', 'tracked', 'plain'];
  put(...jobs.flatMap(job => [`${job}/package.json`, `${job}/node_modules/a/x`]), 'busy/now.txt', 'idle/old.txt', 'edited/node_modules/@me/lib/.git/HEAD');
  symlinkSync('../lender/node_modules', join(root, 'busy/node_modules'));
  symlinkSync('../idle-lender/node_modules', join(root, 'idle/node_modules'));
  utimesSync(join(root, 'busy/now.txt'), new Date(LATER), new Date(LATER));
  writeFileSync(join(root, '.keep'), 'kept\n');
  execFileSync('git', ['init', '-q', join(root, 'tracked')]);
  execFileSync('git', ['-C', join(root, 'tracked'), 'add', '-f', '.']);

  await clear();
  assert.deepEqual(jobs.filter(job => has(`${job}/node_modules/a/x`)), ['lender', 'kept', 'edited', 'tracked']);
});
