import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {link, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {connect, disconnect, readAccounts} from './accounts.mjs';
import {askModel, NotConnected, openConnectors, privateFolder} from './claude.mjs';
import {openBudget} from './budget.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {handOne, handOver, takeBack} from './handover.mjs';
import {guarded} from './guard.mjs';
import {DAY, idOf, makeInbox} from './inbox.mjs';
import {hasSignIn} from './routes.mjs';
import {likeness, matchItems, prepare, readTalks, SAME, touches} from './sync-read.mjs';
import {SOURCES} from './sync-sources.mjs';
import {add, FROM_MESSAGE} from './todos.mjs';
import {CONFIG, DATA_DIR} from './util.mjs';

const OLD_ASK = 7 * DAY;
/** What was said about a finished thing days ago was most likely said before it was finished. */
const OLD_AGAIN = 2 * DAY;
const INSIDE_TALK = 5 * DAY;
const KEEP_DONE = 60 * DAY;
const KEEP_RUNS = 60;
const OLD = 'It is over a week old. Still open?';
const QUARTER = 15 * 60_000;
/** A result nobody fetched is not handed out as new after this. */
const FRESH = 10 * 60_000;
const RANK = {high: 0, normal: 1, low: 2};
/** What catching up leaves of a run for comparing what was found with the lists: money, and a part of the time. */
const FOR_COMPARING = {dollars: 0.06, time: 0.15};

const empty = () => ({sources: {}, items: [], integrations: {}, poked: {}, outcomes: {}, runs: [], lastRun: null});
const DEFAULTS = {firstDays: 14, pokeAfterWorkingDays: 3, limitMinutes: 15, maxNewTodos: 8, maxNeedsPerDay: 5, maxAsidesPerDay: 3, maxDollars: {run: 0.5, day: 1}, model: 'haiku', me: {names: [], addresses: [], about: ''}, sources: [], integrations: []};

export const keyOf = s => [s.type, s.address ?? s.name].filter(Boolean).join(':');
export const syncSettings = (file = CONFIG) => {
  const settings = {...DEFAULTS, ...JSON.parse(readFileSync(file, 'utf8')).sync};
  // A source that is switched off is not read, not even looked at.
  const on = settings.sources.filter(s => !s.off);
  return {
    ...settings,
    off: settings.sources.filter(s => s.off).map(s => SOURCES[s.type].label(s)),
    offKeys: settings.sources.filter(s => s.off).map(keyOf),
    sources: on.map(s => ({...s, key: keyOf(s), label: SOURCES[s.type].label(s)})),
    integrations: settings.integrations.map(i => ({people: [], match: [], ...i})),
  };
};

const labelsOf = settings => Object.fromEntries(settings.sources.map(s => [s.key, s.label]));
const shortDay = at => new Date(at).toLocaleDateString('en-US', {month: 'short', day: 'numeric'});
/** One line for the list, with where it came from. */
export const todoText = (given, labels, {numbered = true} = {}) => {
  const item = guarded(given);
  const ref = item.refs.at(-1);
  // A ticket whose number is on the list already, ticked for example, is named in the words instead.
  const ticket = !numbered && item.ticket && !item.what.includes(`#${item.ticket}`) ? `#${item.ticket}` : '';
  const from = [ticket, item.who, labels[ref.source]?.replace(/ \S+@\S+$/, ''), shortDay(ref.at)].filter(Boolean).join(', ');
  return `${item.what}${item.by ? `, by ${shortDay(Date.parse(`${item.by}T12:00:00`))}` : ''} (${FROM_MESSAGE}${from})`;
};

/** The words of a todo without the source this program put behind them, so they compare with what a message says. */
const bare = text => text.replace(/ \([^()]*, [A-Z][a-z]{2} \d{1,2}\)$/, '').replace(/, by [A-Z][a-z]{2} \d{1,2}$/, '');

/** Noted before and after, so a run that is broken off halfway neither loses the todo nor adds it twice. */
const putOnList = async (item, project, {todos, addTodo, labels, save}) => {
  if (item.todo) return; // Done by a run that was broken off right after
  const numbered = !(await todos()).find(l => l.area === project)?.numbers?.includes(item.ticket);
  const text = todoText(item, labels, {numbered});
  item.adding = {project, text};
  await save();
  try {
    const {number} = await addTodo({project, text, ticket: numbered ? item.ticket : null});
    Object.assign(item, {place: 'todo', project, todo: {area: project, number: number ?? null, text}});
    delete item.doubt;
  } catch (error) {
    Object.assign(item, {place: 'check', doubt: `It could not be put on the ${project} list: ${error.message}`});
  }
  delete item.adding;
  await save();
};
/** What an earlier run was adding when it was broken off. */
const finishAdds = async (state, {todos, ...rest}) => {
  for (const item of state.items.filter(i => i.adding)) {
    const {project, text} = item.adding;
    const line = (await todos()).find(l => l.area === project)?.items.find(i => i.text === text);
    if (!line) {
      await putOnList(item, project, {todos, ...rest});
      continue;
    }
    Object.assign(item, {place: 'todo', project, todo: {area: project, number: line.number, text}});
    delete item.adding;
    delete item.doubt;
    await rest.save();
  }
};

const sameMeeting = (a, b) => Math.abs(Date.parse(a.start) - Date.parse(b.start)) < QUARTER && Boolean(a.allDay) === Boolean(b.allDay);
const addRef = (item, ref) => {
  if (!item.refs.some(r => r.id === ref.id)) item.refs.push(ref);
  item.refs.splice(0, Math.max(0, item.refs.length - 5));
  item.lastAt = Math.max(item.lastAt ?? 0, ref.at);
};

const newItem = ({ref, sure, ...item}) => ({id: idOf(item.kind, ref.id, item.what), ...item, refs: [ref], at: ref.at, lastAt: ref.at});

/** Meetings from a calendar are taken as they stand now: one that was moved or cancelled there changes here too. */
const takeMeetings = (state, meetings, source, now) => {
  const before = state.items.filter(i => i.event?.startsWith(`${source}|`));
  state.items = state.items.filter(i => !before.includes(i));
  for (const {source: from, ref, url, ...m} of meetings) {
    const event = `${from}|${ref}`;
    const twin = state.items.find(i => i.kind === 'meeting' && sameMeeting(i, m) && (i.event ? likeness(i.what, m.what) >= SAME : true));
    if (twin?.event) continue;
    if (twin) state.items.splice(state.items.indexOf(twin), 1);
    const old = before.find(i => i.event === event) ?? twin;
    const at = old?.at ?? now;
    state.items.push({id: old?.id ?? idOf('meeting', event), kind: 'meeting', ...m, event, at, lastAt: at, refs: [...(old?.refs.filter(r => r.id !== event) ?? []), {source: from, id: event, at, url}]});
  }
};

/** Why an ask may not go on a list by itself, or null when it is clear enough. */
const doubtOf = (item, {compared, now}) =>
  item.doubt ?? (!compared ? 'It could not be compared with your lists' : !item.project ? 'Which project is this for?' : !item.sure ? 'Is this really something for you?' : item.priority === 'low' ? 'Worth putting on a list?' : now - item.ref.at > OLD_ASK ? OLD : null);

/**
 * Puts what was found together with what is known: the same thing is never there twice, whatever source it came from.
 * Changes `state` and returns what should go on the todo lists. It never changes a todo that is there.
 */
export const merge = async (state, {items, integrations, meetings, shipped = []}, {todos, settings, ask, now}) => {
  for (const {source, list} of meetings) takeMeetings(state, list, source, now);
  for (const move of integrations.toSorted((a, b) => a.at - b.at)) {
    const old = state.integrations[move.name];
    const contactAt = Math.max(old?.contactAt ?? 0, move.contactAt ?? 0) || null;
    const {name, ...facts} = move;
    // What the partner wrote, or the owner noted, says more than talk about it inside the company.
    const newer = move.at >= old?.at + (old?.direct && !move.direct ? INSIDE_TALK : 0);
    state.integrations[name] = !old?.state || newer ? {...facts, contactAt} : {...old, contactAt};
  }

  const looksDone = (line, item) => {
    const about = line.item?.id ?? line.todo.text;
    if (!state.items.some(i => i.kind === 'finished' && i.about === about)) state.items.push({...item, what: line.todo?.text ?? line.text, why: item.what, about, ...(line.todo && {todo: line.todo, project: line.todo.area})});
  };
  const lines = todos.flatMap(l => l.items.map(i => ({todo: {area: l.area, number: i.number, text: i.text}, tickets: l.ticketNumbers, done: i.done, text: bare(i.text)})));
  for (const {source, ticket, ...ref} of shipped) {
    const line = lines.find(l => l.tickets && l.todo.number === ticket && !l.done);
    if (line) looksDone(line, newItem({kind: 'finished', what: `Ticket #${ticket} is ticked off in Slack`, who: '', ref: {source, ...ref}}));
  }
  const openLines = lines.filter(l => !l.done);
  let pending = [];
  for (const raw of items) {
    const found = guarded(raw).forProgram ? {...raw, forProgram: true} : raw;
    if (state.items.some(i => i.refs.some(r => r.id === found.ref.id) && i.kind === found.kind && (likeness(i.what, found.what) >= 0.5 || found.kind === 'meeting'))) continue;
    // Kept apart: it neither joins what is there already nor changes it.
    if (found.forProgram && found.kind !== 'meeting') {
      state.items.push({...newItem(found), place: 'check'});
      continue;
    }
    if (found.distrusted && found.kind !== 'meeting') {
      // Said again in the same words it is nothing new. A ticket number alone does not make it the same.
      const same = state.items.find(i => i.kind === 'ask' && !i.closed && likeness(i.what, found.what) >= SAME);
      if (same) addRef(same, found.ref);
      else if (!openLines.some(l => likeness(l.text, found.what) >= SAME)) state.items.push({...newItem(found), place: 'check'});
      continue;
    }
    if (found.kind !== 'meeting') {
      pending.push(found);
      continue;
    }
    const twin = !found.forProgram && state.items.find(i => i.kind === 'meeting' && !i.forProgram && sameMeeting(i, found));
    if (twin) addRef(twin, found.ref);
    else state.items.push(newItem(found));
  }

  // What was finished comes last, so it can also close something asked in the same run.
  pending = [...pending.filter(i => i.kind !== 'finished'), ...pending.filter(i => i.kind === 'finished')];
  const known = [...lines.filter(l => !l.done), ...state.items.filter(i => ['ask', 'waiting'].includes(i.kind) && !i.todo && !i.closed && !i.forProgram).map(item => ({item, text: item.what}))];
  let compared = true;
  const pairs = await matchItems(pending, known, ask).catch(() => {
    compared = false;
    return new Map();
  });
  const add = [];
  const placed = [];
  for (const [n, found] of pending.entries()) {
    const ofTicket = found.ticket ? lines.filter(l => l.tickets && (l.todo.number === found.ticket || new RegExp(`#${found.ticket}\\b`).test(l.todo.text))) : [];
    const byTicket = ofTicket.find(l => !l.done) ?? ofTicket[0];
    const alike = () => [...known, ...lines.filter(l => l.done)].find(k => likeness(k.text, found.what) >= SAME);
    const pair = pairs.get(n);
    const earlier = placed.findIndex((p, m) => p && (pair?.item === m || (p.kind === found.kind && likeness(p.what, found.what) >= SAME)));
    const match = byTicket || pair?.known || (earlier < 0 && alike()) || null;
    if (found.kind === 'finished') {
      placed.push(null);
      const asked = placed[pair?.item];
      if (asked && !asked.todo && asked.lastAt <= found.ref.at) asked.closed = now;
      else if (match?.item?.kind === 'waiting') match.item.closed = now;
      else if (match && !match.done) looksDone(match, newItem(found));
      continue;
    }
    const twin = earlier >= 0 ? placed[earlier] : match?.item ?? (match && !match.done && state.items.find(i => i.kind === 'ask' && !i.closed && i.todo && bare(i.todo.text) === match.text));
    if (twin && (twin.kind === found.kind || earlier >= 0)) {
      addRef(twin, found.ref);
      twin.by ??= found.by;
      if (RANK[found.priority] < RANK[twin.priority]) twin.priority = found.priority;
      placed.push(twin);
      continue;
    }
    const item = newItem(found);
    placed.push(item);
    state.items.push(item);
    if (item.kind !== 'ask') continue;
    if (match?.todo && !match.done) {
      Object.assign(item, {place: 'todo', todo: match.todo});
      continue;
    }
    const again = match?.done || found.solved;
    const doubt = again ? 'You ticked this off before. Asked again?' : doubtOf(found, {compared, now});
    if (doubt) Object.assign(item, {place: 'check', doubt, ...(now - found.ref.at > (again ? OLD_AGAIN : OLD_ASK) && {old: true})});
    else add.push(item);
  }
  add.splice(0, add.length, ...add.filter(i => !i.closed));
  add.sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.at - b.at);
  // A flood of messages must not become a flood of todos.
  for (const item of add.splice(settings.maxNewTodos)) Object.assign(item, {place: 'check', doubt: 'There were many new ones at once. Put it on the list?'});
  return add;
};

