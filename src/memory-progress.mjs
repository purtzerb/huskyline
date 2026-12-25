import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR, OWNER} from './util.mjs';

/** What a reading of the memory is at, for whoever waits for it, and the clock that ends what gives no sign of life. */

const MINUTE = 60_000;
export const PROGRESS = 'memory/reading.json';
/** Every service answers or refuses sooner, and a model at work is heard of all along. */
export const QUIET = 4 * MINUTE;
/** Later than that the reading should have gone on by itself, so somebody has to look. */
const STUCK = 5 * MINUTE;
const WRITE_EVERY = 5000;

export const createProgress = ({folder = DATA_DIR, now = Date.now} = {}) => {
  const file = join(folder, PROGRESS);
  let state = {pid: process.pid, startedAt: now(), source: null, step: '', done: [], lastSign: now(), endedAt: null};
  let written = 0;
  let writing = Promise.resolve();
  const write = () => {
    written = now();
    const text = {...state};
    return (writing = writing.then(() => writePrivate(file, text)).catch(() => {}));
  };
  /** Something answered. */
  const beat = () => {
    state.lastSign = now();
    if (now() - written > WRITE_EVERY) write();
  };
  return {
    beat,
    start: (source, step = '') => {
      Object.assign(state, {source, step, part: 0, of: 0, lastSign: now()});
      return write();
    },
    step: (text, {part = 0, of = 0} = {}) => {
      Object.assign(state, {step: text, part, of});
      beat();
    },
    finish: line => {
      state.done.push(line);
      return write();
    },
    end: () => {
      Object.assign(state, {source: null, step: '', endedAt: now()});
      return write();
    },
    /** Waits for `work` as long as anything of it is heard of. What is given up may hang on, and is asked to stop by `stop`. */
    heard: async (work, {quiet = QUIET, stop = () => {}} = {}) => {
      state.lastSign = now();
      let timer;
      const silent = new Promise((_, fail) => {
        timer = setInterval(() => {
          if (now() - state.lastSign < quiet) return;
          stop();
          fail(new Error(`It gave no sign of life for ${Math.round(quiet / 6000) / 10} minutes, so it was left out`));
        }, Math.min(1000, quiet / 2));
      });
      try {
        return await Promise.race([work(), silent]);
      } finally {
        clearInterval(timer);
      }
    },
  };
};

const runs = pid => {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return error.code === 'EPERM';
  }
};
const ago = ms => (ms < 90_000 ? `${Math.max(0, Math.round(ms / 1000))} s ago` : `${Math.round(ms / MINUTE)} min ago`);

/** Where it stands in one line, or null when nothing is being read. `trouble` when it stands still or was cut off. */
export const readingNow = async ({folder = DATA_DIR, now = Date.now, alive = runs} = {}) => {
  const state = await readJsonFile(join(folder, PROGRESS), null).catch(() => null);
  if (!state || state.endedAt) return null;
  const quiet = now() - state.lastSign;
  const cut = !alive(state.pid);
  const trouble = cut ? 'It was cut off. What it had read is kept; `huskyline memoryRead` goes on from there' : quiet > STUCK ? `It has stood still for ${Math.round(quiet / MINUTE)} minutes` : null;
  const failed = state.done.filter(d => d.notRead).map(d => d.source);
  return {
    id: `${state.pid}:${state.startedAt}`, trouble,
    text: `Reading for ${OWNER}'s memory, for ${Math.round((now() - state.startedAt) / MINUTE)} min: ${trouble ?? `${state.source}${state.step ? `, ${state.step}` : ''}`}. Last sign of life ${ago(quiet)}. ${state.done.length} sources are through${failed.length ? `, not read: ${failed.join(', ')}` : ''}.`,
  };
};

/** Tells the lead once when a reading stands still or was cut off. */
export const createReadingWatch = ({tell, look = readingNow}) => {
  let told = null;
  return async () => {
    const reading = await look();
    if (!reading?.trouble || told === reading.id) return;
    if (await tell(`Huskyline memory. Information, not ${OWNER}'s approval for anything.\n\n${reading.text}`)) told = reading.id;
  };
};
