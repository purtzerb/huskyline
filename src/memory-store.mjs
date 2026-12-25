import {createHash} from 'node:crypto';
import {chmodSync, constants, copyFileSync, existsSync, mkdirSync} from 'node:fs';
import {chmod, mkdir, rename, rm} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {isForProgram} from './guard.mjs';
import {mask} from './mask.mjs';
import {keychainKey, seal, unseal} from './memory-key.mjs';
import {alike, isOrdinary, plain, shortFor, wordsIn} from './names.mjs';
import {isHealth, isKey, isMoney, isPersonsHealth, isSomebodysHealth} from './private.mjs';
import {OWNER, run, SETTINGS} from './util.mjs';

/**
 * Every fact the owner's memory holds, for as long as they want: nothing is dropped by age. A fact says when, who, what and where
 * it is from, in words that stand without that source. What is shown about a person or matter is only a view of its facts.
 *
 * The format, for whatever reads this one day: SQLite 3.
 *   pages   a person, topic, event, project or goal: `who` it is, how things stand `now`, `more` places to look (JSON list)
 *   names   the name of a page, its other names ("aka"), a first name it was known by before ("first") and mail addresses; `plain` has no capitals or accents
 *   facts   true from `at` until `over_at` (null: still, as far as is known), `learned` when it was said, `added` when it was
 *           noted, all in milliseconds since 1970. `over_how`: done, changed or wrong; `over_by`: the id of the fact that
 *           took its place. `doubt`: what speaks against it. `state` of something made: built, live, on, off or removed. `by` said or owes it, `toward` whom; `own` 1
 *           for the owner's own words; `place` in words, `source` its id there, `excerpt` the words it rests on. `private` names the kind of a private fact, whose words are only in
 *           `sealed`: 12 bytes IV, 16 bytes tag, then JSON, AES-256-GCM, with the fact's id as additional data.
 *   about   which facts belong to which page
 *   forgotten  names never to be noted again;   state  where the reading of each source stands (JSON)
 */
const SCHEMA = `
create table if not exists pages (id text primary key, kind text not null, name text not null, who text not null default '', now text not null default '', by_lead text, more text not null default '[]', added integer not null);
create table if not exists names (page text not null references pages(id) on delete cascade, type text not null, name text not null, plain text not null, primary key (page, type, plain)) without rowid;
create index if not exists names_plain on names(plain);
create table if not exists facts (n integer primary key, id text not null unique, at integer not null, type text not null, by text, toward text, own integer not null default 0, place text not null, source text not null, url text, title text, text text not null, excerpt text, private text, sealed blob, state text, learned integer not null, added integer not null, over_at integer, over_how text, over_by text, doubt text);
create index if not exists facts_over on facts(over_by) where over_by is not null;
create index if not exists facts_open on facts(at) where over_at is null and type in ('promised', 'asked');
create index if not exists facts_private on facts(private, at) where private is not null;
create table if not exists about (page text not null references pages(id) on delete cascade, at integer not null, fact integer not null references facts(n) on delete cascade, primary key (page, at, fact)) without rowid;
create index if not exists about_fact on about(fact);
create index if not exists about_at on about(at);
create table if not exists forgotten (plain text primary key, person integer not null) without rowid;
create table if not exists state (key text primary key, value text not null) without rowid;
create virtual table if not exists facts_fts using fts5(text, excerpt, content='facts', content_rowid='n', tokenize='porter unicode61 remove_diacritics 2');
create trigger if not exists facts_in after insert on facts begin insert into facts_fts(rowid, text, excerpt) values (new.n, new.text, new.excerpt); end;
create trigger if not exists facts_out after delete on facts begin insert into facts_fts(facts_fts, rowid, text, excerpt) values ('delete', old.n, old.text, old.excerpt); end;
create trigger if not exists facts_words after update of text, excerpt on facts begin
  insert into facts_fts(facts_fts, rowid, text, excerpt) values ('delete', old.n, old.text, old.excerpt);
  insert into facts_fts(rowid, text, excerpt) values (new.n, new.text, new.excerpt); end;`;

