import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';

// Keeps the tests' process records out of the real Simdeck's.
const base = realpathSync(mkdtempSync(join(tmpdir(), 'simdeck-services-')));
process.env.HOME = base;
const {Services, answers, parseServices} = await import('../src/services.mjs');
after(() => rmSync(base, {recursive: true}));

const freePort = () =>
  new Promise(done => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const {port} = s.address();
      s.close(() => done(port));
    });
  });
const serve = port => `node -e "require('http').createServer((q,r)=>r.end('ok')).listen(${port},'127.0.0.1');console.log('up')"`;
const until = async check => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return true;
    await new Promise(r => setTimeout(r, 50));
  }
  return false;
};
const make = (root = base, onStopped = () => {}) => new Services({root, onLine: () => {}, onStopped});
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);

test('waits for each service in order, then stops only what it started', async () => {
  const port = await freePort();
  const services = make();
  const problems = await services.start(
    parseServices([
      {name: 'setup', run: 'echo ready > setup.txt'},
      {name: 'api', run: `test -f setup.txt && ${serve(port)}`, ready: `http://127.0.0.1:${port}`},
    ]),
  );
  assert.deepEqual(problems, {});
  assert.deepEqual(services.status, {setup: 'done', api: 'running'});

  const second = make();
  await second.start(parseServices([{name: 'api', run: 'exit 1', ready: port}]));
  assert.equal(second.status.api, 'already running');
  second.stop();
  assert.ok(await answers(port), 'a service someone else started must survive');

  services.stop();
  assert.ok(await until(async () => !(await answers(port))), 'its own service must end');
});

test('a failed service reports its own words and holds back the ones after it', async () => {
  const services = make();
  const problems = await services.start(
    parseServices([
      {name: 'db', run: 'echo "disk is full" >&2; exit 3'},
      {name: 'api', run: 'touch never.txt'},
    ]),
  );
  assert.match(problems.db, /code 3[\s\S]*disk is full/);
  assert.ok(!existsSync(join(base, 'never.txt')));
});

test('tells when a running service dies', async () => {
  const port = await freePort();
  const stopped = [];
  const services = make(base, name => stopped.push(name));
  const dies = `node -e "require('net').createServer().listen(${port},'127.0.0.1');setTimeout(()=>process.exit(1),1200)"`;
  await services.start(parseServices([{name: 'api', run: dies, ready: port}]));
  assert.ok(await until(() => stopped.length));
  assert.deepEqual([stopped, services.status.api], [['api'], 'stopped']);
});

test('refuses a port that another project holds', async () => {
  const [mine, other] = ['mine', 'other'].map(n => join(base, n));
  for (const dir of [mine, other]) {
    mkdirSync(dir);
    git(dir, 'init', '-q');
  }
  const port = await freePort();
  const theirs = make(other);
  await theirs.start(parseServices([{name: 'api', run: serve(port), ready: port}]));
  const problems = await make(mine).start(parseServices([{name: 'api', run: 'true', ready: port}]));
  theirs.stop();
  assert.match(problems.api, /taken by another project in .*other/);
});

test('a worktree borrows ignored files and sibling folders from the main checkout', async () => {
  const main = join(base, 'code/app');
  mkdirSync(main, {recursive: true});
  mkdirSync(join(base, 'code/api'));
  writeFileSync(join(main, '.gitignore'), '.env.local');
  git(main, 'init', '-q');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'x');
  writeFileSync(join(main, '.env.local'), 'A=1');
  const lane = join(base, 'lanes/one');
  git(main, 'worktree', 'add', '-q', lane);
  const problems = await make(lane).start(
    parseServices([
      {name: 'env', run: 'true', worktreeFiles: ['.env.local']},
      {name: 'api', run: 'pwd > where.txt', cwd: '../api'},
    ]),
  );
  assert.deepEqual(problems, {});
  assert.equal(readFileSync(join(lane, '.env.local'), 'utf8'), 'A=1');
  assert.equal(readFileSync(join(base, 'code/api/where.txt'), 'utf8').trim(), join(base, 'code/api'));
});

test('a mistake in the settings is explained', () => {
  assert.throws(() => parseServices([{name: 'api', comand: 'x'}]), /comand[\s\S]*Example/);
});
