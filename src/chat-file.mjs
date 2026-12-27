import {createHash} from 'node:crypto';
import {createReadStream, existsSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {basename, extname, join} from 'node:path';
import {linesIn} from './files.mjs';
import {KINDS} from './shows.mjs';
import {expand} from './util.mjs';

/**
 * The talk as it stands in omp's own session file, made small enough to draw. The file is only ever read here. omp adds a line for
 * every message as soon as it is over, so what is in this file was said, and what is not in it was not taken in.
 */

/** So much of the end is read first, and as much again for each step back. */
const STEP = 1024 * 1024;
const MOST_OUT = 1200;
const MOST_TEXT = 60_000;
const MOST_NOTE = 4000;
const INTERRUPTED = /^Request was aborted|aborted/i;

export const hashOf = text => createHash('sha256').update(String(text).trim()).digest('hex');
const cut = (text, most) => (text.length > most ? `${text.slice(0, most).trimEnd()}…` : text);
const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim();
export const textsIn = content => (typeof content === 'string' ? [content] : (content ?? []).filter(b => b.type === 'text').map(b => b.text));
const textOf = content => textsIn(content).join('\n');

/** What goes along when somebody sends a picture and says nothing. omp takes no message without words. */
export const ONLY_PICTURE = 'See what I sent.';
/**
 * What a message is about stands before the words, as omp gets nothing but text. It is taken out again where the talk is drawn, and
 * is never taken for the owner's words (`ownPart` leaves out whatever stands in such marks).
 */
const ABOUT = /^<about\b[^>]*>[\s\S]*?<\/about>\s*/;
const plain = text => String(text).replace(/[<>&"]/g, ' ').replace(/\s+/g, ' ').trim();
export const keyOf = ({kind, id}) => `${kind}:${id}`;
export const withAbout = (text, about) => (about && !isCommand(text) ? `<about kind="${plain(about.kind)}" id="${plain(about.id)}">${plain(about.title ?? '')}</about>\n\n${text}` : text);

/** The number Huskyline gives each message stands at its end, as omp keeps no other word of whoever sent it. A command gets none: all behind it is its own. */
const MARK = /\s*<husky-id>([0-9a-zA-Z-]*)<\/husky-id>/g;
export const isCommand = text => text.startsWith('/');
export const withMark = (text, id) => (isCommand(text) ? text : `${text}\n\n<husky-id>${id}</husky-id>`);
export const unmarked = text => text.replace(MARK, '');
/** What a message of omp's file holds, for everybody who reads one: its words, and Husky's number for it. omp may add remarks of its own to it. */
export const sentIn = content => {
  const all = textOf(content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
  return {text: unmarked(all).trim(), mark: [...all.matchAll(MARK)].at(-1)?.[1]};
};
/** What of an answer the owner gets to see. What a chat asks beyond that, or in a remark the page leaves out, was not asked. */
export const shownOf = text => cut(unmarked(text).replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim(), MOST_TEXT);

const TITLES = {bash: 'Ran a command', read: 'Read a file', write: 'Wrote a file', edit: 'Changed a file', ast_edit: 'Changed files', grep: 'Searched', glob: 'Looked for files', web_search: 'Searched the web', task: 'Handed out', eval: 'Worked it out', wait: 'Waited', ask: 'Asked you', todo: 'Planned', lsp: 'Checked the code'};
/** Agents say in "i" what a step is for, in a few words. That says more to a person than the command. */
export const stepOf = ({id, name, arguments: args = {}}) => {
  const target = [args.command, args.path, args.pattern, args.query, args.url].find(v => typeof v === 'string' && v);
  return {id, name, title: flat(args.i) || TITLES[name] || name, target: target ? cut(flat(target), 160) : undefined};
};

const EXT = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp'};
/** Pictures of a message, as files: omp keeps them in its store under their hash. A tiny one stands in the line itself. */
const picturesIn = (content, blobs, small) => (Array.isArray(content) ? content : []).filter(b => b.type === 'image').flatMap(({data = '', mimeType}) => {
  const mime = Object.hasOwn(EXT, mimeType) ? mimeType : 'image/png';
  const hash = /^blob:sha256:([0-9a-f]{64})$/.exec(data)?.[1];
  if (hash) {
    const path = join(blobs, hash);
    return existsSync(path) ? [{path, mime}] : [];
  }
  const path = small?.(data, EXT[mime]);
  return path ? [{path, mime}] : [];
});

const LOCAL = /!\[[^\]\n]*\]\((?:file:\/\/)?(\/[^)\n]+?\.(?:png|jpe?g|gif|webp))\)|`((?:~|\/)[^`\n]+?\.(?:png|jpe?g|gif|webp|svg|pdf|mp4|m4v|mov|webm|mp3|m4a|wav|csv|zip|stl|3mf|html))`/gi;
/** Files of this Mac an answer names: pictures to show, others to open. */
const filesIn = text => {
  const found = new Set();
  for (const [, shown, named] of text.matchAll(LOCAL)) {
    const path = expand(decodeURI((shown ?? named).replaceAll('%', '%25')));
    if (existsSync(path)) found.add(path);
  }
  return [...found].slice(0, 8);
};
const MIME = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp'};

const endOf = path => path.split('.').at(-1).toLowerCase();
/** Pictures to show at once, and files to open. */
const sortedFiles = paths => ({
  pictures: paths.filter(p => MIME[endOf(p)]).map(path => ({path, mime: MIME[endOf(path)]})),
  files: paths.filter(p => !MIME[endOf(p)]).map(path => ({path, name: basename(path), kind: KINDS[extname(path).toLowerCase()]})),
});

/** One line of the file as what is kept of it, or null when it is nothing for the talk. All lines count for the order, so the others stay as links. */
export const slim = (line, {blobs, small}) => {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const {type, id, parentId = null, message: m} = entry;
  if (!id || type === 'session' || type === 'title') return null;
  const base = {id, parentId, at: Date.parse(entry.timestamp) || 0};
  if (type === 'compaction') return {...base, kind: 'mark', text: 'Earlier parts are summed up from here on'};
  if (type === 'reset_boundary') return {...base, kind: 'mark', text: 'Began anew'};
  if (type === 'custom_message') {
    // What the owner wrote on the Chat page while the chat runs in Tern goes in beside a turn, as anything from outside does.
    const {text, mark} = entry.customType === 'huskyline.message' ? sentIn(entry.content) : {};
    if (mark) return {...base, kind: 'user', mark, said: base.at, hash: hashOf(text), typed: true, text: cut(text, MOST_TEXT), ...sortedFiles([...textOf(entry.content).slice(text.length).matchAll(/^File: (\/.+)$/gm)].map(([, path]) => path))};
  }
  if (type === 'custom_message') return entry.display === false ? base : {...base, kind: 'note', from: String(entry.customType ?? ''), text: cut(textOf(entry.content).trim(), MOST_NOTE)};
  if (type !== 'message' || !m) return base;
  if (m.role === 'user') {
    const {text, mark} = sentIn(m.content);
    return {...base, kind: 'user', mark, said: m.timestamp ?? base.at, hash: hashOf(text), typed: m.attribution === 'user' && !m.parentIrc, text: cut(text.replace(ABOUT, ''), MOST_TEXT), pictures: picturesIn(m.content, blobs, small)};
  }
  if (m.role === 'assistant') {
    const parts = (m.content ?? []).flatMap(b => (b.type === 'text' && shownOf(b.text) ? [{text: shownOf(b.text)}] : b.type === 'toolCall' ? [{step: stepOf(b)}] : b.type === 'thinking' ? [{thought: true}] : []));
    return {...base, kind: 'reply', said: m.timestamp ?? base.at, parts, model: m.model, stop: m.stopReason, ...(m.stopReason === 'error' && {error: cut(flat(m.errorMessage) || 'It could not answer', 300)})};
  }
  if (m.role === 'toolResult') {
    const answers = m.toolName === 'ask' ? m.details?.answers?.map(a => ({question: flat(a.question), answer: flat(a.answer)})) : undefined;
    return {...base, kind: 'result', call: m.toolCallId, failed: m.isError === true, out: cut(textOf(m.content).trim(), MOST_OUT), took: m.details?.wallTimeMs, pictures: picturesIn(m.content, blobs, small), ...(answers?.length && {answers})};
  }
  return base;
};

/** The entries that lead to the last one: what was gone back on is not part of the talk. */
export const branchOf = entries => {
  const byId = new Map(entries.map(e => [e.id, e]));
  const branch = [];
  const seen = new Set();
  for (let e = entries.at(-1); e && !seen.has(e.id); e = byId.get(e.parentId)) {
    seen.add(e.id);
    branch.push(e);
  }
  return branch.reverse();
};

/**
 * What the pane draws, oldest first. All steps between two sentences are one item, "work". `how(entry)` says how a message of the
 * owner came in: "tap", "key", or undefined when Huskyline never got it from them. `working` is whether omp is at it now.
 *
 * Each item knows where it belongs. `thread` is the thing it is about ("idea:i-1a2b"), by `about(entry)` of the message that began
 * the turn. `behind` marks a turn that nobody but a program began: a report of an agent, a routine, a note.
 */
/**
 * A line said on the way from one step to the next. What is longer, holds a drawing, a table or a file, asks something or stresses a
 * word is meant for whoever reads along.
 */
const MOST_ASIDE = 300;
const isAside = text => text.length <= MOST_ASIDE && !/\*\*|\?/.test(text) && !/^\s*(?:```|\|)|\n\s*(?:\n|```|\||[-*] |\d+\. )/.test(text) && !filesIn(text).length;

/** With `asides` a line said between two steps is a step itself. */
export const itemsOf = (branch, {how = () => 'typed', about = () => undefined, working = false, asides = false} = {}) => {
  const items = [];
  let work = null;
  const steps = new Map();
  const atWork = e => (work ??= (items.push({k: 'work', id: `w-${e.id}`, at: e.at, steps: [], thoughts: 0, pictures: []}), items.at(-1)));
  const add = item => {
    work = null;
    items.push(item);
  };
  /** Where what comes now belongs, and whether the turn that said so is still open. */
  let place = {};
  let open = false;
  /** The last line that was folded, while nothing was said after it. */
  let aside = null;
  for (const e of branch) {
    if (e.kind === 'user' || (e.kind === 'note' && !open)) aside = null;
    const before = items.length;
    if (e.kind === 'user' && e.typed) {
      const on = about(e);
      place = on ? {thread: keyOf(on)} : {};
      open = true;
      add({k: 'me', id: e.id, at: e.at, text: e.text === ONLY_PICTURE && (e.pictures.length || e.files?.length) ? '' : e.text, pictures: e.pictures, files: e.files, how: how(e)?.how ?? 'unknown'});
    } else if (e.kind === 'user' || e.kind === 'note') {
      // What comes along with an answer that is on its way is a step of it. By itself it begins a turn of its own.
      if (open) atWork(e).steps.push({id: e.id, name: 'note', from: e.from ?? 'agent', status: 'done', out: e.text.slice(0, MOST_OUT)});
      else {
        place = {behind: true};
        open = true;
        add({k: 'note', id: e.id, at: e.at, from: e.from ?? 'agent', text: e.text});
      }
    } else if (e.kind === 'mark') add({k: 'mark', id: e.id, at: e.at, text: e.text});
    else if (e.kind === 'reply') {
      for (const [i, p] of e.parts.entries()) {
        if (p.thought) atWork(e).thoughts++;
        else if (p.step) {
          const step = {...p.step, at: e.at, status: 'open'};
          steps.set(step.id, step);
          atWork(e).steps.push(step);
        } else if (asides && e.parts.some(o => o.step) && isAside(p.text)) {
          const step = {id: `${e.id}-${i}`, name: 'words', title: p.text.trim().replace(/`+/g, '').replace(/\s+/g, ' '), status: 'done', at: e.at};
          atWork(e).steps.push(step);
          aside = {step, work, text: p.text};
        } else {
          aside = null;
          add({k: 'said', id: `${e.id}-${i}`, at: e.at, text: p.text, ...sortedFiles(filesIn(p.text))});
        }
      }
      if (!e.parts.some(p => p.step)) {
        // Whoever ends without a word has said its last one before.
        if (aside && !e.parts.some(p => p.text)) {
          aside.work.steps.splice(aside.work.steps.indexOf(aside.step), 1);
          add({k: 'said', id: aside.step.id, at: aside.step.at, text: aside.text, pictures: [], files: []});
        }
        aside = null;
        open = false;
      }
      if (e.stop === 'aborted') add({k: 'mark', id: `${e.id}-cut`, at: e.at, text: 'Stopped here'});
      if (e.error) add({k: 'mark', id: `${e.id}-cut`, at: e.at, bad: true, text: INTERRUPTED.test(e.error) ? 'Stopped here' : e.error});
    } else if (e.kind === 'result') {
      const step = steps.get(e.call);
      if (step) Object.assign(step, {status: e.failed ? 'error' : 'done', out: e.out, took: e.took ?? Math.max(0, e.at - step.at)});
      const whole = items.findLast(i => i.k === 'work' && i.steps.includes(step));
      if (whole && e.pictures.length) whole.pictures = [...whole.pictures, ...e.pictures].slice(0, 6);
      if (e.answers) add({k: 'answered', id: e.id, at: e.at, answers: e.answers});
    }
    for (const item of items.slice(before)) Object.assign(item, place);
  }
  for (const step of steps.values()) if (step.status === 'open') step.status = working ? 'running' : 'cut';
  // A thought alone before an answer is not worth a line.
  return items.filter(i => i.k !== 'work' || i.steps.some(s => s.name !== 'note'));
};

