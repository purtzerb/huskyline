import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

/** `GUARD_SCRIPT` names another copy to try, such as the one in use. */
const SCRIPT = process.env.GUARD_SCRIPT ?? ['extras', 'share/extra'].map(f => join(import.meta.dirname, '..', f, 'runaway-guard/runaway-guard.sh')).find(existsSync);

/** Runs the guard with a `top` that finds one huge process and a `ps` that says whose it is and whether it is there. */
const guard = (t, pid, {uid = 501, stays = false, more = {}, program = '/usr/libexec/hog', command = program} = {}) => {
  const folder = mkdtempSync(join(tmpdir(), 'guard-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const tool = (name, body) => {
    writeFileSync(join(folder, name), `#!/bin/sh\n${body}\n`, {mode: 0o700});
    return join(folder, name);
  };
  const env = {
    ...process.env, ...more, MAX_CHILDREN: '100000', SWAP_WARN_GB: '100000', GUARD_LOG: join(folder, 'log'), GUARD_NOTIFY: '/usr/bin/true',
    GUARD_TOP: tool('top', `echo header; echo "${pid} 50G hog"`),
    GUARD_PS: tool('ps', `case "$*" in
      *uid=*) echo ${uid} ;;
      *stat=\\ -p*) ${stays ? 'echo R' : `/bin/ps -o stat= -p ${pid}`} ;;
      *comm=*) echo '${program}' ;;
      *command=*) echo '${command}' ;;
    esac`),
  };
  Object.assign(env, more.GUARD_NOTIFY && {GUARD_NOTIFY: more.GUARD_NOTIFY});
  return () => {
    execFileSync('/bin/bash', [SCRIPT], {env});
    return existsSync(env.GUARD_LOG) ? readFileSync(env.GUARD_LOG, 'utf8').trim().split('\n').map(line => line.slice(20)) : [];
  };
};
const hog = t => {
  const child = spawn('/bin/sleep', ['60']);
  t.after(() => child.kill('SIGKILL'));
  return child;
};
// An older guard does not take other tools, and would look at this Mac and act on it.
const skip = !readFileSync(SCRIPT, 'utf8').includes('GUARD_TOP');

test('a huge process is killed, and said to be only when it is gone', {skip}, async t => {
  const child = hog(t);
  const ended = new Promise(done => child.on('exit', (code, signal) => done(signal)));
  assert.deepEqual(guard(t, child.pid)(), [`Killed ${child.pid} using 50G: /usr/libexec/hog`]);
  assert.equal(await ended, 'SIGTERM');
});

test('one owned by root is never tried, and said once an hour', {skip}, t => {
  const child = hog(t);
  const run = guard(t, child.pid, {uid: 0});
  run();
  assert.deepEqual(run(), [`Could not stop ${child.pid} using 50G: /usr/libexec/hog`]);
  assert.equal(child.kill(0), true);
  assert.equal(child.signalCode, null);
});

test('one that survives the kill is not said to be killed, and said once an hour', {skip}, t => {
  const run = guard(t, 999_999, {stays: true});
  run();
  assert.deepEqual(run(), ['Could not stop 999999 using 50G: /usr/libexec/hog']);
});

test('a healthy simulator stays, a storm of processes does not, and a simulator far beyond its size goes too', {skip}, t => {
  const folder = mkdtempSync(join(tmpdir(), 'guard-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const commands = {999_101: 'launchd_sim /x/CoreSimulator/Devices/A/data', 999_102: 'node storm.js', 999_103: 'launchd_sim /x/CoreSimulator/Devices/B/data'};
  const list = [[999_101, 302], [999_102, 301], [999_103, 601]].flatMap(([pid, n]) => Array.from({length: n}, () => `${pid} S`)).join('\n');
  writeFileSync(join(folder, 'list'), list);
  writeFileSync(join(folder, 'ps'), `#!/bin/sh\ncase "$*" in\n  *ppid=,stat=*) cat ${folder}/list ;;\n  *uid=*) echo 501 ;;\n${Object.entries(commands).map(([pid, c]) => `  *command=*${pid}) echo "${c}" ;;`).join('\n')}\nesac\n`, {mode: 0o700});
  writeFileSync(join(folder, 'top'), '#!/bin/sh\n', {mode: 0o700});
  execFileSync('/bin/bash', [SCRIPT], {env: {...process.env, DRY: '1', SWAP_WARN_GB: '100000', GUARD_LOG: join(folder, 'log'), GUARD_NOTIFY: '/usr/bin/true', GUARD_PS: join(folder, 'ps'), GUARD_TOP: join(folder, 'top')}});
  const said = readFileSync(join(folder, 'log'), 'utf8').match(/Would stop \d+ with \d+/g).sort();
  assert.deepEqual(said, ['Would stop 999102 with 301', 'Would stop 999103 with 601']);
});
