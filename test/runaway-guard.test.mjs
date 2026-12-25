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

test('a dry run and a name that is kept stop nothing', {skip}, t => {
  const child = hog(t);
  assert.deepEqual(guard(t, child.pid, {more: {DRY: '1'}})(), [`Would stop ${child.pid} using 50G: /usr/libexec/hog`]);
  assert.deepEqual(guard(t, child.pid, {more: {KEEP: 'ollama|hog'}})(), []);
  assert.equal(child.kill(0), true);
  assert.equal(child.signalCode, null);
});

test('macOS itself and what is kept are known by the whole name, however long', {skip}, t => {
  const child = hog(t);
  const said = given => guard(t, child.pid, given)();
  assert.deepEqual(said({program: '/System/Library/Virtualization.framework/XPCServices/com.apple.Virtualization.VirtualMachine'}), []);
  assert.deepEqual(said({program: '/Applications/LM Studio.app/Contents/MacOS/LM Studio', more: {KEEP: 'ollama|LM Studio'}}), []);
  assert.deepEqual(said({program: '/opt/bin/python3', command: 'python3 serve-model.py', more: {KEEP: 'serve-model'}}), []);
  for (const program of ['/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless', '/Applications/Docker.app/Contents/MacOS/com.docker.virtualization']) assert.deepEqual(said({program}), [], program);
  assert.equal(said({program: '/Applications/Docker.app/Contents/MacOS/com.docker.hog', more: {DRY: '1'}}).length, 1, 'Docker is not the Dock');
  assert.equal(child.kill(0), true);
});

test('the command of a program is shown and never run', {skip}, t => {
  const folder = mkdtempSync(join(tmpdir(), 'guard-said-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  // The real osascript, which only gives the words back instead of showing them.
  const notify = join(folder, 'notify');
  writeFileSync(notify, `#!/bin/bash\nargs=("$@"); args=("\${args[@]/display notification/return}"); /usr/bin/osascript "\${args[@]/ with title \\"Runaway guard\\"/}" >> ${folder}/said 2>&1\n`, {mode: 0o700});
  const command = `hog " & (do shell script "touch ${folder}/ran") & "`;
  guard(t, hog(t).pid, {command, more: {DRY: '1', GUARD_NOTIFY: notify}})();
  assert.match(readFileSync(join(folder, 'said'), 'utf8'), /do shell script/);
  assert.equal(existsSync(join(folder, 'ran')), false);
});
