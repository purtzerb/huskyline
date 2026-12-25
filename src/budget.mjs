import {mkdir, rmdir, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {readJsonFile, writePrivate} from './files.mjs';

const PER_CALL = 0.05;
/** Less than this is not worth starting a model for. */
const LEAST = 0.01;
/** One program at a time. A lock older than a few seconds was left behind. */
const alone = async (lock, work) => {
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() - (await stat(lock).catch(() => ({mtimeMs: Date.now()}))).mtimeMs > 5000) await rmdir(lock).catch(() => {});
      await setTimeout(5 + Math.random() * 15);
    }
  }
  try {
    return await work();
  } finally {
    await rmdir(lock).catch(() => {});
  }
};
const dayOf = at => new Date(at).toLocaleDateString('en-CA');

/**
 * Keeps what the models cost under a limit per run and per day. A call first sets its highest price aside, so calls at
 * the same moment cannot pass the limit together. `perCall` is that price. Dry runs and checks count too: they cost the same.
 */
export const openBudget = async ({folder, limits, now = Date.now(), perCall = PER_CALL}) => {
  const file = join(folder, 'spending.json');
  const day = dayOf(now);
  const saved = await readJsonFile(file, {});
  let today = saved.day === day ? saved.dollars : 0;
  let run = 0;
  let aside = 0;
  let open = 0;
  let waiting = [];
  let writing = Promise.resolve();
  /** Adds to what stands there now: other programs spend from the same day. */
  const add = cost => alone(`${file}.lock`, async () => {
    const there = await readJsonFile(file, {});
    const sum = (there.day === day ? there.dollars : 0) + cost;
    today = Math.max(today, sum);
    await writePrivate(file, {day, dollars: sum});
  });
  const left = () => Math.min(limits.run - run, limits.day - today);
  const setAside = async keep => {
    for (;;) {
      const free = left() - aside - keep;
      if (free >= perCall || (!open && free >= LEAST)) {
        const amount = Math.min(free, perCall);
        open++;
        aside += amount;
        return amount;
      }
      if (!open) throw spent();
      await new Promise(done => waiting.push(done));
    }
  };
  /** Throws when nothing more can be asked, so that nobody fetches for hours what no model will read. */
  const check = () => {
    if (!open && left() < LEAST) throw spent();
  };
  const spent = () => new Error(`The spending limit of $${limits.run - run < limits.day - today ? `${limits.run} per run` : `${limits.day} per day`} was reached`);
  /** `keep` is what must stay for later in the run. */
  return Object.assign(async (work, {keep = 0} = {}) => {
    const amount = await setAside(keep);
    let cost = amount; // A call that broke off may have cost anything up to its limit
    try {
      const result = await work(amount);
      cost = result.usage.dollars;
      return result;
    } catch (error) {
      cost = error.usage?.dollars ?? amount;
      throw error;
    } finally {
      aside = --open ? aside - amount : 0;
      run += cost;
      today += cost;
      writing = writing.then(() => add(cost));
      await writing;
      const wake = waiting;
      waiting = [];
      wake.forEach(done => done());
    }
  }, {check});
};
