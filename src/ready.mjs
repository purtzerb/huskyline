import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {pageKey, sameKey} from './needs-server.mjs';
import {wordsIn} from './names.mjs';
import {DATA_DIR, OWNER, OWNS} from './util.mjs';
import {offered} from './offered.mjs';

/**
 * What the owner needs next, prepared before they ask: the next meeting with who is there and what is open between them, a new crash
 * with its cause and how far the fix is, and a question with what was made ready for it. Put together from what is known; no
 * model is asked. What nothing is known for is left out. What they open is counted, and a kind they never opens steps back.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FILE = 'ready.json';
/** A meeting is shown from an hour before until it is well under way. */
const BEFORE = 60 * MINUTE;
const UNDER_WAY = 10 * MINUTE;
const CALENDAR_FRESH = 10 * MINUTE;
/** The lead's sentence for Today holds for so long; an older one speaks of a morning that is over. */
const SAID_FOR = 12 * 60 * MINUTE;
const CRASHES_FRESH = 2 * MINUTE;
/** So many things of a kind seen in a month without one opened, and the kind steps back. */
const UNOPENED = 8;
const REMEMBERED = 30 * DAY;
const KINDS = ['call', 'crash', 'question'];
const PEOPLE = 3;
const EACH = 3;
const QUESTIONS = 2;
/** Said by or to people, as against what we built or wrote ourselves. */
const OURS = /^(?:released|report|decision|production switches|noted by the lead)/;
const CAUSE = /\b(?:because|caused by|the cause|comes? from|came from|due to)\b/i;

const flat = (text, most = 220) => {
  const line = String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
};

/** How far the work on a crash is, in the owner's words. */
const FIX = {
  running: 'An agent is on it', slot: 'An agent is on it, and waits for room on the Mac', waiting: 'The fix is ordered, and waits', owner: 'The fix waits for you', review: 'An agent came back with it, and it is being checked',
  ready: 'The fix is finished', broke: 'The agent on it broke off. The lead takes it up again',
};

/**
 * `meetings()` gives today's from the calendars and `crashes()` what Sentry's watch lists, each as {list, missing} with why a part of it is
 * missing; `store()` is the memory or null,
 * `naming(id)` the work that names an issue, and `questions()` what is open on the Needs list. `sendList(req, res)` answers the
 * pane's request for the list, once it was seen to come from there.
 */
