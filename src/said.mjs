import {chmodSync, mkdirSync} from 'node:fs';
import {open, readdir, rm, stat} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setImmediate} from 'node:timers/promises';
import {isStopped} from './connected.mjs';
import {projectChats} from './chat-folders.mjs';
import {LEAD_FOLDER} from './lead.mjs';
import {plain} from './names.mjs';
import {isGivenKey, withoutKeys} from './private.mjs';
import {readTurns} from './talk.mjs';
import {DATA_DIR, git, HOME, loadConfig, OWNER, ROOT, SETTINGS} from './util.mjs';

/**
 * Every word of the chats and of the code's history, so that `recall` finds what no fact was made of. Only a search index: it
 * can be thrown away and is built again from the files. Gigabytes of chats hold little that was said, as most is tool output.
 */

const PIECE = 1200;
/** Small steps, as others wait while one is written. A line longer than this is a picture or a pasted file, and nothing said. */
const AT_A_TIME = 1024 * 1024;
const SCHEMA = `
create table if not exists files (path text primary key, size integer not null, session text not null) without rowid;
create table if not exists said (n integer primary key, place text not null, turn integer not null, at integer not null, who text not null, text text not null);
create index if not exists said_place on said(place, turn);
create unique index if not exists said_commit on said(place) where turn = -1;
create virtual table if not exists said_fts using fts5(text, content='said', content_rowid='n', tokenize='porter unicode61 remove_diacritics 2');
create trigger if not exists said_in after insert on said begin insert into said_fts(rowid, text) values (new.n, new.text); end;
create trigger if not exists said_out after delete on said begin insert into said_fts(said_fts, rowid, text) values ('delete', old.n, old.text); end;`;

const jsonl = async folder => (await readdir(folder, {withFileTypes: true}).catch(() => [])).filter(e => e.isFile() && e.name.endsWith('.jsonl') && e.name !== 'changes.jsonl').map(e => join(folder, e.name));

/** A number sent by itself is most likely a code to sign in with. */
const CODE_ALONE = /^\D{0,25}\d{4,8}\D{0,3}$/;
const idOf = path => basename(path, '.jsonl').split('_').at(-1);

/** Whole paragraphs together, up to a size that still is about one thing. */
const piecesOf = text => {
  const pieces = [];
  for (const p of withoutKeys(text).split(/\n\s*\n/).flatMap(p => p.match(/[\s\S]{1,1200}(?:\s|$)|[\s\S]{1,1200}/g) ?? [])) {
    if (pieces.length && pieces.at(-1).length + p.length < PIECE) pieces[pieces.length - 1] += `\n${p}`;
    else pieces.push(p);
  }
  return pieces.map(p => p.trim()).filter(p => p && !isGivenKey(p) && !CODE_ALONE.test(p));
};

/** Chats of the projects and of this program itself, and what the settings add for searching alone. */
export const searched = (areas, home) => ({areas: areas(), also: [ROOT, LEAD_FOLDER], words: SETTINGS.memory?.alsoSearch ?? [], home});