/** Somebody wrote or got a message at a partner's address: that is contact, whatever a model makes of it. */
const noteContacts = (state, conversations, integrations) => {
  for (const c of conversations.filter(c => !c.notes)) {
    for (const integration of integrations) {
      const {name} = integration;
      const at = Math.max(0, ...c.messages.filter(m => touches(m, integration)).map(m => m.at));
      if (at) state.integrations[name] = {at: 0, ...state.integrations[name], contactAt: Math.max(at, state.integrations[name]?.contactAt ?? 0)};
    }
    // A reply in the same talk is a reply, even when it settles nothing.
    const last = Math.max(0, ...c.messages.filter(m => !m.me).map(m => m.at));
    for (const item of state.items.filter(i => i.kind === 'waiting' && i.refs.some(r => r.talk === c.id))) item.lastAt = Math.max(item.lastAt, last);
  }
};

const domainsOf = settings => settings.integrations.flatMap(i => i.match.filter(m => m.includes('.')));
/** Nothing stays of a source that was switched off, and a finished thing is not kept for its sake. */
const forget = (state, keys) => {
  for (const key of keys) delete state.sources[key];
  for (const item of state.items) item.refs = item.refs.filter(r => !keys.includes(r.source));
  state.items = state.items.filter(i => i.refs.length);
};

