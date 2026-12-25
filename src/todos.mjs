import {randomUUID} from 'node:crypto';
import {readFileSync, renameSync} from 'node:fs';
import {mkdir, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';

const SECTION = /^=+\s*(\S.*?)\s*=+\s*$/;
const ITEM = /^(\s*)(?:(\d+)\.\s*)?-?\s*\[([ xX]?)\]\s+(\S.*)$/;
const KEEP_BACKUPS = 40;
/** Stands behind a todo the inbox sync put on a list, before who asked and when. Such work waits for the owner's yes. */
export const FROM_MESSAGE = 'from a message: ';

const indentOf = line => line.length - line.trimStart().length;

/** Reads a list in the owner's own format: `==== SECTION ====` headings and `12. -[] text` items with indented notes. */
export const parse = text => {
  const items = [];
  let section = '';
  let current = null;
  text.split('\n').forEach((raw, line) => {
    const heading = raw.match(SECTION);
    if (heading) {
      section = heading[1];
      current = null;
      return;
    }
    const item = raw.match(ITEM);
    if (item) {
      const [, indent, number, mark, title] = item;
      current = {line, raw, section, depth: indent.length, number: number ? Number(number) : null, done: mark.toLowerCase() === 'x', text: title, notes: [], ...(title.includes(`(${FROM_MESSAGE}`) && {fromMessage: true})};
      items.push(current);
      return;
    }
    if (!raw.trim()) current = null;
    else if (current && indentOf(raw) > current.depth) current.notes.push(raw.trim());
    else current = null;
  });
  return items;
};

/** Every number a line starts with, also one that is not a todo: the owner refers to those too. */
const numbersIn = text => [...text.matchAll(/^\s*(\d+)\.\s/gm)].map(m => Number(m[1]));

const queues = new Map();
const TRIES = 5;

/**
 * Changes a list one at a time, and starts over when somebody else wrote the file in between, so neither a second
 * request nor an agent that edits the list by hand loses its line.
 */
const edit = (file, backups, change) => {
  const attempt = async () => {
    for (let i = 0; i < TRIES; i++) {
      const before = await readFile(file, 'utf8');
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

/** Agents edit these files too, so a change applies only to the exact line that was on screen. */
export const setDone = ({file, line, raw, done}, backups) => edit(file, backups, content => {
  const lines = content.split('\n');
  let at = line;
  if (lines[at] !== raw) {
    const moved = lines.flatMap((l, i) => (l === raw ? [i] : []));
    if (moved.length !== 1) throw new Error('This item changed in the file. The list has been reloaded; try again.');
    at = moved[0];
  }
  lines[at] = lines[at].replace(/\[[ xX]?\]/, done ? '[x]' : '[]');
  return {text: lines.join('\n')};
});

/**
 * Numbers are how the owner refers to items, so a new one is never a number that was used before. A list whose numbers mean
 * something else, such as tickets, passes its own `number`, or null for none.
 */
export const add = async ({file, section, text, number: given}, backups) => {
  const title = text.replace(/\s+/g, ' ').trim();
  if (!title) throw new Error('Write something first');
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
    lines.splice(end, 0, `${number ? `${number}. ` : ''}-[] ${title}`);
    return {text: lines.join('\n'), result: {number}};
  });
};

export const readList = async file => {
  const [text, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
  return {file, changedAt: info.mtimeMs, items: parse(text), numbers: numbersIn(text)};
};
