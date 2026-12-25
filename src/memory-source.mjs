import {readdir, readFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {linesOf} from './files.mjs';
import {readTag} from './brief.mjs';
import {isStopped} from './connected.mjs';
import {cleaned} from './memory-read.mjs';
import {flat} from './memory-store.mjs';
import {isPersonsHealth} from './private.mjs';
import {readTurns} from './talk.mjs';
import {expand, git, HOME, loadConfig, OWNER} from './util.mjs';

/** Back from a note to the words it was made from, as they stand in their source today. */

/** Messages shown before and after the one a fact rests on, which is marked with >>. A yes or a condition often follows. */
const BEFORE = 4;
const AFTER = 3;
/** Messages remembered until the one is found: a fact rests on some that stand close together. */
const KEPT = 200;
/** Lines looked through for those after it: most of a chat is the output of tools. */
const FURTHER = 400;
const clock = at => `${new Date(at).toLocaleDateString('en-CA')} ${new Date(at).toLocaleDateString('en-US', {weekday: 'short'})}`;
/** What may be shown to a model and kept in a file: no keys, orders to programs, or anybody's health. */
export const fit = talks => cleaned(talks).map(t => ({...t, messages: t.messages.filter(m => !isPersonsHealth(m.text))})).filter(t => t.messages.length);

/** The words a fact came from, as they stand in its source today, with a little of what stands around them. */
export const createSources = ({home = HOME, areas = loadConfig} = {}) => {
  let files;
  const chatFiles = () => (files ??= (async () => {
    const found = new Map();
    for (const base of ['.omp/agent/sessions', '.claude/projects']) {
      for (const folder of await readdir(join(home, base)).catch(() => [])) {
        for (const n of await readdir(join(home, base, folder)).catch(() => [])) if (n.endsWith('.jsonl')) found.set(basename(n, '.jsonl').split('_').at(-1), join(home, base, folder, n));
      }
    }
    return found;
  })());
  /**
   * The messages at `lines` of a chat, the last of them said at `at`, with what stands around them. The time finds them: the
   * lines of some older facts were counted too high.
   */
  const chat = async (session, lines, at) => {
    if (isStopped('chats')) return null;
    const file = (await chatFiles()).get(session);
    if (!file) return null;
    const last = Math.max(...lines);
    let turns = [];
    let found = 0;
    let after = 0;
    let n = 0;
    for await (const row of linesOf(file)) {
      n++;
      if (found ? after >= AFTER || n > found + FURTHER : n > last) break;
      if (!/"role":"(?:user|assistant)"/.test(row) || row.length > 200_000) continue;
      // Claude keeps some messages a second time, without their time.
      for (const t of readTurns([row], 1).filter(t => Date.parse(t.at) && t.text !== 'Tool loaded.')) {
        const own = t.who === OWNER;
        turns.push({id: String(n), n, at: Date.parse(t.at), own, from: own ? OWNER : `${OWNER}'s assistant`, text: flat(t.text, 3000)});
        if (found) after++;
        else if (Date.parse(t.at) === at) found = n;
      }
      if (!found && turns.length > KEPT) turns.shift();
    }
    if (!found) return null;
    const cited = new Set(lines.map(l => l - (last - found)));
    const first = turns.findIndex(t => cited.has(t.n));
    turns = turns.filter((t, i) => i >= first - BEFORE).map(t => (cited.has(t.n) ? {...t, text: `>> ${t.text}`} : {...t, text: flat(t.text, 400)}));
    const shown = fit([{id: '', title: '', place: 'chat', messages: turns}]).flatMap(t => t.messages);
    return shown.some(m => m.text.startsWith('>> ')) ? shown.map(m => `${clock(m.at)} ${m.from}: ${m.text}`).join('\n') : null;
  };
  const one = async (f, most) => {
    const [, kind, rest] = f.source.match(/^(\w+):([\s\S]*)$/) ?? [];
    const found = await (async () => {
      if (kind === 'commit') {
        const [repo, id] = rest.split('@');
        const path = areas().flatMap(a => a.branches ?? []).find(b => basename(b.repo) === repo)?.repo;
        if (!path) return null;
        // The version and day stand in the tag it went out with.
        const tags = (await git(path, ['tag', '--sort=creatordate', '--format=%(refname:short)%1f%(creatordate:unix)%1f%(contents:subject)%1f%(contents:subject)%1e', '--contains', id])).split('\x1e').map(l => l.trim()).filter(Boolean);
        // Going to a test server is not going live.
        const live = tags.find(readTag);
        return `${live ? `Went live with ${live.split('\x1f')[0]} on ${clock(readTag(live).at)}\n` : tags.length ? 'Not in a release for users yet\n' : ''}${await git(path, ['show', '--stat=100', '--stat-count=12', '--format=%ad %an%n%B', id])}`;
      }
      if (kind === 'report') {
        const text = await readFile(expand(rest.split('#')[0]), 'utf8');
        return text.slice(0, 30_000).match(/[\s\S]{1,2500}(?:\n|$)/g)?.[Number(rest.split('#')[1] ?? 0)];
      }
      return null;
    })().catch(() => null);
    return found?.slice(0, most) ?? null;
  };
  return async f => {
    const grounds = f.grounds ? JSON.parse(f.grounds) : [f.source];
    if (f.source.startsWith('chat:')) {
      const text = await chat(f.source.slice(5).split('#')[0], grounds.map(g => Number(g.split('#')[1])), f.learned).catch(() => null);
      return text ? {text: text.slice(0, 21_000)} : {text: f.excerpt ?? '', partly: true};
    }
    const all = await Promise.all(grounds.map(source => one({...f, source}, Math.max(1500, Math.floor(21_000 / grounds.length)))));
    // Mail and Slack are read by the lead alone; of them the memory keeps the first words of each message.
    return all.every(Boolean) ? {text: all.join('\n---\n').slice(0, 21_000)} : {text: f.excerpt ?? '', partly: true};
  };
};