const addUsage = (sum, u) => Object.fromEntries(Object.keys(sum).map(k => [k, sum[k] + u[k]]));
const NOTHING = {runs: 0, input: 0, output: 0, dollars: 0};

/**
 * One run over every source. Each is read and understood on its own; its marker moves only when both worked, so what
 * was missed is read next time and is shown as not checked until then.
 */
export const runSync = async ({folder, settings, todos, dryRun = false, addTodo, now = Date.now(), sources = SOURCES, model = askModel, onSave = () => {}}) => {
  await privateFolder(folder);
  // Left behind only when a run was killed halfway; it may hold message text.
  await Promise.all((await readdir(folder)).filter(f => f.startsWith('fetch-')).map(f => rm(join(folder, f), {recursive: true, force: true})));
  const stateFile = join(folder, 'state.json');
  const [state, lists] = await Promise.all([readJsonFile(stateFile, null).then(s => s ?? empty()), todos()]);
  forget(state, settings.offKeys ?? []);
  const labels = labelsOf(settings);
  const save = async () => {
    await writePrivate(stateFile, state);
    await onSave(state);
  };
  if (!dryRun) await finishAdds(state, {todos, addTodo, labels, save});
  const end = Date.now() + settings.limitMinutes * 60_000;
  const left = () => {
    const ms = end - Date.now();
    if (ms <= 0) throw new Error('The time limit of this run was reached');
    return ms;
  };
  const usage = {reading: NOTHING, sorting: NOTHING};
  const budget = await openBudget({folder, limits: settings.maxDollars, now});
  const spend = kind => (work, options) => budget(async dollars => {
    const answer = await work(dollars);
    usage[kind] = addUsage(usage[kind], answer.usage);
    return answer;
  }, options);
  const ask = async (question, options) => {
    const {text} = await spend('sorting')(dollars => model({...question, model: settings.model, timeout: Math.min(left(), 240_000), dollars}), options);
    return text;
  };
  const askWhileCatchingUp = question => {
    if (left() < settings.limitMinutes * 60_000 * FOR_COMPARING.time) throw new Error('The time limit of this run was reached');
    return ask(question, {keep: FOR_COMPARING.dollars});
  };
  const connectors = openConnectors({folder, model: settings.model, left, spend: spend('reading')});
  const accounts = await readAccounts(folder);
  const about = {names: settings.me.names, about: settings.me.about, projects: lists.map(l => l.area), integrations: settings.integrations};

  const domains = domainsOf(settings);
  const others = [];
  const readSource = async source => {
    const before = state.sources[source.key] ?? {};
    const {fetch, resumes} = sources[source.type];
    try {
      const got = await fetch({
        settings: source, marker: before.marker, since: before.marker?.since ?? (before.marker?.at ? before.marker.at - 120_000 : now - settings.firstDays * DAY), now,
        mine: settings.me.addresses, partners: domains, accounts, connectors, left, background: true,
      });
      const {talks: safe, hidden, reported} = prepare(got.conversations.map(c => ({...c, source: source.key, project: source.project, ticketChannel: Boolean(source.tickets)})));
      // What can go on next time comes last, so that it never takes the money from what cannot.
      if (resumes) await Promise.all(others);
      const found = await readTalks(safe, {ask: resumes ? askWhileCatchingUp : ask, about, now, resumes});
      found.items.push(...reported);
      const {marker, behind} = got.finish?.(found.unread) ?? got;
      const day = new Date(now).toLocaleDateString('en-CA');
      const messages = hidden + (before.hidden?.day === day ? before.hidden.messages : 0);
      return {source, found, conversations: safe, meetings: got.meetings, shipped: got.shipped, state: {marker, okAt: now, triedAt: now, hidden: {day, messages}, ...(got.via && {via: got.via}), ...(got.skipped && {skipped: got.skipped}), ...(behind && {behind})},
        line: {source: source.label, checked: true, ...(got.via && {via: got.via}), ...(got.skipped && {notOpened: got.skipped}), ...(behind && {leftForNextRun: behind}), talks: safe.length, messages: safe.reduce((n, c) => n + c.messages.filter(m => !m.old).length, 0), ...(got.meetings && {events: got.meetings.length}), ...(hidden && {leftOutAsPrivate: hidden}), ...(got.leftOut && {leftOutAsAutomatic: got.leftOut})}};
    } catch (error) {
      const problem = String(error.message).split('\n')[0].slice(0, 240);
      const steps = error instanceof NotConnected ? error.steps : undefined;
      return {source, state: {marker: before.marker, okAt: before.okAt, hidden: before.hidden, triedAt: now, problem, steps}, line: {source: source.label, checked: false, why: problem, ...(steps && {todo: steps})}};
    }
  };
  const jobs = new Map();
  for (const source of settings.sources.filter(s => !sources[s.type].resumes)) others.push(jobs.set(source, readSource(source)).get(source));
  const report = await Promise.all(settings.sources.map(source => jobs.get(source) ?? readSource(source)));
  const good = report.filter(r => r.found);
  for (const r of report) state.sources[r.source.key] = r.state;
  noteContacts(state, good.flatMap(r => r.conversations), settings.integrations);
  const known = new Set(state.items.map(i => i.id));
  const toAdd = await merge(state, {
    items: good.flatMap(r => r.found.items), integrations: good.flatMap(r => r.found.integrations), meetings: good.filter(r => r.meetings).map(r => ({source: r.source.key, list: r.meetings})),
    shipped: good.flatMap(r => (r.shipped ?? []).map(s => ({source: r.source.key, ...s}))),
  }, {todos: lists, settings, ask, now});

  const run = {at: now, seconds: Math.round((Date.now() - (end - settings.limitMinutes * 60_000)) / 1000), usage};
  state.lastRun = now;
  state.runs = [...state.runs, run].slice(-KEEP_RUNS);
  state.items = state.items.filter(i => !(i.closed && now - i.closed > KEEP_DONE) && !(i.kind === 'meeting' && Date.parse(i.end ?? i.start) < now - DAY));
  const added = [];
  // All of them are noted first: the markers move with this, so what is not added now has to be known next time.
  for (const item of toAdd) item.adding = {project: item.project, text: todoText(item, labels)};
  if (!dryRun) await save();
  for (const item of toAdd) {
    const {project, text} = item.adding;
    if (dryRun) Object.assign(item, {place: 'todo', todo: {area: project, number: item.ticket, text}});
    else await putOnList(item, project, {todos, addTodo, labels, save});
    if (item.todo) added.push({list: project, ...(item.todo.number && {number: item.todo.number}), text: item.todo.text, priority: item.priority, why: item.why || undefined, url: item.refs.at(-1).url});
  }
  const fresh = state.items.filter(i => !known.has(i.id));
  // As the lists would be with the new lines on them.
  const after = dryRun ? lists.map(l => ({...l, items: [...l.items, ...toAdd.filter(i => i.project === l.area).map(i => ({text: i.todo.text, number: i.todo.number, done: false}))]})) : await todos();
  return {
    dryRun, sources: report.map(r => r.line), [dryRun ? 'wouldAdd' : 'added']: added,
    new: Object.fromEntries(['ask', 'meeting', 'waiting', 'finished'].map(k => [k, fresh.filter(i => i.kind === k).length])),
    unsure: fresh.filter(i => i.kind === 'ask' && !i.todo).length, inbox: makeInbox({state, todos: after, settings, now, labels, all: dryRun}), run,
  };
};

