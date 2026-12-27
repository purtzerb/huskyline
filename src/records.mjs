import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {dayOf, writeWhole} from './backup.mjs';
import {leaks} from './map-safety.mjs';
import {isPrivate} from './private.mjs';
import {DATA_DIR, HOME, loadConfig, namesOf, PRIVATE, ROOT} from './util.mjs';

/**
 * Three short records: mistakes that happen again, a note from the lead per project, and a page per decision. Facts that git,
 * the project map or the lists hold are not copied here: the start page puts them together.
 */

export const PAGE_MOST = 2000;
/** A mistake counted this often is told to the lead. */
export const OFTEN = 3;
const MOST_MISTAKES = 200;
const MOST_PLACES = 5;

const flat = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 8);
export const unsafe = text => leaks(text) || isPrivate(text);

/** Everything kept here is shown to later chats, so it holds no secret and nothing about a person. */
const refuseUnsafe = (name, text) => {
  if (!unsafe(text)) return;
  const line = text.includes('\n') ? text.split('\n').findIndex(unsafe) + 1 : 0;
  throw new Error(`"${name}"${line ? `, line ${line},` : ''} looks like it holds a secret or private data (a password, key, code, address, phone number, bank or health detail). Say it without that; if it is a false alarm, word it differently.`);
};

const needed = (name, value, most) => {
  const text = flat(value);
  if (!text) throw new Error(`Say "${name}"`);
  if (text.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
  refuseUnsafe(name, text);
  return text;
};

const read = async (file, empty) => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return empty;
    throw error;
  }
};

/** What "…" stands for: some words, also across the end of a line, but not into the next bullet, row, heading or paragraph. */
const GAP = '[^\\n]{0,80}?(?:\\n(?![ \\t]*(?:[-|#]|\\n))[^\\n]{0,80}?)?';
/** Finds a wording in a text without its marks for bold, code and quotes, whatever its case and line breaks. */
export const saying = phrase => {
  const words = phrase.split(/…|\.\.\./).map(part => part.trim().split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')).filter(Boolean).join(GAP);
  return new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, 'iu');
};

/** The words that make two descriptions the same mistake, whatever their case, punctuation or order of spaces. */
const sameAs = what => what.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const wordsOf = what => new Set(sameAs(what).split(' ').filter(w => w.length > 3));
const mostFirst = (a, b) => b.count - a.count || b.last - a.last;

/** What a decision belongs to when it holds in every project. */
export const ALL = 'All';
const MOST_ENDS = 20;

/** The projects a page can be about: the configured ones, and Huskyline itself. */
export const pageProjects = (areas = loadConfig()) => [
  ...areas.map(a => ({name: a.name, folders: a.folders})),
  {name: 'Huskyline', folders: [...new Set([ROOT, PRIVATE]), ...namesOf(join(HOME, '.cache/huskyline-tasks'))]},
];

