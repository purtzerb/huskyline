import {createHash} from 'node:crypto';
import {mkdir, readFile, realpath, rename, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {leaks, SECRET_PLACE, secretIn} from './map-safety.mjs';
import {DATA_DIR, expand, OWNER, OWNER_WORDS} from './util.mjs';

/**
 * Facts any chat hands in for the map. They only wait here: many chats write at once and some read text nobody can trust,
 * so the nightly run checks each against its source before the map says it.
 */
const MOST_WAITING = 100;

export const notesFile = folder => join(folder, 'map/notes.json');
export const readNotes = async (folder = DATA_DIR) => {
  try {
    return JSON.parse(await readFile(notesFile(folder), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
};

let writing = Promise.resolve();
/** One change at a time, each replacing the file whole. */
export const changeNotes = (folder, change) => {
  const next = writing.then(async () => {
    await mkdir(join(folder, 'map'), {recursive: true, mode: 0o700});
    const notes = await readNotes(folder);
    const result = change(notes);
    const file = notesFile(folder);
    await writeFile(`${file}.tmp`, JSON.stringify(result.notes, null, 1), {mode: 0o600});
    await rename(`${file}.tmp`, file);
    return result.value;
  });
  writing = next.catch(() => {});
  return next;
};

const flat = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();

/** Words of the owner's are a decision, which no file can confirm. */
const DECIDED = new RegExp(String.raw`\b${OWNER_WORDS}\b[^.;]{0,40}\b(said|says|decided|decides|wants|told|asked|confirmed|approved|allows|allowed)\b`, 'i');

const MEMORY = /\/\.claude\/projects\/[^/]+\/memory\//;

/**
 * A source somebody can look at: a web address, or a file in a project's folders, repos or memory notes. Whether it counts
 * as evidence is decided at night; a note whose source does not goes to the lead as a suggestion.
 */
export const checkedSource = async (source, roots) => {
  if (/^https?:\/\//i.test(source)) {
    const url = new URL(source);
    if (url.username || url.password || leaks(source)) throw new Error('That address holds something private, so it cannot be a source');
    return source;
  }
  if (!/^[~/]/.test(source)) throw new Error('Give a source that can be checked: a file path starting with / or ~, or a web address');
  const path = await realpath(expand(source.replace(/:\d+(-\d+)?$/, ''))).catch(() => null);
  if (!path) throw new Error('That source cannot be used: it does not exist');
  if (SECRET_PLACE.test(path)) throw new Error('That source cannot be used: it is a place that holds secrets');
  const within = await Promise.all(roots.map(r => realpath(r).catch(() => r)));
  if (!MEMORY.test(path) && !within.some(r => path === r || path.startsWith(`${r}/`))) throw new Error("That source cannot be used: it is outside the projects' folders");
  const about = await stat(path);
  if (about.isFile() && (about.size > 200_000 || secretIn(await readFile(path, 'utf8')))) throw new Error('That source cannot be used: it holds something that looks like a secret, or is too large to check');
  return source;
};

export const addNote = async ({project, fact, source, from} = {}, {folder = DATA_DIR, projects, roots, now = Date.now()}) => {
  const name = projects.find(p => p.toLowerCase() === flat(project).toLowerCase());
  if (!name) throw new Error(`The project is one of: ${projects.join(', ')}`);
  const words = flat(fact);
  if (!words) throw new Error('Say the fact in "fact"');
  if (words.length > 300) throw new Error('Keep the fact under 300 characters');
  if (leaks(words) || /(^|\s)@\S/.test(words)) throw new Error('The fact holds a secret, an address or an @file, which never go into the map');
  if (DECIDED.test(words)) throw new Error(`What ${OWNER} said is a decision, not a fact for the map. Tell the lead chat, which records it with \`decide\`; then every chat gets it at once.`);
  const checked = await checkedSource(flat(source), roots);
  const id = `note-${createHash('sha256').update(`${name}\0${words}\0${checked}`).digest('hex').slice(0, 8)}`;
  return changeNotes(folder, notes => {
    if (notes.some(n => n.id === id)) return {notes, value: {id, waiting: notes.length, already: true}};
    if (notes.length >= MOST_WAITING) throw new Error(`${MOST_WAITING} notes already wait; the nightly run has to work through them first`);
    const next = [...notes, {id, project: name, fact: words, source: checked, at: now, ...(from && {from})}];
    return {notes: next, value: {id, waiting: next.length}};
  });
};