const firstSentence = text => cut(flat(text.replace(/[*_`#>]/g, '')).match(/^.{1,160}?[.!?](?=\s|$)/)?.[0] ?? flat(text), 160);

/**
 * One view of the talk. The master chat is what was said there, and nothing of what was said elsewhere: a turn a program began is one
 * line, `behind`, and what belongs to a thing is only counted in `threads`. With `thread` it is the talk of that thing alone.
 */
export const viewOf = (items, thread) => {
  if (thread) return {items: items.filter(i => i.thread === thread), threads: []};
  const shown = [];
  const threads = new Map();
  for (const item of items) {
    if (item.thread) {
      const one = threads.get(item.thread) ?? {key: item.thread, said: 0};
      threads.set(item.thread, {...one, at: item.at, said: one.said + (item.k === 'said' ? 1 : 0), ...(item.k === 'said' && {last: firstSentence(item.text)})});
    } else if (item.behind) {
      let one = shown.at(-1);
      if (one?.k !== 'behind') shown.push((one = {k: 'behind', id: `b-${item.id}`, at: item.at, items: [], notes: 0}));
      one.items.push(item);
      one.at = item.at;
      if (item.k === 'note') one.notes++;
      if (item.k === 'said') one.text = firstSentence(item.text);
    } else shown.push(item);
  }
  return {items: shown, threads: [...threads.values()]};
};

/** Whether the talk ends in the middle: somebody was asked, or a step was begun, and no answer followed. */
export const endsOpen = branch => {
  const last = branch.findLast(e => ['user', 'reply', 'result'].includes(e.kind));
  return Boolean(last) && (last.kind !== 'reply' || last.stop === 'aborted' || last.stop === 'error' || last.parts.some(p => p.step));
};

/** Follows one session file: its end first, what was added since with each `look`, and earlier parts when asked. */
export const followFile = ({file, blobs, small, step = STEP}) => {
  let entries = [];
  /** What has been read reaches from `start` to `end`. */
  let start = 0;
  let end = 0;
  let inode;
  const read = async (handle, from, to) => {
    const {buffer, bytesRead} = await handle.read(Buffer.alloc(to - from), 0, to - from, from);
    return buffer.subarray(0, bytesRead);
  };
  const linesOf = buffer => buffer.toString('utf8').split('\n').map(l => slim(l, {blobs, small})).filter(Boolean);
  /** Goes back from `start` at least one whole line. */
  const back = async handle => {
    for (let size = step; start > 0; size *= 2) {
      const from = Math.max(0, start - size);
      const buffer = await read(handle, from, start);
      const first = from === 0 ? 0 : buffer.indexOf(10) + 1;
      if (from > 0 && (first === 0 || first >= buffer.length)) continue;
      entries = [...linesOf(buffer.subarray(first)), ...entries];
      start = from + first;
      return;
    }
  };
  /** One after another: the pane of the phone and that of the Mac may ask at once, and omp writes meanwhile. */
  let last = Promise.resolve();
  const inTurn = work => () => {
    const done = last.then(work);
    last = done.catch(() => {});
    return done;
  };
  /** Where the last whole line ends, however long the one is that is being written. */
  const wholeEnd = async (handle, size) => {
    for (let to = size; to > 0; ) {
      const from = Math.max(0, to - step);
      const at = (await read(handle, from, to)).lastIndexOf(10);
      if (at >= 0) return from + at + 1;
      to = from;
    }
    return 0;
  };
  return {
    file,
    /** Takes in what is new. True when something was. */
    look: inTurn(async () => {
      let handle;
      try {
        handle = await open(file);
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
      try {
        const {size, ino} = await handle.stat();
        // omp writes the whole file anew now and then, under the same name.
        if (ino !== inode || size < end) {
          const whole = await wholeEnd(handle, size);
          // It is being written right now: what was read before stays until there is something.
          if (!whole && entries.length) return false;
          entries = [];
          start = end = whole;
          await back(handle);
          inode = ino;
          return true;
        }
        if (size === end) return false;
        const buffer = await read(handle, end, size);
        const whole = buffer.lastIndexOf(10) + 1;
        if (!whole) return false;
        entries.push(...linesOf(buffer.subarray(0, whole)));
        end += whole;
        return true;
      } finally {
        await handle.close();
      }
    }),
    /** Reads further back. False when all of it is known. */
    earlier: inTurn(async () => {
      if (start === 0) return false;
      const handle = await open(file);
      try {
        // Another file by now: the next look begins it from its end.
        if ((await handle.stat()).ino !== inode) return false;
        await back(handle);
      } finally {
        await handle.close();
      }
      return true;
    }),
    more: () => start > 0,
    /** Changes with everything that was taken in. */
    place: () => `${inode} ${start} ${end}`,
    /** How much of it is held in memory. */
    size: () => end - start,
    entries: () => entries,
    branch: () => branchOf(entries),
  };
};

/** The entry with this number, wherever it stands in the file. For the rare moment when it counts whether a message arrived. */
export const findMark = async (file, id) => {
  if (!existsSync(file)) return undefined;
  for await (const line of linesIn(createReadStream(file, {highWaterMark: 1 << 20}))) {
    const e = line.includes(id) && slim(line, {blobs: ''});
    if (e?.kind === 'user' && e.typed && e.mark === id) return e;
  }
  return undefined;
};
