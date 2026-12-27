import './setup.mjs';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {FEATURES, ROOT} from '../src/util.mjs';

const freePort = () => new Promise(done => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(() => done(port));
  });
});

/** All that a project in `config.json` can have, under a home of its own. */
const CONFIG = {me: {name: 'Kim'}, features: Object.fromEntries(Object.keys(FEATURES).map(f => [f, true])), nightTests: {repo: 'server', branch: 'staging', script: 'slow.sh', what: 'the slow tests'}, areas: [
  {
    name: 'Walnut', todo: '~/walnut/todo.txt', addTo: 'NOW', tasks: '~/.cache/walnut-tasks', guide: '~/walnut/AGENTS.md', folders: ['~/walnut'], repos: ['~/walnut/app', '~/walnut/server'], extraRepos: ['~/walnut/web'],
    sentry: {org: 'o', projects: ['app', 'api']}, tidy: {copies: true, testRuns: ['~/.maestro/tests']}, switches: {repo: 'server', file: 'shared/flags.ts'},
    branches: [{name: 'App', repo: '~/walnut/app', live: 'origin/main', next: 'origin/staging'}, {name: 'Website and API', repo: '~/walnut/server', live: 'origin/master', next: 'origin/staging'}],
  },
  {
    name: 'ORB', folders: ['~/orb'], repos: ['~/orb/rails'], liveUnknown: ['~/orb/rails'],
    watch: {slack: {address: 'arlo@example.com', channels: [{id: 'C1', name: 'alerts', kind: 'alerts'}]}, vercel: {project: 'admin', scope: 't'}, posthog: {project: 1, environment: 'production'}, ignore: [{text: 'x', why: 'y'}]},
  },
]};

test('the server starts as `huskyline restart` starts it, with all it does by itself, and stays up', {timeout: 60_000}, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'huskyline-start-')));
  const data = join(home, 'data');
  mkdirSync(data);
  // Only a repo that is there gets on the server's list.
  for (const repo of CONFIG.areas.flatMap(a => [...a.repos, ...(a.extraRepos ?? [])])) mkdirSync(repo.replace('~', home), {recursive: true});
  writeFileSync(join(home, 'walnut/todo.txt'), '==== NOW ====\n1. -[] One\n');
  writeFileSync(join(home, 'config.json'), JSON.stringify(CONFIG));
  const env = {
    PATH: process.env.PATH, HOME: home, USER: 'test', NODE_OPTIONS: `--import ${join(ROOT, 'test/helpers/no-programs.mjs')}`,
    HUSKYLINE_PORT: String(await freePort()), HUSKYLINE_DATA: data, HUSKYLINE_CONFIG: join(home, 'config.json'), HUSKYLINE_TASKS: join(home, 'tasks'), HUSKYLINE_LEAD: join(home, 'lead'), HUSKYLINE_TERN: '/usr/bin/false', HUSKYLINE_ROUTINES: 'on',
  };
  const log = () => readFileSync(join(data, 'server.log'), 'utf8');
  const huskyline = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, [join(ROOT, 'src/cli.mjs'), ...args], {env, cwd: home, timeout: 30_000}).catch(error => {
    throw new Error(`${error.stderr}\n${log()}`);
  })).stdout);
  let pid;
  t.after(() => {
    if (pid) process.kill(pid, 'SIGKILL');
    rmSync(home, {recursive: true, force: true, maxRetries: 5});
  });

  assert.deepEqual(await huskyline('restart'), {restarted: true});
  // Not through `huskyline`, which would start another one in place of one that went down.
  const ask = async method => {
    const res = await fetch(`http://127.0.0.1:${env.HUSKYLINE_PORT}/api/${method}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'}).catch(error => {
      throw new Error(`The server went down again (${error.cause?.code}):\n${log()}`);
    });
    return res.json();
  };
  ({pid} = await ask('version'));
  // What it does by itself begins once it listens, some of it only after the first measuring.
  await new Promise(done => setTimeout(done, 2000));
  assert.equal((await ask('version')).pid, pid, 'still the same one');
  assert.deepEqual((await ask('projects')).map(p => p.name), ['Walnut', 'ORB']);
  assert.deepEqual((await ask('workView')).todos, [{area: 'Walnut', open: 1}]);
  const {step, tabs} = await ask('tabStarts');
  assert.deepEqual([step, Object.values(tabs).filter(Boolean)], ['done', []], 'who was set up before is offered nothing to try');
  assert.match((await ask('firstRun')).error, /lead/, 'what was found has names in it');
  assert.doesNotMatch(log(), /(?:Type|Reference|Syntax)Error|is not (?:a function|defined|iterable)|Cannot read|must be of type/);
});
