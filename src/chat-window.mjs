import {readdir, rm, stat} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {followFile, itemsOf, ONLY_PICTURE} from './chat-file.mjs';
import {findIn, placeIn} from './chat-find.mjs';
import {createLines} from './chat-link.mjs';
import {createPictures} from './chat-pictures.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {LEAD_FOLDER, sessionsOf} from './lead.mjs';
import {saysStop, saysYes} from './own-words.mjs';
import {handedOver, isListening, sendToLead} from './talk.mjs';
import {tapperOf} from './tap-check.mjs';
import {tapsFor} from './taps.mjs';
import {APP_NAME, DATA_DIR, HOME, OWNER} from './util.mjs';

/**
 * The lead chat as it runs in Tern, seen from the Chat page. omp's file of it is only ever read here. What the owner writes goes the
 * way everything else from the pane goes to the lead, word for word. Words are no yes to anything: when they sound like one, the page draws
 * the card of what waits for it below them. A "stop" among them takes every yes back at once.
 */

const SECOND = 1000;
const FILE = 'chat-window.json';
const ID = /^[0-9a-f]{12,32}$/;
const MAX_TEXT = 20_000;
const KEPT = 50;
const MOST_PICTURES = 12;
const PAGE = 40;
const MOST_ITEMS = 2000;
/** So far back one question may read. */
const STEPS_BACK = 20;
const LONGEST_WAIT = 25 * SECOND;
const LOOK_EVERY = 400;
/** Which chat is the lead's changes rarely. */
const FIND_EVERY = 5 * SECOND;
/** omp took it, does nothing, and it is not in the talk: by then nobody can say what became of it. */
const UNSURE_AFTER = 60 * SECOND;

/** The words come first and stand as they were typed. What the lead has to know about them stands behind, as omp's own remarks do. */
const message = ({id, text, pictures = []}) => `${text}\n\n<husky-id>${id}</husky-id>
<system-reminder>${OWNER} wrote this on the Chat page of ${APP_NAME}, which shows this chat. Answer here, as to anything they write in it. Words from their pane permit no release or publishing, production data, message to people, spending, credentials or deleting of unsaved work.${saysYes(text) ? ' If this is meant as a yes to such a thing: its card from the Needs list stands right below their words now, and their tap on it is the yes, which you are told. If it has none yet, put it there with `huskyline need` ("kind":"approval"), and it appears.' : ''}${saysStop(text) ? ' It took back every yes they had given: ask anew for what may still go.' : ''}${pictures.length ? ` Look at what they sent along before you answer:\n${pictures.map(p => `File: ${p.file}`).join('\n')}\n` : ''}</system-reminder>`;

/** What programs told the lead, and the pictures it looked at itself, are for the lead. */
const seen = items => items.filter(i => i.k !== 'note').map(i => {
  if (i.k === 'work') return {...i, steps: i.steps.filter(s => s.name !== 'note'), pictures: []};
  // The file stands below, so where it lies is of no use: only its name is left.
  if (i.k === 'said') return {...i, text: [...i.pictures, ...i.files].reduce((text, {path}) => text.replaceAll(`\`${path}\``, basename(path)).replaceAll(`\`${path.replace(HOME, '~')}\``, basename(path)), i.text)};
  return i.k === 'me' && i.pictures.length ? {...i, text: i.text.replace(/\$\$IMG\d+\$\$/g, '').trim()} : i;
});

