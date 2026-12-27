import {open, stat} from 'node:fs/promises';
import {itemsOf, slim} from './chat-file.mjs';

/** Finds words in a talk, also in a long one, by reading its file from the end. Nothing of it is kept. */
const PART = 4 * 1024 * 1024;
const MOST_FOUND = 40;
/** So much on each side of a place that was found. */
const BESIDE = 512 * 1024;
const NEAR = 25;

const partOf = async (handle, from, to) => {
  const {buffer, bytesRead} = await handle.read(Buffer.alloc(to - from), 0, to - from, from);
  return buffer.subarray(0, bytesRead);
};
/** What one line says to whoever reads along: what they typed, and what was answered. */
const saidIn = entry => (entry?.kind === 'user' && entry.typed ? {k: 'me', text: entry.text} : entry?.kind === 'reply' ? {k: 'said', text: entry.parts.map(p => p.text).filter(Boolean).join('\n')} : null);
const around = (text, at, length) => {
  const from = Math.max(0, at - 60);
  return `${from ? '…' : ''}${text.slice(from, at + length + 120).replace(/\s+/g, ' ').trim()}${text.length > at + length + 120 ? '…' : ''}`;
};

/** The newest first: {at, time, k, text}. `at` is where its line begins. */
export const findIn = async (file, words, {blobs, part = PART, most = MOST_FOUND} = {}) => {
  const wanted = words.trim().toLowerCase();
  if (wanted.length < 2) throw new Error('Write at least two letters');
  // As it stands in the file, where a quote mark has a backslash before it. A line without it is not read further.
  const raw = JSON.stringify(wanted).slice(1, -1);
  const found = [];
  const handle = await open(file);
  try {
    let {size: to} = await handle.stat();
    // What is left of a line whose beginning lies in the part before.
    let rest = Buffer.alloc(0);
    while (to > 0 && found.length < most) {
      const from = Math.max(0, to - part);
      const bytes = Buffer.concat([await partOf(handle, from, to), rest]);
      const first = from === 0 ? 0 : bytes.indexOf(10) + 1;
      if (from > 0 && first === 0) {
        rest = bytes;
        to = from;
        continue;
      }
      for (let end = bytes.length; end > first && found.length < most; ) {
        const begin = Math.max(first, bytes.lastIndexOf(10, end - 2) + 1);
        const line = bytes.toString('utf8', begin, end);
        if (line.toLowerCase().includes(raw)) {
          const entry = slim(line, {blobs});
          const said = saidIn(entry);
          const at = said ? said.text.toLowerCase().indexOf(wanted) : -1;
          if (at >= 0) found.push({at: from + begin, time: entry.at, k: said.k, text: around(said.text, at, wanted.length)});
        }
        end = begin;
      }
      rest = bytes.subarray(0, first);
      to = from;
    }
  } finally {
    await handle.close();
  }
  return found;
};

/** The talk around a line that was found: {items, id}, `id` of what was said there. */
export const placeIn = async (file, at, {blobs, beside = BESIDE} = {}) => {
  const {size} = await stat(file);
  if (!Number.isInteger(at) || at < 0 || at >= size) throw new Error('It is not in the talk any more');
  const handle = await open(file);
  try {
    const from = Math.max(0, at - beside);
    const bytes = await partOf(handle, from, Math.min(size, at + beside));
    const entries = [];
    let hit;
    for (let begin = from === 0 ? 0 : bytes.indexOf(10) + 1; begin < bytes.length; ) {
      const end = bytes.indexOf(10, begin);
      if (end < 0) break;
      const entry = slim(bytes.toString('utf8', begin, end), {blobs});
      if (entry) entries.push(entry);
      if (from + begin === at) hit = entry;
      begin = end + 1;
    }
    const items = itemsOf(entries, {asides: true});
    const its = one => one.id === hit?.id || one.id.startsWith(`${hit?.id}-`);
    // A line between two steps stands with them.
    const i = items.findIndex(item => its(item) || item.steps?.some(its));
    if (!hit || i < 0) throw new Error('It is not in the talk any more');
    return {id: items[i].id, items: items.slice(Math.max(0, i - NEAR), i + NEAR)};
  } finally {
    await handle.close();
  }
};