/**
 * Proves that a source can be read: only counts come back, nothing is stored, and no model reads a word. With Huskyline's
 * own sign-in it only takes a quick look, and adds the chats that the last sync could not open.
 */
export const checkSources = async ({folder, settings, only, now = Date.now(), sources = SOURCES}) => {
  const chosen = settings.sources.filter(s => !only || s.key === only || s.type === only || s.address === only);
  if (!chosen.length) throw new Error(`No source is called "${only}". There are: ${settings.sources.map(s => s.key).join(', ')}`);
  await privateFolder(folder);
  const end = now + settings.limitMinutes * 60_000;
  const left = () => Math.max(1, end - Date.now());
  const [accounts, spend] = [await readAccounts(folder), await openBudget({folder, limits: settings.maxDollars, now})];
  const connectors = openConnectors({folder, model: settings.model, left, spend});
  const state = (await readJsonFile(join(folder, 'state.json'), null)) ?? empty();
  return Promise.all(chosen.map(async source => {
    const given = {settings: source, since: now - DAY, now, mine: settings.me.addresses, accounts, connectors, left};
    try {
      const quick = await sources[source.type].check?.(given);
      if (quick) {
        const notOpened = [...new Set([...(quick.skipped ?? []), ...(state.sources[source.key]?.skipped ?? [])])];
        return {source: source.label, works: true, via: quick.via, ...(notOpened.length && {notOpened}), conversationsLastDay: quick.lastDay};
      }
      const got = await sources[source.type].fetch(given);
      const messages = got.conversations.reduce((n, c) => n + c.messages.filter(m => !m.old).length, 0);
      return {source: source.label, works: true, ...(got.via && {via: got.via}), ...(got.skipped && {notOpened: got.skipped}), ...(got.meetings ? {eventsNextTwoWeeks: got.meetings.length} : {messagesLastDay: messages})};
    } catch (error) {
      return {source: source.label, works: false, why: String(error.message).split('\n')[0].slice(0, 240), ...(error instanceof NotConnected && {todo: error.steps})};
    }
  }));
};

