import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {maskOnce} from './mask.mjs';
import {DATA_DIR} from './util.mjs';

/** Jobs that Huskyline runs by the clock. One that keeps failing is a finding of `huskyline health` and not only a line in the log. */

const MINUTE = 60_000;
const LEAST = 2;
/** What runs every few seconds or minutes may fail for a while, as when the Mac is offline. An hourly one that failed twice has lasted. */
const LASTED = 45 * MINUTE;
/** One that is no longer run has no last success to end it. */
const OVER = 26 * 60 * MINUTE;
const fileOf = folder => join(folder, 'failing-jobs.json');

export const createJobWatch = ({folder = DATA_DIR, now = Date.now} = {}) => {
  let failing = null;
  let saving = Promise.resolve();
  const load = async () => (failing ??= await readJsonFile(fileOf(folder), {}).catch(() => ({})));
  const save = () => (saving = saving.then(() => writePrivate(fileOf(folder), failing)).catch(error => console.error(`Failing jobs: ${error.message}`)));
  const ran = async (name, error) => {
    await load();
    if (error) {
      const before = failing[name];
      const why = maskOnce(String(error.message).split('\n')[0]).slice(0, 200);
      // Logged when it begins or changes; how often it went on is kept here, and `health` tells one that lasts.
      if (before?.why !== why) console.error(`${name}: ${error.message}`);
      failing[name] = {since: before?.since ?? now(), times: (before?.times ?? 0) + 1, at: now(), why};
    } else if (failing[name]) delete failing[name];
    else return;
    await save();
  };
  return {
    ran,
    /** The job as the clock is to call it: its error is noted and goes no further. */
    watched: (name, job) => async () => {
      try {
        const result = await job();
        await ran(name);
        return result;
      } catch (error) {
        await ran(name, error);
      }
    },
  };
};

/** The jobs that keep failing, as findings (see findings.mjs). */
export const failingJobsIn = async (folder = DATA_DIR, now = Date.now()) =>
  Object.entries(await readJsonFile(fileOf(folder), {}).catch(() => ({})))
    .filter(([, job]) => job.times >= LEAST && job.at - job.since >= LASTED && now - job.at < OVER)
    .map(([name, job]) => ({key: `job:${name}`, text: `“${name}” has failed ${job.times} times in a row since ${new Date(job.since).toLocaleString('en-US', {weekday: 'short', hour: 'numeric', minute: '2-digit'})}: ${job.why}`, who: 'lead', does: 'Find the cause in server.log and repair it'}));
