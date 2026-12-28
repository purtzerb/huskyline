// First in every test: made-up settings, so that no test reads or needs those of whoever runs it.
import {existsSync, mkdirSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// All that a test file and what it starts put into the temporary folder lies in one folder, which goes with it. What one left that was
// killed, or that still wrote when it ended, goes with the next test. The name is short, as the path of a socket may have 103 characters.
const shared = tmpdir();
const runs = pid => {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return error.code === 'EPERM';
  }
};
const clear = folder => rmSync(folder, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
for (const name of readdirSync(shared)) {
  const pid = name.match(/^wt-(\d+)$/)?.[1];
  if (!pid || runs(Number(pid))) continue;
  try {
    clear(join(shared, name));
  } catch {} // Another test clears it as well, or something writes into it yet: then the next one does.
}
const own = join(shared, `wt-${process.pid}`);
mkdirSync(own, {recursive: true, mode: 0o700});
process.env.TMPDIR = own;

try {
  // The one thing that cannot be made up: where a MongoDB driver is installed. Without it those tests are skipped.
  process.env.HUSKYLINE_MONGODB_DRIVER ??= JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8')).data.driverIn;
} catch {} // Settings kept elsewhere, or without a database
process.env.HUSKYLINE_HOME = new URL('fixtures/home', import.meta.url).pathname;
delete process.env.HUSKYLINE_CONFIG;
// A server a test starts ends with the test file, also when that is killed before its own clean-up.
process.env.HUSKYLINE_ENDS_WITH = String(process.pid);
// The numbers in the tests are those of the Mac the queue was made on.
process.env.HUSKYLINE_MAC = '128x18';
// No test reaches the Tern of whoever runs it: over a dozen tabs of tests once stood in the owner's. Whoever needs an answer of
// Tern's makes one up, or starts a Tern of its own (helpers/pane.mjs). A file that asks all the same fails, also when the refusal was swallowed.
process.env.HUSKYLINE_TERN = new URL('fixtures/no-tern.sh', import.meta.url).pathname;
process.env.HUSKYLINE_TERN_ASKED = join(tmpdir(), `huskyline-tern-asked-${process.pid}`);
/** What Tern was asked for since the last time, line by line. A test that wants just that takes it, and has answered for it. */
export const ternAsked = () => {
  const file = process.env.HUSKYLINE_TERN_ASKED;
  if (!existsSync(file)) return [];
  const asked = readFileSync(file, 'utf8').trim().split('\n');
  rmSync(file);
  return asked;
};
process.on('exit', () => {
  const asked = ternAsked();
  try {
    clear(own);
  } catch {} // See above.
  if (!asked.length) return;
  console.error(`This test asked the real Tern for: ${asked.join('\n')}`);
  process.exitCode = 1;
});
