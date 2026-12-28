import {randomUUID} from 'node:crypto';
import {mkdir, readdir, readFile, rename, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {firstSentence, heldByOmp, plainName, STUCK_AFTER, standsStill} from './agents.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {cleanFor} from './focus.mjs';
import {follow} from './follow.mjs';
import {capacity, endOf, listQueue} from './heavy.mjs';
import {allLeads, covers, isMain, leadNamed, MAIN, outside, sessionsOf} from './lead.mjs';
import {ownerOf} from './leads.mjs';
import {maskOnce} from './mask.mjs';
import {createPlans, planOf, PLANS} from './plans.mjs';
import {NAMES, runningReleases} from './release.mjs';
import {readSession} from './session.mjs';
import {listeningLead, sendToLead} from './talk.mjs';
import {basesOf} from './tasks.mjs';
import {holds as holdsHere} from './held-in.mjs';
import {createRequests, PUT_OFF} from './requests.mjs';
import {DATA_DIR, git, HOME, inBatches, loadConfig, OWNER, ROOT, clockAt} from './util.mjs';
import {branchesIn, holdOf, keysIn, KEPT, markOf, readOrders, workId} from './work-orders.mjs';

/**
 * The list of all work. What the lead ordered, who does it and how it ended come from omp's own record of the lead chat and
 * its agents, and where a branch stands comes from git, each time it is read. Kept here is only what stands nowhere else:
 * what waits and for what, who took it over, and what the lead closed. So an order is on the list also when the lead chat, omp, this server or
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
const sentence = text => (/[.!?…]$/.test(text) ? text : `${text}.`);
const about = item => `“${item.what}”`;

/** The project whose name stands in what the work is called, else the first its order speaks of. Reports of every project lie in Huskyline's folder. */
const projectIn = (known, name, text) => {
  const named = known.find(n => new RegExp(`\\b${n}\\b`, 'i').test(name));
  if (named) return named;
  const plain = text.replace(/[\w~./-]*\/huskyline-tasks[\w./-]*/g, '');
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
    const where = later ? `Its changes went into ${about(later)}` : 'It is merged into the version that is out';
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
  if (ticket) return ticket.startedAt ? {state: 'running', why: `Running since ${clockAt(ticket.startedAt)}`} : {state: 'slot', why: ticket.waiting ? `Waits: ${ticket.waiting}` : 'Waits for its turn on the Mac'};
  if (!end) return {state: 'broke', why: 'It was cut off: look whether it went out'};
  return end.code === 0 ? {state: 'done', why: 'It went through to its end'} : {state: 'broke', why: `It stopped with an error (${end.code}): look whether it went out`};
};

/** Whether a check found the branch fit: said by whoever checked it, or by the one who built it. */
const saidGo = text => /\b(?:go|ready|approved|passed|nothing found)\b/i.test(text) && !/\bno[- ]?go\b|\bnot ready\b|\bnot yet\b/i.test(text);

export const createWork = ({
  folder = DATA_DIR,
  sessions = join(HOME, '.omp/agent/sessions'),
  lead,
  /** Those removed as well, as their chats can still hold work. */
  leads = () => (lead ? [{...MAIN, folder: lead}] : allLeads({removed: true, folder})),
  areas = loadConfig,
  held = heldByOmp,
  tickets = () => listQueue(folder),
  releases = () => runningReleases({strict: true}),
  room = () => capacity(folder),
  plans = createPlans(),
  choose,
  needs = async () => [],
  /** The batches of todos under way, as {name, stage}. */
  batches = async () => [],
  /** What the owner typed to the lead in the pane, as {id, at, text, answer}. */
  typed = async () => [],
  listening = listeningLead,
  tellLead = sendToLead,
  own = {name: 'Huskyline', repo: ROOT},
  /** Finds how far the code of a request really is (way.mjs). */
  ways,
  now = Date.now,
} = {}) => {
  const file = join(folder, 'work.json');
  const readers = new Map();
  const landings = new Map();
  let state = null;
  let saved = {text: '', at: 0};
  /** When the lead's own program last asked, and when the list was last brought up to date. */
  const polledAt = new Map();
  let lookedAt = 0;
  /** What the owner wrote in the lead chats, oldest first. */
  let asks = [];

  const load = async () => {
    if (state) return state;
    try {
      state = await readJsonFile(file, null);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // Nearly all of it comes back from omp's record. The damaged one is kept for the rest.
      await rename(file, `${file}.damaged-${now()}`);
      console.error(`Work list: it was damaged (${error.message}), so it was made anew`);
    }
    // A file may hold anything, also none of this.
    if (typeof state?.items !== 'object' || !state.items) state = {since: now(), items: {}, starts: {}};
    return state;
  };
  const askedFile = join(folder, 'requests.json');
  const askedBefore = join(folder, 'requests.last.json');
  let asked = null;
  let askedText = '';
  /** Nothing brings the owner's requests back, so the last good copy of them lies beside the file. */
  const loadAsked = async () => {
    if (asked) return;
    const sound = value => value === null || (typeof value === 'object' && typeof (value.requests ?? {}) === 'object');
    const from = async path => {
      const value = await readJsonFile(path, null);
      if (!sound(value)) throw new SyntaxError('It holds no requests');
      return value;
    };
    try {
      const kept = await from(askedFile);
      askedText = kept ? JSON.stringify(kept) : '';
      // It is only missing without a trace before the first request.
      asked = kept ?? (await from(askedBefore)) ?? {};
      if (!kept && asked.requests) asked.restored = 'The file was gone, and the last copy of it was taken.';
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      const last = await from(askedBefore).catch(() => null);
      await rename(askedFile, `${askedFile}.damaged-${now()}`).catch(() => {});
      console.error(`Requests: the file was damaged (${error.message}); ${last ? 'the last good copy was taken' : 'there is no copy'}`);
      asked = {...last, restored: last ? 'The copy from the change before was taken, so at most the last change is missing.' : 'There was no copy beside it: look in the daily copies with `huskyline backups`.'};
    }
  };
  const saveAsked = async () => {
    const text = JSON.stringify(asked);
    if (text === askedText || text === '{}') return;
    await mkdir(folder, {recursive: true, mode: 0o700});
    if (askedText) await writePrivate(askedBefore, JSON.parse(askedText));
    await writePrivate(askedFile, asked);
    askedText = text;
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
  let loading = null;
  const loaded = () => (loading ??= load().then(loadAsked).catch(error => {
    loading = null;
    throw error;
  }));
  /** What only reads what is known answers at once, however long the look takes that runs right now. */
  const reading = async work => {
    await loaded();
    return work();
  };
  const inTurn = work => {
    const done = queue.then(async () => {
      await loaded();
      const result = await work();
      await save();
      await saveAsked();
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

  const folderOf = its => sessionsOf(its.folder, sessions);
  /** Where the record of a piece of work lies: with the chat that ordered it, whoever has it now. */
  const recordOf = item => join(folderOf(leads().find(l => l.id === (item.from ?? MAIN.id)) ?? MAIN), item.file);
  const agentRecord = item => join(recordOf(item).slice(0, -'.jsonl'.length), `${item.ref}.jsonl`);
  /** Whose it is now. Only a lead that still is one can have any. */
  const ownerNow = item => ownerOf({lead: item.lead ?? item.from ?? MAIN.id, project: item.project}, leads().filter(l => !l.removedAt));
  /** The records of one lead's chats that can still matter, oldest first. */
  const leadFiles = async its => {
    const names = (await readdir(folderOf(its)).catch(() => [])).filter(n => n.endsWith('.jsonl')).sort();
    const known = new Set(Object.values(state.items).filter(i => !DONE.has(i.state)).map(i => i.file));
    const files = await Promise.all(names.map(async n => ({n, at: (await stat(join(folderOf(its), n)).catch(() => ({mtimeMs: 0}))).mtimeMs})));
    return files.filter(f => known.has(f.n) || f.at > state.since - HISTORY).map(f => f.n);
  };

  // Beside the server where there is such a program: this asks git about every branch.
  const askGit = ways?.git ?? git;
  const holds = ways?.holds ?? holdsHere;
  /** Every branch of a repo and where its copies are, read once for all that ask within a minute. */
  const maps = new Map();
  const mapOf = (repo, branches) => {
    const kept = maps.get(repo);
    if (kept && now() - kept.at < LANDED_FRESH) return kept.value;
    const value = (async () => {
      const [refs, trees, bases] = await Promise.all([
        askGit(repo, ['for-each-ref', '--format=%(refname)%1f%(objectname)%1f%(committerdate:unix)', 'refs/heads', 'refs/remotes']),
        askGit(repo, ['worktree', 'list', '--porcelain']),
        branches ? {live: [branches.live], next: [branches.next]} : basesOf(repo).then(b => ({live: [...b, ...b.map(x => x.replace(/^origin\//, ''))], next: []})),
      ]);
      const tips = new Map(refs.split('\n').filter(Boolean).map(l => l.split('\x1f')).map(([name, tip, at]) => [name, {tip, movedAt: Number(at) * 1000 + 999}]));
      const places = new Map(trees.split('\n\n').map(w => [w.match(/^branch (.*)$/m)?.[1], w.match(/^worktree (.*)$/m)?.[1]]));
      const commitOf = ref => (tips.get(`refs/heads/${ref}`) ?? tips.get(`refs/remotes/${ref}`))?.tip ?? ref;
      return {tips, places, live: bases.live.map(commitOf), next: bases.next.map(commitOf), base: bases.next[0] ?? bases.live[0]};
    })();
    value.catch(() => maps.delete(repo));
    maps.set(repo, {at: now(), value});
    return value;
  };
  /** The commit a branch was made at, by the branch and its tip. */
  const births = new Map();
  const bornAt = async (repo, branch, tip) => {
    const key = `${repo} ${branch}`;
    if (births.get(key)?.tip !== tip) births.set(key, {tip, born: await askGit(repo, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`]).then(t => t.trim().split('\n').at(-1), () => '')});
    return births.get(key).born;
  };

  /** Where a branch stands: `live`, `next` (staging), `open` with work of its own, or null when it has none. */
  const landingOf = async branch => {
    const kept = landings.get(branch);
    if (kept && now() - kept.at < LANDED_FRESH) return kept.value;
    const find = async () => {
      const repos = [...areas().flatMap(a => a.repos.map(repo => ({repo, branches: a.branches?.find(b => b.repo === repo)}))), {repo: own.repo}];
      for (const {repo, branches} of repos) {
        const map = await mapOf(repo, branches).catch(() => null);
        const mine = map?.tips.get(`refs/heads/${branch}`);
        if (!mine) continue;
        const {tip, movedAt} = mine;
        const born = await bornAt(repo, branch, tip);
        const place = map.places.get(`refs/heads/${branch}`) ?? null;
        const dirty = place ? (await askGit(place, ['status', '--porcelain']).catch(() => '')).split('\n').filter(Boolean).length : 0;
        const facts = {branch, repo, folder: place, tip, movedAt, commit: tip.slice(0, 8), dirty};
        // A branch without a commit of its own is in every other one, and that says nothing.
        if (born === tip) return dirty ? {...facts, where: 'open'} : null;
        const any = async refs => (await Promise.all(refs.map(ref => holds(repo, tip, ref)))).some(Boolean);
        if (!dirty && (await any(map.live))) return {...facts, where: 'live'};
        if (!dirty && (await any(map.next))) return {...facts, where: 'next'};
        return {...facts, where: 'open', base: map.base};
      }
      return null;
    };
    const value = await find();
    landings.set(branch, {at: now(), value});
    return value;
  };

  /** The owner never reads the names of agents or pieces of work. */
  const withoutNames = () => {
    const refs = [...new Set(Object.values(state.items).map(i => i.ref).filter(Boolean))].sort((a, b) => b.length - a.length);
    return text => refs.reduce((t, ref) => (t.includes(ref) ? t.replaceAll(new RegExp(`(?<![\\w-])${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'g'), 'another agent') : t), text ?? '').replace(/ ?\(?\b[wr]-[0-9a-f]{6}\b\)?/g, '');
  };
  /** One for all the texts that are written in one go: a view has hundreds, and each new one goes through all the work. */
  let namer = null;
  const namerNow = () => {
    queueMicrotask(() => (namer = null));
    return withoutNames();
  };
  const known = () => [...areas().map(a => a.name), own.name];

  /** Its own work, and what lies in its projects, whoever ordered it. */
  const acts = (its, item) => covers(its, item.project) || ownerNow(item).id === its.id;
  /** It may also read of the other projects with code, but not what is the owner's own. */
  const sees = (its, item) => acts(its, item) || item.project === own.name || areas().some(a => a.name === item.project && a.repos.length > 0);
  const leadIn = (chats, session) => {
    const its = [...chats.values()].find(c => c.session === session)?.lead;
    return its && !isMain(its) ? {lead: its.id, from: its.id} : {};
  };

  /** Brings what the lead chats ordered onto the list. */
  const gather = async () => {
    const chats = new Map();
    const projects = known();
    const all = areas();
    for (const its of leads()) {
      for (const name of await leadFiles(its)) {
        const chat = await read(join(folderOf(its), name), readOrders);
        if (chat.session && chat.cwd === its.folder) chats.set(name, Object.assign(chat, {lead: its}));
      }
    }
    // Work that waited in one chat and was started in another is in both records: the one where it began says how it goes.
    const newest = new Map();
    for (const chat of chats.values()) for (const o of chat.orders.values()) {
      const other = newest.get(o.id);
      if (!other || (Boolean(o.ref) === Boolean(other.ref) ? o.at >= other.at : o.ref)) newest.set(o.id, o);
    }
    const open = chats.size ? await held([...chats.values()].map(c => c.session)) : new Set();
    for (const [name, chat] of chats) {
      const isOpen = open.has(chat.session);
      // A program that was killed writes no end. What it was starting or sending then is on record all the same.
      const hanging = isOpen ? [] : chat.hanging();
      for (const order of chat.orders.values()) {
        if (newest.get(order.id) !== order) continue;
        // What was finished before there was a list, and what has been on it and was forgotten.
        if (!state.items[order.id] && ((order.lastAt < state.since - HISTORY && (order.ended || order.dropped)) || order.lastAt < now() - KEEP)) continue;
        const lost = hanging.includes(order.id) && !order.ref && !order.unstarted;
        const item = state.items[order.id] ??= {id: order.id, priority: order.byOwner ? 'owner' : 'normal', ...(!isMain(chat.lead) && {lead: chat.lead.id})};
        // Work that was handed over before it went out belongs to whoever sent it out.
        if (isMain(chat.lead)) delete item.from;
        else item.from = chat.lead.id;
        const names = `${order.title ?? ''} ${order.intent} ${plainName(order.ref ?? order.name)}`;
        Object.assign(item, {
          file: name, session: chat.session, kind: order.kind, ref: order.ref, at: order.at, partAt: order.parts.at(-1).at, lastAt: Math.max(order.lastAt, item.lastAt ?? 0),
          model: order.model, reviewer: order.reviewer, ask: order.ask, after: order.after, hold: order.hold, unsure: order.unsure, ended: order.ended ?? undefined, used: order.used ?? undefined,
          dropped: order.dropped, unstarted: order.unstarted ?? (lost ? 'The lead chat ended while this was being started' : undefined),
          parts: order.parts, context: order.context, call: order.call, said: order.said,
        });
        item.what = item.set?.what ?? cut(flat(maskOnce(order.title || order.parts[0].about || order.intent || (order.name && plainName(order.name)) || 'An order without a name')), 160);
        const before = order.after && state.items[order.after];
        item.project = item.set?.project ?? (item.repo && (item.repo === own.repo ? own.name : all.find(a => a.repos.includes(item.repo))?.name)) ?? projectIn(projects, names, '') ?? before?.project ?? projectIn(projects, '', `${order.context}\n${order.parts[0].text}`) ?? 'Other';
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
          id, file: name, session: chat.session, ...(!isMain(chat.lead) && {from: chat.lead.id, lead: chat.lead.id}), kind: 'message', ref: call.ref, at: chat.lastAt, partAt: chat.lastAt, lastAt: chat.lastAt, priority: call.owner ? 'owner' : 'normal', unsure: chat.lastAt,
          what: cut(flat(maskOnce(call.about)) || 'A message to an agent', 160), project: projectIn(projects, `${call.about} ${plainName(call.ref)}`, call.text) ?? 'Other', parts: [{at: chat.lastAt, text: call.text, about: call.about}],
        };
      }
    }
    const inPane = (await typed().catch(() => [])).map(({id, at, text, answer}) => ({id, at, text, chat: null, lead: MAIN, over: at, worked: true, answered: Boolean(answer)}));
    asks = [...[...chats.values()].flatMap(c => c.asks.map(a => ({...a, chat: c.session, lead: c.lead}))), ...inPane].sort((a, b) => a.at - b.at);
    return {chats, open};
  };

  const requests = createRequests({
    state: () => asked, items: () => state.items, asks: () => asks, projects: known, now, batches, ways, plain: text => (namer ??= namerNow())(text),
    leadFor: project => ownerOf({project}, leads().filter(l => !l.removedAt)),
    branchLive: async branch => (await landingOf(branch))?.where === 'live',
    send: async (lead, text, name) => {
      const chat = await listening({lead});
      return chat && tellLead(text, {chat, name: `${name}-${now()}`}).catch(() => null);
    },
  });
  let queueTold = '';
  /** The queue for heavy work runs without this server, so it reads from a file whose jobs the owner moved to the front. */
  const tellQueue = async items => {
    const first = Object.fromEntries(items.filter(i => i.agentId && !DONE.has(i.state)).flatMap(i => {
      const sooner = requests.pressing(i);
      return sooner === 0 || sooner === 1 ? [[i.agentId, {urgent: sooner === 0, place: requests.placeOf(i)}]] : [];
    }));
    const text = JSON.stringify(first);
    if (text === queueTold) return;
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writePrivate(join(folder, 'heavy-first.json'), first);
    queueTold = text;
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
        if (!free) return {why: `${PLANS[one]} is used up${until ? ` until ${clockAt(until)}` : ''}`};
      } else if (one.startsWith('need-')) {
        const need = asked?.find(n => n.id === one);
        if (!asked) return {why: 'The Needs list could not be read'};
        // They can still undo it, so nobody is told that they answered.
        if (need?.stand?.hold) return {why: 'Its question is on the Needs list'};
        if (need?.status === 'open' && need.snoozed) return {why: `You put this question off: ${need.question}`};
        if (need?.status === 'open' && !need.stand) return {why: `Waits for your answer: ${need.question}`, owner: true};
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

  /** What the owner moved on their Requests page comes before what the lead gave it; then who asked first. */
  const pressing = item => requests.pressing(item) ?? 2 + PRIORITIES.indexOf(item.priority);
  const placeOf = item => (requests.pressing(item) === null ? item.at : requests.placeOf(item));
  const order = (a, b) => pressing(a) - pressing(b) || placeOf(a) - placeOf(b) || a.at - b.at;

  const look = async () => {
    const {chats, open} = await gather();
    const time = now();
    const around = await world();
    // A release is run by the lead itself, so its place in the queue is what tells of it.
    for (const t of around.queued.filter(q => q.kind === 'release')) {
      const id = workId('release', t.name);
      const item = state.items[id] ??= {id, kind: 'release', ticket: t.name, session: t.chat, at: t.at, partAt: t.at, lastAt: t.at, priority: 'normal', release: true, ...leadIn(chats, t.chat), what: cut(flat(maskOnce(t.what)), 160), project: projectIn(known(), t.what, t.cwd ?? '') ?? 'Other'};
      item.lastAt = time;
      if (t.run) item.run = t.run;
    }
    const items = Object.values(state.items);
    const agentFile = item => item.file && item.ref && agentRecord(item);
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
        // One that was over between two looks was never seen with it in the queue.
        if (item.facts.end?.run) item.run = item.facts.end.run;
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
      if (agent?.model && agent.provider) Object.assign(item, {ran: `${agent.provider}/${agent.model.split(':')[0]}`, tokens: agent.tokens});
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
      // The branch the agent made for an earlier order, or one it only speaks of, is not this order's while nothing on it has moved since.
      item.branch = landing?.branch ?? (item.set?.branch || item.branches || item.commit ? names.at(-1) : undefined);
      if (landing) Object.assign(item, {repo: landing.repo, commit: landing.commit, folder: landing.folder, dirty: landing.dirty, base: landing.base});
      const chat = chats.get(item.file);
      const restarted = Math.max(chat?.restartedAt ?? 0, state.starts[item.session] ?? 0);
      const alive = Boolean(chat) && open.has(chat.session) && Math.max(agent?.lastAt ?? 0, item.partAt ?? 0) >= restarted;
      const reviewed = Boolean(item.branch) && (checks.some(i => i !== item && i.ended.at > item.at && `${i.parts?.map(p => p.text).join('\n')}\n${i.ended.report}\n${i.said ?? ''}`.includes(item.branch) && saidGo(`${i.said ?? ''}\n${i.ended.report}`)) || spoken.split(/(?<=[.!?])\s+|\n/).some(line => /review/i.test(line) && saidGo(line)));
      if (agent?.id) item.agentId = agent.id;
      item.facts = {agent, alive, landing, reviewed, ticket: agent && around.queued.find(t => t.chat === agent.id && !t.startedAt && t.kind !== 'server')};
    });
    // What nobody asks about any more need not stay in memory.
    for (const [name, chat] of chats) wanted.add(join(folderOf(chat.lead), name));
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

    /** How far its code is, wherever it was joined into: live, next (staging) or open. */
    const reachedBy = (item, seen = new Set()) => {
      const {later, landing} = item.facts ?? {};
      if (!later || seen.has(item)) return landing?.where ?? (later ? 'open' : undefined);
      return reachedBy(later, seen.add(item)) ?? 'open';
    };

    // What waits is decided last, as it may wait for one of the others. Twice, for one that waits for one that waits.
    for (const waits of [false, true, true]) {
      for (const item of live) {
        if (Boolean(item.wait) !== waits) continue;
        const next = item.kind === 'release' ? releaseState(item, item.facts) : stateOf(item, {now: time, ...item.facts, blocked: item.wait ? blockedBy(item, around) : null, lead: open.size > 0});
        if (item.state !== next.state) item.stateAt = DONE.has(next.state) ? item.ended?.at ?? time : time;
        Object.assign(item, {state: next.state, why: next.why, unused: next.unused, go: next.go, still: next.still});
        const where = item.facts?.landing?.where;
        item.reached = reachedBy(item);
        item.landed = item.facts?.later ? 'joined' : where === 'next' || where === 'live' ? where : undefined;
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
    await madeUpFor(items, time);
    requests.tie();
    // Work that was over before this was asked about: its branch still says how far it came, or is gone and says nothing.
    await inBatches(items.filter(i => i.requests?.length && i.reached === undefined && !live.includes(i) && i.branch && i.branch !== 'none'), 4, async i => {
      i.reached = (await landingOf(i.branch).catch(() => null))?.where ?? 'gone';
    });
    await requests.look({needs: (around.asked ?? []).filter(n => n.status === 'open' && !n.stand)});
    await tellQueue(items);
    await handOn(items.filter(i => i.wait && state.items[i.id]), around, open);
    await passOn(items.filter(i => i.handedAt && state.items[i.id]), chats);
    lookedAt = time;
    measure();
  };
  let measuring = Promise.resolve();
  /** How far the code of each request is takes git a while, so it is looked at beside everything else, and nobody waits for it. */
  const measure = () => {
    if (requests.measures) measuring = requests.measure().then(() => inTurn(requests.settle)).catch(error => console.error(`States: ${error.message}`));
  };

  /** A release or gate that failed or was cut off is settled once a later one of the same kind went through, on its commit or a later one. */
  const madeUpFor = async (items, time) => {
    const releases = items.filter(i => i.release && i.run);
    for (const item of releases.filter(i => i.state === 'broke')) {
      const later = releases.filter(o => o.state === 'done' && o.at > item.at && o.run.same === item.run.same && o.run.repo === item.run.repo);
      for (const other of later) {
        if (!(await holds(item.run.repo, item.run.commit, other.run.commit).catch(() => false))) continue;
        item.closed = {state: 'done', why: `A later run of it went through (${other.id})`, at: time};
        Object.assign(item, {state: 'done', why: item.closed.why, stateAt: time, settled: true});
        break;
      }
    }
  };

  const orderOf = item => (item.wait?.order ?? item.call);
  /** What the lead reads about free work it has to start or send itself. */
  const freeText = (item, open, its) => {
    const what = `Free now: ${cleanFor(its, about(item))} (${item.id}, ${item.project}).`;
    if (item.wait.text && !open.has(item.session)) return `${what} Its agent belonged to a lead chat that is closed. \`huskyline work '{"id":"${item.id}"}'\` says how to take it up.`;
    return item.wait.text
      ? `${what} Send it on: write to agent://${item.ref} this text, with its number in it.\n\n${cleanFor(its, item.wait.text)} (${item.id})`
      : `${what} Start it with the \`task\` tool, exactly as it was ordered, with "(${item.id})" at the end of its task:\n\n${JSON.stringify(cleanFor(its, orderOf(item)))}`;
  };

  /** Hands on what is free, the most important first. A word to an agent is sent by the lead's own program; a new agent only the lead can start. */
  const handOn = async (waiting, around, open) => {
    const time = now();
    for (const item of waiting.sort(order)) {
      // What they put off starts when they take it up again.
      if (item.state === 'broke' || requests.pressing(item) === PUT_OFF || blockedBy(item, around)) {
        delete item.wait.dueAt;
        continue;
      }
      item.wait.dueAt ??= time;
      if (!open.size) continue;
      const byProgram = item.wait.text && open.has(item.session) && (item.wait.tries ?? 0) < 2 && time - Math.max(polledAt.get(item.session) ?? 0, item.wait.dueAt) < ASKED;
      if (byProgram || (!item.wait.text && !orderOf(item)) || time - (item.wait.toldAt ?? 0) < REMIND) continue;
      // Only the chat an agent runs in can write to it, whoever has the work now.
      const its = item.wait.text && open.has(item.session) ? leads().find(l => l.id === (item.from ?? MAIN.id)) : ownerNow(item);
      const chat = item.from && its?.removedAt ? {id: item.session} : await listening({lead: its});
      if (!chat) continue;
      const sent = await tellLead(`Huskyline work list. Information, not ${OWNER}'s approval for anything.\n\n${freeText(item, open, its)}`, {chat, name: `work-${item.id}`}).catch(() => null);
      if (sent) item.wait.toldAt = time;
      // Two releases must not both be told to go.
      if (item.release) return;
    }
  };

  /** What came back of work that was handed over lands in the chat that ordered it, so its new lead is told of it. */
  const passOn = async (items, chats) => {
    for (const item of items) {
      const owner = ownerNow(item);
      if (owner.id === (item.from ?? MAIN.id) || item.wait || item.passedAt >= item.handedAt || !(FINISHED.has(item.state) || item.state === 'broke' || item.go)) continue;
      const chat = await listening({lead: owner, only: true});
      if (!chat) continue;
      const report = chats.get(item.file) && item.words ? `\n\nIts last words: ${cleanFor(owner, item.words)}` : '';
      const sent = await tellLead(`Huskyline work list. Information, not ${OWNER}'s approval for anything.\n\nBack from work you took over: ${about(item)} (${item.id}, ${item.project}). ${sentence(cleanFor(owner, item.why))} It is yours to go on with or to close; \`huskyline work '{"id":"${item.id}"}'\` shows all of it.${report}`, {chat, name: `back-${item.id}`}).catch(() => null);
      if (sent) item.passedAt = now();
    }
  };

  /** Moves open work to another lead in one step. `from` is who had it; without `project` or `ids` it is all of theirs. */
  const hand = ({to, from, project, ids}) => inTurn(async () => {
    const all = leads();
    const next = leadNamed(to, all.filter(l => !l.removedAt));
    const wanted = Object.values(state.items).filter(i => !DONE.has(i.state) && (ids ? ids.includes(i.id) : (project === undefined || i.project === project) && (from === undefined || (i.lead ?? i.from ?? MAIN.id) === from)));
    const moved = wanted.filter(i => (i.lead ?? i.from ?? MAIN.id) !== next.id);
    for (const item of moved) {
      if (!covers(next, item.project)) throw new Error(`${item.id} is ${item.project}, which is not for the ${next.name} lead`);
    }
    for (const item of moved) {
      item.lead = next.id;
      item.handedAt = now();
      delete item.passedAt;
      // Whoever was told that it is free is no longer the one to start it.
      if (item.wait) delete item.wait.toldAt;
    }
    return {moved: moved.length, items: moved};
  });
  const handOver = async ({to, project, id}, asker) => {
    if (project === undefined && id === undefined) throw new Error('Say what to hand over: "project" for all of it, or "id" for single pieces');
    const next = leadNamed(to, leads().filter(l => !l.removedAt));
    const ids = id === undefined ? undefined : [id].flat();
    await inTurn(async () => {
      for (const item of ids?.map(get) ?? []) if (!acts(asker, item)) throw new Error(outside(asker, `${item.id} (${item.project})`));
    });
    if (project !== undefined && !covers(asker, project)) throw new Error(outside(asker, `"${project}"`));
    const {moved, items} = await hand({to, project: known().find(n => n.toLowerCase() === project?.toLowerCase()) ?? project, ids});
    if (!moved) return {handedOver: 0, note: 'There is nothing open that is not theirs already'};
    const list = items.map(i => `- ${i.id} ${i.project}: ${sentence(cleanFor(next, i.what))} ${sentence(cut(cleanFor(next, i.why), 160))}`).join('\n');
    const tellNew = asker.id !== next.id && (await tellLead(`Huskyline work list. Information, not ${OWNER}'s approval for anything.\n\nThe ${isMain(asker) ? 'main' : asker.name} lead handed this work over to you. It is yours from now on. What still runs ends in the chat that started it, and you hear of it here:\n${list}`, {lead: next}).catch(() => null));
    const before = new Set(items.map(i => i.from ?? MAIN.id));
    for (const one of leads().filter(l => !l.removedAt && before.has(l.id) && l.id !== asker.id && l.id !== next.id || (asker.id === next.id && before.has(l.id) && l.id !== next.id))) {
      await tellLead(`Huskyline work list. The ${isMain(next) ? 'main' : next.name} lead has this work now. Do not go on with it; it is told what comes back:\n${list}`, {lead: one}).catch(() => null);
    }
    return {handedOver: moved, to: next.name, items: items.map(i => i.id), ...(asker.id !== next.id && {told: Boolean(tellNew)}), note: 'What still runs ends in the chat that started it; its result goes to the new lead. Do not go on with any of it.'};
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
  const brief = item => ({id: item.id, project: item.project, what: item.what, state: item.state, why: item.why, ...(item.ref && {agent: item.ref}), priority: item.priority, ...(item.branch && {branch: item.branch, commit: item.commit}), ...(item.closed && {result: item.closed.why}), ...(item.wait?.for.length && {waitsFor: item.wait.for}), since: item.stateAt ?? item.at, lastSign: item.lastAt && new Date(item.lastAt).toISOString()});

  /** The agent that is to get a word: its latest piece of work, wherever that stands. */
  const workOf = (ref, asker) => Object.values(state.items).filter(i => i.ref === ref && (i.from ?? MAIN.id) === asker.id).sort((a, b) => b.partAt - a.partAt)[0];

  /**
   * An order that waits: a word to an agent (`to`, `text`), a new agent (`order`, as the `task` tool takes it), or work nobody
   * is on yet.
   */
  /** An order without a model gets the advised one, with its reason, so that nobody is asked about it again. */
  const withModel = async (what, call) => {
    const one = call?.tasks?.[0];
    if (!choose || !one?.task || one.model) return call;
    const advice = await choose({title: what, text: one.task}).catch(() => null);
    return advice?.model ? {...call, tasks: [{...one, model: advice.model, task: `${one.task}\n\nModel reason: ${advice.why}`}]} : call;
  };

  const add = async ({order: asked, ...request}, asker) => addOne({...request, order: await withModel(request.what, asked)}, asker);
  const addOne = ({what, project, to, text, order: call, for: waits = [], why, priority = 'normal', release}, asker = MAIN) => inTurn(async () => {
    checkPriority(priority);
    if (!covers(asker, project)) throw new Error(outside(asker, `"${project ?? 'Work without a project'}"`));
    const list = checkWaits(waits);
    if (Boolean(to) !== Boolean(text)) throw new Error('A word to an agent needs both "to" and "text"');
    if (to && call) throw new Error('Give either "to" and "text", or "order"');
    if (call && !(Array.isArray(call.tasks) && call.tasks.length === 1 && call.tasks[0].task)) throw new Error('"order" is what the `task` tool takes, with one entry in "tasks"; add several one by one');
    const time = now();
    const named = {what: words(what, 'what', 160), project: words(project, 'project', 40)};
    const own = to ? workOf(to, asker) : null;
    if (to && !own) throw new Error(`No agent called ${to} is on the work list`);
    // A word to one that is still at work, or that waits for it, belongs to that work.
    const same = own && !DONE.has(own.state) && !own.wait && (own.state === 'running' || own.state === 'slot' || own.go);
    const id = same ? own.id : `w-${randomUUID().replaceAll('-', '').slice(0, 6)}`;
    if (same) checkWaits(list, id);
    const item = same ? own : (state.items[id] = {id, ...(!isMain(asker) && {lead: asker.id}), ...(own?.from && {from: own.from}), kind: to ? 'message' : call ? 'agent' : 'note', at: time, partAt: time, lastAt: time, set: named, ...named, model: call?.tasks[0].model ?? own?.model ?? '', ...(to && {ref: to, file: own.file, session: own.session})});
    item.priority = priority;
    if (release) item.release = true;
    // Work nobody is on has nothing to hand on: it only waits.
    item.wait = {at: time, for: to || call ? list : [...new Set([...list, 'lead'])], ...(text && {text: String(text).trim().slice(0, 12_000)}), ...(call && {order: call}), ...(!to && !call && {why: why ? words(why, 'why', 160) : 'Nobody is on it yet'})};
    await look();
    return cleanFor(asker, brief(item));
  });

  /** `id` may be several, to close what one answer to the owner has settled. */
  const set = ({id, ...request}, asker) => (Array.isArray(id) ? id.reduce((before, one) => before.then(async done => [...done, await setOne({id: one, ...request}, asker)]), Promise.resolve([])) : setOne({id, ...request}, asker));
  const setOne = ({id, state: to, why, what, project, priority, branch, release, for: waits}, asker = MAIN) => inTurn(async () => {
    const item = get(id);
    if (!acts(asker, item)) throw new Error(outside(asker, `${id} (${item.project})`));
    if (project !== undefined && !covers(asker, project)) throw new Error(outside(asker, `"${project}"`));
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
    return cleanFor(asker, brief(item));
  });

  /** What the lead's program is to send to an agent now. */
  const due = ({from}) => inTurn(async () => {
    const time = now();
    polledAt.set(from, time);
    const ready = Object.values(state.items).filter(i => i.wait?.dueAt && i.wait.text && i.ref && i.session === from && !i.wait.toldAt && (i.wait.tries ?? 0) < 2 && !(time - (i.wait.takenAt ?? 0) < SENDING)).sort(order);
    const out = [];
    // The last look is some seconds old, and a release may have begun since.
    const around = ready.length ? await world() : null;
    for (const item of ready) {
      if (item.state === 'broke' || requests.pressing(item) === PUT_OFF || blockedBy(item, around)) continue;
      if (item.wait.takenAt) {
        // Taken before and never confirmed: it may have arrived all the same.
        const seen = await readFile(agentRecord(item), 'utf8').then(t => t.includes(`(${item.id})`), () => false);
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

  const sent = ({id, ok, why, from}) => inTurn(async () => {
    const item = state.items[id];
    if (!item?.wait || item.session !== from) return {};
    if (ok) {
      delete item.wait;
      Object.assign(item, {partAt: now(), lastAt: now(), ended: undefined, used: undefined, state: 'running', why: 'It was just told to go on'});
    } else {
      console.error(`Work list: ${id} could not be sent: ${flat(why).slice(0, 200)}`);
      Object.assign(item.wait, {tries: 2, takenAt: undefined});
    }
    return {};
  });

  /** What leads were just let start, until their records show it: two may order the same within seconds. */
  let claims = [];
  /** Open work of another lead that a new order names: the same words, or its branch, ticket, question or number. */
  const takenBy = (texts, asker) => {
    // The reason for the model is put behind an order later.
    const bare = text => flat(text.split(/\n+Model reason:/)[0]);
    const time = now();
    claims = claims.filter(c => time - c.at < SILENT_START);
    const [its, others] = [true, false].map(own => Object.values(state.items).filter(i => !DONE.has(i.state) && (ownerNow(i).id === asker.id) === own));
    const namesOf = i => [i.id, i.branch, ...(i.branches ?? []), ...keysIn(i.what), ...(i.wait?.for ?? [])];
    // What it has itself it may go on with, whoever else speaks of it.
    const mine = new Set(its.flatMap(namesOf));
    for (const text of texts) {
      const keys = new Set(keysIn(text).filter(k => !mine.has(k)));
      const besides = new Set([...text.matchAll(/\bbeside (w-[0-9a-f]{6})\b/g)].map(m => m[1]));
      const plain = bare(text);
      const item = others.find(i => !besides.has(i.id) && (namesOf(i).some(k => keys.has(k)) || (plain && [i.parts?.[0]?.text, i.wait?.order?.tasks[0].task].some(t => t && bare(t) === plain))));
      if (item) return {lead: ownerNow(item), what: sees(asker, item) ? cleanFor(asker, about(item)) : 'work that is not for you to read', id: item.id};
      const claim = claims.find(c => c.lead.id !== asker.id && ((plain && c.plain === plain) || c.keys.some(k => keys.has(k) && !besides.has(k))));
      if (claim) return {lead: claim.lead, what: 'something it ordered just now'};
    }
    claims.push(...texts.map(text => ({lead: asker, at: time, plain: bare(text), keys: /\bbeside w-/.test(text) ? [] : keysIn(text)})));
    return null;
  };

  /** Whether new agents may start now, or what they wait for. `texts` are their orders. */
  const may = async ({models = [], texts = []}, asker) => {
    if (asker && leads().length > 1) {
      const taken = await inTurn(async () => {
        await look();
        return takenBy(texts, asker);
      });
      if (taken) {
        const name = isMain(taken.lead) ? 'main' : taken.lead.name;
        return {wait: `The ${name} lead is on this already: ${taken.what}${taken.id ? ` (${taken.id})` : ''}. Nothing was started. Take it over with \`huskyline leadHand '{"to":"${asker.name}","id":"${taken.id ?? 'w-…'}"}'\` or leave it to that lead${taken.id ? `. If your order only stands beside it, write "beside ${taken.id}" in it` : ''}`};
      }
    }
    const [limits, mac] = await Promise.all([plans(), room().catch(() => ({critical: false}))]);
    if (mac.critical) return {wait: `${KEPT}: memory or disk on the Mac is critically short. It is on the work list, and you hear of it when it can start [for mac]`};
    const plan = models.map(planOf).find(p => p && limits[p] && !limits[p].free);
    if (!plan) return {go: true};
    return {wait: `${KEPT}: ${PLANS[plan]} is used up${limits[plan].until ? ` until ${clockAt(limits[plan].until)}` : ''}. It is on the work list, and you hear of it when it can start; or order it now on another maker's model [for ${plan}]`};
  };

  const sections = asker => {
    const all = Object.values(state.items).filter(i => !asker || isMain(asker) || acts(asker, i)).sort(order);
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
  /** Several leads: whose it is, for the one that sees all of it. */
  const whose = (item, asker) => {
    const owner = ownerNow(item);
    return isMain(owner) || owner.id === asker?.id ? '' : ` (${owner.name} lead)`;
  };
  const line = asker => item => `- ${item.id} ${item.project}${whose(item, asker)}: ${sentence(cleanFor(asker, item.what))}${item.priority === 'urgent' ? ' URGENT.' : ''}${item.ref ? ` ${item.ref}.` : ''}${item.branch && item.branch !== 'none' ? ` ${item.branch}${item.commit ? ` ${item.commit}` : ''}.` : ''} ${sentence(cut(cleanFor(asker, item.why), 160))}`;

  /** The list as the lead reads it. `most` lines per part; the rest is counted. */
  const page = ({most = 40, lead: asker} = {}) => {
    const parts = sections(asker);
    const today = Object.values(state.items).filter(i => (!asker || acts(asker, i)) && i.state === 'done' && now() - (i.stateAt ?? 0) < DAY).length;
    return [
      `${PAGE_TITLE}, ${new Date(now()).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})}`,
      ...requests.lines(asker).map(l => cleanFor(asker, l)),
      ...(parts.length ? parts.flatMap(([title, items]) => ['', `## ${title}`, ...items.slice(0, most).map(line(asker)), ...(items.length > most ? [`- and ${items.length - most} more`] : [])]) : ['Nothing is open.']),
      '',
      `Done in the last 24 hours: ${today}. One in full, with its order, folder and what is done already: \`huskyline work '{"id":"w-…"}'\`.`,
    ].join('\n');
  };

  const one = async (id, asker) => {
    const item = get(id);
    if (asker && !sees(asker, item)) throw new Error(outside(asker, `${id} (${item.project})`));
    const log = item.folder ? await git(item.folder, ['log', '--oneline', '-12', ...(item.base ? [`${item.base}..HEAD`] : [])]).catch(() => '') : '';
    const open = item.session ? (await held([item.session])).has(item.session) : false;
    const from = item.file && item.ref && agentRecord(item);
    const all = {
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
    return cleanFor(asker, all);
  };

  /** The work whose order or last words name this, the newest first, for the owner to read. */
  const naming = name => {
    const plain = withoutNames();
    const named = new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i');
    return Object.values(state.items).filter(i => i.state !== 'dropped' && named.test([i.what, i.words, i.said, ...(i.parts ?? []).map(p => p.text)].join('\n')))
      .sort((a, b) => b.at - a.at).map(i => ({id: i.id, what: sentence(plain(i.what)), state: i.state, why: plain(i.why), words: plain(i.words), titled: named.test(i.what), review: Boolean(i.reviewer)}));
  };

  /** For the owner: plain sentences and no agent names. What waits for them, their lists and their batches come from where they are kept. */
  const view = async ({batches = [], open = [], todos = [], since = Infinity} = {}) => {
    const all = Object.values(state.items).sort(order);
    const plain = withoutNames();
    // It publishes nothing, so it is the lead's own check.
    const isDry = i => Boolean(i.release) && /\bdry.run\b|publishes nothing/i.test(i.what);
    const row = (item, why = item.why) => ({id: item.id, project: item.project, text: sentence(plain(item.what)), state: why ? sentence(cut(plain(why), 160)) : '', since: item.stateAt ?? item.at,
      ...(item.release && item.state === 'broke' && !isDry(item) && {failedRelease: true})});
    const batch = (b, why) => ({id: `batch:${b.name}`, project: b.area, text: sentence(cut(flat(b.items[0]?.text ?? b.name), 140) + (b.items.length > 1 ? ` (and ${b.items.length - 1} more)` : '')), state: why, since: 0});
    const forOwner = all.filter(i => i.state === 'owner');
    const today = new Date(now()).toDateString();
    const ended = all.filter(i => i.state === 'done' && i.stateAt).sort((a, b) => b.stateAt - a.stateAt);
    const done = ended.filter(i => new Date(i.stateAt).toDateString() === today);
    // What the lead gives an agent is written for agents. The owner reads their own request, once however many work on it. Releases and
    // what the lead wrote on the list by hand have words of their own; of all the rest they get the number.
    const forAgents = i => i.kind === 'agent' || i.kind === 'message';
    const {open: going, done: over} = requests.view();
    const asked = new Map([...going, ...over].map(r => [r.id, r]));
    const taken = new Set();
    const named = items => {
      const rows = [];
      let small = 0;
      for (const item of items) {
        const tied = (item.requests ?? []).flatMap(id => asked.get(id) ?? []).filter(r => !r.over);
        const request = tied.find(r => !taken.has(r.id));
        if (request) {
          taken.add(request.id);
          rows.push({...row(item, item.state === 'running' && !item.still ? '' : item.why), text: sentence(request.title), project: request.project});
        } else if (!tied.length && !forAgents(item) && !isDry(item)) rows.push(row(item, item.state === 'running' && !item.still ? '' : item.why));
        else if (!tied.length && item.kind !== 'message') small++;
      }
      return {rows, small};
    };
    const running = named(all.filter(i => i.state === 'running'));
    const waits = named(['broke', 'slot', 'waiting', 'ready', 'review'].flatMap(s => all.filter(i => i.state === s)));
    const finished = after => [
      ...[...asked.values()].filter(r => r.over && r.since > after).map(r => ({id: r.steps.findLast(s => s.work)?.work ?? `request:${r.id}`, project: r.project, text: sentence(r.title), state: r.line, since: r.since})),
      ...ended.filter(i => i.stateAt > after && !forAgents(i) && !i.requests?.length && !isDry(i)).map(i => row(i)),
    ].sort((a, b) => b.since - a.since);
    const told = finished(new Date(now()).setHours(0, 0, 0, 0) - 1).slice(0, 30);
    return {
      now: [...running.rows, ...batches.filter(b => ['building', 'demo'].includes(b.stage)).map(b => batch(b, '')), ...batches.filter(b => b.stage === 'reviewing').map(b => batch(b, 'Being checked.'))],
      waiting: waits.rows,
      needsYou: [
        ...open.map(n => ({id: n.id, need: n.id, project: n.project, text: n.question, state: n.kind === 'approval' ? 'Needs your yes.' : n.kind === 'todo' ? 'For you to do.' : 'A question for you.', since: n.askedAt})),
        // The question itself is on the Needs list and stands above.
        ...forOwner.filter(i => !open.some(n => i.wait?.for.includes(n.id))).map(i => {
          const request = (i.requests ?? []).map(id => asked.get(id)).find(Boolean);
          return {...row(i), ...(request && {text: sentence(request.title), project: request.project})};
        }),
      ],
      done: told,
      // Since they last looked, which may be days ago.
      doneSince: finished(since).slice(0, 100),
      more: {done: done.filter(i => i.kind === 'agent' && !i.requests?.length).length, now: running.small, waiting: waits.small},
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
    add, set, due, sent, may, hand, handOver,
    /** What the owner asked for: written down and changed by a lead, moved by themselves, and shown to them. */
    request: ({from, ...request}, asker = MAIN) => inTurn(async () => {
      await gather();
      const done = requests.record(request, asker, from);
      await look();
      return done;
    }),
    requestSet: (request, asker = MAIN) => inTurn(async () => {
      // What they said a moment ago may be named in it.
      await gather();
      const done = requests.change(request, asker);
      await look();
      return done;
    }),
    /** Not in turn: it goes into the lead's next message, which must not wait for a long look. */
    forgotten: lead => (asked ? requests.forgotten(lead) : ''),
    requests: asker => reading(() => cleanFor(asker, requests.view(asker))),
    /** Why orders may not go out, as one names no request and no reason for that. */
    unnamed: (texts, asker) => reading(() => cleanFor(asker, requests.unnamed(texts, asker))),
    /** When what is being looked at now of the requests' code is known. */
    measured: () => measuring,
    /** The code behind each request, for what a release answers: [{id, title, project, repo, commit}]. Work without a commit is missing. */
    requested: () => reading(() => requests.requested()),
    /** The owner's words as they typed them in a chat, for what is written down beside the requests. */
    said: ({message, words}, asker, from) => inTurn(async () => {
      await gather();
      return requests.quoted(message === undefined || words === undefined ? message ?? (words === undefined ? undefined : {words}) : {id: message, words}, from, asker);
    }),
    /** Where what is written about a request does not agree with what was found. */
    disagreements: given => reading(() => requests.disagreements(given)),
    ideaRequests: () => reading(() => requests.ofIdeas()),
    requestStop: ids => inTurn(() => requests.stop(ids)),
    requestAdd: request => inTurn(() => requests.add(request).id),
    /** All they said Go to at something shown, as it is now. */
    requestFromShow: given => inTurn(() => requests.fromShow(given)),
    requestTaps: Object.fromEntries(Object.entries(requests.taps).map(([name, tap]) => [name, request => inTurn(() => tap(request))])),
    page: options => inTurn(() => page(options)),
    one: ({id}, asker) => inTurn(() => one(id, asker)),
    view: given => inTurn(() => view(given)),
    broke: ({lead: asker} = {}) => inTurn(() => Object.values(state.items).filter(i => i.state === 'broke' && (!asker || ownerNow(i).id === asker.id)).map(brief)),
    /** For `now`, only when something is there: what broke off, and what came back and was never used. */
    counts: () => inTurn(() => {
      const count = test => Object.values(state.items).filter(test).length;
      return {brokeOff: count(i => i.state === 'broke'), resultsNotUsed: count(i => i.unused && i.state === 'review'), waiting: count(i => i.state === 'waiting' || i.state === 'owner')};
    }),
    /** Whether an agent waits for a word, for the owner or for its turn on the Mac. Not in turn, as only what is known is asked. */
    waits: ({ref, chat}) => {
      const [last] = Object.values(state?.items ?? {}).filter(i => i.ref === ref && i.session === chat).sort((a, b) => b.partAt - a.partAt);
      return Boolean(last && !DONE.has(last.state) && (last.wait || last.go || ['owner', 'slot', 'waiting'].includes(last.state)));
    },
    naming: name => inTurn(() => naming(name)),
    /** One piece as it is known now, not in turn: the Needs list asks, which each look here reads itself. */
    glance: id => (item => item && {state: item.state, agent: item.ref})(state?.items?.[id]),
    items: () => inTurn(() => Object.values(state.items).map(brief)),
    /** How agents' jobs ended, for what is learned about the models. One the owner stopped or that was never needed says nothing. */
    outcomes: () => inTurn(() =>
      Object.values(state.items).flatMap(i => {
        if (i.kind !== 'agent' || !(i.ran || i.model)) return [];
        const failed = i.state === 'broke' || (i.state === 'dropped' && (i.ended?.status === 'failed' || (i.why ?? '').startsWith(`${OWNER} dropped it`)));
        if (!failed && i.state !== 'done') return [];
        return [{id: i.id, what: i.what, model: i.ran ?? i.model.split(':')[0], failed, tries: i.parts?.length ?? 1, minutes: Math.max(0, Math.round(((i.ended?.at ?? i.lastAt) - i.at) / MINUTE)), tokens: i.tokens}];
      })),
    /** For the night shift: these, and what was ordered as work for when there is room, between two moments. */
    results: ({ids = [], since = Infinity, until = Infinity}) => inTurn(() =>
      Object.values(state.items)
        .filter(i => ids.includes(i.id) || (i.priority === 'room' && i.at >= since && i.at < until))
        .map(i => ({
          ...brief(i), repo: i.repo, words: i.words, landed: i.landed,
          // Made by this work, or given to it by the lead, and no other open work is on it: a branch it only names is not its own.
          ownBranch: Boolean(i.branch && (i.branches?.includes(i.branch) || i.set?.branch === i.branch)
            && !Object.values(state.items).some(o => o !== i && o.branch === i.branch && !DONE.has(o.state))),
        }))),
  };
};

export const PAGE_TITLE = '# Work';
