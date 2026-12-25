import {mkdir} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR} from './util.mjs';

/**
 * When the owner is away, off, late or busy in the next two weeks, for leads and people who plan with them. Only that: what it is
 * for, with whom and where never gets into this file, so nothing can slip out of it.
 */

const DAY = 86_400_000;
const AHEAD = 14 * DAY;
export const HOWS = ['away', 'off', 'late', 'busy'];
const FREE = /\b(?:off|vacation|holiday|pto|out of office|day off|travel(?:ing|ling)?|trip|leave|no work)\b/i;
const midnight = date => Date.parse(`${date}T00:00:00`);

/** Of events as `readEvents` gives them. An all-day entry that is not about being away is only a note. */
export const fromEvents = events => events.flatMap(e => {
  if (e.forProgram || e.unanswered) return [];
  if (e.allDay) return e.away || FREE.test(e.what) ? [{how: 'off', from: midnight(e.start), until: midnight(e.end ?? e.start) + (e.end && e.end !== e.start ? 0 : DAY), allDay: true}] : [];
  const [from, until] = [Date.parse(e.start), Date.parse(e.end ?? e.start)];
  // At a call they are only busy; without one they are not at their desk.
  return until > from ? [{how: e.away && until - from >= DAY / 4 ? 'off' : e.link || (e.who && !e.outside) ? 'busy' : 'away', from, until, allDay: false}] : [];
});

const clean = e => {
  const [from, until] = [Number(e.from), Number(e.until)];
  return HOWS.includes(e.how) && Number.isFinite(from) && until > from ? [{how: e.how, from, until, allDay: Boolean(e.allDay)}] : [];
};

/** What is left of the entries outside of a time. */
const without = (entries, {from, until}) => entries.flatMap(e => (from >= e.until || until <= e.from ? [e] : [{...e, until: from}, {...e, from: until}].filter(p => p.until > p.from)));

export const createAvailability = ({folder = DATA_DIR, now = Date.now} = {}) => {
  const file = join(folder, 'memory/availability.json');
  const read = () => readJsonFile(file, {});
  let writing = Promise.resolve();
  const change = work => (writing = writing.catch(() => {}).then(async () => {
    const kept = await read();
    // What is over is nobody's concern.
    const next = Object.fromEntries(Object.entries(work(kept)).map(([k, l]) => [k, l.flatMap(clean).filter(e => e.until > now())]));
    await mkdir(dirname(file), {recursive: true, mode: 0o700});
    await writePrivate(file, next);
  }));
  return {
    /** All that one source says takes the place of what it said before. */
    replace: (source, entries) => change(kept => ({...kept, [source]: entries})),
    /** All that came from sources that begin so. */
    forget: from => change(kept => Object.fromEntries(Object.entries(kept).filter(([source]) => !from.some(f => source.startsWith(f))))),
    /** What the owner said themselves, or the main lead knows. A later word on the same time counts. */
    note: entries => change(kept => ({...kept, said: [...entries.reduce(without, kept.said ?? []), ...entries]})),
    /** That something said does not hold any more. */
    drop: time => change(kept => ({...kept, said: without(kept.said ?? [], time)})),
    list: async () => {
      const all = Object.values(await read()).flat().flatMap(clean).filter(e => e.until > now() && e.from < now() + AHEAD).sort((a, b) => a.from - b.from || b.until - a.until);
      const out = [];
      for (const e of all) {
        const same = out.find(o => o.how === e.how && o.allDay === e.allDay && e.from <= o.until);
        if (same) same.until = Math.max(same.until, e.until);
        else out.push(e);
      }
      return out;
    },
  };
};
