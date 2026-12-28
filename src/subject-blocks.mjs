import {readFile} from 'node:fs/promises';
import {cut, flat, safe, sentence} from './requests.mjs';
import {expand} from './util.mjs';

/**
 * The blocks a subject is made of, above its talk: a list the lead writes. A page of equal lines says nothing about what matters, so it has a
 * shape: one sentence on top, the `main` block open and large, at most three lines that are `near`, and all others behind one line. Everything
 * the pane draws comes from here with its words, and another arrangement or source needs nothing new there. What has nothing in it is left out.
 */

const MOST = 12;
const MOST_NEAR = 3;
const MOST_DAYS = 40;
const MOST_PICTURES = 60;
const MOST_DECIDED = 60;
const MOST_TEXT = 6000;
const TITLES = {now: 'Now', decide: 'To decide', numbers: 'Numbers', calendar: 'Calendar', pictures: 'Pictures and films', page: null, text: null, decided: 'Decided', files: 'Files'};
/** Those whose content comes by itself, for a subject nobody has arranged yet. */
const USUAL = ['now', 'decide', 'pictures', 'decided', 'files'].map(kind => ({id: kind, kind, title: TITLES[kind], ...(kind === 'decide' && {place: 'near'})}));
const KNOWN = {calendar: ['days'], page: ['url', 'line', 'picture', 'does'], text: ['text', 'file'], numbers: ['ask', 'every', 'line', 'figures', 'days', 'compare']};
const HOW = `"blocks" is a list in the order he sees: {"kind":"${Object.keys(TITLES).join('|')}","title":"…","place":"main|near"}. One is "main": its line is the sentence on top, and it stands open. Up to ${MOST_NEAR} are "near", a line each; all others stand behind “Everything else”. calendar has "days":[{"day":"2027-01-04","time":"19:00","text":"…"}], page a "url", text a "text" or a .md "file", numbers "ask", "line", "figures" and "days"`;

