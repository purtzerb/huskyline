import {randomUUID} from 'node:crypto';
import {mkdir, readdir, readFile, rename, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {firstSentence, heldByOmp, plainName, STUCK_AFTER, standsStill} from './agents.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {follow} from './follow.mjs';
import {capacity, endOf, listQueue} from './heavy.mjs';
import {LEAD_FOLDER} from './lead.mjs';
import {maskOnce} from './mask.mjs';
import {createPlans, planOf, PLANS} from './plans.mjs';
import {NAMES, runningReleases} from './release.mjs';
import {readSession} from './session.mjs';
import {listeningLead, sendToLead} from './talk.mjs';
import {basesOf} from './tasks.mjs';
import {DATA_DIR, git, HOME, inBatches, loadConfig, OWNER, ROOT} from './util.mjs';
import {branchesIn, holdOf, KEPT, markOf, readOrders, workId} from './work-orders.mjs';

/**
 * The list of all work. What the lead ordered, who does it and how it ended come from omp's own record of the lead chat and
 * its agents, and where a branch stands comes from git, each time it is read. Kept here is only what stands nowhere else:
 * what waits and for what, and what the lead closed. So an order is on the list also when the lead chat, omp, this server or
 * the Mac went down right after it was given.
 */

const MINUTE = 60_000;
const DAY = 24 * 3_600_000;
/** Finished and dropped work stays this long. */
const KEEP = 30 * DAY;
/** When the list is made for the first time, work that ended before this is history. */
const HISTORY = DAY;
/** An agent that never wrote a line this long after it was ordered did not start. */
const SILENT_START = 2 * MINUTE;
/** A word handed to the lead's own program for sending, and not confirmed, is looked for and then handed out again. */
const SENDING = 90_000;
/** The lead's own program asks every few seconds. After this long without it, the lead is asked to send. */
const ASKED = 2 * MINUTE;
/** The lead is told again about free work that it did not start. */
const REMIND = 30 * MINUTE;
const LANDED_FRESH = MINUTE;
const VOLATILE = new Set(['lastAt', 'why', 'words', 'still']);
const SAVE_LATEST = 10 * MINUTE;

export const PRIORITIES = ['urgent', 'owner', 'normal', 'room'];
const DONE = new Set(['done', 'dropped']);
/** Its agent has finished, so what comes after it can begin. */
const FINISHED = new Set(['review', 'ready', 'done']);
const WAITS = /^(?:w-[0-9a-f]{6}(?::done)?|need-[0-9a-f]+|release|lead|claude|gemini|grok)$/;

const flat = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
const cut = (text, most) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);
const clock = at => new Date(at).toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'});
const sentence = text => (/[.!?…]$/.test(text) ? text : `${text}.`);
const about = item => `“${item.what}”`;

/** The project whose name stands in what the work is called, else the first its order speaks of. Reports of every project lie in Huskyline's folder. */
const projectIn = (known, name, text) => {
  const named = known.find(n => new RegExp(`\\b${n}\\b`, 'i').test(name));
  if (named) return named;
  const plain = text.replace(/[\w~./-]*\.cache\/huskyline-tasks[\w./-]*/g, '');
  return known.map(n => ({n, at: plain.search(new RegExp(n, 'i'))})).filter(f => f.at >= 0).sort((a, b) => a.at - b.at)[0]?.n ?? null;
};

