import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readdir, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as setTimer} from 'node:timers';
import {setTimeout} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {privateFolder} from './claude.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR, OWNER, WB} from './util.mjs';

/**
 * A full read takes a minute, most of it for Slack, which allows only so many searches. Nobody in a talk waits that long: after
 * a few seconds the lead gets what stands in the chats and notes, a program of its own goes on, and `more` gives the whole.
 */

const CLI = fileURLToPath(new URL('cli.mjs', import.meta.url));
/** Milliseconds until the first part is given, when the whole is not there yet. */
const FIRST = 20_000;
const LONGEST = 5 * 60_000;
export const KEPT = 60 * 60_000;
const PAUSE = 200;
const isId = id => /^[0-9a-f]{8}$/.test(id ?? '');

const goOn = id => spawn(process.execPath, ['--no-warnings', CLI, 'recall', JSON.stringify({job: id})], {detached: true, stdio: 'ignore'}).unref();

const JOBS = 'memory/asked/jobs';
/** What searches hold of chats, mail and Slack goes after an hour, and all of it at once when something is stopped or forgotten. */
export const clearAsked = async (folder = DATA_DIR, {olderThan = 0, now = Date.now} = {}) => {
  const jobs = join(folder, JOBS);
  for (const name of await readdir(jobs).catch(() => [])) if (now() - (await stat(join(jobs, name)).catch(() => ({mtimeMs: 0}))).mtimeMs >= olderThan) await rm(join(jobs, name), {force: true});
};

export const createAsked = ({folder: data = DATA_DIR, begin = goOn, first = FIRST, longest = LONGEST, pause = PAUSE, now = Date.now, end = () => process.exit()} = {}) => {
  const folder = join(data, JOBS);
  const fileOf = id => join(folder, `${id}.json`);
  const read = id => readJsonFile(fileOf(id), null);
  const gone = async id => {
    await rm(fileOf(id), {force: true});
  };
  /** Until the whole is there, or its first part and the time for it is over. */
  const waitFor = async (id, patience) => {
    const since = now();
    for (;;) {
      const job = await read(id);
      if (!job) throw new Error('That search is not kept any more: ask the question again');
      if (job.failed) {
        await gone(id);
        throw new Error(job.failed);
      }
      if (job.whole) {
        await gone(id);
        return job.whole;
      }
      if (now() - since >= patience && job.first) return `${job.first}\n\nThis is the first part: answer ${OWNER} with it, and say that you are still looking in mail and Slack. Then \`${WB} recall '{"more":"${id}"}'\` gives the whole, in half a minute or so.`;
      if (now() - since > longest) throw new Error('The search did not end. Ask again, or with "live":false for chats and notes alone');
      await setTimeout(pause);
    }
  };
  return {
    ask: async given => {
      await privateFolder(folder);
      await clearAsked(data, {olderThan: KEPT, now});
      const id = randomUUID().slice(0, 8);
      await writePrivate(fileOf(id), {given});
      await begin(id);
      return waitFor(id, first);
    },
    more: async id => {
      if (!isId(id)) throw new Error('Give in "more" the letters that stood at the end of the first part');
      return waitFor(id, longest);
    },
    /** The program that goes on: `recall` as whoever asked may use it. */
    work: async (id, recall) => {
      const job = isId(id) && (await read(id));
      if (!job) return;
      let saving = Promise.resolve();
      // One that was cleared away meanwhile is wanted by nobody, and must not come back.
      const save = more => (saving = saving.then(async () => (await read(id)) && writePrivate(fileOf(id), Object.assign(job, more))));
      let timer;
      const late = new Promise((_, fail) => (timer = setTimer(() => fail(new Error('The search took too long and was ended')), longest)));
      const over = await Promise.race([recall(job.given, {early: text => void save({first: text})}), late]).then(whole => save({whole}), error => save({failed: error.message}).then(() => true));
      clearTimeout(timer);
      // What it still waits for or has started goes with it.
      if (over === true) end();
    },
    /** For a program that could not even begin: whoever waits hears of it. */
    fail: async (id, error) => {
      if (isId(id) && (await read(id))) await writePrivate(fileOf(id), {failed: error.message});
    },
  };
};
