import {randomBytes} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {covers, outside} from './lead.mjs';
import {flat} from './release-words.mjs';
import {DATA_DIR} from './util.mjs';

/**
 * What a lead plans to release, for the timeline: only what cannot be read elsewhere, such as the day, or what it still waits
 * for. It permits nothing. A plan goes by itself once its commit or branch is live.
 */

const FILE = 'release-plans.json';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const text = (value, name, most) => {
  const line = flat(value, most + 1);
  if (line.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
  return line;
};

export const createPlans = ({folder = DATA_DIR, projects, projectOf = async () => null, now = Date.now}) => {
  const file = join(folder, FILE);
  let turn = Promise.resolve();
  const read = async () => ({plans: [], titles: {}, minimums: {}, ...(await readJsonFile(file, {}))});
  const change = work => (turn = turn.catch(() => {}).then(async () => {
    const book = await read();
    const result = await work(book);
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writePrivate(file, book);
    return result;
  }));

  return {
    read,
    /**
     * {project, title, waits, day, time, earliest, holds, need, branch or commit} notes one, `id` changes it, `drop` takes it
     * away. {release, title} gives one that is out a better sentence, {release, minimum} says whether it needs an older version shut out: `release` is
     * its tag or commit, `minimum` the version, or "none".
     */
    set: ({id, drop, release, project, title, waits, day, time, earliest, holds, need, branch, commit, next, minimum}, lead) => change(async book => {
      const allowed = (name, what) => {
        if (lead && !covers(lead, name)) throw new Error(outside(lead, what));
      };
      if (release !== undefined) {
        const of = await projectOf(String(release));
        if (!of) throw new Error(`No release on the list has the tag or commit ${release}`);
        allowed(of, `A release of ${of}`);
        if (minimum !== undefined) {
          if (minimum !== 'none' && minimum !== '' && !/^\d+(?:\.\d+){1,3}$/.test(minimum)) throw new Error('"minimum" is a version like 1.6.1, or "none" when older ones may stay');
          if (minimum) book.minimums[String(release)] = minimum;
          else delete book.minimums[String(release)];
          if (title === undefined) return {release, minimum: minimum || 'not said'};
        }
        const said = text(title, 'title', 110);
        if (said) book.titles[String(release)] = said;
        else delete book.titles[String(release)];
        return {release, title: said || 'as before'};
      }
      const before = id && book.plans.find(p => p.id === id);
      if (id && !before) throw new Error(`There is no plan ${id}`);
      if (before) allowed(before.project, `A release of ${before.project}`);
      const where = project ?? before?.project;
      const named = projects().find(p => p.toLowerCase() === String(where ?? '').toLowerCase());
      if (!named) throw new Error(`The project is one of: ${projects().join(', ')}`);
      allowed(named, `A release of ${named}`);
      if (drop) {
        book.plans = book.plans.filter(p => p !== before);
        return {dropped: id};
      }
      if (day && !DAY.test(day)) throw new Error('"day" is like 2027-01-04');
      if (time && !/^\d{2}:\d{2}$/.test(time)) throw new Error('"time" is like 22:00, and needs a "day"');
      const given = {
        title: title && text(title, 'title', 110), waits: waits && text(waits, 'waits', 160), holds: holds && [holds].flat().map(h => text(h, 'holds', 200)), day, time, earliest, need, branch, commit, next,
      };
      const plan = before ?? {id: `p-${randomBytes(3).toString('hex')}`, at: now()};
      Object.assign(plan, {project: named}, Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)));
      if (branch || commit) delete plan.tip;
      for (const [k, v] of Object.entries(plan)) if (v === '' || v === null) delete plan[k];
      if (!plan.title) throw new Error('Say in "title" what people get, in one plain sentence');
      if (plan.time && !plan.day) throw new Error('A "time" needs a "day"');
      if (!before) book.plans.push(plan);
      return plan;
    }),
    /** Remembers the commit each plan had while it was not live yet, as a branch that has nothing of its own is only begun. */
    seen: tips => (tips.size ? change(book => {
      for (const p of book.plans) if (tips.has(p.id)) p.tip = tips.get(p.id);
    }) : null),
    /** Takes away those that are live. */
    drop: ids => (ids.length ? change(book => void (book.plans = book.plans.filter(p => !ids.includes(p.id)))) : null),
  };
};
