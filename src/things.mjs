import {createHash, randomUUID} from 'node:crypto';
import {appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, statSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {isMain, leadAt, leadById} from './lead.mjs';
import {subjectOf} from './names.mjs';
import {cut, flat, safe} from './requests.mjs';
import {DATA_DIR, OWNER, WB} from './util.mjs';

/**
 * One record for every thing the owner talks about: how it stands in one line, what they decided in their own words, and what is open.
 * The main chat and the talk of a thing are different sessions, and each forgets when it is shortened. Neither has to remember: this
 * record is put before whichever of them needs it, so that no two tell the owner different things.
 *
 * It is a list of what happened, a line each, only ever added to. Several programs may write at once, no server is needed, and
 * nothing said is lost when one is stopped. It permits nothing: a release or a payment needs the owner's yes as ever.
 */

export const FILE = 'things.jsonl';
/** Where Huskyline keeps the chats it runs itself, when it does: a folder for each. */
const CHATS = join(DATA_DIR, 'chat');
/** `kind:id`, as everywhere in Huskyline. In a text it stands in double brackets. The id of a todo is its text, so it may be long. */
const KEY = /^[a-z]{2,12}:[^\p{Cc}]{1,600}$/u;
const NAMED = /\[\[([a-z]{2,12}:[^\[\]\n]{1,200})\]\]/g;
/** Ids that say themselves what they are. */
const BARE = [[/(?<![\w-])i-[0-9a-f]{6}(?![\w-])/g, 'idea'], [/(?<![\w-])r-[0-9a-f]{6}(?![\w-])/g, 'request'], [/(?<![\w-])need-[0-9a-f]{8}(?![\w-])/g, 'need']];
const ABOUT = /^<about kind="([^"]*)" id="([^"]*)">([^<]*)<\/about>\s*/;
const LIMITS = {title: 120, stands: 300, text: 300, words: 1000, open: 200};
const MOST_OPEN = 8;
/** So many of the owner's last words about a thing are shown beside what was decided. */
const LAST_WORDS = 4;
const SAME_WITHIN = 60_000;
const LIST_MOST = 30;
const LIST_ROOM = 3000;
/** So many things a message may bring up without naming them. */
const MOST_MEANT = 3;
/** What the main chat hears of by itself. What is only said stays where it was said until the thing comes up. */
const TELLS = new Set(['decided', 'dropped', 'stands', 'open']);

export const keyIn = value => {
  const key = String(value ?? '').trim();
  if (!KEY.test(key)) throw new Error('"id" is the kind and the id of a thing, such as "idea:i-1a2b3c" or "request:r-1a2b3c"');
  return key;
};
export const thingsIn = text => [...new Set([...[...String(text).matchAll(NAMED)].map(m => m[1]), ...BARE.flatMap(([id, kind]) => [...String(text).matchAll(id)].map(m => `${kind}:${m[0]}`))])];
/** What a message is about, as the chat puts it before the words, and the words alone. */
export const partsOf = text => {
  const [head, kind, id, title] = ABOUT.exec(text) ?? [];
  return {about: head ? {key: `${kind}:${id}`, title: title.trim()} : null, words: head ? text.slice(head.length) : text};
};

const mark = key => `t-${createHash('sha256').update(key).digest('hex').slice(0, 6)}`;
const day = at => new Date(at).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
const same = text => flat(text).toLowerCase().replace(/[“”"'’‘]/g, '');
const singular = word => (word.length > 3 ? word.replace(/s$/, '') : word);
const wordsOf = text => new Set(subjectOf(text).filter(w => w.length > 2).map(singular));

const needed = (name, value, most) => {
  const text = flat(value);
  if (!text) throw new Error(`Say "${name}"`);
  if (text.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
  if (safe(text) !== text) throw new Error(`Leave codes and passwords out of "${name}"`);
  return text;
};

/**
 * Which place a chat has in this: the main lead, or the talk of one thing, which Huskyline made as such. Any other chat has none, so that
 * a trial or an agent neither reads what the owner decided nor writes it down.
 */
export const seatAt = (cwd, root = CHATS) => {
  if (isMain(leadAt(cwd))) return {main: true};
  if (!cwd?.startsWith(`${root}/`)) return null;
  const file = join(root, cwd.slice(root.length + 1).split('/')[0], 'chat.json');
  const {about} = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  return about ? {main: false, about: {key: keyIn(`${about.kind}:${about.id}`), title: about.title ?? ''}} : null;
};
/** The same by a session's id, as a command only knows that. */
export const seatOf = async (session, root = CHATS) => {
  if (isMain(await leadById(session))) return {main: true};
  const name = existsSync(root) && readdirSync(root).find(n => existsSync(join(root, n, 'held', session)));
  return name ? seatAt(join(root, name), root) : null;
};

/** What they wrote on the Chat page, which reaches the main chat as a message of this program and not as something typed there. */
export const typedOnPage = (folder = DATA_DIR) => {
  const file = join(folder, 'chat-window.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).sent.filter(s => s.state !== 'lost').map(({id, text, at}) => ({id, text, at})) : [];
};

export const createThings = ({folder = DATA_DIR, now = Date.now} = {}) => {
  const file = join(folder, FILE);
  let events = [];
  let read = 0;
  let inode;
  /** Takes in what any program added since. */
  const look = () => {
    if (!existsSync(file)) return void ([events, read] = [[], 0]);
    const {size, ino} = statSync(file);
    if (ino !== inode || size < read) [events, read, inode] = [[], 0, ino];
    if (size === read) return;
    const handle = openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(size - read);
      const got = buffer.subarray(0, readSync(handle, buffer, 0, buffer.length, read));
      const whole = got.lastIndexOf(10) + 1;
      for (const line of got.toString('utf8', 0, whole).split('\n').slice(0, -1)) {
        let event = null;
        try {
          event = JSON.parse(line);
        } catch {} // One that was cut off keeps its place, so that the others keep their numbers.
        events.push(event);
      }
      read += whole;
    } finally {
      closeSync(handle);
    }
  };
  const add = list => {
    mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    // A line that a crash cut off must not swallow the next one.
    look();
    const torn = existsSync(file) && statSync(file).size > read;
    appendFileSync(file, `${torn ? '\n' : ''}${list.map(e => JSON.stringify(e)).join('\n')}\n`, {mode: 0o600});
  };

  /** Every thing by its key, put together from what happened. */
  const all = () => {
    look();
    const things = new Map();
    events.forEach((e, i) => {
      if (!e?.key) return;
      let t = things.get(e.key);
      if (!t) things.set(e.key, (t = {key: e.key, title: '', stands: null, decided: [], open: [], said: [], events: []}));
      t.events.push({...e, n: i + 1});
      if (e.title) t.title = e.title;
      if (e.what === 'stands') t.stands = {text: e.text, at: e.at};
      else if (e.what === 'open') t.open = e.list;
      else if (e.what === 'said') t.said.push(e);
      else if (e.what === 'decided') t.decided = [...t.decided.filter(d => d.id !== e.replaces), e];
      else if (e.what === 'dropped') t.decided = t.decided.filter(d => d.id !== e.id);
    });
    return things;
  };
  /** An idea, a request or a question as its own list has it: {title}, null when it is not there, undefined for any other kind. */
  const listedAs = key => {
    const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    const lists = {idea: ['ideas.json', d => d.ideas?.[id]?.title], request: ['requests.json', d => d.requests?.[id]?.title ?? d.requests?.[id]?.text], need: ['needs.json', d => d.items?.find(i => i.id === id)?.question]};
    if (!Object.hasOwn(lists, kind)) return undefined;
    const [name, titleIn] = lists[kind];
    const at = join(folder, name);
    const title = existsSync(at) ? titleIn(JSON.parse(readFileSync(at, 'utf8'))) : undefined;
    return title ? {title: cut(flat(title), LIMITS.title)} : null;
  };
  const last = t => t.events.at(-1).n;
  const tells = t => t.events.filter(e => TELLS.has(e.what));

  /** Their last words that came after what was decided last: these may hold a decision nobody has written down. */
  const unnoted = t => t.said.filter(s => !t.decided.some(d => d.saidAt >= s.at)).slice(-LAST_WORDS);
  const place = (e, chat) => (e.chat === chat ? 'here' : e.main ? 'in the main chat' : 'in its own talk');

  const whole = (t, chat) => [
    `## ${t.key} “${t.title || 'no title yet'}” [${mark(t.key)} all ${last(t)}]`,
    `- How it stands: ${t.stands ? `${t.stands.text} (${day(t.stands.at)})` : 'nobody has written it down yet'}`,
    ...(t.decided.length ? t.decided.map(d => `- Decided: ${d.text} ${OWNER}, ${day(d.saidAt)}, ${place(d, chat)}: “${d.words}” (${d.id})`) : ['- Decided: nothing written down yet']),
    ...t.open.map(o => `- Open: ${o}`),
    ...unnoted(t).map(s => `- ${OWNER} said, ${day(s.at)}, ${place(s, chat)}: “${s.words}”${s.asked ? ` after they were told: “${s.asked}”` : ''}`),
  ].join('\n');
  const short = t => {
    const d = t.decided.at(-1);
    return `- ${t.key} “${t.title || 'no title yet'}” [${mark(t.key)} ${last(t)}]: ${[t.stands?.text, d && `Decided ${day(d.saidAt)}: ${d.text}`, t.decided.length > 1 && `${t.decided.length} decisions in all`, t.open.length && `${t.open.length} open`].filter(Boolean).join(' · ')}`;
  };

  const TITLE = `# What ${OWNER} decided about each thing`;
  const how = own => `${TITLE}
${own ? `This chat is the talk about one thing alone: ${own.key} “${own.title}”. ` : ''}All of ${OWNER}'s chats share this one record: the main chat and the talk that belongs to a thing. Answer from it. What stands under "Decided" holds, the newest last, also when you do not remember it; where their later words below it say otherwise, the later words hold. It permits no release, payment, deletion or message to people.
When they decide something, or change their mind, write it down before you answer: \`${WB} thing '{"id":"${own?.key ?? 'idea:i-…'}","title":"…","stands":"one line","decided":[{"text":"Blue, two coats","words":"their exact words"}],"open":["what is not settled"]}'\`. One that takes the place of another has "replaces":"d-…". In full: \`${WB} thing '{"id":"${own?.key ?? '…'}"}'\`.${own ? '' : ' An id you do not know is in `ideas`, `requests` or `needs`; never make one up.'}`;

  /** Which things a message brings up without naming them: their rare words are in it. */
  const meant = (prompt, things) => {
    const asked = wordsOf(prompt);
    if (!asked.size) return [];
    const texts = [...things.values()].map(t => ({t, title: wordsOf(t.title), all: wordsOf([t.title, t.stands?.text, ...t.decided.flatMap(d => [d.text, d.words]), ...t.open, ...t.said.slice(-LAST_WORDS).map(s => s.words)].filter(Boolean).join(' '))}));
    const often = new Map();
    for (const {all: has} of texts) for (const w of has) often.set(w, (often.get(w) ?? 0) + 1);
    return texts.map(({t, title, all: has}) => {
      const hits = [...asked].filter(w => has.has(w));
      const worth = hits.reduce((sum, w) => sum + (title.has(w) ? 2 : 1) / often.get(w), 0);
      return {t, worth, fits: hits.length > 1 || hits.some(w => title.has(w))};
    }).filter(x => x.fits && x.worth >= 0.5).sort((a, b) => b.worth - a.worth || last(b.t) - last(a.t)).slice(0, MOST_MEANT).map(x => x.t.key);
  };

  return {
    file,
    /** Changes with every line, and costs one look at the disk. */
    version: () => (existsSync(file) ? statSync(file).size : 0),
    list: () => [...all().values()].filter(t => tells(t).length).sort((a, b) => last(b) - last(a)).map(({key, title, stands, decided, open}) => ({id: key, title, stands: stands?.text ?? null, decided: decided.map(({id, text, words, saidAt}) => ({id, text, words, at: saidAt})), open})),
    one: value => {
      const key = keyIn(value);
      const t = all().get(key);
      return t ? {id: key, title: t.title, stands: t.stands?.text ?? null, decided: t.decided.map(({id, text, words, saidAt}) => ({id, text, words, at: saidAt})), open: t.open, said: t.said.slice(-20).map(({words, at, asked, main}) => ({words, at, asked, where: main ? 'the main chat' : 'its own talk'}))} : {id: key, nothing: 'Nothing is written down about it yet'};
    },

    /**
     * What the owner just said, kept word for word where it belongs, without anybody deciding to: `about` is the thing whose talk it
     * is. In the main chat it is the thing they name, or else the one the chat had just named to them, as a "yes" says nothing alone.
     */
    heard: ({chat, main, about, text, asked = ''}) => {
      const parts = partsOf(text);
      const words = cut(safe(flat(parts.words)), LIMITS.words);
      if (!words) return [];
      const named = thingsIn(parts.words);
      const before = thingsIn(asked);
      const own = parts.about ?? about;
      const keys = own ? [own.key, ...named.filter(k => k !== own.key)] : named.length ? named : before.length <= 2 ? before : [];
      const question = asked && cut(safe(flat(asked.replace(NAMED, '')).slice(-300)), 300);
      const known = all();
      // The same words sent once more, as no answer came, were said once.
      const twice = key => known.get(key)?.said.some(s => s.words === words && s.chat === chat && now() - s.at < SAME_WITHIN);
      const list = keys.filter(k => KEY.test(k) && !twice(k)).slice(0, 5).map(key => ({what: 'said', key, ...(own?.key === key && own.title && {title: own.title.slice(0, LIMITS.title)}), at: now(), chat, main: main || undefined, words, ...(question && {asked: question})}));
      if (list.length) add(list);
      return list.map(e => e.key);
    },

    /** What a chat writes down. `turns` are the owner's own messages there, newest first: nobody else's words become a decision. */
    note: ({id, title: given, stands, decided, open, drop}, {chat, main, about, turns = []}) => {
      const key = keyIn(id ?? about?.key);
      // Its own talk would never hear of it there, and an id somebody made up would split one thing in two.
      if (about && key !== about.key) throw new Error(`This is the talk about ${about.key}. What concerns ${key} is said in the main chat`);
      const known = all().get(key);
      const listed = listedAs(key);
      if (!known && !about && listed === null) throw new Error(`There is no ${key}. Look for the right one with \`ideas\`, \`requests\` or \`needs\``);
      const title = given ?? (known?.title ? undefined : listed?.title ?? about?.title);
      const at = now();
      const base = {key, at, chat, main: main || undefined, ...(title !== undefined && {title: needed('title', title, LIMITS.title)})};
      if (!known?.title && !base.title) throw new Error('Say its "title" the first time');
      const list = [];
      if (stands !== undefined) list.push({...base, what: 'stands', text: needed('stands', stands, LIMITS.stands)});
      for (const d of [decided ?? []].flat()) {
        const text = needed('text', d?.text, LIMITS.text);
        const words = needed('words', d?.words, LIMITS.words);
        const his = known?.said.findLast(s => same(s.words).includes(same(words))) ?? turns.find(t => same(t.text).includes(same(words)));
        if (!his) throw new Error(`${OWNER} did not write “${cut(words, 80)}” here. "words" are exactly as they wrote them; without such words it is not decided, and belongs in "open"`);
        if (d.replaces !== undefined && !known?.decided.some(o => o.id === d.replaces)) throw new Error(`Nothing decided about it is called "${d.replaces}"`);
        list.push({...base, what: 'decided', id: `d-${randomUUID().slice(0, 6)}`, text, words, saidAt: his.at, ...(d.replaces && {replaces: d.replaces})});
      }
      if (drop !== undefined) {
        if (!known?.decided.some(o => o.id === drop)) throw new Error(`Nothing decided about it is called "${drop}"`);
        list.push({...base, what: 'dropped', id: drop});
      }
      if (open !== undefined) {
        const points = [open].flat().map(o => needed('open', o, LIMITS.open));
        if (points.length > MOST_OPEN) throw new Error(`Keep "open" to ${MOST_OPEN} points`);
        list.push({...base, what: 'open', list: points});
      }
      if (!list.length) throw new Error('Say what changed: "stands", "decided", "open" or "drop"');
      add(list);
      return {written: key, decided: list.filter(e => e.what === 'decided').map(e => e.id)};
    },

    /**
     * What a chat has to be given now, or "". `told` is all it was given since it last forgot, and `since` when that was: what it wrote
     * down itself after that, it still knows. `about` is the thing it is the talk of; `main` hears in a line of every change.
     */
    update: ({chat, main, about, prompt = '', asked = '', told = '', since = 0}) => {
      const things = all();
      const seen = (t, how) => Math.max(-1, ...[...told.matchAll(new RegExp(`\\[${mark(t.key)} ${how}(\\d+)\\]`, 'g'))].map(m => Number(m[1])));
      const fresh = (t, from, kinds) => t.events.some(e => e.n > from && (!kinds || kinds.has(e.what)) && !(e.chat === chat && e.at >= since));
      const parts = partsOf(prompt);
      const own = parts.about?.key ?? about?.key;
      const wanted = new Set([own, ...thingsIn(parts.words), ...(prompt && !own ? thingsIn(asked).slice(0, 2) : []), ...(prompt ? meant(parts.words, things) : [])].filter(k => things.has(k)));
      const full = [...wanted].map(k => things.get(k)).filter(t => fresh(t, seen(t, 'all ')));
      const lines = [];
      if (main) {
        let room = LIST_ROOM;
        for (const t of [...things.values()].filter(t => tells(t).length && !full.includes(t) && fresh(t, seen(t, '(?:all )?'), TELLS)).sort((a, b) => last(b) - last(a)).slice(0, LIST_MOST)) {
          const line = short(t);
          if ((room -= line.length) < 0) break;
          lines.push(line);
        }
      }
      // The one it is the talk of may have nothing yet; how to write it down is needed all the same.
      if (!full.length && !lines.length && (told.includes(TITLE) || !own)) return '';
      return [told.includes(TITLE) ? `${TITLE}, what is new` : how(main ? null : {title: '', ...about, ...parts.about}), ...full.map(t => whole(t, chat)), ...(lines.length ? [lines.join('\n')] : [])].join('\n\n');
    },
  };
};
