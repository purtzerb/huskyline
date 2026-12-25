import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR} from './util.mjs';

/** How long the owner waited for their pane, so that a page that gets slow again is noticed by `huskyline health` and not by them. */

/** Content within this many milliseconds feels like at once. */
export const LIMIT = 100;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const KEPT = 20;
/** One slow answer says little on a busy Mac: so many are looked at, and the middle one counts. */
const LEAST = 5;
const FILE = 'page-times.json';

const middle = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

export const createPageTimes = ({folder = DATA_DIR, now = Date.now, log = console.log} = {}) => {
  let state = null;
  let writing = null;
  const load = async () => (state ??= {first: {}, answer: {}, ...(await readJsonFile(join(folder, FILE), {}).catch(() => ({})))});
  const note = async (sort, view, ms) => {
    await load();
    state[sort][view] = [...(state[sort][view] ?? []), {at: now(), ms: Math.round(ms)}].slice(-KEPT);
    writing ??= setTimeout(async () => {
      writing = null;
      await mkdir(folder, {recursive: true, mode: 0o700}).then(() => writePrivate(join(folder, FILE), state)).catch(error => console.error(`Pane: ${error.message}`));
    }, MINUTE).unref();
  };
  return {
    /** From their tap on a tab to its first content, as the pane says it: "today:45". */
    first: async said => {
      const [, view, ms] = /^([a-z-]{1,30}):(\d{1,7})$/.exec(said ?? '') ?? [];
      if (!view) return;
      log(`Pane: ${view} showed its first content after ${ms} ms`);
      await note('first', view, Number(ms));
    },
    /** How long an answer took here. */
    answered: (view, ms) => note('answer', view, ms),
  };
};

/** The views that kept them waiting lately, as findings (see findings.mjs). */
export const slowPagesIn = async (folder, now = Date.now()) => {
  const {first = {}, answer = {}} = await readJsonFile(join(folder, FILE), {}).catch(() => ({}));
  const slow = [first, answer].flatMap(by => Object.entries(by).flatMap(([view, all]) => {
    const lately = all.filter(one => now - one.at < DAY).map(one => one.ms);
    return lately.length >= LEAST && middle(lately) > LIMIT ? [{view, ms: middle(lately)}] : [];
  }));
  if (!slow.length) return [];
  const worst = [...Map.groupBy(slow, s => s.view)].map(([view, list]) => ({view, ms: Math.max(...list.map(s => s.ms))})).sort((a, b) => b.ms - a.ms);
  return [{key: 'slow-pages', text: `The pane is slow: ${worst.map(s => `${s.view} takes ${s.ms} ms`).join(', ')} (${LIMIT} ms is the limit)`, who: 'lead', does: 'Look in src/views.mjs which source holds it up'}];
};
