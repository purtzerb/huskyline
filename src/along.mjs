import {join} from 'node:path';
import {createPictures} from './chat-pictures.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {withFiles} from './sent-along.mjs';
import {tapperOf} from './tap-check.mjs';
import {tapsFor} from './taps.mjs';
import {DATA_DIR} from './util.mjs';

/** The + beside every field of the pane: what they chose for it waits here until they send their words, or leave it out. */

const MOST = 12;
/** What they never sent. */
const KEPT = 7 * 24 * 60 * 60_000;
/** The same tap once more, whose answer got lost, takes the same files. */
const AGAIN = 10 * 60_000;
const LONGEST_WAIT = 20_000;
const FIELD = /^[\w-]{1,120}$/;
const GONE = 'One of them was taken out on another device. Look once more, then send.';

export const createAlong = ({folder = DATA_DIR, browser, tapper = tapperOf, now = Date.now}) => {
  const file = join(folder, 'along.json');
  /** The Chat page keeps its own, with the messages they belong to. */
  let chat = null;
  let last = Promise.resolve();
  let wake;
  let hurried = new Promise(done => (wake = done));
  const moved = () => {
    wake();
    hurried = new Promise(done => (wake = done));
  };
  const change = work => {
    const done = last.then(async () => {
      const state = await readJsonFile(file, {drafts: {}});
      const result = await work(state);
      for (const [field, list] of Object.entries(state.drafts)) if (!list.length || now() - list.at(-1).at > KEPT) delete state.drafts[field];
      await writePrivate(file, state);
      moved();
      return result;
    });
    last = done.catch(() => {});
    return done;
  };
  const fieldOf = value => {
    if (typeof value !== 'string' || !FIELD.test(value)) throw new Error('Which field?');
    return value;
  };
  const pictures = createPictures({
    folder: join(folder, 'chat-pictures'), browser, now, moved: field => (field === undefined ? chat?.moved() : moved()),
    add: (one, field) => (field === undefined ? chat.add(one) : change(state => {
      const list = (state.drafts[field] ??= []);
      if (list.length >= MOST) throw new Error(`${MOST} at a time`);
      list.push({...one, at: now()});
    })),
  });

  const taken = new Map();
  const take = (field, ids) => change(state => {
    for (const [id, {at}] of taken) if (now() - at > AGAIN) taken.delete(id);
    const list = state.drafts[field] ?? [];
    const files = ids.map(id => list.find(f => f.id === id) ?? (taken.get(id)?.field === field ? taken.get(id).one : undefined));
    if (files.some(f => !f)) throw new Error(GONE);
    state.drafts[field] = list.filter(f => !files.includes(f));
    for (const one of files) taken.set(one.id, {one, field, at: now()});
    return files;
  });
  const back = (field, files) => change(state => {
    const list = state.drafts[field] ?? [];
    // Kept from now on for as long as anything that was chosen just now.
    files = files.map(f => ({...f, at: now()}));
    state.drafts[field] = [...files.filter(f => !list.some(o => o.id === f.id)), ...list];
  });

  const taps = {
    /** What goes along from a field, as soon as it is no longer what the pane has. */
    look: async ({field, pane, have, wait}) => {
      fieldOf(field);
      for (const end = now() + Math.min(Number(wait) || 0, LONGEST_WAIT); ; ) {
        const news = hurried;
        await last;
        const draft = (await readJsonFile(file, {drafts: {}})).drafts[field] ?? [];
        const plus = pictures.plus(pane, field);
        const rev = JSON.stringify([draft.map(d => d.id), plus]);
        if (rev !== have || now() >= end) return {rev, draft, plus};
        await Promise.race([news, new Promise(done => setTimeout(done, Math.max(0, end - now())).unref?.())]);
      }
    },
    pick: ({field, pane}) => pictures.pick(pane, fieldOf(field)),
    attach: ({field, text}) => pictures.attach(text, fieldOf(field)),
    leave: ({field, id}) => change(state => {
      state.drafts[fieldOf(field)] = (state.drafts[field] ?? []).filter(d => d.id !== id);
      return {};
    }),
    /** For a field that keeps them in its own text, as the details of a todo. */
    take: async ({field, ids}) => {
      if (!Array.isArray(ids) || !ids.length) throw new Error(GONE);
      return {files: (await take(fieldOf(field), ids)).map(f => f.file)};
    },
    /** After Undo: what had gone along is at its field again. */
    back: async ({field, files}) => {
      if (!Array.isArray(files) || files.length > MOST) throw new Error(GONE);
      await back(fieldOf(field), await Promise.all(files.map(pictures.known)));
      return {};
    },
    /** Where the sheet finds a PDF that was sent along. */
    open: ({id}) => pictures.sent(id),
  };
  const tapped = tapsFor('/along/', taps, folder);

  return {
    taps,
    /** The same + for the Chat page: `add` and `moved` are its own. */
    forChat: hooks => {
      chat = hooks;
      return pictures;
    },
    /** Reads what a tap brought. Files that belong to it stand below its words then; when it comes to nothing they are back at the field. */
    reading: (res, read) => async req => {
      const {along, ...body} = await read(req);
      if (!along) return body;
      const field = fieldOf(along.field);
      if (!Array.isArray(along.ids) || !along.ids.length) throw new Error(GONE);
      const files = await take(field, along.ids);
      res.once('close', () => res.statusCode === 200 || back(field, files).catch(error => console.error(`What was sent along: ${error.message}`)));
      const words = 'words' in body ? 'words' : 'text';
      return {...body, [words]: withFiles(body[words], files), files};
    },
    /** The request's host and origin were already checked. */
    handle: async (req, res, pathname, tools) => {
      // Any program of this Mac could read the pane's key, so what speaks for the owner has to come out of Tern itself.
      if (pathname.startsWith('/along/') && !['/along/look', '/along/open'].includes(pathname) && (await tapper(req.socket)) !== 'tern') {
        tools.json(403, {error: 'Only the pane itself can send this. Try once more.'});
        return true;
      }
      return (await tapped(req, res, pathname, tools)) || pictures.handle(req, res, pathname, tools);
    },
  };
};