export const createReady = ({folder = DATA_DIR, meetings, store, crashes, naming, questions, sendList, now = Date.now}) => {
  const file = join(folder, FILE);
  const asked = new Map();
  /** One reading serves all for a while: {list, missing}. One that fails says so to all, and is tried again after a minute. */
  const kept = async (name, fresh, read) => {
    const known = asked.get(name);
    if (known && now() - known.at < (known.failed ? MINUTE : fresh)) return known.reading;
    const reading = read();
    const entry = {at: now(), reading};
    asked.set(name, entry);
    reading.then(({missing}) => (entry.failed = Boolean(missing?.length)), () => (entry.failed = true));
    return reading;
  };

  const change = work => (asked.turn = (asked.turn ?? Promise.resolve()).catch(() => {}).then(async () => {
    const book = await readJsonFile(file, {});
    for (const kind of KINDS) {
      book[kind] ??= {};
      for (const [key, seen] of Object.entries(book[kind])) if (now() - seen.at > REMEMBERED) delete book[kind][key];
    }
    const before = JSON.stringify(book);
    const result = work(book);
    if (JSON.stringify(book) !== before) {
      await mkdir(folder, {recursive: true, mode: 0o700});
      await writePrivate(file, book);
    }
    return result;
  }));
  const kindOf = key => {
    const kind = String(key ?? '').split(':')[0];
    if (!KINDS.includes(kind) || key.length > 200) throw new Error('Nothing of that kind is prepared');
    return kind;
  };
  /** Whether a kind stands back: seen often enough, and never opened. */
  const unopened = seen => Object.values(seen).length >= UNOPENED && !Object.values(seen).some(s => s.opened);

  /** Whom and what a meeting is about, as far as the memory has a page: by address or full name, and by its title. */
  const pagesFor = (memory, {who, what}) => {
    const people = (who ?? '').split(', ').filter(Boolean).map(name => memory.pageFor({name, kind: 'person', ...(name.includes('@') && {address: name})}, {make: false}));
    const words = wordsIn(what);
    const titled = memory.pagesNamed(what, {loose: false}).map(p => ({...p, page: memory.page(p.id)}));
    // A first name in a title counts when only one person has it, anything else when its whole name is there.
    const first = titled.filter(p => p.page.kind === 'person' && p.score >= 1);
    const alone = first.filter(p => p.score >= 2 || first.filter(o => wordsIn(o.page.name).some(w => words.includes(w) && wordsIn(p.page.name).includes(w))).length === 1);
    const topics = titled.filter(p => !['person', 'goal', 'project'].includes(p.page.kind) && p.score >= 2);
    return [...new Set([...people, ...alone.map(p => p.id), ...topics.map(p => p.id)].filter(Boolean))].slice(0, PEOPLE);
  };

  const isOwners = name => OWNS.test(name ?? '') && !/^\S+'s\b/.test(name ?? '');
  const fact = f => ({at: f.at, text: flat(f.text), ...(f.by && {by: flat(f.by, 60), mine: isOwners(f.by)}), ...(f.toward && {to: flat(f.toward, 60)}), ...(/^https:\/\//.test(f.url ?? '') && {url: f.url})});
  const known = async (memory, id) => {
    const page = memory.page(id);
    // Private ones come without their words, and are only counted.
    const [facts, waiting] = await Promise.all([memory.factsOf(id, {until: now(), current: true, most: 80}), memory.openOf(id, {most: 40})]);
    const last = facts.findLast(f => !f.private && !OURS.test(f.place) && !['promised', 'asked'].includes(f.type)) ?? facts.findLast(f => !f.private && !OURS.test(f.place));
    // What is between the two comes before what they have with others.
    const theirs = f => Number([f.by, f.toward].some(isOwners));
    const open = waiting.filter(f => !f.private && !OURS.test(f.place)).sort((a, b) => theirs(b) - theirs(a) || b.at - a.at);
    return {
      name: page.name, who: flat(page.who), ...(last && {last: fact(last)}),
      promised: open.filter(f => f.type === 'promised').slice(0, EACH).map(fact), asked: open.filter(f => f.type === 'asked').slice(0, EACH).map(fact),
      private: memory.privateOf(id).reduce((n, p) => n + p.n, 0),
    };
  };

  const near = async () => (await kept('meetings', CALENDAR_FRESH, meetings)).list.filter(m => !m.allDay && m.what && m.start && Date.parse(m.start) - now() < BEFORE && now() - Date.parse(m.start) < UNDER_WAY).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const callKey = m => `call:${m.start}:${flat(m.url ?? m.what, 120)}`;

  const calls = async () => {
    const memory = store();
    if (!memory) return [];
    const found = await Promise.all((await near()).map(async m => {
      const people = (await Promise.all(pagesFor(memory, m).map(id => known(memory, id)))).filter(p => p.last || p.promised.length || p.asked.length);
      return people.length ? {key: callKey(m), kind: 'call', at: Date.parse(m.start), title: flat(m.what, 120), ...(/^https:\/\//.test(m.join ?? '') && {join: m.join}), people} : null;
    }));
    return found.filter(Boolean);
  };

  /** All meetings of today that are not over, prepared or not. */
  const today = async () => {
    const day = new Date(now()).toDateString();
    return (await kept('meetings', CALENDAR_FRESH, meetings)).list
      .filter(m => !m.allDay && m.what && m.start && new Date(m.start).toDateString() === day && (m.end ? Date.parse(m.end) > now() : now() - Date.parse(m.start) < BEFORE))
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
      .map(m => ({key: callKey(m), at: Date.parse(m.start), title: flat(m.what, 120), ...(/^https:\/\//.test(m.join ?? '') && {join: m.join})}));
  };

  const broken = async () => {
    const items = (await kept('crashes', CRASHES_FRESH, crashes)).list.filter(i => !i.quiet && i.tone === 'bad' && /^sentry(?:-first)?:/.test(i.key));
    const seen = new Set();
    const found = await Promise.all(items.map(async i => {
      const issue = i.meta?.match(/\b[A-Z][A-Z\d]*(?:-[A-Z\d]+)+\b/)?.[0];
      if (!issue || seen.has(issue)) return null;
      seen.add(issue);
      const work = (await naming(issue)).filter(w => !w.review && (w.state !== 'done' || w.words.includes(issue)));
      const release = i.meta.match(/likely cause: (.*)$/)?.[1];
      // A report may be about several, and then only a sentence that names this one, and no other, is about it.
      const same = new RegExp(`\\b${issue.replace(/-[^-]+$/, '')}-[A-Z\\d]+\\b`, 'g');
      const only = text => new Set(text.match(same)).size === 1 && text.match(same)[0] === issue;
      const said = work.filter(w => w.words.includes(issue)).flatMap(w => w.words.split(/(?<=[.!?])\s+/).filter(s => only(s) || only(w.words))).find(s => CAUSE.test(s));
      const cause = said ? flat(said) : release ? `Most likely ${release}, as it began right after` : null;
      // Work that is done and a crash that is new do not go together: it may be back.
      const first = work.find(w => w.state !== 'done');
      if (!cause && !first) return null;
      // Native crashes come without a name of their own.
      const title = flat(i.text.replace(/: report$/, ''), 160);
      return {key: `crash:${issue}`, kind: 'crash', title: title === 'report' ? 'The app closed by itself' : title, url: i.url, ...(cause && {cause}), ...(first && {fix: first.titled ? FIX[first.state] ?? 'It is on the work list' : 'A fix is being worked on', work: first.what, by: first.id, ...(['ready', 'review'].includes(first.state) && first.why && {why: flat(first.why)})})};
    }));
    // One agent may have several of them: that is one thing.
    return found.filter(Boolean).reduce((all, c) => {
      const same = c.by && all.find(o => o.by === c.by);
      if (same) (same.others ??= []).push({title: c.title, url: c.url});
      else all.push(c);
      return all;
    }, []);
  };

  const prepared = async () => (await questions()).filter(q => q.source?.type !== 'inbox' && !q.fromMessage && (q.recommended || q.covers)).slice(0, QUESTIONS).map(q => ({
    key: `question:${q.id}:${q.version}`, kind: 'question', need: q.id, title: flat(q.question),
    ...(q.recommended && {recommended: flat(q.recommended)}), ...(q.covers && {tested: flat(q.covers.tested), risk: flat(q.covers.risk)}), ...(q.background && {background: flat(q.background, 400)}),
  }));

  const list = async () => {
    const parts = await Promise.all([['call', calls], ['crash', broken], ['question', prepared]].map(async ([kind, read]) => {
      try {
        const items = await read();
        const {missing = []} = kind === 'call' ? await asked.get('meetings')?.reading ?? {} : kind === 'crash' ? await asked.get('crashes').reading : {};
        return {kind, items, ...(missing.length && {failed: flat(missing.join('; '), 160)})};
      } catch (error) {
        return {kind, items: [], failed: flat(error.message, 160)};
      }
    }));
    const [{back, said}, day] = await Promise.all([change(book => ({back: KINDS.filter(kind => unopened(book[kind])), said: book.said})), today().catch(() => [])]);
    const items = parts.flatMap(p => p.items);
    return {...(said && now() - said.at < SAID_FOR && {said}), day, items: items.filter(i => !back.includes(i.kind)), less: items.filter(i => back.includes(i.kind)), notChecked: parts.filter(p => p.failed).map(p => ({kind: p.kind, why: p.failed}))};
  };

  let keyRead = null;
  const key = () => (keyRead ??= pageKey(folder).catch(error => {
    keyRead = null;
    throw error;
  }));

  const PANE = {
    list,
    /** What was on a screen while they were there. */
    seen: ({keys}) => change(book => {
      for (const k of (Array.isArray(keys) ? keys : []).slice(0, 20)) book[kindOf(k)][k] ??= {at: now()};
      return {};
    }),
    opened: ({key: k}) => change(book => {
      const kind = kindOf(k);
      book[kind][k] = {at: book[kind][k]?.at ?? now(), opened: now()};
      return {};
    }),
    /** Their own tap: what is private about the people of a meeting that is near. Nothing keeps it. */
    private: async ({key: k}) => {
      const memory = store();
      const meeting = memory && (await near()).find(m => callKey(m) === k);
      if (!meeting) throw new Error('That meeting is over, or it has moved');
      const facts = (await Promise.all(pagesFor(memory, meeting).map(async id => (await memory.factsOf(id, {current: true, open: true, most: 1000})).filter(f => f.private && f.text).slice(-5).map(f => ({name: memory.page(id).name, kind: f.private, ...fact(f)}))))).flat();
      return {facts};
    },
  };
  offered('/ready/', PANE);

  return {
    list,
    /** The one sentence on top of Today: what matters now, in the lead's words. An empty one takes it away. */
    say: ({text}) => {
      const line = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (line.length > 160) throw new Error('Keep it to one sentence, under 160 characters: what matters to them now');
      return change(book => {
        if (line) book.said = {text: line, at: now()};
        else delete book.said;
        return {said: line || 'nothing'};
      });
    },
    /** Only for the owner's own panes, which hold the key. The request's host and origin were already checked. */
    handle: async (req, res, pathname, {json, readBody}) => {
      const action = req.method === 'POST' && pathname.startsWith('/ready/') && pathname.slice('/ready/'.length);
      if (!action || !Object.hasOwn(PANE, action)) return false;
      try {
        if (!req.headers.origin || !sameKey(req.headers['x-needs-key'], await key())) json(403, {error: `Only ${OWNER}'s own pane can read this`});
        else if (req.headers['content-type'] !== 'application/json') json(415, {error: 'Send JSON'});
        else if (action === 'list' && sendList) await sendList(req, res);
        else json(200, await PANE[action](await readBody(req)));
      } catch (error) {
        json(400, {error: error.message});
      }
      return true;
    },
  };
};