export const createChatWindow = ({
  folder = DATA_DIR, leadFolder = LEAD_FOLDER, home = HOME, listening = isListening, send = sendToLead, check = handedOver, tapper = tapperOf, stop = async () => {}, browser, pictures: from = createPictures, inbox, now = Date.now,
} = {}) => {
  const place = sessionsOf(leadFolder, join(home, '.omp/agent/sessions'));

  let hurry = () => {};
  /** Whoever waits for news looks at once. */
  let hurried;
  const again = () => (hurried = new Promise(done => (hurry = done)));
  again();
  const moved = () => {
    hurry();
    again();
  };

  // ── What was sent from here ──────────────────────────────────────────────────────────────────────────────────────
  const file = join(folder, FILE);
  const read = async () => ({sent: [], draft: [], ...(await readJsonFile(file, {}))});
  let last = Promise.resolve();
  /** One change after another. */
  const change = work => {
    const done = last.then(async () => {
      const state = await read();
      const result = await work(state.sent, state);
      await writePrivate(file, state);
      moved();
      return result;
    });
    last = done.catch(() => {});
    return done;
  };

  /** What the lead chat says of itself right now, and what it can be told. */
  const lines = createLines({inbox, moved});
  const pictures = from({
    folder: join(folder, 'chat-pictures'), browser, now, moved, add: one => change((sent, state) => {
      if (state.draft.length >= MOST_PICTURES) throw new Error(`${MOST_PICTURES} at a time`);
      state.draft.push(one);
    }),
  });

  // ── The talk ─────────────────────────────────────────────────────────────────────────────────────────────────────
  let found = {at: -Infinity};
  /** The lead chat that is open, or else the last one: {id, file, open}. */
  const find = async () => {
    const names = (await readdir(place).catch(() => [])).filter(n => n.endsWith('.jsonl'));
    const files = (await Promise.all(names.map(async n => ({id: n.slice(0, -'.jsonl'.length).split('_').at(-1), file: join(place, n), at: await stat(join(place, n)).then(s => s.mtimeMs, () => 0)})))).sort((a, b) => b.at - a.at);
    let chat = files[0] && {...files[0], open: false};
    for (const one of files.slice(0, 5)) {
      if (!(await listening(one.id))) continue;
      chat = {...one, open: true};
      break;
    }
    found = {at: now(), chat};
    return chat;
  };
  let finding = null;
  /** Asking macOS who is still there takes a while, so nobody who looks waits for it: what was found before is right nearly always. */
  const lead = async () => {
    if (now() - found.at >= FIND_EVERY) finding ??= find().finally(() => (finding = null));
    return found.chat ?? finding;
  };

  let talk = null;
  let items = [];
  /** What was looked at further back. */
  let known = [];
  let doing = {working: false, model: null};
  const marks = new Set();
  const redraw = () => {
    const branch = talk.branch();
    for (const e of talk.entries()) if (e.mark) marks.add(e.mark);
    const at = branch.findLast(e => ['user', 'reply', 'result'].includes(e.kind));
    const step = at?.kind === 'reply' && at.parts.findLast(p => p.step)?.step;
    doing = {
      working: Boolean(at) && (at.kind !== 'reply' || Boolean(step)), model: branch.findLast(e => e.model)?.model ?? null,
      doing: (step || branch.findLast(e => e.kind === 'reply' && e.parts.some(p => p.step))?.parts.findLast(p => p.step)?.step)?.title,
    };
    items = seen(itemsOf(branch, {working: doing.working, asides: true}));
  };
  const look = async () => {
    const chat = await lead();
    if (!chat) return null;
    if (talk?.file !== chat.file) {
      talk = followFile({file: chat.file, blobs: join(home, '.omp/agent/blobs')});
      items = [];
      marks.clear();
    }
    if (await talk.look()) redraw();
    return chat;
  };

  /** What was sent and is not in the talk yet, and what is known about it. */
  const waiting = async chat => {
    const {sent} = await read();
    const news = [];
    for (const one of sent.filter(s => !s.over)) {
      const was = one.state;
      let {state} = one;
      if (marks.has(one.id)) state = 'read';
      else if (!one.where) state = now() - one.at > UNSURE_AFTER ? 'unsure' : 'waiting';
      else if (state !== 'lost') {
        const is = await check(one.where);
        const idle = is === 'taken' && (!chat?.open || (!doing.working && now() - one.at > UNSURE_AFTER));
        state = is === 'lost' ? 'lost' : idle ? 'unsure' : is;
      }
      if (state !== was) news.push({id: one.id, state, over: state === 'read'});
    }
    if (news.length) await change(list => news.forEach(({id, state, over}) => Object.assign(list.find(s => s.id === id) ?? {}, {state, ...(over && {over})})));
    const state = await read();
    return {draft: state.draft, waits: state.sent.filter(s => !s.over).map(({id, text, at, state: is, pictures: along = []}) => ({id, text, at, state: is, pictures: along.filter(p => p.mime).map(p => ({path: p.file, mime: p.mime})), files: along.filter(p => !p.mime).map(p => ({path: p.file, name: p.name, kind: p.kind}))}))};
  };

  const tellChat = async (order, given) => {
    const chat = await lead();
    if (!chat?.open) throw new Error('The lead chat is not open');
    return lines.order(chat.id, order, given);
  };

  const taps = {
    /** The talk as it is, as soon as it is no longer what the pane has. It opens at its newest, and reads back only when asked. */
    view: async ({have, most, pane, wait = LONGEST_WAIT}) => {
      const n = Math.max(1, Math.min(Number(most) || PAGE, MOST_ITEMS));
      for (const end = now() + Math.min(Number(wait) || 0, LONGEST_WAIT); ; ) {
        const chat = await look();
        for (let i = 0; chat && i < STEPS_BACK && items.length < n && talk.more(); i++) {
          if (!(await talk.earlier())) break;
          redraw();
        }
        const {waits, draft} = await waiting(chat);
        const line = chat?.open ? lines.now(chat.id) : null;
        const shown = items.slice(-n);
        const rev = JSON.stringify([chat?.id, chat?.open, n, talk?.place(), waits.map(w => [w.id, w.state]), draft.map(d => d.id), pictures.plus(pane), line]);
        if (rev !== have || now() >= end) return {rev, open: chat?.open ?? false, there: Boolean(chat), ...doing, working: Boolean(chat?.open) && (line?.busy ?? doing.working), ...(line && {live: line.live, turn: line.busy ? line.turn : null, shortens: line.shortens, model: line.model?.name ?? doing.model, model_id: line.model?.id, level: line.level}), items: shown, plus: pictures.plus(pane), more: items.length > n || Boolean(talk?.more()), waits, draft, yes: saysYes(waits.at(-1)?.text ?? items.findLast(i => i.k === 'me')?.text ?? '')};
        await Promise.race([hurried, new Promise(done => setTimeout(done, LOOK_EVERY))]);
      }
    },
    /** `id` is made by the pane, so that the same tap sent twice is one message. */
    send: async ({id, text, pictures: along = []}) => {
      if (!ID.test(id ?? '')) throw new Error('That is no id');
      if (typeof text !== 'string' || !Array.isArray(along) || (!text.trim() && !along.length)) throw new Error('Write something first');
      if (text.length > MAX_TEXT) throw new Error(`Keep it under ${MAX_TEXT} characters`);
      // Before anything else, and also when it cannot be sent.
      if (saysStop(text)) await stop();
      const chat = await find();
      return change(async (list, state) => {
        if (list.some(s => s.id === id)) return {sent: true};
        if (!chat?.open) throw new Error('The lead chat is not open. Open it in omp, then try again.');
        const words = (text.trim() || ONLY_PICTURE).replace(/<(\/?)(husky|system)-(id|reminder)/gi, '<$1$2 $3');
        const go = along.map(p => state.draft.find(d => d.id === p));
        if (go.some(p => !p)) throw new Error('One of them was taken out on another device. Look once more, then send.');
        // Known before it goes: whatever breaks now, it does not go twice.
        const one = {id, text: words, pictures: go, at: now(), state: 'waiting'};
        list.push(one);
        const before = state.draft;
        state.draft = before.filter(d => !go.includes(d));
        await writePrivate(file, state);
        const where = await send(message(one), {chat, name: `${now()}-${id}.theirs`, theirs: true}).catch(async error => {
          list.splice(list.indexOf(one), 1);
          state.draft = before;
          await writePrivate(file, state);
          throw error;
        });
        Object.assign(one, {where});
        state.sent = list.slice(-KEPT);
        return {sent: true};
      });
    },
    /** Puts away one that did not arrive. Its words go back into the field, its pictures beside it. */
    away: ({id}) => change((list, state) => {
      const one = list.find(s => s.id === id && ['lost', 'unsure'].includes(s.state));
      if (!one) throw new Error('It has arrived meanwhile');
      one.over = true;
      state.draft = [...(one.pictures ?? []), ...state.draft];
      return {text: one.text === ONLY_PICTURE ? '' : one.text};
    }),
    /** Takes back what the lead has not read yet. */
    back: ({id}) => change(async (list, state) => {
      const one = list.find(s => s.id === id && !s.over);
      // Whoever removes the file has it: omp reads and removes it in one go as well.
      if (!one?.where || (await rm(one.where.file).then(() => false, () => true))) throw new Error('It has read it already');
      one.over = true;
      one.state = 'back';
      state.draft = [...(one.pictures ?? []), ...state.draft];
      return {text: one.text === ONLY_PICTURE ? '' : one.text};
    }),
    /** Where words were said, the newest first, and the talk around one of those places. */
    find: async ({text}) => {
      const chat = await lead();
      return {found: chat && typeof text === 'string' ? await findIn(chat.file, text, {blobs: join(home, '.omp/agent/blobs')}) : []};
    },
    around: async ({at}) => {
      const chat = await lead();
      if (!chat) throw new Error('There is no lead chat');
      const place = await placeIn(chat.file, at, {blobs: join(home, '.omp/agent/blobs')});
      const shown = seen(place.items);
      // Its files open in the sheet like those at the end of the talk.
      known = shown;
      return {id: place.id, items: shown};
    },
    /** `turn` is what they saw: what began meanwhile goes on. */
    stop: ({turn}) => tellChat('stop', {turn}),
    models: () => tellChat('models'),
    model: ({id}) => tellChat('model', {id}),
    level: ({level}) => tellChat('level', {level}),
    /** Opens the page with the phone's pictures and files. */
    pick: ({pane}) => pictures.pick(pane),
    /** What was dropped or pasted, when it is files of this Mac. */
    attach: ({text}) => pictures.attach(text),
    /** Where the sheet finds a file that Tern draws only from an address. */
    open: ({id}) => pictures.open([...items, ...known].flatMap(i => i.files ?? []).find(f => f.path === id) ?? null),
    unpicture: ({id}) => change((list, state) => {
      state.draft = state.draft.filter(d => d.id !== id);
      return {};
    }),
  };
  const tapped = tapsFor('/chat-window/', taps, folder);

  return {
    taps,
    /** Read once before anybody looks, so that the page is there at once. */
    warm: () => look(),
    /** What the owner typed here, for the list of their requests. It is answered in the chat itself. */
    asks: async () => (await read()).sent.filter(s => s.state === 'read').map(({id, text, at}) => ({id, text, at, answer: true})),
    /** The request's host and origin were already checked. */
    handle: async (req, res, pathname, tools) => {
      // Any program of this Mac could read the pane's key, so what speaks for the owner has to come out of Tern itself.
      if (pathname.startsWith('/chat-window/') && !['view', 'open', 'models', 'find', 'around'].includes(pathname.slice('/chat-window/'.length)) && (await tapper(req.socket)) !== 'tern') {
        tools.json(403, {error: 'Only the pane itself can send this. Try once more.'});
        return true;
      }
      return (await tapped(req, res, pathname, tools)) || pictures.handle(req, res, pathname, tools);
    },
  };
};
