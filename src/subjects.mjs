import {statSync} from 'node:fs';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {flat, safe} from './requests.mjs';
import {keyIn, thingsIn} from './things.mjs';
import {DATA_DIR, expand} from './util.mjs';

/**
 * Subjects: what goes on for months and would get lost in a chat, such as marketing. Each has the talk every thing has (talks.mjs), one
 * or a few lines on what runs now, and what belongs to it: ideas, requests, pictures, and reports, which are read where they lie. One
 * that nothing happened in for 30 days sleeps, and wakes by itself with the next word in it. Nothing is deleted.
 */

const DAY = 86_400_000;
const SLEEPS_AFTER = 30 * DAY;
const LIMITS = {name: 40, text: 140, line: 200, label: 80};
const MOST_NOW = 5;
const MOST_HELD = 200;
const MAX_FILE = 1024 * 1024;
const READABLE = /\.(?:md|txt)$/i;

const line = (value, name, most) => {
  const text = flat(value);
  if (!text) throw new Error(`Say "${name}"`);
  if (text.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
  if (safe(text) !== text) throw new Error(`Leave codes and passwords out of "${name}"`);
  return text;
};
const slug = name => name.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

/** `lastSaid(key)` is when something was last said in the talk of a subject. */
export const createSubjects = ({folder = DATA_DIR, lastSaid = () => 0, now = Date.now} = {}) => {
  const file = join(folder, 'subjects.json');
  const read = async () => (await readJsonFile(file, {subjects: []})).subjects;
  let last = Promise.resolve();
  const change = work => {
    const done = last.then(async () => {
      const subjects = await read();
      const result = work(subjects);
      await writePrivate(file, {subjects});
      return result;
    });
    last = done.catch(() => {});
    return done;
  };
  const keyOf = s => `subject:${s.id}`;
  const find = (subjects, id) => {
    const wanted = String(id ?? '').replace(/^subject:/, '');
    const found = subjects.find(s => s.id === wanted || s.name.toLowerCase() === wanted.toLowerCase());
    if (!found) throw new Error(`There is no subject "${wanted}"${subjects.length ? `. There are: ${subjects.map(s => s.name).join(', ')}` : ''}`);
    return found;
  };
  /** The same name again is the subject that is there. */
  const add = (subjects, given) => {
    const name = line(given, 'name', LIMITS.name);
    const id = slug(name);
    if (!id) throw new Error('Give it a name of letters');
    const same = subjects.find(s => s.id === id);
    if (same) return same;
    const made = {id, name, at: now(), movedAt: now(), now: [], holds: []};
    subjects.push(made);
    return made;
  };
  const held = given => {
    const {file: path, thing, label} = typeof given === 'string' ? (/^[a-z]+:/.test(given) ? {thing: given} : {file: given}) : given ?? {};
    if (thing) return {thing: keyIn(thing)};
    const real = expand(String(path ?? ''));
    if (!READABLE.test(real)) throw new Error('A file here is a .md or .txt that is read where it lies. A picture, film or PDF: `huskyline show` it, and add its "show:show-…"');
    const {size} = statSync(real);
    if (size > MAX_FILE) throw new Error(`${path} is larger than 1 MB`);
    return {file: real, label: line(label ?? real.split('/').at(-1), 'label', LIMITS.label)};
  };
  const same = (a, b) => (a.thing ?? a.file) === (b.thing ?? b.file);
  const hold = (s, list) => {
    for (const one of list) s.holds = [{...one, at: now()}, ...s.holds.filter(h => !same(h, one))].slice(0, MOST_HELD);
  };
  const view = s => {
    const at = Math.max(s.movedAt, lastSaid(keyOf(s)));
    return {id: keyOf(s), name: s.name, now: s.now, nowAt: s.nowAt ?? null, holds: s.holds, at, sleeps: now() - at > SLEEPS_AFTER};
  };

  return {
    list: async () => (await read()).map(view).sort((a, b) => Number(a.sleeps) - Number(b.sleeps) || b.at - a.at),
    /** For its talk: how it stands, and what the lead has to know when something is written there. */
    named: async id => {
      const s = find(await read(), id);
      return {
        title: s.name, line: s.now.map(n => n.text).join(' · '),
        more: [
          ...(s.holds.length ? [`Belongs to it: ${s.holds.slice(0, 30).map(h => h.thing ?? `${h.label} (${h.file})`).join(', ')}`] : ['Nothing belongs to it yet.']),
          `What runs now and what belongs to it you write with \`huskyline subject '{"id":"${s.id}","now":[{"text":"…","line":"numbers, cost"}],"add":["idea:i-…","/path/report.md"]}'\`. "now" is all that runs, each time anew. What you name in the talk with [[kind:id]] belongs to it by itself.`,
        ],
      };
    },
    /** What stays as long as its subject does, such as a picture that else is kept for 30 days. */
    holding: async () => new Set((await read()).flatMap(s => s.holds.map(h => h.thing).filter(Boolean))),
    /** The lead named these in its talk, so they belong there. */
    mentioned: async (key, text) => {
      const found = thingsIn(text).filter(k => k !== key).map(thing => ({thing}));
      if (!found.length || !(await read()).some(s => keyOf(s) === key)) return;
      await change(subjects => hold(find(subjects, key), found.filter(f => !find(subjects, key).holds.some(h => same(h, f)))));
    },
    taps: {
      subjects: async () => ({subjects: (await read()).map(view)}),
      'subject-add': async ({name}) => change(subjects => ({id: keyOf(add(subjects, name))})),
    },
    /** The lead's writing. Without anything to change, all of them. */
    write: async ({id, name, now: running, add: more, remove} = {}) => {
      if (id === undefined && name === undefined) return {subjects: (await read()).map(view)};
      const added = [more ?? []].flat().map(held);
      const gone = [remove ?? []].flat().map(r => (/^[a-z]+:/.test(r) ? {thing: r} : {file: expand(r)}));
      const list = running === undefined ? undefined : [running].flat().map(n => ({text: line(n?.text ?? n, 'text', LIMITS.text), ...(n?.line && {line: line(n.line, 'line', LIMITS.line)})}));
      if (list?.length > MOST_NOW) throw new Error(`Keep "now" to ${MOST_NOW} things`);
      return change(subjects => {
        const s = id === undefined ? add(subjects, name) : find(subjects, id);
        if (id !== undefined && name !== undefined) s.name = line(name, 'name', LIMITS.name);
        if (list) [s.now, s.nowAt] = [list, now()];
        s.holds = s.holds.filter(h => !gone.some(g => same(g, h)));
        hold(s, added);
        if (list || added.length || gone.length) s.movedAt = now();
        return view(s);
      });
    },
  };
};