/** What an agent's own record says, with the branches it made itself. */
const readAgent = () => {
  const s = readSession();
  const add = s.add;
  s.made = [];
  s.add = entry => {
    add(entry);
    for (const b of (entry.type === 'message' && entry.message?.role === 'assistant' && Array.isArray(entry.message.content) && entry.message.content) || []) {
      if (b.type !== 'toolCall' || typeof b.arguments?.command !== 'string') continue;
      for (const [, branch] of b.arguments.command.matchAll(/worktree add\b[^\n;&|]{0,200}?-b\s+["']?(task\/[\w-]+)/g)) s.made = [...s.made.filter(m => m.branch !== branch), {branch, at: s.lastAt}];
    }
  };
  return s;
};

/**
 * Where a piece of work stands: {state, why}. `agent` is its agent's record, `alive` whether the lead chat it belongs to is
 * open and was not restarted since the agent's last sign of life, `landing` where its branch is.
 */
export const stateOf = (item, {now, alive, agent, ticket, landing, blocked, reviewed, later, lead}) => {
  if (item.closed) return {state: item.closed.state, why: item.closed.why};
  if (item.dropped) return {state: 'dropped', why: item.dropped};
  if (item.wait) {
    // The word can wait as long as it likes: whoever it is for has to be there.
    const busyWith = item.ref && item.parts?.length && !item.ended?.ok && stateOf({...item, wait: undefined}, {now, alive, agent, ticket, landing, reviewed});
    if (busyWith?.state === 'broke') return {...busyWith, why: `${busyWith.why}. A word for it still waits`};
    if (blocked) return {state: blocked.owner ? 'owner' : 'waiting', why: blocked.why};
    return {state: 'waiting', why: lead ? 'Free now, it is being handed on' : 'Free now, and goes on as soon as the lead chat is open'};
  }
  if (item.unstarted) return {state: 'broke', why: `It never started: ${firstSentence(item.unstarted)}`};
  if (!item.ref) return {state: 'waiting', why: 'Nobody is on it yet'};
  // The agent went on after it had reported, as when another agent woke it.
  const busy = agent && agent.turn === 'running' && !agent.exited;
  const ended = item.ended && (item.used || !(busy && agent.lastAt > item.ended.at + 5000)) ? item.ended : null;
  const quiet = !ended && agent?.turn === 'ended' && agent.lastAt >= item.partAt;
  if (!ended && !quiet) {
    if (item.unsure) return {state: 'broke', why: 'The lead chat ended while this was being sent, so nobody knows whether it arrived'};
    if (!alive) return {state: 'broke', why: 'It was cut off in the middle when the lead chat ended'};
    if (agent?.turn === 'error') return {state: 'broke', why: 'It stopped on an error'};
    if (!agent && now - item.partAt > SILENT_START) return {state: 'broke', why: 'It was ordered, but there is no sign that it began'};
    if (ticket) return {state: 'slot', why: ticket.waiting ? `Waits for room on the Mac: ${ticket.waiting.replace(/ Most used by.*$/, '')}` : 'Waits for its turn on the Mac'};
    const still = agent && standsStill(agent, {now}) && now - agent.lastAt > STUCK_AFTER;
    return {state: 'running', why: still ? `Nothing has happened for ${Math.round((now - agent.lastAt) / MINUTE)} min` : maskOnce(agent?.doing || '') || 'Getting started', ...(still && {still})};
  }
  if (ended && !ended.ok) return ended.status === 'cancelled' || ended.status === 'stopped' ? {state: 'dropped', why: 'It was stopped'} : {state: 'broke', why: ended.status === 'lost' ? 'It was cut off, and its name went to a new agent' : 'Its agent failed before it was finished'};
  // Code that has gone in is not all that came back: what the agent wrote last may hold a question or a find.
  if (later || landing?.where === 'live') {
    const where = later ? `Its changes went into ${about(later)}` : 'It is merged and live';
    return item.used ? {state: 'done', why: where} : {state: 'review', why: `${where}, but nobody has used its last report yet`, unused: true};
  }
  const words = agent?.report || ended?.report || '';
  if (landing?.where === 'next') return {state: 'ready', why: 'On staging, waits for the next release'};
  if (landing?.where === 'open') {
    if (holdOf(words)) return {state: 'waiting', why: 'It waits for the lead\'s "go on"', go: true};
    return reviewed ? {state: 'ready', why: 'Finished and checked, but not merged yet'} : {state: 'review', why: landing.dirty ? 'Finished, with changes that are not committed yet' : 'Finished, but not checked and merged yet'};
  }
  if (holdOf(words) && !item.used) return {state: 'waiting', why: 'It waits for the lead\'s "go on"', go: true};
  if (item.used) return {state: 'done', why: 'Finished, and its result was used'};
  return {state: 'review', why: quiet && now - agent.lastAt > MINUTE ? 'Finished, but the lead never heard of it' : 'Finished, but nobody has used its result yet', unused: true};
};

/** The same for a release, which is a command and not an agent. `ticket` is its place in the queue, `end` how it ended. */
export const releaseState = (item, {ticket, end}) => {
  if (item.closed) return {state: item.closed.state, why: item.closed.why};
  if (ticket) return ticket.startedAt ? {state: 'running', why: `Running since ${clock(ticket.startedAt)}`} : {state: 'slot', why: ticket.waiting ? `Waits: ${ticket.waiting}` : 'Waits for its turn on the Mac'};
  if (!end) return {state: 'broke', why: 'It was cut off: look whether it went out'};
  return end.code === 0 ? {state: 'done', why: 'It went through to its end'} : {state: 'broke', why: `It stopped with an error (${end.code}): look whether it went out`};
};

/** Whether a check found the branch fit: said by whoever checked it, or by the one who built it. */
const saidGo = text => /\b(?:go|ready|approved|passed|nothing found)\b/i.test(text) && !/\bno[- ]?go\b|\bnot ready\b|\bnot yet\b/i.test(text);

export const createWork = ({
  folder = DATA_DIR,
  sessions = join(HOME, '.omp/agent/sessions'),
  lead = LEAD_FOLDER,
  areas = loadConfig,
  held = heldByOmp,
  tickets = () => listQueue(folder),
  releases = () => runningReleases({strict: true}),
  room = () => capacity(folder),
  plans = createPlans(),
  needs = async () => [],
  listening = listeningLead,
  tellLead = sendToLead,
  own = {name: 'Huskyline', repo: ROOT},
  now = Date.now,
} = {}) => {
  const file = join(folder, 'work.json');
  const readers = new Map();
  const landings = new Map();
  let state = null;
  let saved = {text: '', at: 0};
  /** When the lead's own program last asked, and when the list was last brought up to date. */
  let polledAt = 0;
  let lookedAt = 0;

  const load = async () => {
    if (state) return state;
    try {
      state = await readJsonFile(file, null);
    } catch (error) {
      // Nearly all of it comes back from omp's record. The damaged one is kept for the rest.
      await rename(file, `${file}.damaged-${now()}`);
      console.error(`Work list: it was damaged (${error.message}), so it was made anew`);
    }
    state ??= {since: now(), items: {}, starts: {}};
    return state;
  };
  const save = async () => {
    // What an agent is doing changes all the time and is read anew anyway, so it alone is written only now and then.
    const text = JSON.stringify(state, (key, value) => (VOLATILE.has(key) ? undefined : value));
    if (text === saved.text && now() - saved.at < SAVE_LATEST) return;
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writePrivate(file, state);
    saved = {text, at: now()};
  };
  let looking = null;
  /** One change after another, so that none is written over by another. */
  let queue = Promise.resolve();
  const inTurn = work => {
    const done = queue.then(async () => {
      await load();
      const result = await work();
      await save();
      return result;
    });
    queue = done.catch(() => {});
    return done;
  };

  const read = async (path, make) => {
    let reader = readers.get(path);
    if (!reader) readers.set(path, (reader = follow(path, make)));
    await reader.update();
    return reader.state;
  };

  const leadFolder = () => join(sessions, lead.replace(HOME, '').replaceAll('/', '-'));
  /** The records of all lead chats that can still matter, oldest first. */
  const leadFiles = async () => {
    const names = (await readdir(leadFolder()).catch(() => [])).filter(n => n.endsWith('.jsonl')).sort();
    const known = new Set(Object.values(state.items).filter(i => !DONE.has(i.state)).map(i => i.file));
    const files = await Promise.all(names.map(async n => ({n, at: (await stat(join(leadFolder(), n)).catch(() => ({mtimeMs: 0}))).mtimeMs})));
    return files.filter(f => known.has(f.n) || f.at > state.since - HISTORY).map(f => f.n);
  };

  /** Whether everything of `tip` is in `ref` already, however it got there. For two commits the answer never changes. */
  const contained = new Map();
  const holds = async (repo, tip, ref) => {
    const at = await git(repo, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).then(t => t.trim(), () => '');
    if (!at) return false;
    const key = `${tip}>${at}`;
    if (!contained.has(key)) {
      const compare = async () => {
        if (await git(repo, ['merge-base', '--is-ancestor', tip, at]).then(() => true, () => false)) return true;
        // Squashed into it: merging the branch would change nothing.
        const [merged, tree] = await Promise.all([git(repo, ['merge-tree', '--write-tree', at, tip]).then(t => t.split('\n')[0], () => null), git(repo, ['rev-parse', `${at}^{tree}`]).then(t => t.trim())]);
        if (merged === tree) return true;
        // Taken over one by one, perhaps with a conflict solved: the changes keep when they were written and their subject.
        const lines = async (...args) => (await git(repo, ['log', '--no-merges', '--format=%at%x1f%s', ...args])).split('\n').filter(Boolean);
        const left = await lines('--right-only', '--cherry-pick', `${at}...${tip}`);
        if (!left.length) return true;
        const there = new Set(await lines(`--since=@${Math.min(...left.map(l => Number(l.split('\x1f')[0])))}`, at));
        return left.every(l => there.has(l));
      };
      contained.set(key, await compare());
      if (contained.size > 5000) contained.delete(contained.keys().next().value);
    }
    return contained.get(key);
  };

  /** Where a branch stands: `live`, `next` (staging), `open` with work of its own, or null when it has none. */
  const landingOf = async branch => {
    const kept = landings.get(branch);
    if (kept && now() - kept.at < LANDED_FRESH) return kept.value;
    const find = async () => {
      const repos = [...areas().flatMap(a => a.repos.map(repo => ({repo, branches: a.branches?.find(b => b.repo === repo)}))), {repo: own.repo}];
      for (const {repo, branches} of repos) {
        const tip = await git(repo, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).then(t => t.trim(), () => '');
        if (!tip) continue;
        const [moved, born, worktrees, bases] = await Promise.all([
          git(repo, ['log', '-1', '--format=%ct', tip]).then(t => Number(t) * 1000 + 999),
          git(repo, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`]).then(t => t.trim().split('\n').at(-1), () => ''),
          git(repo, ['worktree', 'list', '--porcelain']),
          branches ? {live: [branches.live], next: [branches.next]} : basesOf(repo).then(async b => ({live: [...b, ...b.map(x => x.replace(/^origin\//, ''))], next: []})),
        ]);
        const place = worktrees.split('\n\n').find(w => w.includes(`branch refs/heads/${branch}`))?.match(/^worktree (.*)$/m)?.[1] ?? null;
        const dirty = place ? (await git(place, ['status', '--porcelain']).catch(() => '')).split('\n').filter(Boolean).length : 0;
        const facts = {branch, repo, folder: place, tip, movedAt: moved, commit: tip.slice(0, 8), dirty};
        // A branch without a commit of its own is in every other one, and that says nothing.
        if (born === tip) return dirty ? {...facts, where: 'open'} : null;
        const any = async refs => (await Promise.all(refs.map(ref => holds(repo, tip, ref)))).some(Boolean);
        if (!dirty && (await any(bases.live))) return {...facts, where: 'live'};
        if (!dirty && (await any(bases.next))) return {...facts, where: 'next'};
        return {...facts, where: 'open', base: bases.next[0] ?? bases.live[0]};
      }
      return null;
    };
    const value = await find();
    landings.set(branch, {at: now(), value});
    return value;
  };

  const known = () => [...areas().map(a => a.name), own.name];

  /** Brings what the lead chats ordered onto the list. */
  const gather = async () => {
    const files = await leadFiles();
    const chats = new Map();
    for (const name of files) {
      const chat = await read(join(leadFolder(), name), readOrders);
      if (chat.session && chat.cwd === lead) chats.set(name, chat);
    }
    const open = chats.size ? await held([...chats.values()].map(c => c.session)) : new Set();
    for (const [name, chat] of chats) {
      const isOpen = open.has(chat.session);
      // A program that was killed writes no end. What it was starting or sending then is on record all the same.
      const hanging = isOpen ? [] : chat.hanging();
      for (const order of chat.orders.values()) {
        // What was finished before there was a list, and what has been on it and was forgotten.
        if (!state.items[order.id] && ((order.lastAt < state.since - HISTORY && (order.ended || order.dropped)) || order.lastAt < now() - KEEP)) continue;
        const lost = hanging.includes(order.id) && !order.ref && !order.unstarted;
        const item = state.items[order.id] ??= {id: order.id, priority: order.byOwner ? 'owner' : 'normal'};
        const names = `${order.title ?? ''} ${order.intent} ${plainName(order.ref ?? order.name)}`;
        Object.assign(item, {
          file: name, session: chat.session, kind: order.kind, ref: order.ref, at: order.at, partAt: order.parts.at(-1).at, lastAt: Math.max(order.lastAt, item.lastAt ?? 0),
          model: order.model, reviewer: order.reviewer, after: order.after, hold: order.hold, unsure: order.unsure, ended: order.ended ?? undefined, used: order.used ?? undefined,
          dropped: order.dropped, unstarted: order.unstarted ?? (lost ? 'The lead chat ended while this was being started' : undefined),
          parts: order.parts, context: order.context, call: order.call, said: order.said,
        });
        item.what = item.set?.what ?? cut(flat(maskOnce(order.title || order.parts[0].about || order.intent || (order.name && plainName(order.name)) || 'An order without a name')), 160);
        const before = order.after && state.items[order.after];
        item.project = item.set?.project ?? (item.repo && (item.repo === own.repo ? own.name : areas().find(a => a.repos.includes(item.repo))?.name)) ?? projectIn(known(), names, '') ?? before?.project ?? projectIn(known(), '', `${order.context}\n${order.parts[0].text}`) ?? 'Other';
        if (order.unstarted?.includes(KEPT) && !item.wait && !order.dropped && !item.closed) {
          const plan = order.unstarted.match(/\[for (\w+)\]/)?.[1];
          item.wait = {for: plan && WAITS.test(plan) ? [plan] : [], at: order.at};
        }
        // It has gone out: the record of the lead chat holds the sending.
        // A second word to an agent at work went out as a part of that work, and ends with it.
        for (const mark of order.parts.map(p => markOf(p.text))) {
          const word = mark !== item.id && state.items[mark];
          if (word && !word.parts && !word.closed) {
            delete word.wait;
            word.closed = {state: 'done', why: `It was sent on, as a part of ${about(item)}`, at: now()};
          }
        }
        // Anything else the lead writes to that agent is not the word that waits.
        if (item.wait?.text ? order.parts.some(p => p.at >= item.wait.at && markOf(p.text) === item.id) : item.wait && order.sent > item.wait.at) delete item.wait;
      }
      for (const call of hanging.filter(h => typeof h !== 'string')) {
        const id = workId(chat.session, call.id, 0);
        state.items[id] ??= {
          id, file: name, session: chat.session, kind: 'message', ref: call.ref, at: chat.lastAt, partAt: chat.lastAt, lastAt: chat.lastAt, priority: call.owner ? 'owner' : 'normal', unsure: chat.lastAt,
          what: cut(flat(maskOnce(call.about)) || 'A message to an agent', 160), project: projectIn(known(), `${call.about} ${plainName(call.ref)}`, call.text) ?? 'Other', parts: [{at: chat.lastAt, text: call.text, about: call.about}],
        };
      }
    }
    return {chats, open};
  };

  /** Everything a waiting piece of work can wait for, looked up once for all. */
  const world = async () => {
    const [queued, running, limits, mac, asked] = await Promise.all([tickets(), releases().catch(() => null), plans(), room().catch(() => ({critical: false})), needs().catch(() => null)]);
    return {queued, running, limits, mac, asked};
  };

  /** Why it cannot go on yet: {why, owner}, or null when it is free. */
  const blockedBy = (item, {queued, running, limits, mac, asked}) => {
    const plan = item.wait.text ? null : planOf(item.model);
    for (const one of new Set([...item.wait.for, ...(plan ? [plan] : [])])) {
      if (one === 'lead') return {why: item.wait.why ?? 'It waits for the lead\'s "go on"'};
      if (one === 'release') {
        if (!running) return {why: 'It cannot be told whether a release runs, so nothing is sent'};
        // Also one that was just told to go and has not begun yet.
        const other = Object.values(state.items).find(i => i.release && i !== item && !i.closed && (i.wait ? i.wait.takenAt || i.wait.toldAt : !FINISHED.has(i.state) && !DONE.has(i.state) && i.state !== 'broke'));
        const busy = running[0] ? `the ${NAMES[running[0].kind]}` : queued.find(t => t.kind === 'release')?.what ?? (item.release && other ? about(other) : null);
        if (busy) return {why: `Waits until ${busy} is through: one release at a time, with the Mac to itself`};
      } else if (PLANS[one]) {
        const {free, until} = limits[one] ?? {free: true};
        if (!free) return {why: `${PLANS[one]} is used up${until ? ` until ${clock(until)}` : ''}`};
      } else if (one.startsWith('need-')) {
        const need = asked?.find(n => n.id === one);
        if (!asked) return {why: 'The Needs list could not be read'};
        if (need?.status === 'open') return {why: `Waits for your answer: ${need.question}`, owner: true};
        // It may be a no, and a yes on the page permits nothing by itself: the lead reads it and decides.
        return {why: need ? `${OWNER} has answered “${need.question}”: the lead decides how it goes on` : `${one} is no longer on the Needs list: the lead decides how it goes on`};
      } else {
        const [id, whole] = one.split(':');
        const other = state.items[id];
        if (!other) continue;
        if (other.state === 'dropped') return {why: `It was to come after ${about(other)}, which was dropped`};
        if (!(whole ? other.state === 'done' : FINISHED.has(other.state))) return {why: other.state === 'broke' ? `It comes after ${about(other)}, which broke off` : `Comes after ${about(other)}`};
      }
    }
    if (mac.critical) return {why: 'Memory or disk is critically short, so nothing new starts'};
    return null;
  };

  const order = (a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) || a.at - b.at;

  const look = async () => {
    const {chats, open} = await gather();
    const time = now();
    const around = await world();
    // A release is run by the lead itself, so its place in the queue is what tells of it.
    for (const t of around.queued.filter(q => q.kind === 'release')) {
      const id = workId('release', t.name);
      const item = state.items[id] ??= {id, kind: 'release', ticket: t.name, session: t.chat, at: t.at, partAt: t.at, lastAt: t.at, priority: 'normal', release: true, what: cut(flat(maskOnce(t.what)), 160), project: projectIn(known(), t.what, t.cwd ?? '') ?? 'Other'};
      item.lastAt = time;
    }
    const items = Object.values(state.items);
    const agentFile = item => item.file && item.ref && join(leadFolder(), item.file.slice(0, -'.jsonl'.length), `${item.ref}.jsonl`);
    // The last order of an agent is the one its record speaks of; those before it have ended.
    const latest = new Map();
    for (const item of items) if (item.ref && !(latest.get(`${item.file}/${item.ref}`)?.partAt > item.partAt)) latest.set(`${item.file}/${item.ref}`, item);
    const live = items.filter(i => !i.closed && !(i.state === 'done' && i.settled) && i.state !== 'dropped');
    const wanted = new Set();
    const checks = items.filter(i => i.reviewer && i.ended?.ok);
    await inBatches(live, 8, async item => {
      if (item.kind === 'release') {
        const ticket = around.queued.find(t => t.name === item.ticket);
        item.facts = {ticket, end: ticket ? null : await endOf(folder, item.ticket)};
        return;
      }
      const path = agentFile(item);
      let agent = null;
      if (path && latest.get(`${item.file}/${item.ref}`) === item) {
        agent = await read(path, readAgent).catch(() => null);
        if (agent) {
          wanted.add(path);
          item.lastAt = Math.max(item.lastAt, agent.lastAt);
        } else readers.delete(path);
      }
      if (agent) item.words = cut(flat(maskOnce(agent.report)), 600);
      const spoken = `${agent?.report ?? ''}\n${item.ended?.report ?? ''}\n${item.said ?? ''}`;
      // Those it made for this order; else the last one it made, or the one it speaks of.
      const made = agent?.made.filter(m => m.at >= item.at).map(m => m.branch) ?? [];
      const names = item.set?.branch ? [item.set.branch] : made.length ? made : item.branches ?? [agent?.made.at(-1)?.branch ?? (item.reviewer ? undefined : branchesIn(spoken)[0])].filter(Boolean);
      if (made.length) item.branches = made;
      const landed = (await Promise.all(names.filter(n => n !== 'none').map(n => landingOf(n).catch(() => null)))).filter(Boolean);
      // The one that is least far says how far the work is.
      // One that has not moved since this was ordered says nothing about it: it stands for the work before.
      const own = landed.filter(l => item.set?.branch || item.branches?.includes(l.branch) || l.movedAt >= item.at);
      const landing = ['open', 'next', 'live'].map(where => own.find(l => l.where === where)).find(Boolean) ?? null;
      item.branch = landing?.branch ?? names.at(-1);
      if (landing) Object.assign(item, {repo: landing.repo, commit: landing.commit, folder: landing.folder, dirty: landing.dirty, base: landing.base});
      const chat = chats.get(item.file);
      const restarted = Math.max(chat?.restartedAt ?? 0, state.starts[item.session] ?? 0);
      const alive = Boolean(chat) && open.has(chat.session) && Math.max(agent?.lastAt ?? 0, item.partAt ?? 0) >= restarted;
      const reviewed = Boolean(item.branch) && (checks.some(i => i !== item && i.ended.at > item.at && `${i.parts?.map(p => p.text).join('\n')}\n${i.ended.report}\n${i.said ?? ''}`.includes(item.branch) && saidGo(`${i.said ?? ''}\n${i.ended.report}`)) || spoken.split(/(?<=[.!?])\s+|\n/).some(line => /review/i.test(line) && saidGo(line)));
      item.facts = {agent, alive, landing, reviewed, ticket: agent && around.queued.find(t => t.chat === agent.id && !t.startedAt && t.kind !== 'server')};
    });
    // What nobody asks about any more need not stay in memory.
    for (const name of chats.keys()) wanted.add(join(leadFolder(), name));
    for (const path of readers.keys()) if (!wanted.has(path)) readers.delete(path);

    // A branch belongs to the last order that worked on it, and one joined into another branch goes on there.
    const carriers = new Map();
    for (const item of live) if (item.facts?.landing && !(carriers.get(item.branch)?.at > item.at)) carriers.set(item.branch, item);
    await inBatches(live.filter(i => i.facts?.landing && i.ended?.ok), 4, async item => {
      const {landing} = item.facts;
      const last = carriers.get(item.branch);
      if (last !== item) return (item.facts.later = last);
      if (landing.where === 'live' || landing.dirty) return;
      for (const other of carriers.values()) {
        const to = other.facts.landing;
        // Any new branch begins with all of staging, which carries nothing on.
        if (other === item || to.repo !== landing.repo || to.where === 'live' || (landing.where === 'next' && to.where !== 'next') || (to.tip === landing.tip && other.at < item.at)) continue;
        if (await holds(landing.repo, landing.tip, to.tip).catch(() => false)) return (item.facts.later = other);
      }
    });

    // What waits is decided last, as it may wait for one of the others. Twice, for one that waits for one that waits.
    for (const waits of [false, true, true]) {
      for (const item of live) {
        if (Boolean(item.wait) !== waits) continue;
        const next = item.kind === 'release' ? releaseState(item, item.facts) : stateOf(item, {now: time, ...item.facts, blocked: item.wait ? blockedBy(item, around) : null, lead: open.size > 0});
        if (item.state !== next.state) item.stateAt = DONE.has(next.state) ? item.ended?.at ?? time : time;
        Object.assign(item, {state: next.state, why: next.why, unused: next.unused, go: next.go, still: next.still});
        // Work without a branch that was used stays done, whatever its agent is woken for later.
        item.settled = next.state === 'done' && (!item.facts?.landing || item.facts.landing.where === 'live');
      }
    }
    for (const item of items) {
      delete item.facts;
      if (item.closed && item.state !== item.closed.state) Object.assign(item, {state: item.closed.state, why: item.closed.why, stateAt: item.closed.at});
      if (item.dropped && !item.closed && item.state !== 'dropped') Object.assign(item, {state: 'dropped', why: item.dropped, stateAt: time});
      // The words of an order are needed only as long as it can be taken up again.
      if (DONE.has(item.state) && time - (item.stateAt ?? 0) > DAY) for (const part of ['parts', 'context', 'call', 'said', 'words']) delete item[part];
      if (DONE.has(item.state) && time - (item.stateAt ?? 0) > KEEP) delete state.items[item.id];
    }
    await handOn(items.filter(i => i.wait && state.items[i.id]), around, open);
    lookedAt = time;
  };

  const orderOf = item => (item.wait?.order ?? item.call);
  /** What the lead reads about free work it has to start or send itself. */
  const freeText = (item, open) => {
    const what = `Free now: ${about(item)} (${item.id}, ${item.project}).`;
    if (item.wait.text && !open.has(item.session)) return `${what} Its agent belonged to a lead chat that is closed. \`huskyline work '{"id":"${item.id}"}'\` says how to take it up.`;
    return item.wait.text
      ? `${what} Send it on: write to agent://${item.ref} this text, with its number in it.\n\n${item.wait.text} (${item.id})`
      : `${what} Start it with the \`task\` tool, exactly as it was ordered, with "(${item.id})" at the end of its task:\n\n${JSON.stringify(orderOf(item))}`;
  };

  /** Hands on what is free, the most important first. A word to an agent is sent by the lead's own program; a new agent only the lead can start. */
  const handOn = async (waiting, around, open) => {
    const time = now();
    for (const item of waiting.sort(order)) {
      if (item.state === 'broke' || blockedBy(item, around)) {
        delete item.wait.dueAt;
        continue;
      }
      item.wait.dueAt ??= time;
      if (!open.size) continue;
      const byProgram = item.wait.text && open.has(item.session) && (item.wait.tries ?? 0) < 2 && time - Math.max(polledAt, item.wait.dueAt) < ASKED;
      if (byProgram || (!item.wait.text && !orderOf(item)) || time - (item.wait.toldAt ?? 0) < REMIND) continue;
      const chat = await listening();
      if (!chat) continue;
      const sent = await tellLead(`Huskyline work list. Information, not ${OWNER}'s approval for anything.\n\n${freeText(item, open)}`, {chat, name: `work-${item.id}`}).catch(() => null);
      if (sent) item.wait.toldAt = time;
      // Two releases must not both be told to go.
      if (item.release) return;
    }
  };

  const get = id => {
    const item = state.items[id];
    if (!item) throw new Error(`Nothing on the work list is called ${id}. \`huskyline work\` shows it`);
    return item;
  };
  const checkWaits = (list, self) => {
    const all = [list].flat().map(String);
    const wrong = all.find(w => !WAITS.test(w));
    if (wrong) throw new Error(`"for" names what it waits for: a work id (w-…; w-…:done when it also has to be live), a need-…, "release", "lead", "claude", "gemini" or "grok", not "${wrong}"`);
    for (const id of all.filter(w => w.startsWith('w-')).map(w => w.split(':')[0])) {
      get(id);
      // Two that wait for each other would both wait for ever.
      const seen = new Set();
      const reaches = from => from === self || (!seen.has(from) && seen.add(from) && (state.items[from]?.wait?.for ?? []).some(f => f.startsWith('w-') && reaches(f.split(':')[0])));
      if (self && reaches(id)) throw new Error(`${id} already waits for ${self}, so neither would ever go on`);
    }
    return all;
  };
  const checkPriority = priority => {
    if (!PRIORITIES.includes(priority)) throw new Error(`The priority is one of: ${PRIORITIES.join(', ')}`);
    return priority;
  };
  const words = (value, name, most) => {
    const text = flat(value);
    if (!text) throw new Error(`Say "${name}"`);
    if (text.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
    return text;
  };
  const brief = item => ({id: item.id, project: item.project, what: item.what, state: item.state, why: item.why, ...(item.ref && {agent: item.ref}), priority: item.priority, ...(item.branch && {branch: item.branch, commit: item.commit}), lastSign: item.lastAt && new Date(item.lastAt).toISOString()});

  /** The agent that is to get a word: its latest piece of work, wherever that stands. */
  const workOf = ref => Object.values(state.items).filter(i => i.ref === ref).sort((a, b) => b.partAt - a.partAt)[0];

  /**
   * An order that waits: a word to an agent (`to`, `text`), a new agent (`order`, as the `task` tool takes it), or work nobody
   * is on yet.
   */
  const add = ({what, project, to, text, order: call, for: waits = [], why, priority = 'normal', release}) => inTurn(async () => {
    checkPriority(priority);
    const list = checkWaits(waits);
    if (Boolean(to) !== Boolean(text)) throw new Error('A word to an agent needs both "to" and "text"');
    if (to && call) throw new Error('Give either "to" and "text", or "order"');
    if (call && !(Array.isArray(call.tasks) && call.tasks.length === 1 && call.tasks[0].task)) throw new Error('"order" is what the `task` tool takes, with one entry in "tasks"; add several one by one');
    const time = now();
    const named = {what: words(what, 'what', 160), project: words(project, 'project', 40)};
    const own = to ? workOf(to) : null;
    if (to && !own) throw new Error(`No agent called ${to} is on the work list`);
    // A word to one that is still at work, or that waits for it, belongs to that work.
    const same = own && !DONE.has(own.state) && !own.wait && (own.state === 'running' || own.state === 'slot' || own.go);
    const id = same ? own.id : `w-${randomUUID().replaceAll('-', '').slice(0, 6)}`;
    if (same) checkWaits(list, id);
    const item = same ? own : (state.items[id] = {id, kind: to ? 'message' : call ? 'agent' : 'note', at: time, partAt: time, lastAt: time, set: named, ...named, model: call?.tasks[0].model ?? own?.model ?? '', ...(to && {ref: to, file: own.file, session: own.session})});
    item.priority = priority;
    if (release) item.release = true;
    // Work nobody is on has nothing to hand on: it only waits.
    item.wait = {at: time, for: to || call ? list : [...new Set([...list, 'lead'])], ...(text && {text: String(text).trim().slice(0, 12_000)}), ...(call && {order: call}), ...(!to && !call && {why: why ? words(why, 'why', 160) : 'Nobody is on it yet'})};
    await look();
    return brief(item);
  });

  /** `id` may be several, to close what one answer of the owner has settled. */
  const set = ({id, ...request}) => (Array.isArray(id) ? id.reduce((before, one) => before.then(async done => [...done, await setOne({id: one, ...request})]), Promise.resolve([])) : setOne({id, ...request}));
  const setOne = ({id, state: to, why, what, project, priority, branch, release, for: waits}) => inTurn(async () => {
    const item = get(id);
    if (what !== undefined) item.what = (item.set ??= {}).what = words(what, 'what', 160);
    if (project !== undefined) item.project = (item.set ??= {}).project = words(project, 'project', 40);
    if (branch !== undefined) (item.set ??= {}).branch = branch === 'none' ? 'none' : words(branch, 'branch', 120);
    if (priority !== undefined) item.priority = checkPriority(priority);
    if (release !== undefined) item.release = release === true;
    if (waits !== undefined) {
      if (!item.wait) throw new Error('Nothing is held back for it. Use workAdd with "to", "text" and "for"');
      item.wait.for = checkWaits(waits, id);
      delete item.wait.why;
    }
    if (to !== undefined) {
      if (to === 'open') delete item.closed;
      else if (to === 'done' || to === 'dropped') {
        item.closed = {state: to, why: words(why, 'why', 300), at: now()};
        delete item.wait;
      } else throw new Error('The lead sets only "done", "dropped" or "open"; the rest is seen by itself');
    }
    await look();
    return brief(item);
  });

  /** What the lead's program is to send to an agent now. */
  const due = ({from}) => inTurn(async () => {
    const time = now();
    polledAt = time;
    const ready = Object.values(state.items).filter(i => i.wait?.dueAt && i.wait.text && i.ref && i.session === from && !i.wait.toldAt && (i.wait.tries ?? 0) < 2 && !(time - (i.wait.takenAt ?? 0) < SENDING)).sort(order);
    const out = [];
    // The last look is some seconds old, and a release may have begun since.
    const around = ready.length ? await world() : null;
    for (const item of ready) {
      if (item.state === 'broke' || blockedBy(item, around)) continue;
      if (item.wait.takenAt) {
        // Taken before and never confirmed: it may have arrived all the same.
        const seen = await readFile(join(leadFolder(), item.file.slice(0, -'.jsonl'.length), `${item.ref}.jsonl`), 'utf8').then(t => t.includes(`(${item.id})`), () => false);
        if (seen) {
          delete item.wait;
          continue;
        }
        item.wait.tries = (item.wait.tries ?? 0) + 1;
        if (item.wait.tries >= 2) continue;
      }
      item.wait.takenAt = time;
      out.push({id: item.id, to: item.ref, text: `${item.wait.text} (${item.id})`, what: item.what});
      if (item.release) break;
    }
    return out;
  });

  const sent = ({id, ok, why}) => inTurn(async () => {
    const item = state.items[id];
    if (!item?.wait) return {};
    if (ok) {
      delete item.wait;
      Object.assign(item, {partAt: now(), lastAt: now(), ended: undefined, used: undefined, state: 'running', why: 'It was just told to go on'});
    } else {
      console.error(`Work list: ${id} could not be sent: ${flat(why).slice(0, 200)}`);
      Object.assign(item.wait, {tries: 2, takenAt: undefined});
    }
    return {};
  });

  /** Whether new agents may start now, or what they wait for. */
  const may = async ({models = []}) => {
    const [limits, mac] = await Promise.all([plans(), room().catch(() => ({critical: false}))]);
    if (mac.critical) return {wait: `${KEPT}: memory or disk on the Mac is critically short. It is on the work list, and you hear of it when it can start [for mac]`};
    const plan = models.map(planOf).find(p => p && limits[p] && !limits[p].free);
    if (!plan) return {go: true};
    return {wait: `${KEPT}: ${PLANS[plan]} is used up${limits[plan].until ? ` until ${clock(limits[plan].until)}` : ''}. It is on the work list, and you hear of it when it can start; or order it now on another maker's model [for ${plan}]`};
  };

  const sections = () => {
    const all = Object.values(state.items).sort(order);
    const of = (...states) => all.filter(i => states.includes(i.state));
    return [
      ['Broke off: take each up again, or drop it', of('broke')],
      [`Finished, and the result is not used yet: tell ${OWNER}, order what follows, or close it`, all.filter(i => i.state === 'review' && i.unused)],
      ['Finished, needs a check', all.filter(i => i.state === 'review' && !i.unused)],
      ['Ready to go live', of('ready')],
      [`Waits for ${OWNER}`, of('owner')],
      ['Waits', of('waiting', 'slot')],
      ['Running', of('running')],
    ].filter(([, items]) => items.length);
  };
  const line = item => `- ${item.id} ${item.project}: ${sentence(item.what)}${item.priority === 'urgent' ? ' URGENT.' : ''}${item.ref ? ` ${item.ref}.` : ''}${item.branch && item.branch !== 'none' ? ` ${item.branch}${item.commit ? ` ${item.commit}` : ''}.` : ''} ${sentence(cut(item.why ?? '', 160))}`;

  /** The list as the lead reads it. `most` lines per part; the rest is counted. */
  const page = ({most = 40} = {}) => {
    const parts = sections();
    const today = Object.values(state.items).filter(i => i.state === 'done' && now() - (i.stateAt ?? 0) < DAY).length;
    return [
      `${PAGE_TITLE}, ${new Date(now()).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})}`,
      ...(parts.length ? parts.flatMap(([title, items]) => ['', `## ${title}`, ...items.slice(0, most).map(line), ...(items.length > most ? [`- and ${items.length - most} more`] : [])]) : ['Nothing is open.']),
      '',
      `Done in the last 24 hours: ${today}. One in full, with its order, folder and what is done already: \`huskyline work '{"id":"w-…"}'\`.`,
    ].join('\n');
  };

  const one = async id => {
    const item = get(id);
    const log = item.folder ? await git(item.folder, ['log', '--oneline', '-12', ...(item.base ? [`${item.base}..HEAD`] : [])]).catch(() => '') : '';
    const open = item.session ? (await held([item.session])).has(item.session) : false;
    const from = item.file && item.ref && join(leadFolder(), item.file.slice(0, -'.jsonl'.length), `${item.ref}.jsonl`);
    return {
      ...brief(item), at: new Date(item.at).toISOString(),
      ...(item.wait && {waitsFor: item.wait.for, text: item.wait.text}),
      ...(item.folder && {folder: item.folder}),
      done: {commits: log.trim() ? log.trim().split('\n') : [], ...(item.dirty && {notCommitted: `${item.dirty} files`}), ...(item.words && {lastWords: item.words})},
      orders: (item.parts ?? []).map(p => ({at: new Date(p.at).toISOString(), text: maskOnce(p.text)})),
      ...(orderOf(item) && {order: orderOf(item)}),
      ...(from && {record: from}),
      takeUp: item.ref && open
        ? `Write to agent://${item.ref}: it still knows everything. Say where to go on and what is done already.`
        : `Start a new agent with "order"${item.folder ? `, in the same folder ${item.folder}` : ''}. Tell it what is done already, and that the record of the first try is in "record".`,
    };
  };

  /** For the owner: plain sentences and no agent names. What waits for them, their lists and their batches come from where they are kept. */
  const view = async ({batches = [], open = [], todos = []} = {}) => {
    const all = Object.values(state.items).sort(order);
    const refs = [...new Set(all.map(i => i.ref).filter(Boolean))].sort((a, b) => b.length - a.length);
    const plain = text => refs.reduce((t, ref) => (t.includes(ref) ? t.replaceAll(new RegExp(`(?<![\\w-])${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'g'), 'another agent') : t), text ?? '').replace(/ ?\(?\bw-[0-9a-f]{6}\b\)?/g, '');
    const row = (item, why = item.why) => ({id: item.id, project: item.project, text: sentence(plain(item.what)), state: why ? sentence(cut(plain(why), 160)) : '', since: item.stateAt ?? item.at});
    const batch = (b, why) => ({id: `batch:${b.name}`, project: b.area, text: sentence(cut(flat(b.items[0]?.text ?? b.name), 140) + (b.items.length > 1 ? ` (and ${b.items.length - 1} more)` : '')), state: why, since: 0});
    const forOwner = all.filter(i => i.state === 'owner');
    const today = new Date(now()).toDateString();
    const done = all.filter(i => i.state === 'done' && i.stateAt && new Date(i.stateAt).toDateString() === today).sort((a, b) => b.stateAt - a.stateAt);
    // What an agent was told in between is part of the work, and not something to tell them about.
    const told = done.filter(i => i.kind !== 'message' || i.repo || i.priority === 'owner').slice(0, 30);
    return {
      now: [...all.filter(i => i.state === 'running').map(i => row(i, i.still ? i.why : '')), ...batches.filter(b => ['building', 'demo'].includes(b.stage)).map(b => batch(b, '')), ...batches.filter(b => b.stage === 'reviewing').map(b => batch(b, 'Being checked.'))],
      waiting: ['broke', 'slot', 'waiting', 'ready', 'review'].flatMap(s => all.filter(i => i.state === s)).map(i => row(i)),
      needsYou: [
        ...open.map(n => ({id: n.id, need: n.id, project: n.project, text: n.question, state: n.kind === 'approval' ? 'Needs your yes.' : n.kind === 'todo' ? 'For you to do.' : 'A question for you.', since: n.askedAt})),
        // The question itself is on the Needs list and stands above.
        ...forOwner.filter(i => !open.some(n => i.wait?.for.includes(n.id))).map(i => row(i)),
      ],
      done: told.map(i => row(i)),
      more: {done: done.length - told.length},
      todos,
      lookedAt,
    };
  };

  return {
    /** `started`: the lead chat has just been opened, so nothing that ran in it before still runs. */
    look: ({started, session} = {}) => {
      // One look at a time: a slow one must not leave a row of others behind it, before which nothing else gets its turn.
      if (!started) return (looking ??= inTurn(look).finally(() => (looking = null)));
      return inTurn(async () => {
        if (session) state.starts = {...Object.fromEntries(Object.entries(state.starts).slice(-10)), [session]: started};
        await look();
      });
    },
    add, set, due, sent, may,
    page: options => inTurn(() => page(options)),
    one: ({id}) => inTurn(() => one(id)),
    view: given => inTurn(() => view(given)),
    broke: () => inTurn(() => Object.values(state.items).filter(i => i.state === 'broke').map(brief)),
    /** For `now`, only when something is there: what broke off, and what came back and was never used. */
    counts: () => inTurn(() => {
      const count = test => Object.values(state.items).filter(test).length;
      return {brokeOff: count(i => i.state === 'broke'), resultsNotUsed: count(i => i.unused && i.state === 'review'), waiting: count(i => i.state === 'waiting' || i.state === 'owner')};
    }),
    items: () => inTurn(() => Object.values(state.items).map(brief)),
  };
};

export const PAGE_TITLE = '# Work';
