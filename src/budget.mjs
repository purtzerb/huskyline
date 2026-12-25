import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';

const PER_CALL = 0.05;
/** Less than this is not worth starting a model for. */
const LEAST = 0.01;
const dayOf = at => new Date(at).toLocaleDateString('en-CA');

/**
 * Keeps what the models cost under a limit per run and per day. A call first sets its highest price aside, so calls at
 * the same moment cannot pass the limit together. Dry runs and checks count too: they cost the same.
 */
export const openBudget = async ({folder, limits, now = Date.now()}) => {
  const file = join(folder, 'spending.json');
  const day = dayOf(now);
  const saved = await readJsonFile(file, {});
  let today = saved.day === day ? saved.dollars : 0;
  let run = 0;
  let aside = 0;
  let open = 0;
  let waiting = [];
  let writing = Promise.resolve();
  const left = () => Math.min(limits.run - run, limits.day - today);
  const setAside = async keep => {
    for (;;) {
      const free = left() - aside - keep;
      if (free >= PER_CALL || (!open && free >= LEAST)) {
        const amount = Math.min(free, PER_CALL);
        open++;
        aside += amount;
        return amount;
      }
      if (!open) throw new Error(`The spending limit of $${limits.run - run < limits.day - today ? `${limits.run} per run` : `${limits.day} per day`} was reached`);
      await new Promise(done => waiting.push(done));
    }
  };
  /** `keep` is what must stay for later in the run. */
  return async (work, {keep = 0} = {}) => {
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
      writing = writing.then(() => writePrivate(file, {day, dollars: today}));
      await writing;
      const wake = waiting;
      waiting = [];
      wake.forEach(done => done());
    }
  };
};