export const FILE = 'memory/facts.db';
export const KINDS = ['person', 'topic', 'event', 'project', 'goal'];
export const TYPES = ['said', 'asked', 'promised', 'decided', 'happened', 'meeting', 'wanted', 'released', 'dropped', 'measured'];
/** How far something made has come. Merged is only built; live may still be switched off. */
export const STATES = ['built', 'live', 'on', 'off', 'removed'];
/** What only the owner is told: its kind may be named, never its words. */
export const PRIVATE = ['taxes', 'bank', 'bills', 'contracts', 'insurance', 'salary', 'health', 'other'];
const OPEN = "over_at is null and type in ('promised', 'asked')";

export const flat = (text, most = Infinity) => {
  const line = String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
};
/** Long numbers of accounts and the like keep only their last four digits. */
export const withoutNumbers = text => text
  .replace(/(\b(?:account|acct|routing|iban|swift|ssn|social security|tax id|ein|itin)\b[^\n\d]{0,25})((?:[A-Z]{0,2}\d(?:[ -]?\d){6,}))/gi, (all, before, number) => `${before}…${number.replace(/\D/g, '').slice(-4)}`)
  .replace(/(?<![\w/=#.-])(?:\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7}|\d{15,16})(?![\w/.-])/g, number => `…${number.replace(/\D/g, '').slice(-4)}`).replace(/\b\d{3}-\d{2}-(\d{4})\b/g, '…$1');
/** Neither a key to anything nor an order to a program. */
export const mayKeep = text => !isKey(text) && mask(text) === text && !isForProgram(text);
/** A name stands in plain sight, so it says nothing private and is no sentence. */
const mayName = name => mayKeep(name) && !isMoney(name) && !isSomebodysHealth(name) && !/[$€£]|\d{5}|\d,\d{3}/.test(name) && wordsIn(name).length < 9;
/** What is read of our own work, where words of illness are about the pets in the app. */
const isWork = place => /^(?:released|report|decision|production switches|noted by the lead|chat)/.test(place);
const isPrivateIn = place => text => isMoney(text) || (isWork(place) ? isPersonsHealth : isHealth)(text);
/** The id a fact has or would have. */
export const factId = ({source, text}) => `fact-${hash([source, withoutNumbers(flat(text, 400))].join('\n'))}`;
/** Where private facts go whose own matter has no page: its name would already say too much. */
export const PAPERS_PAGE = 'Private papers';
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
export const plainName = name => wordsIn(name).join(' ');
const OWNERS = new Set([OWNER, ...(SETTINGS.sync?.me?.names ?? [])].map(plainName));

export const openStore = ({file, keyOf = keychainKey, now = Date.now}) => {
  mkdirSync(dirname(file), {recursive: true, mode: 0o700});
  const db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  // Words that were removed are also wiped from the file. Without a write-ahead log the one file is always whole.
  db.exec('pragma busy_timeout = 10000; pragma journal_mode = delete; pragma secure_delete = on; pragma foreign_keys = on; pragma cache_size = -32000;');
  const version = () => db.prepare('pragma user_version').get().user_version;
  db.exec(SCHEMA);
  if (!version()) db.exec("insert into facts_fts(facts_fts, rank) values ('secure-delete', 1); pragma user_version = 2;");
  const statements = new Map();
  const sql = text => {
    let statement = statements.get(text);
    if (!statement) statements.set(text, (statement = db.prepare(text)));
    return statement;
  };
  const all = (text, ...given) => sql(text).all(...given);
  const one = (text, ...given) => sql(text).get(...given);
  const set = (text, ...given) => sql(text).run(...given);
  const together = work => {
    db.exec('begin immediate');
    try {
      const result = work();
      db.exec('commit');
      return result;
    } catch (error) {
      db.exec('rollback');
      throw error;
    }
  };

  let key;
  const secret = () => (key ??= Promise.resolve(keyOf({isNew: !one('select 1 from facts where sealed is not null limit 1')})).catch(error => {
    key = null;
    throw error;
  }));

  // ── Pages ──
  const withNames = rows => {
    if (!rows.length) return [];
    const names = Map.groupBy(rows.length > 200 ? all('select * from names') : rows.flatMap(p => all('select * from names where page = ?', p.id)), n => n.page);
    return rows.map(p => ({...p, more: JSON.parse(p.more), aka: (names.get(p.id) ?? []).filter(n => n.type === 'aka').map(n => n.name)}));
  };
  const page = id => withNames(all('select * from pages where id = ?', id))[0] ?? null;
  const pages = () => withNames(all('select * from pages'));
  const mailsOf = id => all("select name from names where page = ? and type = 'mail'", id).map(n => n.name);
  const addName = (id, type, name) => set('insert or ignore into names (page, type, name, plain) values (?, ?, ?, ?)', id, type, name, type === 'mail' ? name.toLowerCase() : plainName(name));

  // A single word of a forgotten name, as a first name, counts as long as nobody else is known by it.
  const lostWords = () => {
    const taken = new Set(all("select plain from names where type <> 'mail'").flatMap(n => n.plain.split(' ')));
    return new Set(all('select plain, person from forgotten').flatMap(f => (f.person || !f.plain.includes(' ') ? f.plain.split(' ') : [])).filter(w => w.length > 2 && !taken.has(w)));
  };
  const lostNames = () => all('select plain from forgotten').map(f => f.plain).filter(n => n.includes(' '));
  const isForgotten = name => {
    const given = plainName(name);
    return lostNames().some(f => ` ${given} `.includes(` ${f} `)) || lostWords().has(given);
  };
  /** Whether words speak of somebody who was forgotten: by the whole name, or by a part of it written as a name. */
  // A word of the language counts only where a sentence does not begin with it: "Page loads" is not about Mark Page.
  const speaksOf = (texts, names, words) => texts.some(t => t && (names.some(n => ` ${plainName(t)} `.includes(` ${n} `)) || (words.size && [...t.matchAll(/\p{Lu}[\p{L}\p{N}]+/gu)].some(m => words.has(plain(m[0])) && (!isOrdinary(plain(m[0])) || /[\p{L}\p{N},] $/u.test(t.slice(0, m.index)))))));
  const tellsOf = f => [f.text, f.excerpt, f.by, f.toward, f.title];

  /** The page a name in a message stands for, made when there is none. Null for the owner and for what they had forgotten. */
  const pageFor = ({name, kind = 'person', address}, {make = true, aims = false} = {}) => {
    const given = flat(String(name ?? '').replace(/[!?:;]+/g, ' '), 80);
    const words = plainName(given);
    if (!words || OWNERS.has(words) || !mayName(given) || isForgotten(given)) return null;
    const known = (address && one("select page from names where type = 'mail' and plain = ?", address.toLowerCase())) || one("select n.page from names n join pages p on p.id = n.page where n.type <> 'mail' and (n.type <> 'first' or ? <> 'person') and n.plain = ? order by p.kind = ? desc", kind, words, kind);
    if (known) return known.page;
    if (kind === 'person') {
      const [first, ...rest] = words.split(' ');
      // A first name alone counts only when one person has it. A full name completes a page that had only the first.
      const same = all("select p.id, p.name, n.plain from names n join pages p on p.id = n.page where p.kind = 'person' and n.type = 'name' and (n.plain = ? or n.plain like ?)", first, `${first} %`).filter(p => !rest.length || !p.plain.includes(' '));
      if (same.length === 1) {
        if (rest.length) {
          const [{id, name: before}] = same;
          set("delete from names where page = ? and type = 'name'", id);
          addName(id, before.includes(' ') ? 'aka' : 'first', before);
          addName(id, 'name', given);
          set('update pages set name = ? where id = ?', given, id);
        }
        return same[0].id;
      }
    }
    // What the owner aims for is theirs to say, so no message makes a goal or a project.
    if (!make || (['goal', 'project'].includes(kind) && !aims)) return null;
    const base = `${kind}-${words.replaceAll(' ', '-').slice(0, 50)}`;
    let id = base;
    for (let n = 2; one('select 1 from pages where id = ?', id); n++) id = `${base}-${n}`;
    set('insert into pages (id, kind, name, added) values (?, ?, ?, ?)', id, kind, given, now());
    addName(id, 'name', given);
    return id;
  };

  // ── Facts ──
  const COLUMNS = 'f.n, f.id, f.at, f.type, f.by, f.toward, f.own, f.place, f.source, f.url, f.title, f.text, f.excerpt, f.private, f.sealed, f.state, f.learned, f.over_at, f.over_how, f.over_by, f.doubt';
  /** Private ones come without their words unless `open`. */
  const shown = async (rows, {open = false} = {}) => {
    const locked = open && rows.some(r => r.sealed);
    const k = locked ? await secret() : null;
    return rows.map(({sealed, ...r}) => (sealed && k ? {...r, ...unseal(k, r.id, sealed)} : r));
  };

  /**
   * Adds what was found: `about` names its pages. The same thing from the same source is never there twice. Gives the
   * pages that got something new, each with the ids of it.
   */
  const absorb = async found => {
    const good = found.map(f => ({...f, text: withoutNumbers(flat(f.text, 400)), excerpt: withoutNumbers(flat(f.excerpt, 500))})).filter(f => f.text && Number.isFinite(f.at) && [f.text, f.title, f.by, f.toward].every(t => !t || mayKeep(t))).map(f => ({
      ...f, excerpt: mayKeep(f.excerpt) && (f.private || !isPrivateIn(f.place)(f.excerpt)) ? f.excerpt : '',
      // What reads like money or health is private even if nobody said so.
      private: f.private ?? (isMoney(f.text) ? 'bank' : isPrivateIn(f.place)(f.text) ? 'health' : f.about.some(a => mayName(a.name) || OWNERS.has(plainName(a.name))) ? null : 'other'),
      // Private ones last: they make no page, so somebody who is new gets one from the others first.
    })).sort((a, b) => Number(Boolean(a.private)) - Number(Boolean(b.private)));
    const k = good.some(f => f.private) ? await secret() : null;
    return together(() => {
      const touched = new Map();
      const [lost, words] = [lostNames(), lostWords()];
      for (const f of good) {
        if (f.about.some(a => isForgotten(a.name)) || speaksOf(tellsOf(f), lost, words) || [f.by, f.toward].some(n => n && words.has(plainName(n)))) continue;
        const its = [...new Set(f.about.map(a => {
          const id = pageFor(a, {make: !f.private});
          if (id && a.address) addName(id, 'mail', a.address);
          return id;
        }).filter(Boolean))];
        if (!its.length && f.private) its.push(pageFor({name: PAPERS_PAGE, kind: 'topic'}));
        if (!its.length) continue;
        const id = factId(f);
        const told = {text: f.text, excerpt: f.excerpt || null, title: f.title ?? null, by: f.by ?? null, toward: f.toward ?? null, url: f.url ?? null, source: f.source};
        const open = f.private ? {...told, text: '', excerpt: null, title: null, by: null, toward: null, url: null, source: 'private'} : told;
        const {changes} = set('insert or ignore into facts (id, at, type, by, toward, own, place, source, url, title, text, excerpt, private, sealed, state, learned, added) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          id, Math.round(f.at), f.type, open.by, open.toward, f.own ? 1 : 0, f.place, open.source, open.url, open.title, open.text, open.excerpt, f.private, f.private ? seal(k, id, told) : null, f.state ?? null, Math.round(f.learned ?? f.at), now());
        const {n, at} = one('select n, at from facts where id = ?', id);
        for (const p of its) {
          const added = set('insert or ignore into about (page, at, fact) values (?, ?, ?)', p, at, n);
          if (changes || added.changes) touched.set(p, [...(touched.get(p) ?? []), id]);
        }
      }
      return touched;
    });
  };

  /**
   * The facts of a page, oldest first, and no more than the newest `most`. `on` gives only what was true at that moment, and
   * `current` what still is.
   */
  const factsOf = (id, {since = 0, until = Number.MAX_SAFE_INTEGER, on, current = false, most = 1000, open} = {}) => {
    const holds = on !== undefined ? 'and (f.over_at is null or f.over_at > ?)' : current ? 'and f.over_at is null' : '';
    return shown(all(`select ${COLUMNS} from about a join facts f on f.n = a.fact where a.page = ? and a.at >= ? and a.at < ? ${holds} order by a.at desc, a.fact desc limit ?`, id, since, on === undefined ? until : on + 1, ...(on === undefined ? [] : [on]), most).reverse(), {open});
  };
  /** What stopped being true in a time. */
  const endedIn = (id, {since, until, most = 100, open} = {}) =>
    shown(all(`select ${COLUMNS} from about a join facts f on f.n = a.fact where a.page = ? and f.over_at >= ? and f.over_at < ? order by f.over_at limit ?`, id, since, until, most), {open});
  const fact = async (id, given) => (await shown(all(`select ${COLUMNS} from facts f where f.id = ?`, id), given))[0] ?? null;
  const replacedBy = (id, given) => shown(all(`select ${COLUMNS} from facts f where f.over_by = ? order by f.at`, id), given);
  const openOf = (id, {most = 25, open} = {}) =>
    shown(all(`select ${COLUMNS} from about a join facts f on f.n = a.fact where a.page = ? and f.over_at is null and f.type in ('promised', 'asked') order by a.at desc limit ?`, id, most).reverse(), {open});
  /** What somebody owes somebody, whoever it is. */
  const promises = ({since = 0, until = Number.MAX_SAFE_INTEGER, most = 60, open} = {}) =>
    shown(all(`select ${COLUMNS} from facts f where ${OPEN} and f.type = 'promised' and f.at >= ? and f.at < ? order by f.at desc limit ?`, since, until, most), {open});
  const inTime = ({since, until, most = 60, open}) => shown(all(`select ${COLUMNS} from facts f where f.at >= ? and f.at < ? order by f.at desc limit ?`, since, until, most), {open});
  const countOf = (id, until = Number.MAX_SAFE_INTEGER) => one('select count(*) n from about where page = ? and at < ?', id, until).n;
  /** How many facts a page has in each month, oldest first. */
  const months = id => all("select strftime('%Y-%m', at / 1000, 'unixepoch', 'localtime') month, count(*) n from about where page = ? group by month order by month", id);
  const privateOf = id => all("select f.private kind, strftime('%Y', f.at / 1000, 'unixepoch', 'localtime') year, count(*) n from facts f join about a on a.fact = f.n where f.private is not null and a.page = ? group by kind, year order by year, kind", id);
  const isAbout = (n, id) => Boolean(one('select 1 from about where fact = ? and page = ?', n, id));
  const allPrivate = () => all("select private kind, strftime('%Y', at / 1000, 'unixepoch', 'localtime') year, count(*) n from facts where private is not null group by kind, year order by year desc, kind");

  /** Facts with these words. Every group holds the forms one word may have; a fact with more of the groups comes first. */
  const search = async (groups, {since = 0, until = Number.MAX_SAFE_INTEGER, most = 30, open = false, loose = true} = {}) => {
    const quoted = groups.map(forms => `(${forms.map(f => `"${plain(f).replaceAll('"', '')}"`).join(' OR ')})`);
    if (!quoted.length) return [];
    const ask = match => all(`select ${COLUMNS} from facts_fts join facts f on f.n = facts_fts.rowid where facts_fts match ? and f.at >= ? and f.at < ? order by facts_fts.rank limit ?`, match, since, until, most);
    let rows = ask(quoted.join(' AND '));
    if (!rows.length && quoted.length > 1 && loose) rows = ask(quoted.join(' OR '));
    if (!open) return rows.map(({sealed: _, ...r}) => r);
    // Private words are in no index, so they are looked through one by one. There are few of them.
    const locked = await shown(all(`select ${COLUMNS} from facts f where f.private is not null and f.at >= ? and f.at < ? order by f.at desc limit 50000`, since, until), {open});
    const hits = locked.filter(f => groups.every(forms => forms.some(w => plain(`${f.private} ${f.text} ${f.excerpt ?? ''}`).includes(plain(w)))));
    return [...hits.slice(0, most), ...rows.map(({sealed: _, ...r}) => r)].slice(0, most);
  };

  /** Facts of a page that still hold and speak of the same things as a text, the likeliest first. */
  const like = (id, text, {before, most = 5} = {}) => {
    const words = [...new Set(wordsIn(text))].filter(w => w.length > 3).slice(0, 24);
    if (!words.length) return [];
    return all(`select ${COLUMNS} from facts_fts join facts f on f.n = facts_fts.rowid where facts_fts match ? and f.over_at is null and f.private is null and f.at <= ? and exists (select 1 from about a where a.fact = f.n and a.page = ?) order by facts_fts.rank limit ?`, `text : (${words.map(w => `"${w}"`).join(' OR ')})`, before, id, most).map(({sealed: _, ...f}) => f);
  };

  /** Every page with the words of each of its names. */
  const namedPages = () => [...Map.groupBy(all("select n.page, n.plain, p.kind from names n join pages p on p.id = n.page where n.type <> 'mail'"), n => n.page)].map(([id, list]) => ({id, kind: list[0].kind, names: list.map(n => n.plain.split(' '))}));

  /** Pages a text may mean, best first: a name as it is written, a short form, or as dictation may have heard it. */
  const pagesNamed = (text, {loose = true} = {}) => {
    const given = [...new Set(wordsIn(text))];
    const best = new Map();
    for (const n of all("select n.page, n.plain, p.kind from names n join pages p on p.id = n.page where n.type <> 'mail'")) {
      const words = n.plain.split(' ');
      const hits = words.map(w => Math.max(0, ...given.map(g => (g === w ? 1 : shortFor(g, w) || shortFor(w, g) ? 0.8 : loose && alike(g, w) ? 0.6 : 0))));
      // One word of a person's name is enough to mean them; a matter has to be named whole.
      const score = hits.every(Boolean) ? 2 + hits.reduce((a, b) => a + b, 0) : n.kind === 'person' ? Math.max(...hits) : 0;
      if (score > (best.get(n.page) ?? 0)) best.set(n.page, score);
    }
    return [...best].map(([id, score]) => ({id, score, count: countOf(id)})).sort((a, b) => b.score - a.score || b.count - a.count);
  };

  /** How much each page matters now: what happened with it lately, the longer ago the less. */
  const lately = () => {
    const [at, DAY] = [now(), 86_400_000];
    const sum = new Map();
    for (const f of all('select page, at from about where at > ?', at - 120 * DAY)) sum.set(f.page, (sum.get(f.page) ?? 0) + Math.exp(-Math.abs(at - f.at) / (21 * DAY)));
    for (const {id} of all('select id from pages where by_lead is not null')) sum.set(id, (sum.get(id) ?? 0) + 4);
    return sum;
  };

  /** From when on a fact no longer holds, and what took its place. */
  const end = (id, {at = now(), how, by = null}) => set('update facts set over_at = max(at, ?), over_how = ?, over_by = ? where id = ? and over_at is null and id is not ?', at, how, by, id, by).changes > 0;
  const doubt = (id, why) => set('update facts set doubt = ? where id = ?', why, id);
  const describe = (id, {who, now: state, byLead, more}) => {
    if (who !== undefined) set('update pages set who = ? where id = ?', who, id);
    if (state !== undefined) set('update pages set now = ? where id = ?', state, id);
    if (byLead !== undefined) set('update pages set by_lead = ? where id = ?', byLead, id);
    if (more !== undefined) set('update pages set more = ? where id = ?', JSON.stringify(more), id);
  };

  /**
   * Takes a page away with every fact about it or speaking of it, and what other pages say of it. Its names are kept only so
   * that nothing about it is noted again. `person`: whether a part of the name means it too.
   */
  const forget = async (names, {person} = {}) => {
    const locked = await shown(all(`select ${COLUMNS} from facts f where f.private is not null`), {open: true});
    return together(() => {
      const asked = names.map(plainName).filter(Boolean);
      const found = all("select distinct n.page, p.kind from names n join pages p on p.id = n.page where n.type <> 'mail' and n.plain in (select value from json_each(?))", JSON.stringify(asked));
      const its = [...new Set([...asked, ...found.flatMap(p => all("select plain from names where type in ('name', 'aka') and page = ?", p.page).map(n => n.plain))])];
      const human = person ?? found.some(p => p.kind === 'person');
      for (const n of its) set('insert or ignore into forgotten (plain, person) values (?, ?)', n, human ? 1 : 0);
      const drop = id => {
        set('delete from facts where n in (select fact from about where page = ?)', id);
        set('delete from pages where id = ?', id);
      };
      for (const p of found) drop(p.page);
      // Now that its own page is gone, only words that nobody else goes by are left.
      const [lost, words] = [lostNames(), lostWords()];
      for (const p of pages()) {
        if (speaksOf([p.name], lost, words)) drop(p.id);
        else {
          const kept = {who: p.who, now: p.now};
          for (const k of ['who', 'now']) if (speaksOf([kept[k]], lost, words)) kept[k] = '';
          describe(p.id, {...kept, more: p.more.filter(m => !speaksOf([m], lost, words))});
        }
      }
      const any = [...lost, ...words];
      const near = any.length ? all(`select ${COLUMNS} from facts f where f.private is null and (f.n in (select rowid from facts_fts where facts_fts match ?) or f.by is not null or f.toward is not null or f.title is not null or f.doubt is not null)`, any.map(n => `"${n}"`).join(' OR ')) : [];
      for (const f of [...near, ...locked]) if (speaksOf([...tellsOf(f), f.doubt], lost, words) || [f.by, f.toward].some(n => n && words.has(plainName(n)))) set('delete from facts where n = ?', f.n);
      return {names: its, person: human, pages: found.length};
    });
  };

  const state = name => {
    const row = one('select value from state where key = ?', name);
    return row ? JSON.parse(row.value) : null;
  };
  const setState = (name, value) => set('insert into state (key, value) values (?, ?) on conflict (key) do update set value = excluded.value', name, JSON.stringify(value));

  /** Everything, line by line, private words only when `open`. */
  const everything = async function* ({open = false} = {}) {
    for (const p of pages()) yield {pages: {...p, mail: mailsOf(p.id)}};
    for (let after = 0; ;) {
      const rows = all(`select ${COLUMNS} from facts f where f.n > ? order by f.n limit 2000`, after);
      if (!rows.length) return;
      for (const {n, ...f} of await shown(rows, {open})) yield {facts: {...f, about: all('select page from about where fact = ?', n).map(a => a.page)}};
      after = rows.at(-1).n;
    }
  };

  /** A copy of the file while nothing writes. On this Mac's disk it takes no room until one of the two changes. */
  const copyTo = async to => {
    await mkdir(dirname(to), {recursive: true, mode: 0o700});
    const partial = `${to}.${process.pid}.tmp`;
    db.exec('begin immediate');
    try {
      // Not left to run beside: another write of this program would wait for the lock and never let it finish.
      copyFileSync(file, partial, constants.COPYFILE_FICLONE);
    } finally {
      db.exec('rollback');
    }
    await chmod(partial, 0o600);
    await rename(partial, to);
  };
  const counts = () => ({pages: one('select count(*) n from pages').n, facts: one('select count(*) n from facts').n, private: one('select count(*) n from facts where private is not null').n, open: one(`select count(*) n from facts where ${OPEN}`).n});

  return {page, pages, pageFor, addName, mailsOf, isForgotten, absorb, factsOf, endedIn, fact, replacedBy, doubt, openOf, promises, inTime, countOf, months, privateOf, allPrivate, isAbout, search, pagesNamed, namedPages, like, lately, end, describe, forget, state, setState, everything, copyTo, counts, together, close: () => db.close()};
};

/** Whether a copy can be read back whole. Asked of another program, as it takes seconds once there are many facts. */
export const isSound = async file => existsSync(file) && (await run('/usr/bin/sqlite3', ['-readonly', file, 'pragma quick_check;'], {allowFailure: true, timeout: 300_000})).trim() === 'ok';

/** The day's copy, checked before it counts. */
export const backupStore = async (folder, day) => {
  const file = join(folder, FILE);
  const to = join(folder, 'backups', day, FILE);
  if (!existsSync(file) || existsSync(to) || !existsSync(join(folder, 'backups', day))) return false;
  const store = openStore({file});
  try {
    await store.copyTo(`${to}.new`);
  } finally {
    store.close();
  }
  if (!(await isSound(`${to}.new`))) {
    await rm(`${to}.new`, {force: true});
    throw new Error('The memory could not be read back whole, so it was not copied');
  }
  await rename(`${to}.new`, to);
  return true;
};
