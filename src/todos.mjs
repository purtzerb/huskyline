import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync, renameSync} from 'node:fs';
import {mkdir, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';

const SECTION = /^=+\s*(\S.*?)\s*=+\s*$/;
const ITEM = /^(\s*)(?:(\d+)\.\s*)?-?\s*\[([ xX]?)\]\s+(\S.*)$/;
/** What only stands there to be watched is a note, not something to do. */
const WATCHED = /^WATCH(?=$|:|\s*\()/;
const KEEP_BACKUPS = 40;
/** Stands behind a todo the inbox sync put on a list, before who asked and when. Such work waits for the owner's yes. */
export const FROM_MESSAGE = 'from a message: ';
/** Stands before a todo that an agent wrote for the lead: `12. -[] lead: Change the staging password`. The owner does not have to read those. */
const FOR_LEAD = /^lead:\s+(?=\S)/i;

const indentOf = line => line.length - line.trimStart().length;

/** Lines without the indent they share. */
const dedent = lines => {
  const least = Math.min(...lines.map(indentOf));
  return lines.map(l => l.slice(least).trimEnd()).join('\n');
};

/**
 * Reads a list in the owner's own format: `==== SECTION ====` headings and `12. -[] text` items with indented notes. `details`
 * are those notes as they stand, `notes` each line of them by itself.
 */
export const parse = text => {
  const items = [];
  let section = '';
  let current = null;
  const lines = text.split('\n');
  lines.forEach((raw, line) => {
    const heading = raw.match(SECTION);
    if (heading) {
      section = heading[1];
      current = null;
      return;
    }
    const item = raw.match(ITEM);
    if (item) {
      const [, indent, number, mark, title] = item;
      current = {line, raw, section, depth: indent.length, number: number ? Number(number) : null, done: mark.toLowerCase() === 'x', text: title.replace(FOR_LEAD, ''), notes: [], details: '', ...(FOR_LEAD.test(title) && {forLead: true}), ...(WATCHED.test(section) && {watch: true}), ...(title.includes(`(${FROM_MESSAGE}`) && {fromMessage: true})};
      items.push(current);
      return;
    }
    if (!raw.trim()) current = null;
    else if (current && indentOf(raw) > current.depth) current.notes.push(raw.trim());
    else current = null;
  });
  for (const item of items) if (item.notes.length) item.details = dedent(lines.slice(item.line + 1, item.line + 1 + item.notes.length));
  return items;
};

/** Whether a todo is still to be done. */
export const isOpen = item => !item.done && !item.watch;

/** Every number a line starts with, also one that is not a todo: the owner refers to those too. */
const numbersIn = text => [...text.matchAll(/^\s*(\d+)\.\s/gm)].map(m => Number(m[1]));

/** What went wrong with a list in words for the owner. What the system said is for the log. */
const readable = error => {
  if (error.code !== 'ENOENT') console.error(`Todos: ${error.message}`);
  const text = error.code === 'ENOENT' ? 'This list is not there any more.' : ['EACCES', 'EPERM'].includes(error.code) ? 'Huskyline is not allowed to read this list.' : 'This list could not be read just now.';
  return Object.assign(new Error(text), {code: error.code});
};
const textOf = file => readFile(file, 'utf8').catch(error => {
  throw readable(error);
});

/** A list that is not there, but was changed here before, has gone: an empty one in its place would hide that. */
const hasGone = async (file, backups) => Boolean(backups) && (await readdir(backups).catch(() => [])).some(name => name.startsWith(`${basename(file)}.`));

/** Makes a list that is not there yet, with the heading new todos go under. */
export const startList = async (file, section, backups) => {
  if (existsSync(file) || (await hasGone(file, backups))) return;
  await mkdir(dirname(file), {recursive: true});
  await writeFile(file, `================ ${section} ================\n`, {mode: 0o600, flag: 'wx'}).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
};

const queues = new Map();
const TRIES = 5;

/**
 * Changes a list one at a time, and starts over when somebody else wrote the file in between, so neither a second
 * request nor an agent that edits the list by hand loses its line.
 */
const edit = (file, backups, change) => {
  const attempt = async () => {
    for (let i = 0; i < TRIES; i++) {
      const before = await textOf(file);
      const {text, result} = change(before);
      const name = basename(file);
      const partial = `${file}.${randomUUID()}.huskyline-tmp`;
      try {
        await mkdir(backups, {recursive: true});
        await writeFile(partial, text, {mode: (await stat(file)).mode});
        await writeFile(join(backups, `${name}.${new Date().toISOString().replace(/[:.]/g, '-')}`), before);
        // Without a pause in between, so there is next to no time for another program to write.
        if (readFileSync(file, 'utf8') !== before) continue;
        renameSync(partial, file);
      } finally {
        await rm(partial, {force: true});
      }
      const old = (await readdir(backups)).filter(f => f.startsWith(`${name}.`)).sort().slice(0, -KEEP_BACKUPS);
      await Promise.all(old.map(f => rm(join(backups, f), {force: true})));
      return result;
    }
    throw new Error(`${basename(file)} keeps changing. Try again in a moment.`);
  };
  const next = (queues.get(file) ?? Promise.resolve()).then(attempt);
  queues.set(file, next.catch(() => {}));
  return next;
};

/**
 * Ticks a todo or opens it again (`done`), and writes its details (`details.after`). Agents edit these files too, so a
 * change applies only to the exact line that was on screen, and to details that still say what they said there.
 * Returns the line and the details as they stand now.
 */
export const change = ({file, line, raw, done, details}, backups) => edit(file, backups, content => {
  const lines = content.split('\n');
  let at = line;
  if (lines[at] !== raw) {
    const moved = lines.flatMap((l, i) => (l === raw ? [i] : []));
    if (moved.length !== 1) throw new Error('This item changed in the file. The list has been reloaded; try again.');
    at = moved[0];
  }
  if (details) {
    const item = parse(content).find(i => i.line === at);
    if (item.details.trim() !== details.before.trim()) throw new Error('The details of this todo changed in the file meanwhile. Look at them and save again.');
    const old = lines.slice(at + 1, at + 1 + item.notes.length);
    const indent = ' '.repeat(old.length ? Math.min(...old.map(indentOf)) : item.depth + 4);
    // An empty line would end the details, and a line with a box of its own would be another todo.
    const now = details.after.split(/\r?\n/).filter(l => l.trim()).map(l => indent + (ITEM.test(l) ? `• ${l.trim()}` : l.trimEnd()));
    lines.splice(at + 1, old.length, ...now);
  }
  if (done !== undefined) lines[at] = lines[at].replace(/\[[ xX]?\]/, done ? '[x]' : '[]');
  const text = lines.join('\n');
  return {text, result: {raw: lines[at], details: parse(text).find(i => i.line === at).details}};
});

/**
 * Numbers are how the owner refers to items, so a new one is never a number that was used before. A list whose numbers mean
 * something else, such as tickets, passes its own `number`, or null for none. `notes` are lines that stand below it.
 */
export const add = async ({file, section, text, forLead, number: given, notes = []}, backups) => {
  const words = text.replace(/\s+/g, ' ').trim();
  if (!words) throw new Error('Write something first');
  const title = forLead && !FOR_LEAD.test(words) ? `lead: ${words}` : words;
  await startList(file, section, backups);
  return edit(file, backups, content => {
    const lines = content.split('\n');
    const start = lines.findIndex(l => l.match(SECTION)?.[1].startsWith(section));
    if (start < 0) throw new Error(`${basename(file)} has no "${section}" section`);
    const next = lines.findIndex((l, i) => i > start && SECTION.test(l));
    let end = next < 0 ? lines.length : next;
    while (end > start + 1 && !lines[end - 1].trim()) end--;

    const used = numbersIn(content);
    let number = given;
    if (number && used.includes(number)) throw new Error(`Number ${number} is already on the list`);
    if (number === undefined) {
      const inSection = parse(content).filter(i => i.section.startsWith(section) && i.number).map(i => i.number);
      number = Math.max(0, ...inSection) + 1;
      while (used.includes(number)) number++;
    }
    lines.splice(end, 0, `${number ? `${number}. ` : ''}-[] ${title}`, ...notes.map(n => `   ${n}`));
    return {text: lines.join('\n'), result: {number}};
  });
};

/** A list nobody has made yet is an empty one. With `backups` one that has gone is told from it. */
export const readList = async (file, backups) => {
  const text = await textOf(file).catch(async error => {
    if (error.code !== 'ENOENT' || (await hasGone(file, backups))) throw error;
    return null;
  });
  if (text === null) return {file, items: [], numbers: []};
  const info = await stat(file);
  return {file, changedAt: info.mtimeMs, items: parse(text), numbers: numbersIn(text)};
};