const line = (value, name, most) => {
  const text = flat(value);
  if (!text) throw new Error(`Say "${name}". ${HOW}`);
  if (text.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
  if (safe(text) !== text) throw new Error(`Leave codes and passwords out of "${name}"`);
  return text;
};
const slug = text => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const timeOf = ({day, time}) => Date.parse(`${day}T${time ?? '23:59:59'}`);
const dayWords = at => new Date(at).toLocaleDateString('en-US', {weekday: 'short', month: 'short', day: 'numeric'});
const clock = at => new Date(at).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'}).replace(':00', '');
const whenOf = d => (d.time ? `${dayWords(timeOf(d))}, ${clock(timeOf(d))}` : dayWords(timeOf(d)));
/** In a line: "Mon 7 PM" for the days that are near. */
const soonOf = (d, now) => (timeOf(d) - now < 6 * 86_400_000 ? [new Date(timeOf(d)).toLocaleDateString('en-US', {weekday: 'short'}), d.time && clock(timeOf(d))].filter(Boolean).join(' ') : whenOf(d));

const OWN = {
  calendar: ({days}) => {
    if (!Array.isArray(days) || !days.length || days.length > MOST_DAYS) throw new Error(`"days" has 1 to ${MOST_DAYS}: [{"day":"2027-01-04","time":"19:00","text":"…"}]`);
    return {days: days.map(d => {
      const {day, time} = d ?? {};
      if (!/^\d{4}-\d\d-\d\d$/.test(day ?? '') || (time !== undefined && !/^\d\d:\d\d$/.test(time)) || Number.isNaN(timeOf({day, time}))) throw new Error('A day is "2027-01-04", and a time "19:00"');
      return {day, ...(time && {time}), text: line(d.text, 'text', 160)};
    }).sort((a, b) => timeOf(a) - timeOf(b))};
  },
  page: ({url, line: said, picture, does}) => {
    const at = URL.canParse(url ?? '') ? new URL(url) : null;
    if (!at || !['http:', 'https:'].includes(at.protocol) || at.username || at.password) throw new Error('"url" is an address with http:// or https://, without a password');
    if (at.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(at.hostname)) throw new Error('A page elsewhere begins with https://');
    if (picture !== undefined && !/^show:show-[0-9a-f]{8}$/.test(picture)) throw new Error('"picture" is one that was shown: "show:show-…"');
    return {url: at.href, ...(said && {line: line(said, 'line', 200)}), ...(does && {does: line(does, 'does', 30)}), ...(picture && {picture})};
  },
  text: ({text, file}) => {
    if (file !== undefined) {
      if (!/\.(?:md|txt)$/i.test(file)) throw new Error('"file" is a .md or .txt, read where it lies');
      return {file: expand(file)};
    }
    const own = String(text ?? '').trim();
    if (!own || own.length > MOST_TEXT) throw new Error(`"text" is simple Markdown, under ${MOST_TEXT} characters`);
    if (safe(own) !== own) throw new Error('Leave codes and passwords out of "text"');
    return {text: own};
  },
};

/** The first words that say something: a heading, or a line that is all bold, only names what follows. */
const plain = text => {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const first = lines.find(l => !/^(?:#{1,6}\s|\*\*[^*]+\*\*:?$)/.test(l)) ?? lines[0] ?? '';
  return flat(first.replace(/^(?:#{1,6}|[-*]|\d+\.)\s+/, '').replace(/[*_`]/g, ''));
};
const count = (n, one, more) => `${n} ${n === 1 ? one : more}`;

/**
 * `numbers` is what createNumbers gives, `record(key)` what was decided about a thing, `needs()` the open ones, `shows()` all that can be
 * looked at (`ofIdea` for the pictures of an idea).
 */
export const createBlocks = ({numbers, record, needs, shows, now = Date.now}) => {
  const drawing = {
    now: (_, s) => s.now.length && {line: s.now.map(n => n.text).join(' · '), items: s.now, at: s.nowAt},
    decide: async (_, s) => {
      const [open, looks] = await Promise.all([needs(), shows()]);
      const asks = [
        ...open.filter(n => s.things.has(`need:${n.id}`)).map(n => ({thing: `need:${n.id}`, title: n.question})),
        ...looks.filter(l => l.stand?.state === 'asks' && !l.gone && belongs(l, s)).map(l => ({thing: `show:${l.id}`, title: l.ask ?? l.title})),
      ];
      const points = [...new Set(s.keys.flatMap(k => record(k).open ?? []))];
      if (!asks.length && !points.length) return null;
      return {line: asks.length ? `${count(asks.length, 'thing waits', 'things wait')} for you: ${asks[0].title}` : `${count(points.length, 'point is', 'points are')} open: ${points[0]}`, items: asks, open: points, waits: asks.length};
    },
    numbers: b => numbers.draw(b),
    calendar: b => {
      const items = b.days.map(d => ({when: whenOf(d), text: d.text, ...(timeOf(d) < now() && {past: true})}));
      const next = b.days.find(d => timeOf(d) >= now());
      return {line: next ? `${soonOf(next, now())}: ${next.text}` : `Nothing more is planned. Last: ${items.at(-1).text}`, items, ...(!next && {over: true})};
    },
    pictures: async (_, s) => {
      const all = (await shows()).filter(l => belongs(l, s) && !l.replacedBy).sort((a, b) => b.at - a.at);
      if (!all.length) return null;
      const items = all.slice(0, MOST_PICTURES).map(l => {
        const still = !l.private && l.files.find(f => f.still)?.still;
        return {thing: `show:${l.id}`, title: l.title, at: l.at, kind: l.files[0]?.kind, ...(still && {still}), ...(l.ofIdea && {files: l.files})};
      });
      return {line: `${all.length} · newest: ${all[0].title}`, items};
    },
    page: async b => {
      const files = b.picture && (await shows()).find(l => `show:${l.id}` === b.picture && !l.private)?.files;
      const still = files?.find(f => f.still);
      return {line: b.line ?? 'Tap to use it here', url: b.url, does: b.does ?? 'Open it', ...(still && {still: still.large ?? still.still})};
    },
    text: async b => {
      if (!b.file) return {line: cut(plain(b.text), 140), text: b.text};
      const own = await readFile(b.file, 'utf8').catch(() => null);
      if (own === null) return {line: 'Its file cannot be read just now', problem: true, text: ''};
      return {line: cut(plain(own), 140), text: own.length > 100_000 ? `${own.slice(0, 100_000)}\n\n…` : own};
    },
    decided: (_, s) => {
      const all = [...s.decided, ...s.keys.flatMap(k => record(k).decided ?? [])].sort((a, b) => b.at - a.at);
      const own = [...new Map(all.toReversed().map(d => [`${flat(d.words)}\n${sentence(flat(d.text)).toLowerCase()}`, d])).values()].sort((a, b) => b.at - a.at);
      return own.length && {line: `${own.length} · ${own[0].text}`, items: own.slice(0, MOST_DECIDED).map(({text, words, at}) => ({text, words, at}))};
    },
    files: (_, s) => {
      const items = s.holds.filter(h => !/^(?:show|need):/.test(h.thing ?? '')).map(({thing, file, label}) => (thing ? {thing} : {file, label}));
      return items.length && {line: count(items.length, 'thing belongs to it', 'things belong to it'), items};
    },
  };
  /** Shown for one of its requests, a picture of its idea, or put there by hand. */
  const belongs = (show, s) => s.things.has(`show:${show.id}`) || Boolean(show.request && s.things.has(`request:${show.request}`));

  return {
    check: given => {
      if (!Array.isArray(given) || given.length > MOST) throw new Error(`Keep it to ${MOST} blocks. ${HOW}`);
      const ids = new Set();
      if (given.filter(b => b?.place === 'main').length > 1 || given.filter(b => b?.place === 'near').length > MOST_NEAR) throw new Error(`One block is "main", and up to ${MOST_NEAR} are "near". ${HOW}`);
      return given.map(b => {
        const {id: _, kind, title, place, ...rest} = b ?? {};
        if (place !== undefined && !['main', 'near'].includes(place)) throw new Error(HOW);
        if (!Object.hasOwn(TITLES, kind ?? '')) throw new Error(HOW);
        const other = Object.keys(rest).find(k => !KNOWN[kind]?.includes(k));
        if (other) throw new Error(`A block "${kind}" has no "${other}". ${HOW}`);
        const called = line(title ?? TITLES[kind], 'title', 40);
        const own = kind === 'numbers' ? numbers.check(rest) : OWN[kind]?.(rest) ?? {};
        // What is open in the pane stays open when others come or move.
        let id = called === TITLES[kind] ? kind : `${kind}-${slug(called)}`;
        while (ids.has(id)) id += '-2';
        ids.add(id);
        return {id, kind, title: called, ...(place && {place}), ...own};
      });
    },
    /** All of one subject, in order. One that cannot be read says so and hides no other. */
    draw: async (blocks, s) => (await Promise.all((blocks ?? USUAL).map(async b => {
      try {
        const drawn = await drawing[b.kind](b, s);
        // Near is only what matters now: not an empty calendar, and no points that wait for nobody's answer.
        const place = b.place === 'near' && (drawn?.over || (b.kind === 'decide' && !drawn?.waits)) ? undefined : b.place;
        return drawn && {id: b.id, kind: b.kind, title: b.title, ...(place && {place}), ...drawn};
      } catch (error) {
        console.error(`Subjects: ${b.title} of ${s.name}: ${error.message}`);
        return {id: b.id, kind: b.kind, title: b.title, ...(b.place && {place: b.place}), line: 'This cannot be read just now', problem: true};
      }
    }))).filter(Boolean),
    /** What is asked by the clock. */
    asked: list => list.flatMap(s => (s.blocks ?? []).filter(b => b.kind === 'numbers')),
    /** The sentence on top of it: that of its main block. */
    sentenceOf: async blocks => {
      const main = blocks?.find(b => b.place === 'main');
      return main?.kind === 'numbers' ? (await numbers.draw(main)).line : main?.line;
    },
  };
};