export const createRecords = ({folder = DATA_DIR, projects = pageProjects, now = Date.now} = {}) => {
  const fileOf = name => join(folder, `${name}.json`);
  let writing = Promise.resolve();
  /** One change at a time, each replacing the file whole. */
  const change = (name, empty, work) => {
    const next = writing.then(async () => {
      const kept = await read(fileOf(name), empty);
      const result = work(kept);
      await writeWhole(fileOf(name), JSON.stringify(kept, null, 1));
      return result;
    });
    writing = next.catch(() => {});
    return next;
  };

  const projectNamed = (given, more = []) => {
    const names = [...projects().map(p => p.name), ...more];
    const name = names.find(n => n.toLowerCase() === flat(given).toLowerCase());
    if (!name) throw new Error(`The project is one of: ${names.join(', ')}`);
    return name;
  };

  const mistakes = async () => (await read(fileOf('mistakes'), [])).sort(mostFirst);

  /** With nothing given, the list. With "id", or words said before, the same mistake is counted again. */
  const mistake = async ({what, where, id} = {}) => {
    if (what === undefined && id === undefined) return {mistakes: await mistakes()};
    const place = where === undefined ? null : needed('where', where, 100);
    const words = id === undefined ? needed('what', what, 200) : null;
    return change('mistakes', [], kept => {
      const known = id === undefined ? kept.find(m => sameAs(m.what) === sameAs(words)) : kept.find(m => m.id === id);
      if (!known && id !== undefined) throw new Error(`No mistake is called ${id}. \`mistake\` without anything lists them.`);
      const at = now();
      if (known) {
        known.count++;
        known.last = at;
        if (place) known.where = [place, ...known.where.filter(w => w !== place)].slice(0, MOST_PLACES);
        return {id: known.id, count: known.count, what: known.what};
      }
      if (!place) throw new Error('Say "where"');
      // Said in other words it would be listed twice, so what sounds alike is shown to be counted by its id instead.
      const mine = wordsOf(words);
      const alike = kept.filter(m => [...wordsOf(m.what)].filter(w => mine.has(w)).length >= 2).sort(mostFirst).slice(0, 5);
      const added = {id: `mistake-${hash(sameAs(words))}`, what: words, where: [place], count: 1, first: at, last: at};
      kept.push(added);
      // The least repeated and longest unseen one makes room.
      if (kept.length > MOST_MISTAKES) kept.splice(kept.indexOf(kept.slice(0, -1).sort(mostFirst).at(-1)), 1);
      return {id: added.id, count: 1, what: words, ...(alike.length && {alike: alike.map(({id, what, count}) => ({id, what, count}))})};
    });
  };

  const pages = () => read(fileOf('handover'), {});

  /** With "text" the page is replaced, with "" it is removed; without it, it is read. */
  const handover = async ({project, text} = {}) => {
    if (project === undefined) {
      return {pages: Object.entries(await pages()).map(([name, p]) => ({project: name, characters: p.text.length, updated: dayOf(p.at)}))};
    }
    const name = projectNamed(project);
    if (text === undefined) {
      const page = (await pages())[name];
      return {project: name, ...(page ? {updated: dayOf(page.at), text: page.text} : {text: ''})};
    }
    const page = String(text).replace(/\r/g, '').replace(/[^\P{Cc}\n\t]|\p{Cf}/gu, '').trim();
    if (page.length > PAGE_MOST) throw new Error(`The page has ${page.length} characters; keep it at ${PAGE_MOST} or fewer. Leave out what the map and the lists already say.`);
    refuseUnsafe('text', page);
    return change('handover', {}, kept => {
      if (page) kept[name] = {text: page, at: now()};
      else delete kept[name];
      return {project: name, characters: page.length};
    });
  };

  const decisionList = () => read(fileOf('decisions'), []);
  const withReplaced = list => {
    const by = new Map(list.flatMap(d => [d.replaces ?? []].flat().map(old => [old, d.id])));
    return list.map(d => (by.has(d.id) ? {...d, replacedBy: by.get(d.id)} : d));
  };

  /** The wordings a decision ends. "…" stands for a few words in between. */
  const endsOf = (given, words) => {
    if (!Array.isArray(given)) throw new Error('Say in "ends" how notes and documents put it so far, as a list like ["old monitor … errors", "check the old monitor"], so that they can be found. [] when it ends nothing');
    if (given.length > MOST_ENDS) throw new Error(`Keep "ends" to ${MOST_ENDS} wordings`);
    return given.map(phrase => {
      const text = needed('ends', phrase, 100);
      if (sameAs(text).split(' ').length < 2) throw new Error(`"${text}" is one word, which also finds what says that it is over. Give the words around it`);
      if (words.some(w => saying(text).test(w))) throw new Error(`"${text}" is also what the decision itself says`);
      return text;
    });
  };

  /**
   * Adds a page. None is ever rewritten: a new one says which it replaces, one or several. With only "id" and "ends", further
   * wordings that an earlier one ends are added to it.
   */
  const decide = async ({id: known, project, title, what, why, who, date, replaces, ends} = {}) => {
    if (known !== undefined) {
      return change('decisions', [], kept => {
        const page = kept.find(d => d.id === known);
        if (!page) throw new Error(`No decision is called ${known}. \`decisions\` lists them.`);
        page.ends = [...new Set([...(page.ends ?? []), ...endsOf(ends, [page.title, page.what])])];
        return {id: known, ends: page.ends};
      });
    }
    const day = date === undefined ? dayOf(now()) : flat(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw new Error('"date" is a day like 2027-01-04');
    const page = {
      project: projectNamed(project, [ALL]), title: needed('title', title, 100), what: needed('what', what, 500),
      why: needed('why', why, 700), who: needed('who', who, 60), date: day,
    };
    const over = endsOf(ends, [page.title, page.what]);
    const id = `dec-${hash(JSON.stringify([page.project, sameAs(page.title), sameAs(page.what)]))}`;
    const older = [replaces ?? []].flat();
    return change('decisions', [], kept => {
      if (kept.some(d => d.id === id)) return {id, already: true};
      for (const name of older) {
        const old = withReplaced(kept).find(d => d.id === name);
        if (!old) throw new Error(`No decision is called ${name}. \`decisions\` lists them.`);
        if (old.replacedBy) throw new Error(`${name} was already replaced by ${old.replacedBy}. Replace that one.`);
      }
      kept.push({id, ...page, ends: over, ...(older.length && {replaces: older.length === 1 ? older[0] : older}), addedAt: now()});
      return {id};
    });
  };

  /**
   * The decisions that hold, newest first. "find" looks for all its words in every page, replaced ones included, which say
   * what replaced them. "id" gives one page.
   */
  const decisions = async ({find, project, id, all = false} = {}) => {
    const list = withReplaced(await decisionList());
    if (id !== undefined) {
      const page = list.find(d => d.id === id);
      if (!page) throw new Error(`No decision is called ${id}`);
      return page;
    }
    const name = project === undefined ? null : projectNamed(project, [ALL]);
    const words = sameAs(String(find ?? '')).split(' ').filter(Boolean);
    const found = list.filter(d => {
      if (name && ![name, ALL].includes(d.project)) return false;
      if (!words.length) return all || !d.replacedBy;
      const text = sameAs([d.project, d.title, d.what, d.why, d.who, d.date].join(' '));
      return words.every(w => text.includes(w));
    });
    return {decisions: found.sort((a, b) => Number(Boolean(a.replacedBy)) - Number(Boolean(b.replacedBy)) || b.date.localeCompare(a.date) || b.addedAt - a.addedAt)};
  };

  return {mistake, mistakes, handover, pages, decide, decisions};
};
