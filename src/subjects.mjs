import {statSync} from 'node:fs';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {createNumbers} from './numbers.mjs';
import {cut, flat, safe} from './requests.mjs';
import {createBlocks} from './subject-blocks.mjs';
import {keyIn, thingsIn} from './things.mjs';
import {DATA_DIR, expand} from './util.mjs';

/**
 * Subjects: what goes on for months and would get lost in a chat, such as marketing. Each has the talk every thing has (talks.mjs), one
 * or a few lines on what runs now, and what belongs to it: ideas, requests, pictures, and reports, which are read where they lie. One
 * that nothing happened in for 30 days sleeps, and wakes by itself with the next word in it. Nothing is deleted.
 *
 * Its page is made of blocks (subject-blocks.mjs), which the lead arranges. An idea may go on as a subject: its talk, decisions and
 * pictures stay where they are and stand in the subject as well, so nothing is copied and nothing can get lost on the way.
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

/** A subject's name out of the title of an idea: “Rain barrel: water for the beds” is “Rain barrel”. */
const nameFrom = title => {
  const short = flat(title).split(/[:.(–—]/)[0].trim() || flat(title);
  return short.length > LIMITS.name ? short.slice(0, LIMITS.name + 1).replace(/\s+\S*$/, '').slice(0, LIMITS.name) : short;
};

/**
 * `lastSaid(key)` is when something was last said in the talk of a subject. `ideas` has those that go on in one: `inSubjects()` by its key,
 * `goOn(id, key)` and `goAlone(id)`. The rest is what its blocks are drawn from.
 */
export const createSubjects = ({folder = DATA_DIR, lastSaid = () => 0, now = Date.now, ideas = {inSubjects: async () => new Map()}, numbers = createNumbers({folder, now}), record = () => ({}), needs = async () => [], shows = async () => []} = {}) => {
  const blocks = createBlocks({numbers, record, needs, shows, now});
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
  const fromIn = async s => (await ideas.inSubjects()).get(keyOf(s)) ?? [];
  const view = async (s, from) => {
    const at = Math.max(s.movedAt, lastSaid(keyOf(s)), ...from.map(i => i.at));
    const line = (await blocks.sentenceOf(s.blocks)) ?? s.now[0]?.text;
    return {id: keyOf(s), name: s.name, ...(line && {line}), now: s.now, nowAt: s.nowAt ?? null, holds: s.holds, ...(from.length && {from: from.map(i => i.id)}), ...(s.blocks && {blocks: s.blocks}), at, sleeps: now() - at > SLEEPS_AFTER};
  };
  const views = async () => {
    const [subjects, from] = await Promise.all([read(), ideas.inSubjects()]);
    return Promise.all(subjects.map(s => view(s, from.get(keyOf(s)) ?? [])));
  };
  /** All that stands on its page, above its talk. */
  const drawn = async s => {
    const from = await fromIn(s);
    const things = new Set([...s.holds.map(h => h.thing).filter(Boolean), ...from.flatMap(i => [`idea:${i.id}`, ...i.requests.map(r => `request:${r}`), ...i.files.map(f => `show:${f}`)])]);
    return blocks.draw(s.blocks, {
      name: s.name, now: s.now, nowAt: s.nowAt ?? null, things, decided: from.flatMap(i => i.decided),
      holds: [...from.filter(i => !s.holds.some(h => h.thing === `idea:${i.id}`)).map(i => ({thing: `idea:${i.id}`})), ...s.holds],
      keys: [keyOf(s), ...[...things].filter(t => /^(?:idea|request):/.test(t))],
    });
  };

  return {
    list: async () => (await views()).sort((a, b) => Number(a.sleeps) - Number(b.sleeps) || b.at - a.at),
    /** For its talk: how it stands, and what the lead has to know when something is written there. */
    named: async id => {
      const s = find(await read(), id);
      return {
        title: s.name, line: s.now.map(n => n.text).join(' · '),
        more: [
          ...(s.holds.length ? [`Belongs to it: ${s.holds.slice(0, 30).map(h => h.thing ?? `${h.label} (${h.file})`).join(', ')}`] : ['Nothing belongs to it yet.']),
          ...(await fromIn(s)).map(i => `The idea “${i.title}” (${i.id}) goes on here. All that was written and said before: ${i.document}`),
          `What runs now and what belongs to it you write with \`huskyline subject '{"id":"${s.id}","now":[{"text":"…","line":"numbers, cost"}],"add":["idea:i-…","/path/report.md"]}'\`. "now" is all that runs, each time anew. What you name in the talk with [[kind:id]] belongs to it by itself. Its page is made of "blocks", see “Subjects” in your commands.`,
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
    /** The subject an idea goes on in. One with that name already is that one. */
    makeFrom: async title => change(subjects => keyOf(add(subjects, nameFrom(title)))),
    /** Asks for the numbers that are due. Those of a subject that sleeps rest too. */
    tick: async () => numbers.look(blocks.asked((await views()).filter(s => !s.sleeps))),
    taps: {
      subjects: async () => ({subjects: await views()}),
      subject: async ({id}) => {
        const s = find(await read(), id);
        const sentence = (await blocks.sentenceOf(s.blocks)) ?? s.now[0]?.text;
        return {id: keyOf(s), name: s.name, ...(sentence && {sentence}), blocks: await drawn(s)};
      },
      'subject-add': async ({name}) => change(subjects => ({id: keyOf(add(subjects, name))})),
    },
    /** The lead's writing. Without anything to change, all of them, or one as its page shows it. `try` asks one question for numbers now. */
    write: async ({id, name, now: running, add: more, remove, blocks: arranged, from, try: question} = {}) => {
      if (question !== undefined) return numbers.attempt(question);
      if (id === undefined && name === undefined) return {subjects: await views()};
      const added = [more ?? []].flat().map(held);
      const gone = [remove ?? []].flat().map(r => (/^[a-z]+:/.test(r) ? {thing: r} : {file: expand(r)}));
      const list = running === undefined ? undefined : [running].flat().map(n => ({text: line(n?.text ?? n, 'text', LIMITS.text), ...(n?.line && {line: line(n.line, 'line', LIMITS.line)})}));
      if (list?.length > MOST_NOW) throw new Error(`Keep "now" to ${MOST_NOW} things`);
      const own = arranged === undefined ? undefined : blocks.check(arranged);
      const s = await change(subjects => {
        const s = id === undefined ? add(subjects, name) : find(subjects, id);
        if (id !== undefined && name !== undefined) s.name = line(name, 'name', LIMITS.name);
        if (list) [s.now, s.nowAt] = [list, now()];
        if (own?.length) s.blocks = own;
        else if (own) delete s.blocks;
        s.holds = s.holds.filter(h => !gone.some(g => same(g, h)));
        hold(s, added);
        if (list || own || added.length || gone.length) s.movedAt = now();
        return structuredClone(s);
      });
      if (from !== undefined) {
        const [wanted, there] = [[from].flat().map(i => String(i).replace(/^idea:/, '')), (await fromIn(s)).map(i => i.id)];
        for (const one of wanted) if (!there.includes(one)) await ideas.goOn(one, keyOf(s));
        for (const one of there) if (!wanted.includes(one)) await ideas.goAlone(one);
      }
      return {...(await view(s, await fromIn(s))), page: (await drawn(s)).map(b => `${b.title}: ${cut(b.line, 200)}${(b.problems ?? []).map(p => ` (${p.text})`).join('')}`)};
    },
  };
};
