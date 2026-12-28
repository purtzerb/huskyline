import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {runFar, secretsIn} from '../src/far.mjs';
import {heavyIn} from '../src/heavy-words.mjs';

/** A repo with one commit, and an `ssh` that does what `answer` says and notes what it was sent. */
const world = (t, {files = {}, answer = 'exit 255'} = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'far-test-'));
  const [cwd, bin] = [join(root, 'repo'), join(root, 'bin')];
  for (const folder of [cwd, bin]) mkdirSync(folder);
  writeFileSync(join(bin, 'ssh'), `#!/bin/bash\nfor script; do :; done\nprintf '%s\\n' "$script" >> ${root}/scripts\n${answer}\n`);
  chmodSync(join(bin, 'ssh'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => {
    process.env.PATH = path;
    rmSync(root, {recursive: true, force: true});
  });
  for (const [name, text] of Object.entries({'package.json': '{}', 'package-lock.json': '{}', '.gitignore': '.env\n', ...files})) writeFileSync(join(cwd, name), text);
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {encoding: 'utf8'}).trim();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'one');
  const said = [];
  const here = [];
  const far = (more = {}) => runFar({what: 'tests', command: ['npx', 'jest'], cwd, say: text => said.push(text), here: async job => (here.push(job), 7), ...more});
  return {root, cwd, git, said, here, far, scripts: () => readFileSync(join(root, 'scripts'), 'utf8')};
};
/** Built here, so that this file holds nothing that looks like a login. */
const login = host => `mongodb+srv://app:${'Zq8'.repeat(4)}@${host}`;
/** Says that it is switched on, then takes what it is sent as the container would. */
const takes = code => `case "$script" in *'image inspect'*) echo ok; exit 0;; esac\nhead -c "$(printf '%s' "$script" | grep -oE "'husky-tests' '[0-9]+'" | grep -oE '[0-9]+')" > "$(dirname "$0")/../sent.tar"\nexit ${code}`;

test('without the other machine it says so and runs here, in the queue', async t => {
  const {far, here, said, cwd} = world(t);
  assert.equal(await far(), 7);
  assert.deepEqual(here, [{kind: 'suite', what: 'tests', command: ['npx', 'jest'], cwd}]);
  assert.match(said.join('\n'), /on this Mac instead: \S+ does not answer/);
});

test('switched off there, it runs here as well', async t => {
  const {far, said} = world(t, {answer: 'exit 0'});
  assert.equal(await far(), 7);
  assert.match(said.join('\n'), /switched off/);
});

test('it never runs another state here than the one that was asked for', async t => {
  const {far, git, cwd, here} = world(t);
  const first = git('rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'new.js'), '1');
  await assert.rejects(far(), /new\.js/);
  git('add', '-A');
  git('commit', '-qm', 'two');
  await assert.rejects(far({commit: first}), /would test something else/);
  assert.equal(here.length, 0);
});

test('the exit code comes back, and only what is committed is sent, without a document that holds a login', async t => {
  const {far, root, cwd, said} = world(t, {files: {'a.js': '1', 'README.md': login('real.mongodb.net')}, answer: takes(3)});
  writeFileSync(join(cwd, '.env'), 'x');
  assert.equal(await far(), 3);
  assert.deepEqual(execFileSync('tar', ['-tf', join(root, 'sent.tar')], {encoding: 'utf8'}).trim().split('\n'), ['.gitignore', 'a.js', 'package-lock.json', 'package.json']);
  assert.match(said.join('\n'), /README\.md/);
});

test('code with a login in it is not sent at all, and one for a made-up host is none', async t => {
  const {far, root, cwd, git} = world(t, {files: {'a.js': login('real.mongodb.net'), 'b.js': `${login('cluster0.example.net')} ${login('localhost')}`}, answer: takes(0)});
  await assert.rejects(far(), /a\.js/);
  assert.equal(existsSync(join(root, 'sent.tar')), false);
  const [found, ...rest] = await secretsIn(cwd, git('rev-parse', 'HEAD'));
  assert.equal(found.path, 'a.js');
  assert.equal(rest.length, 0);
  assert.deepEqual(await secretsIn(cwd, git('rev-parse', 'HEAD'), found.prints), []);
});

test('the container has no network, no rights and nothing of the machine', async t => {
  const {far, scripts} = world(t, {answer: takes(0)});
  assert.equal(await far({command: ['RELEASE_TESTS=1', 'npx', 'jest', '-t', "it's"]}), 0);
  const made = scripts();
  for (const must of ["'--network' 'none'", "'--read-only'", "'--cap-drop' 'ALL'", "'--cpu-shares' '2'", ":ro'"]) assert.ok(made.includes(must), must);
  assert.ok(made.includes("'env' 'RELEASE_TESTS=1' 'npx' 'jest' '-t' 'it'\\''s'"));
  assert.doesNotMatch(made, /docker\.sock|--privileged|--env-file|'-p'|--gpus/);
});

test('a whole suite sent there needs no turn on this Mac', () => {
  assert.deepEqual(heavyIn(`node src/cli.mjs far '{"what":"x"}' -- npx jest`), []);
  assert.equal(heavyIn('npx jest').length, 1);
});
