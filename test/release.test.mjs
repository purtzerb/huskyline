import './setup.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {parseReleases, refusal, visibleForm, releaseIn} from '../src/release.mjs';

test('recognises every way a release is started', () => {
  for (const [command, kind] of [
    ['npm run release:ota -- production --message "x"', 'ota'],
    ['cd walnutApp && npm run release:ota -- production --message "a; b"', 'ota'],
    ['npm --prefix web-api run release:prod', 'promote'],
    ['CLEAN_INSTALL=1 bash scripts/release/deploy.sh staging', 'deploy'],
    ['nohup bash /x/y/scripts/release/ota.sh production > log 2>&1 &', 'ota'],
    ['./scripts/release/jobs.sh prod', 'jobs'],
    ['git push && bash scripts/release/android.sh abc internal', 'android'],
  ]) assert.equal(releaseIn(command), kind, command);
});

test('leaves alone commands that only mention a release', () => {
  for (const command of [
    'pgrep -f scripts/release/ota.sh',
    'cat scripts/release/ota.sh | head',
    'grep -n "bash scripts/release/ota.sh" README.md',
    'echo "then npm run release:prod"',
    'git commit -m "docs: npm run release:ota; bash scripts/release/ota.sh"',
    'npm run release:status',
    'npm run release:ota -- production --message x --dry-run',
    'bash scripts/release/status.sh',
  ]) assert.equal(releaseIn(command), null, command);
});

// Taken from the release that ran on Dec 22 2026.
const PS = `55100     1  01:02:58 bash scripts/release/ota.sh production --ref origin/rv/fix-app-6 --message Map moves
59829 55100     53:48 bash scripts/release/ota.sh production --ref origin/rv/fix-app-6 --message Map moves
  700     1     00:05 bash scripts/release/status.sh
  701     1     00:05 vim scripts/release/ota.sh
  702     1     00:05 /bin/zsh -c pgrep -f scripts/release/ota.sh
  703     1     00:05 bash scripts/release/ota.sh production --message y --dry-run`;

test('counts one release once, and ignores readers and dry runs', () => {
  const found = parseReleases(PS);
  assert.deepEqual(found.map(r => [r.pid, r.kind, r.minutes]), [[55100, 'ota', 63]]);
});

test('a release omp would run inside itself is given a process others can see', () => {
  const visible = '/opt/homebrew/bin/bash scripts/release/ota.sh --message "say bash scripts"';
  assert.equal(visibleForm('bash scripts/release/ota.sh --message "say bash scripts"'), visible);
  assert.equal(visibleForm(visible), visible);
  assert.equal(releaseIn(visible), 'ota');
  assert.equal(visibleForm('cd walnutApp && E2E=1 bash ./scripts/release/ota.sh'), 'cd walnutApp && E2E=1 /opt/homebrew/bin/bash ./scripts/release/ota.sh');
  assert.equal(visibleForm('./scripts/release/ota.sh; npm run release:prod'), './scripts/release/ota.sh; npm run release:prod');
});

test('refuses only a second release, and says whose is running', async () => {
  const busy = async () => parseReleases(PS);
  assert.match(await refusal('npm run release:prod', busy), /63 min.*process 55100/);
  assert.equal(await refusal('npm test', busy), null);
  assert.equal(await refusal('npm test', async () => []), null);
});

test('an agent releases only through the queue, which the scripts need no change for', async () => {
  const idle = async () => [];
  const wrapped = `cd walnutApp && E2E=1 node ~/w/src/cli.mjs heavy '{"kind":"release","what":"app update"}' -- npm run release:ota -- production`;
  assert.equal(releaseIn(wrapped), 'ota');
  assert.equal(await refusal(wrapped, idle), null);
  assert.equal(visibleForm(`huskyline heavy '{"kind":"release","what":"x"}' -- bash scripts/release/ota.sh`), `huskyline heavy '{"kind":"release","what":"x"}' -- bash scripts/release/ota.sh`);
  assert.match(await refusal('npm run release:prod', idle), /heavy '\{"kind":"release"/);
  assert.match(await refusal(wrapped, async () => parseReleases(PS)), /Another release/);
});

test('a release is seen however it is launched, and not in notes or a syntax check', () => {
  for (const command of [
    'timeout 3600 npm run release:ota', 'caffeinate -i npm run release:ota', 'nice -n 5 sudo npm run release:ota', 'eval "npm run release:ota"',
    'if true; then npm run release:ota; fi', 'bash -c "cd app && npm run release:ota"', "bash <<'E'\nnpm run release:ota\nE",
    "cat <<E > notes.md\nsteps\nE\nnpm run release:ota", '~/.local/bin/huskyline heavy \'{"kind":"release","what":"x"}\' -- npm run release:ota',
  ]) assert.equal(releaseIn(command), 'ota', command);
  for (const command of ["cat > notes.md <<'E'\nnpm run release:ota\nE", 'bash -n scripts/release/ota.sh', 'bash -c "echo npm run release:ota"']) assert.equal(releaseIn(command), null, command);
});

test('a release does not count as running for what it started itself', () => {
  assert.deepEqual(parseReleases(PS, {notAbove: 59829}), []);
  assert.equal(parseReleases(PS, {notAbove: 700}).length, 1);
});