export const createSaid = ({folder = DATA_DIR, home = HOME, areas = loadConfig, now = Date.now} = {}) => {
  let db;
  const base = () => {
    if (db) return db;
    const file = join(folder, 'memory/said.db');
    mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    db.exec('pragma busy_timeout = 5000; pragma journal_mode = wal; pragma synchronous = normal;');
    db.exec(SCHEMA);
    return db;
  };

  const chatFiles = async () => {
    const [omp, claude] = [join(home, '.omp/agent/sessions'), join(home, '.claude/projects')];
    const own = SETTINGS.memory?.searchAll ? (await Promise.all((await readdir(omp).catch(() => [])).map(n => jsonl(join(omp, n))))).flat() : await projectChats(omp, searched(areas, home));
    const agents = (await Promise.all(own.map(f => jsonl(f.slice(0, -'.jsonl'.length))))).flat();
    return [...own.map(path => ({path})), ...agents.map(path => ({path, agent: basename(path, '.jsonl'), of: idOf(dirname(path))})), ...(await projectChats(claude, searched(areas, home))).map(path => ({path}))];
  };

  /** What was said in some lines, as rows. */
  const rowsOf = (buffer, upTo, {from, place, agent}) => {
    const rows = [];
    for (let at = 0; at < upTo; ) {
      const next = buffer.indexOf(10, at);
      const stop = next < 0 || next >= upTo ? upTo : next;
      const line = buffer.toString('utf8', at, stop);
      if (/"role":"(?:user|assistant)"/.test(line)) {
        for (const t of readTurns([line], 1)) {
          const when = Date.parse(t.at);
          if (!Number.isFinite(when) || /^(?:(?:Huskyline|Husky(?:line)?) routine:|<|\[)/.test(t.text)) continue;
          const who = agent ? (t.who === OWNER ? `order to ${agent}` : agent) : t.who === OWNER ? OWNER : 'chat';
          for (const text of piecesOf(t.text)) rows.push([place, from + at, when, who, text]);
        }
      }
      at = stop + 1;
    }
    return rows;
  };

  /** Reads on where a file was left. Chats only ever grow; one that got shorter is read from its start. */
  const readFile = async ({path, agent, of}, size, left) => {
    const d = base();
    const place = agent ? `agent://${agent} in chat ${of}` : `chat ${idOf(path)}`;
    const reached = () => d.prepare('select size from files where path = ?').get(path)?.size ?? 0;
    const add = d.prepare('insert into said (place, turn, at, who, text) values (?, ?, ?, ?, ?)');
    const file = await open(path);
    try {
      for (let from = reached(); from !== size; ) {
        if (left() <= 0) return false;
        const again = from > size;
        const {bytesRead, buffer} = await file.read(Buffer.alloc(Math.min(AT_A_TIME, again ? size : size - from)), 0, undefined, again ? 0 : from);
        const end = bytesRead ? buffer.lastIndexOf(10, bytesRead - 1) : -1;
        // The last line is still being written.
        if (end < 0 && !again && from + bytesRead >= size) return true;
        const upTo = end < 0 ? bytesRead : end + 1;
        const rows = rowsOf(buffer, upTo, {from: again ? 0 : from, place, agent});
        d.exec('begin immediate');
        try {
          // Another program may have taken this in meanwhile.
          if (reached() === from) {
            if (again) d.prepare('delete from said where place = ?').run(place);
            for (const r of rows) add.run(...r);
            d.prepare('insert into files (path, size, session) values (?, ?, ?) on conflict (path) do update set size = excluded.size').run(path, (again ? 0 : from) + upTo, place);
          }
          d.exec('commit');
        } catch (error) {
          d.exec('rollback');
          throw error;
        }
        from = reached();
        await setImmediate();
      }
      return true;
    } finally {
      await file.close();
    }
  };

  const readCommits = async () => {
    const d = base();
    const add = d.prepare('insert or ignore into said (place, turn, at, who, text) values (?, -1, ?, ?, ?)');
    for (const b of areas().flatMap(a => a.branches ?? [])) {
      const key = `git:${b.repo}:${b.live}`;
      const head = (await git(b.repo, ['rev-parse', b.live])).trim();
      const last = d.prepare('select session from files where path = ?').get(key)?.session;
      if (last === head) continue;
      const known = last && (await git(b.repo, ['cat-file', '-t', last]).catch(() => '')).trim() === 'commit';
      const log = await git(b.repo, ['log', '--no-merges', '--format=%h%x1f%ct%x1f%an%x1f%B%x1e', head, ...(known ? [`^${last}`] : ['--since=2 years ago'])], {timeout: 120_000});
      d.exec('begin immediate');
      try {
        for (const row of log.split('\x1e').map(l => l.trim()).filter(Boolean)) {
          const [id, at, who, text] = row.split('\x1f');
          if (text && !isGivenKey(text)) add.run(`commit ${basename(b.repo)}@${id}`, Number(at) * 1000, who, text.trim().slice(0, 4000));
        }
        d.prepare('insert into files (path, size, session) values (?, 0, ?) on conflict (path) do update set session = excluded.session').run(key, head);
        d.exec('commit');
      } catch (error) {
        d.exec('rollback');
        throw error;
      }
    }
  };

  /** Only an index: a damaged one is thrown away and made again. */
  const whole = async work => {
    try {
      return await work();
    } catch (error) {
      if (!/malformed|not a database|disk image|corrupt|no such (?:table|column)/i.test(error.message)) throw error;
      try {
        db?.close();
      } catch {}
      db = null;
      for (const end of ['', '-wal', '-shm']) await rm(join(folder, `memory/said.db${end}`), {force: true});
      return work();
    }
  };

  let running = null;
  const update = async ({time = Infinity} = {}) => {
    const end = Date.now() + time;
    // Stopped chats are not read on, not even in the middle; the code's history is.
    const left = () => (isStopped('chats', folder) ? 0 : end - Date.now());
    const d = base();
    const known = new Map(d.prepare('select path, size from files').all().map(f => [f.path, f.size]));
    const files = (await Promise.all((await chatFiles()).map(async f => ({...f, at: 0, ...(await stat(f.path).then(s => ({size: s.size, at: s.mtimeMs}), () => ({size: 0})))})))).filter(f => f.size !== (known.get(f.path) ?? 0)).sort((a, b) => b.at - a.at);
    if (isStopped('chats', folder)) {
      await readCommits();
      return {waiting: 0, stopped: true};
    }
    let waiting = files.length;
    for (const f of files) {
      if (left() <= 0) break;
      if (await readFile(f, f.size, left)) waiting--;
    }
    if (left() > 0) await readCommits();
    return {waiting};
  };

  return {
    /** Takes in what is new, for `time` ms at most, newest chats first. `waiting`: files that are not all in it yet. */
    update: given => (running ??= whole(() => update(given)).finally(() => (running = null))),
    /** `groups`: the words, each with other ways to write it. Any of them counts, the rare ones most. */
    search: (groups, {since = 0, until = Number.MAX_SAFE_INTEGER, most = 400} = {}) => {
      const match = groups.map(forms => `(${forms.map(f => `"${plain(f).replaceAll('"', '')}"`).join(' OR ')})`).join(' OR ');
      return base().prepare(`select s.n, s.place, s.turn, s.at, s.who, s.text from said_fts join said s on s.n = said_fts.rowid where said_fts match ? and s.at >= ? and s.at < ?${isStopped('chats', folder) ? ' and s.turn = -1' : ''} order by said_fts.rank limit ?`).all(match, since, until, most);
    },
    /** Each message the owner typed, {n, place, at, text, reply}, chat by chat. The summary a chat begins anew with is not theirs. */
    typed: ({since = 0, until = Number.MAX_SAFE_INTEGER} = {}) => {
      if (isStopped('chats', folder)) return [];
      const turns = [];
      for (const r of base().prepare(`select n, place, turn, at, who, text from said where who in (?, 'chat') and turn >= 0 and at >= ? and at < ? order by place, n`).iterate(OWNER, since, until)) {
        const last = turns.at(-1);
        if (r.who !== OWNER) {
          if (last?.place === r.place && !last.reply) last.reply = r.text;
        } else if (last?.place === r.place && last.turn === r.turn) last.text += `\n${r.text}`;
        else turns.push(r);
      }
      return turns.filter(t => !t.text.startsWith('This session is being continued'));
    },
    /** What the chats answered in a time, chat by chat. */
    answered: ({since, until, most = 4000}) => (isStopped('chats', folder) ? [] : base().prepare("select n, place, turn, at, who, text from said where who = 'chat' and turn >= 0 and at >= ? and at < ? order by at desc limit ?").all(since, until, most).sort((a, b) => (a.place < b.place ? -1 : a.place > b.place ? 1 : a.n - b.n))),
    /** What the live code's history says, repo by repo. */
    commits: ({since = 0, until = Number.MAX_SAFE_INTEGER} = {}) => base().prepare('select n, place, at, text from said where turn = -1 and at >= ? and at < ? order by substr(place, 1, 14), at').all(since, until),
    /** A stretch of one chat around piece `n`, or its end. */
    part: (place, n, before, after) => {
      if (isStopped('chats', folder)) return [];
      const d = base();
      const own = 'select n, at, who, text from said where place = ?';
      if (n === undefined) return d.prepare(`${own} order by n desc limit ?`).all(place, before + after).reverse();
      return [...d.prepare(`${own} and n <= ? order by n desc limit ?`).all(place, n, before + 1).reverse(), ...d.prepare(`${own} and n > ? order by n limit ?`).all(place, n, after)];
    },
    /** What was said right before and after, as a "yes" says nothing without its question. */
    around: ({n, place, turn}, each = 1) => (turn < 0 || isStopped('chats', folder) ? [] : base().prepare('select n, who, text from said where place = ? and n between ? and ? and n <> ? order by n').all(place, n - each, n + each, n)),
    /** How many pieces have a word, in any of its ways. */
    count: forms => base().prepare('select count(*) n from said_fts where said_fts match ?').get(forms.map(f => `"${plain(f).replaceAll('"', '')}"`).join(' OR ')).n,
    counts: () => base().prepare('select count(*) n, min(at) first from said').get(),
    close: () => (db?.close(), (db = null)),
  };
};
