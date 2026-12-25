import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, open, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR, ROOT, git} from './util.mjs';

/**
 * A project's slow tests, once a night on a branch, as `nightTests` in the settings names them: for what is worth finding but
 * not worth the time in every gate, such as dates that are about to end. They take their turn in the heavy queue, and the lead
 * hears of it when they are red.
 */

const FROM = 1;
const UNTIL = 7;

/** Runs the script as it is on the branch, in a copy of its own. Resolves to {code, text}, or null when the branch has none. */
const runOnBranch = async (repo, log, {script, branch, what: title}) => {
  await git(repo, ['fetch', '--quiet', 'origin', branch]);
  if (!(await git(repo, ['ls-tree', '--name-only', `origin/${branch}`, script])).trim()) return null;
  const copy = join(await mkdtemp(join(tmpdir(), 'date-night-')), 'repo');
  const out = await open(log, 'w', 0o600);
  try {
    await git(repo, ['worktree', 'add', '--detach', '--quiet', copy, `origin/${branch}`]);
    const what = JSON.stringify({kind: 'suite', what: title});
    const code = await new Promise((done, fail) => {
      spawn(process.execPath, [join(ROOT, 'src/cli.mjs'), 'heavy', what, '--', 'bash', script], {cwd: copy, stdio: ['ignore', out.fd, out.fd]}).on('error', fail).on('exit', done);
    });
    return {code, text: (await readFile(log, 'utf8')).slice(-200_000)};
  } finally {
    await out.close();
    await git(repo, ['worktree', 'remove', '--force', copy]).catch(() => {});
    await rm(join(copy, '..'), {recursive: true, force: true});
  }
};

/** `tick` is called every few minutes. A result that could not be told is told the next time. */
export const createDateNight = ({repo, tests, tell, folder = DATA_DIR, now = () => new Date(), work = runOnBranch}) => {
  const file = join(folder, 'date-night.json');
  const log = join(folder, 'date-night.log');
  let running = null;
  const look = async () => {
    const at = now();
    const day = at.toDateString();
    const last = await readJsonFile(file, null).catch(() => null);
    if (last?.untold) {
      await tell(last.untold);
      await writePrivate(file, {...last, untold: undefined});
    }
    if (last?.day === day || at.getHours() < FROM || at.getHours() >= UNTIL || !existsSync(repo)) return;
    const result = await work(repo, log, tests).catch(error => ({code: 1, text: error.message}));
    if (!result) return;
    const failed = [...new Set([...result.text.matchAll(/^FAIL (\S+)/gm)].map(m => m[1]))];
    const untold = result.code === 0 ? undefined
      : `Huskyline, nightly tests. On ${tests.branch} these are red: ${tests.what}: ${failed.length ? failed.slice(0, 8).join(', ') : 'they did not get to run'}. The log: ${log}`;
    await writePrivate(file, {day, code: result.code, untold});
    if (untold) {
      await tell(untold);
      await writePrivate(file, {day, code: result.code});
    }
  };
  return {tick: () => (running ??= look().finally(() => (running = null)))};
};