const held = new Map();
/** One at a time on the same files: in this server they wait for each other, another program is refused. */
export const withLock = async (folder, work) => {
  const before = held.get(folder) ?? Promise.resolve();
  const mine = before.then(async () => {
    await privateFolder(folder);
    const file = join(folder, 'lock');
    const own = `${file}.${randomUUID()}`;
    const holder = Number(await readFile(file, 'utf8').catch(() => 0));
    let alive = false;
    try {
      alive = holder > 0 && holder !== process.pid && process.kill(holder, 0);
    } catch {} // That program is gone, so its lock means nothing
    if (alive) throw new Error('It is already running in another program');
    await rm(file, {force: true});
    // Written aside and linked in place, so there is never a lock without a name in it.
    await writeFile(own, String(process.pid), {mode: 0o600});
    try {
      await link(own, file);
    } catch (error) {
      throw error.code === 'EEXIST' ? new Error('It is already running in another program') : error;
    } finally {
      await rm(own, {force: true});
    }
    try {
      return await work();
    } finally {
      await rm(file, {force: true});
    }
  });
  held.set(folder, mine.catch(() => {}));
  return mine;
};

/** What the server offers. `areas` and `readTodos` are its own, so there is one way to read and one way to add. */
export const syncMethods = ({areas, readTodos, backups, needs, folder = join(DATA_DIR, 'sync'), readSettings = syncSettings, runOne = runSync, wait = 240_000}) => {
  const running = new Map();
  let busy = 0;
  const locked = work => {
    busy++;
    return withLock(folder, work).finally(() => busy--);
  };
  const lists = async () => {
    const all = areas();
    // A list that is not there yet is empty; one that cannot be read would make every known todo look new.
    return (await readTodos()).map(l => {
      if (l.problem && existsSync(l.file)) throw new Error(`The ${l.area} list could not be read: ${l.problem}`);
      return {...l, ticketNumbers: all.find(a => a.name === l.area)?.ticketNumbers};
    });
  };
  const addTodo = async ({project, text, ticket}) => {
    const area = areas().find(a => a.name === project && a.todo);
    if (!area) throw new Error(`There is no todo list for "${project}"`);
    if (!existsSync(area.todo)) {
      await mkdir(dirname(area.todo), {recursive: true});
      await writeFile(area.todo, `================ ${area.addTo} ================\n`, {mode: 0o600, flag: 'wx'});
    }
    // Where numbers are ticket numbers, a todo without a ticket gets none.
    return add({file: area.todo, section: area.addTo, text, ...(area.ticketNumbers && {number: ticket ?? null})}, backups);
  };
  const stateFile = join(folder, 'state.json');
  const read = async () => {
    const settings = readSettings();
    const [state, todos] = await Promise.all([readJsonFile(stateFile, null).then(s => s ?? empty()), lists()]);
    return {settings, state, todos, labels: labelsOf(settings), projects: todos.map(l => l.area), needs, now: Date.now()};
  };
  /** Both ways between the inbox and the needs list. Cheap, so it also runs between syncs. */
  const exchange = async () => {
    const all = await read();
    const {state, settings, projects, labels} = all;
    if (!state.lastRun) return;
    const before = JSON.stringify(state);
    const save = () => writePrivate(stateFile, state);
    await finishAdds(state, {todos: lists, addTodo, labels, save});
    await takeBack({state, items: await needs.items(), projects, put: (item, project) => putOnList(item, project, {todos: lists, addTodo, labels, save})});
    if (JSON.stringify(state) !== before) await save();
    await handOver({...all, settings, todos: await lists()});
  };
  const settle = async () => {
    if (!busy) await locked(exchange);
  };
  const start = dryRun => {
    const mine = {done: false};
    mine.work = locked(async () => {
      const result = await runOne({folder, settings: readSettings(), todos: lists, dryRun, addTodo});
      if (dryRun) return result;
      await exchange();
      return result;
    }).finally(() => Object.assign(mine, {done: true, doneAt: Date.now()}));
    running.set(dryRun, mine);
    return mine;
  };
  return {
    /** A long run answers in time for the caller to stay connected; asking again for the same gives the result. */
    sync: async ({dryRun = false} = {}) => {
      const kind = Boolean(dryRun);
      const known = running.get(kind);
      const mine = known && !(known.done && Date.now() - known.doneAt > FRESH) ? known : start(kind);
      let timeout;
      const late = new Promise(done => (timeout = setTimeout(done, wait, null)));
      try {
        const result = await Promise.race([mine.work, late]);
        if (!result) return {running: true, note: 'Still working. Run the same command again for the result.'};
        if (running.get(kind) === mine) running.delete(kind);
        return result;
      } catch (error) {
        if (running.get(kind) === mine) running.delete(kind);
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    },
    syncCheck: async ({source} = {}) => {
      const settings = readSettings();
      const accounts = await readAccounts(folder);
      const check = () => checkSources({folder, settings, only: source});
      // Only the connectors of a Claude account share files and money with a sync, so only those wait for it.
      return settings.sources.some(s => s.viaClaude && !hasSignIn(s, accounts)) ? locked(check) : check();
    },
    inbox: async ({all = false} = {}) => {
      const [given, items] = await Promise.all([read(), needs.items()]);
      const handed = new Set(items.filter(i => i.status === 'open').map(i => i.source.about));
      return makeInbox({...given, handed, all});
    },
    /** For when the owner or the lead wants to deal with something that is only counted. */
    inboxAsk: ({id}) => locked(async () => handOne(id, await read())),
    /** Signs Huskyline itself in to a service, to read only. The owner runs these. */
    syncConnect: async params => connect(await privateFolder(folder), params),
    syncDisconnect: params => disconnect(folder, params),
    settle,
  };
};
