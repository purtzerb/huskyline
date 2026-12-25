import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {link, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {connect, disconnect, readAccounts} from './accounts.mjs';
import {isStopped, Stopped} from './connected.mjs';
import {askModel, NotConnected, openConnectors, privateFolder} from './claude.mjs';
import {openBudget} from './budget.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {handOne, handOver, takeBack} from './handover.mjs';
import {guarded} from './guard.mjs';
import {DAY, idOf, makeInbox, monthDay as shortDay, standing, todoOf} from './inbox.mjs';
import {hasSignIn} from './routes.mjs';
import {likeness, matchItems, prepare, readTalks, SAME, touches} from './sync-read.mjs';
import {SOURCES} from './sync-sources.mjs';
import {checkAll, closeSettled, forgetChecks, mattersOf, messageBehind, reopenUnticked} from './settled.mjs';
import {lookAround} from './settled-look.mjs';
import {add, change, FROM_MESSAGE, readList} from './todos.mjs';
import {CONFIG, DATA_DIR, OWNER} from './util.mjs';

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
/** What stands on the needs list is looked at again this often, and after a failure not sooner than that. */
const LOOK_AGAIN = 10 * 60_000;
/** The lead asks for the list to tell the owner: then a look may not be older than this. */
const JUST_NOW = 2 * 60_000;
/** So long all looks of one round outside a sync may take together. */
const LOOK_TIME = 120_000;
const NOT_CLEAR = 'It is not clear yet whether it is settled';
/** After this many failures of the better model, each in another sync, the lead looks without it. */
const HARD_TRIES = 2;
/** So many unclear ones a day are looked at harder, and then given to the lead, when they would be the owner's next. */
const HARD_LOOKS = 5;
const RANK = {high: 0, normal: 1, low: 2};
/** What catching up leaves of a run for comparing what was found with the lists: money, and a part of the time. */
const FOR_COMPARING = {dollars: 0.06, time: 0.15};

const empty = () => ({sources: {}, items: [], checks: {}, integrations: {}, poked: {}, outcomes: {}, runs: [], lastRun: null});
const DEFAULTS = {firstDays: 14, pokeAfterWorkingDays: 3, limitMinutes: 15, maxNewTodos: 8, maxNeedsPerDay: 5, maxAsidesPerDay: 3, maxDollars: {run: 0.5, day: 1}, model: 'haiku', hardModel: 'sonnet', hardDollars: 0.5, sources: [], integrations: []};

export const keyOf = s => [s.type, s.address ?? s.name].filter(Boolean).join(':');
export const syncSettings = (file = CONFIG, folder = DATA_DIR) => {
  const settings = {...DEFAULTS, ...JSON.parse(readFileSync(file, 'utf8')).sync};
  // What was stopped with a tap counts like what the settings switch off.
  const stopped = settings.sources.filter(s => !s.off && isStopped(keyOf(s), folder));
  // A source that is switched off is not read, not even looked at.
  const on = settings.sources.filter(s => !s.off && !stopped.includes(s));
  return {
    ...settings,
    off: settings.sources.filter(s => s.off || stopped.includes(s)).map(s => SOURCES[s.type].label(s)),
    offKeys: settings.sources.filter(s => s.off).map(keyOf),
    stoppedKeys: stopped.map(keyOf),
    sources: on.map(s => ({...s, key: keyOf(s), label: SOURCES[s.type].label(s)})),
    integrations: settings.integrations.map(i => ({people: [], match: [], ...i})),
  };
};

const labelsOf = settings => Object.fromEntries(settings.sources.map(s => [s.key, s.label]));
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

/**
 * Ticks the lines of what was settled, with the proof below them. Only a line Huskyline itself wrote; when a thing stands
 * for a todo in the owner's own words, that is only shown as one that looks finished. What failed is tried again the next time.
 */
const tickSettled = async ({state, tick, save, now}) => {
  for (const item of state.items.filter(i => i.proof && i.todo && !i.ticked)) {
    const {area, text} = item.todo;
    if (text.includes(`(${FROM_MESSAGE}`)) {
      const done = await tick({project: area, text, note: item.proof.text}).catch(error => console.error(`Inbox: a settled todo was not ticked: ${error.message}`));
      if (done) item.ticked = true;
    } else if (!state.items.some(i => i.kind === 'finished' && i.about === text)) {
      state.items.push({id: idOf('finished', item.id), kind: 'finished', what: text, why: item.proof.text, about: text, todo: item.todo, project: area, refs: item.refs, at: now, lastAt: now});
    }
    await save();
  }
};

/** Lines from messages that were reworded by hand, or whose item is gone, are looked after all the same. */
const adoptLines = (state, lists, now) => {
  for (const {area, items} of lists) {
    for (const line of items.filter(l => l.fromMessage && !l.done)) {
      if (state.items.some(i => i.todo?.area === area && i.todo.text === line.text)) continue;
      const what = bare(line.text);
      const todo = {area, number: line.number, text: line.text};
      const reworded = state.items.find(i => i.todo?.area === area && !i.closed && todoOf(i, lists) === 'gone' && likeness(bare(i.todo.text), what) >= 0.5);
      if (reworded) {
        Object.assign(reworded, {todo, what});
        continue;
      }
      const [, from = '', on] = line.text.match(/\(from a message: (.*?),? ?([A-Z][a-z]{2} \d{1,2})\)$/) ?? [];
      const day = on ? Date.parse(`${on} ${new Date(now).getFullYear()} 12:00`) : now;
      const at = day > now ? new Date(day).setFullYear(new Date(now).getFullYear() - 1) : day;
      const id = idOf('ask', area, line.text);
      state.items.push({id, kind: 'ask', what, who: from.includes(',') ? from.split(', ').at(-2) : '', why: '', by: null, priority: 'normal', project: area, sure: true, ticket: null, integration: null, refs: [{source: 'list', id, at}], at, lastAt: at, place: 'todo', todo});
    }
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

/**
 * What came only from a source that was stopped with a tap stands aside, and comes back when it is started again. What the settings
 * switch off is forgotten.
 */
const standAside = (state, stopped = []) => {
  const kept = new Set(state.items.map(i => i.id));
  const all = [...state.items, ...(state.aside ?? []).filter(i => !kept.has(i.id))];
  const isAside = i => i.refs?.length > 0 && i.refs.every(r => stopped.includes(r.source));
  state.items = all.filter(i => !isAside(i));
  state.aside = all.filter(isAside);
  if (!state.aside.length) delete state.aside;
};

const addUsage = (sum, u) => Object.fromEntries(Object.keys(sum).map(k => [k, sum[k] + u[k]]));
const NOTHING = {runs: 0, input: 0, output: 0, dollars: 0};

/**
 * One run over every source. Each is read and understood on its own; its marker moves only when both worked, so what
 * was missed is read next time and is shown as not checked until then. `check` then looks whether what is open is settled
 * already, new and old alike (settled.mjs): only what was looked at and is still open goes on a list.
 */
export const runSync = async ({folder, settings, todos, dryRun = false, addTodo, tick, check, now = Date.now(), sources = SOURCES, model = askModel, onSave = () => {}, onStep = () => {}, stopped = key => isStopped(key, dirname(folder))}) => {
  await privateFolder(folder);
  // Left behind only when a run was killed halfway; it may hold message text.
  await Promise.all((await readdir(folder)).filter(f => f.startsWith('fetch-')).map(f => rm(join(folder, f), {recursive: true, force: true})));
  const stateFile = join(folder, 'state.json');
  const [state, lists] = await Promise.all([readJsonFile(stateFile, null).then(s => s ?? empty()), todos()]);
  forget(state, settings.offKeys ?? []);
  standAside(state, settings.stoppedKeys);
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
    const go = () => {
      if (stopped(source.key)) throw new Stopped();
    };
    /** Neither asked nor listened to once it was stopped. */
    const asked = async (question, options) => {
      go();
      const answer = await (resumes ? askWhileCatchingUp(question) : ask(question, options));
      go();
      return answer;
    };
    try {
      go();
      const got = await fetch({
        settings: source, marker: before.marker, since: before.marker?.since ?? (before.marker?.at ? before.marker.at - 120_000 : now - settings.firstDays * DAY), now,
        mine: settings.me.addresses, partners: domains, accounts, connectors, background: true, left: () => {
          go();
          return left();
        },
      });
      go();
      const {talks: safe, hidden, reported} = prepare(got.conversations.map(c => ({...c, source: source.key, project: source.project, ticketChannel: Boolean(source.tickets)})));
      // What can go on next time comes last, so that it never takes the money from what cannot.
      if (resumes) await Promise.all(others);
      const found = await readTalks(safe, {ask: asked, about, now, resumes});
      go();
      found.items.push(...reported);
      const {marker, behind} = got.finish?.(found.unread) ?? got;
      const day = new Date(now).toLocaleDateString('en-CA');
      const messages = hidden + (before.hidden?.day === day ? before.hidden.messages : 0);
      return {source, found, conversations: safe, meetings: got.meetings, shipped: got.shipped, state: {marker, okAt: now, triedAt: now, hidden: {day, messages}, ...(got.via && {via: got.via}), ...(got.skipped && {skipped: got.skipped}), ...(behind && {behind})},
        line: {source: source.label, checked: true, ...(got.via && {via: got.via}), ...(got.skipped && {notOpened: got.skipped}), ...(behind && {leftForNextRun: behind}), talks: safe.length, messages: safe.reduce((n, c) => n + c.messages.filter(m => !m.old).length, 0), ...(got.meetings && {events: got.meetings.length}), ...(hidden && {leftOutAsPrivate: hidden}), ...(got.leftOut && {leftOutAsAutomatic: got.leftOut})}};
    } catch (error) {
      // It goes on from where it was when it is started again.
      if (error instanceof Stopped || stopped(source.key)) return {source, state: before, line: {source: source.label, checked: false, why: new Stopped().message}};
      const problem = String(error.message).split('\n')[0].slice(0, 240);
      const steps = error instanceof NotConnected ? error.steps : undefined;
      return {source, state: {marker: before.marker, okAt: before.okAt, hidden: before.hidden, triedAt: now, problem, steps}, line: {source: source.label, checked: false, why: problem, ...(steps && {todo: steps})}};
    }
  };
  const jobs = new Map();
  const reading = new Set(settings.sources.map(s => s.label));
  const readAll = source => {
    onStep(`for ${[...reading].join(', ')}`);
    return readSource(source).finally(() => {
      reading.delete(source.label);
      if (reading.size) onStep(`for ${[...reading].join(', ')}`);
    });
  };
  for (const source of settings.sources.filter(s => !sources[s.type].resumes)) others.push(jobs.set(source, readAll(source)).get(source));
  const earlier = new Map(settings.sources.map(s => [s, state.sources[s.key]]));
  // One that was stopped while another was still being read does not count any more, and keeps its old mark.
  const report = (await Promise.all(settings.sources.map(source => jobs.get(source) ?? readAll(source)))).map(r => (r.found && stopped(r.source.key) ? {source: r.source, state: earlier.get(r.source), line: {source: r.source.label, checked: false, why: new Stopped().message}} : r));
  onStep('for the model: what was found is compared with the lists');
  const good = report.filter(r => r.found);
  for (const r of report) state.sources[r.source.key] = r.state;
  noteContacts(state, good.flatMap(r => r.conversations), settings.integrations);
  const known = new Set(state.items.map(i => i.id));
  let toAdd = await merge(state, {
    items: good.flatMap(r => r.found.items), integrations: good.flatMap(r => r.found.integrations), meetings: good.filter(r => r.meetings).map(r => ({source: r.source.key, list: r.meetings})),
    shipped: good.flatMap(r => (r.shipped ?? []).map(s => ({source: r.source.key, ...s}))),
  }, {todos: lists, settings, ask, now});
  adoptLines(state, lists, now);
  reopenUnticked(state, lists, now);
  const matters = mattersOf({state, todos: lists, settings, now});
  await check({state, items: matters, todos: lists, settings, accounts, ask, left, now, background: true, step: onStep});
  onStep('for the todo lists');
  forgetChecks(state, matters);
  const settled = closeSettled(state, now);
  toAdd = toAdd.filter(item => {
    if (item.closed) return false;
    if (standing(state.checks[item.id], item, now).to === 'show') return true;
    Object.assign(item, {place: 'check', doubt: NOT_CLEAR, wants: item.project});
    return false;
  });

  const waiting = matters.filter(i => !i.closed && state.checks[i.id]?.failed).length;

  const run = {at: now, seconds: Math.round((Date.now() - (end - settings.limitMinutes * 60_000)) / 1000), usage};
  state.lastRun = now;
  state.runs = [...state.runs, run].slice(-KEEP_RUNS);
  state.items = state.items.filter(i => !(i.closed && now - i.closed > KEEP_DONE) && !(i.kind === 'meeting' && Date.parse(i.end ?? i.start) < now - DAY));
  const added = [];
  // All of them are noted first: the markers move with this, so what is not added now has to be known next time.
  for (const item of toAdd) item.adding = {project: item.project, text: todoText(item, labels)};
  if (!dryRun) {
    await save();
    await tickSettled({state, tick, save, now});
  }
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
    dryRun, sources: report.map(r => r.line), ...(waiting && {notLookedAt: `${waiting} open things: the next sync looks at them first`}), settled: settled.map(i => ({what: guarded(i).what, proof: i.proof.text, url: i.proof.url})), [dryRun ? 'wouldAdd' : 'added']: added,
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
export const syncMethods = ({areas, readTodos, backups, needs, records = async items => new Map(items.map(i => [i.id, []])), folder = join(DATA_DIR, 'sync'), readSettings = syncSettings, runOne = runSync, look = lookAround, model = askModel, wait = 240_000}) => {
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
      if (l.problem) throw new Error(`The ${l.area} list could not be read. ${l.problem}`);
      return {...l, ticketNumbers: all.find(a => a.name === l.area)?.ticketNumbers};
    });
  };
  const addTodo = async ({project, text, ticket}) => {
    const area = areas().find(a => a.name === project && a.todo);
    if (!area) throw new Error(`There is no todo list for "${project}"`);
    // Where numbers are ticket numbers, a todo without a ticket gets none.
    return add({file: area.todo, section: area.addTo, text, ...(area.ticketNumbers && {number: ticket ?? null})}, backups);
  };
  /** Only the line exactly as Huskyline wrote it. Gives whether it is ticked now. */
  const tick = async ({project, text, note}) => {
    const file = areas().find(a => a.name === project && a.todo)?.todo;
    const lines = file ? (await readList(file)).items.filter(i => i.text === text) : [];
    const line = lines.find(i => !i.done);
    // Ticked by hand before: opening it again counts all the same.
    if (!line) return lines.length > 0;
    await change({file, line: line.line, raw: line.raw, done: true, details: {before: line.details, after: [line.details, note].filter(Boolean).join('\n')}}, backups);
    return true;
  };
  const check = ({todos, settings, accounts, left, background, ...given}) => checkAll({
    ...given, me: settings.me, records: items => records(items, {todos}), look: items => look(items, {settings, accounts, now: given.now, left, background}),
  });
  const stateFile = join(folder, 'state.json');
  const read = async () => {
    const settings = readSettings();
    const [state, todos] = await Promise.all([readJsonFile(stateFile, null).then(s => s ?? empty()), lists()]);
    standAside(state, settings.stoppedKeys);
    return {settings, state, todos, labels: labelsOf(settings), projects: todos.map(l => l.area), needs, now: Date.now()};
  };
  /** Looks now at a few things outside a sync, and closes what turns out settled. */
  const lookNow = async (items, {state, settings, save, end = Date.now() + LOOK_TIME, hard = false}) => {
    if (!items.length) return;
    const [lists_, accounts, now] = [await lists(), await readAccounts(folder), Date.now()];
    const left = () => {
      if (end <= Date.now()) throw new Error('It took too long');
      return end - Date.now();
    };
    let budget;
    const ask = async question => {
      // The better model is asked a few times a day at most, so it gets what one question needs, on top of the rest.
      budget ??= await openBudget(hard ? {folder, limits: {run: settings.hardDollars, day: settings.maxDollars.day + HARD_LOOKS * settings.hardDollars}, perCall: settings.hardDollars, now} : {folder, limits: settings.maxDollars, now});
      return (await budget(dollars => model({...question, model: hard ? settings.hardModel : settings.model, timeout: left(), dollars}))).text;
    };
    await check({state, items, todos: lists_, settings, accounts, ask, left, now, hard});
    closeSettled(state, now);
    await save();
    await tickSettled({state, tick, save, now});
  };
  /** The last thing before the lead is asked: a better model reads it once more. Gives how it stands then. */
  const lookHarder = async (item, {state, settings, save, end}) => {
    const now = () => standing(state.checks[item.id], item, Date.now());
    const {state: before, hard, hardTries} = state.checks[item.id] ?? {};
    if (before === 'unclear' && !hard && !(hardTries?.n >= HARD_TRIES)) {
      // It broke in this round already: the next sync comes first.
      if (hardTries?.sync === state.lastRun) return now();
      await lookNow([item], {state, settings, save, end, hard: true});
      const after = state.checks[item.id];
      if (after?.failed) {
        // Only what broke counts; without room it simply comes again.
        after.hardTries = {n: (hardTries?.n ?? 0) + (after.failed === 'no room' ? 0 : 1), sync: state.lastRun};
        await save();
        if (after.hardTries.n < HARD_TRIES) return now();
      }
    }
    if (state.checks[item.id] && now().to === 'quiet') {
      state.checks[item.id].raised = Date.now();
      await save();
    }
    return state.checks[item.id] ? now() : {to: 'settled', why: state.poked?.[item.id]?.proof?.text};
  };
  const due = (check, age, now) => !check || now - (check.triedAt ?? check.at) > age;
  /**
   * Both ways between the inbox and the needs list. Cheap, so it also runs between syncs. What stands there is looked at
   * again when the last look is older than `age`, and nothing goes there that was not.
   */
  const exchange = async ({age = LOOK_AGAIN} = {}) => {
    const all = await read();
    const {state, settings, projects, labels} = all;
    if (!state.lastRun) return;
    const before = JSON.stringify(state);
    const save = () => writePrivate(stateFile, state);
    await finishAdds(state, {todos: lists, addTodo, labels, save});
    await takeBack({state, items: await needs.items(), projects, put: (item, project) => putOnList(item, project, {todos: lists, addTodo, labels, save})});
    reopenUnticked(state, all.todos, Date.now());
    if (JSON.stringify(state) !== before) await save();

    const matters = () => mattersOf({...all, now: Date.now()});
    // One end for all looks of this round, so that a sync that waits for it ends too.
    const end = Date.now() + LOOK_TIME;
    const inTime = () => Date.now() < end;
    const shown = new Set((await needs.items()).filter(i => i.status === 'open' && !(i.snoozedUntil > Date.now())).map(i => i.source.about));
    await lookNow(matters().filter(i => shown.has(i.id) && due(state.checks?.[i.id], age, Date.now())), {state, settings, save, end});
    // What stands on their list and became unclear is hidden there, so somebody has to look.
    for (const item of matters().filter(i => shown.has(i.id) && standing(state.checks?.[i.id], i, Date.now()).to === 'quiet')) if (inTime()) await lookHarder(item, {state, settings, save, end});
    // What waited to become clear goes where it was meant to go.
    for (const item of state.items.filter(i => i.wants && !i.closed && standing(state.checks?.[i.id], i, Date.now()).to === 'show')) {
      const project = item.wants;
      delete item.wants;
      await putOnList(item, project, {todos: lists, addTodo, labels, save});
    }
    let harder = false;
    /** What is open is looked at once more; one that is unclear is looked at harder now that it would be their next, one at a time. */
    const may = async item => {
      const stands = () => (state.checks?.[item.id] ? standing(state.checks[item.id], item, Date.now()).to : null);
      if (['show', 'again'].includes(stands()) && due(state.checks[item.id], age, Date.now()) && inTime()) await lookNow([item], {state, settings, save, end});
      if (stands() === 'quiet' && !harder && inTime() && state.checks[item.id].hardTries?.sync !== state.lastRun) {
        const day = new Date().toLocaleDateString('en-CA');
        if (state.hardLooks?.day !== day) state.hardLooks = {day, n: 0};
        if (state.hardLooks.n < HARD_LOOKS) {
          harder = true;
          state.hardLooks.n++;
          await lookHarder(item, {state, settings, save, end});
        }
      }
      // One that was meant for a list goes there with the next round.
      return stands() === 'show' && !item.wants;
    };
    await handOver({...all, settings, todos: await lists(), may});
    await needs.checked(matters().filter(i => state.checks?.[i.id]).map(item => {
      const check = state.checks[item.id];
      return {about: item.id, at: check.at, ...standing(check, item, check.at)};
    }));
  };
  const settle = async () => {
    if (!busy) await locked(() => exchange());
  };
  const syncing = () => [...running.values()].some(r => !r.done);
  const notDuringSync = () => {
    if (syncing()) throw new Error('A sync is reading the messages right now. Run the same command again in a few minutes.');
  };
  /** Looks at one thing now and says why it may not be asked, if so. */
  const passes = async ({state, settings}, item, how = 'Look yourself, then `needLooked` with what you saw') => {
    if (!item) return;
    if (due(state.checks?.[item.id], JUST_NOW, Date.now())) await lookNow([item], {state, settings, save: () => writePrivate(stateFile, state)});
    let {to, why} = standing(state.checks[item.id] ?? {state: 'settled', why: state.poked?.[item.id]?.proof?.text}, item, Date.now());
    if (to === 'quiet') ({to, why} = await lookHarder(item, {state, settings, save: () => writePrivate(stateFile, state)}));
    if (to === 'show') return;
    if (to === 'later') throw new Error(`Not asked: ${why}. It comes back by itself then. ${how}.`);
    const url = item.refs?.at(-1)?.url ?? item.url;
    throw new Error(to === 'settled' ? `Not asked, it is settled: ${why}. ${how}.` : `Not asked, this needs your look first: ${why}. Read the conversation to its end${url ? ` (${url})` : ''}, and mail and Slack with the same person. ${how}.`);
  };
  const looked = (state, id, {is, saw, day, until, now}) => {
    const {refused, proof} = state.checks?.[id] ?? {};
    const text = `${is === 'settled' ? `Settled${day ? ` on ${shortDay(day)}` : ''}` : 'Not for you'}: ${saw}`;
    (state.checks ??= {})[id] = {
      ...state.checks[id], at: now, triedAt: now, failed: undefined, looked: {at: now, saw},
      raised: undefined, until: undefined,
      ...(is === 'later' ? {state: 'later', until, why: `Put off until ${shortDay(until)}: ${saw}`, proof: undefined} : is === 'open' ? {state: 'open', why: undefined, proof: undefined, ...(proof && {refused: [...(refused ?? []), proof.id]})} : {state: 'settled', why: text, proof: {id: `lead:${now}`, at: day, text, by: 'lead'}}),
    };
  };
  const start = dryRun => {
    const mine = {done: false, at: Date.now(), waits: 'for its turn: another look at the messages is under way'};
    const onStep = waits => (mine.waits = waits);
    mine.work = locked(async () => {
      const result = await runOne({folder, settings: readSettings(), todos: lists, dryRun, addTodo, tick, check, onStep});
      if (dryRun) return result;
      onStep('for the needs list: what stands there is looked at once more');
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
      // Nobody has to wait for this alone: the server lives on anyway, and a test that is over ends.
      timeout.unref();
      try {
        const result = await Promise.race([mine.work, late]);
        if (!result) return {running: true, minutes: Math.round((Date.now() - mine.at) / 60_000), waitsFor: mine.waits.replace(/^for /, ''), note: `Still working. It stops reading and asking after ${readSettings().limitMinutes} minutes, and what is left comes with the next sync. Run the same command again for the result.`};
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
    inboxAsk: async ({id}) => {
      notDuringSync();
      return locked(async () => {
        const all = await read();
        await passes(all, mattersOf(all).find(i => i.id === id));
        await handOne(id, all);
        await exchange();
      });
    },
    /** The list as it may be told to the owner: what is on it from messages was looked at just now. During a sync the last look counts. */
    freshen: async () => {
      if (!syncing()) await locked(() => exchange({age: JUST_NOW}));
    },
    /** What the lead has to look at before the owner is asked, those on their list first. */
    lookFirst: async () => {
      const all = await read();
      const {state, todos, settings, labels, now} = all;
      const onNeeds = new Set((await needs.items()).filter(i => i.status === 'open').map(i => i.source.about));
      const shown = makeInbox({state, todos, settings, now, labels, handed: onNeeds, all: true}).leadLooks;
      return shown.sort((a, b) => Number(Boolean(b.onNeeds)) - Number(Boolean(a.onNeeds)));
    },
    /** What was settled by itself in the last day, and how much is with the lead: for the calm line. */
    quiet: async () => {
      const {state, todos, settings, now} = await read();
      const later = mattersOf({state, todos, settings, now}).flatMap(i => (standing(state.checks?.[i.id], i, now).to === 'later' ? [{what: guarded(i).what, why: state.checks[i.id].why}] : []));
      return {
        later,
        settled: state.items.filter(i => i.proof && now - i.closed < DAY).map(i => ({what: guarded(i).what, proof: i.proof.text})).concat(Object.values(state.poked ?? {}).filter(p => p.proof && now - p.at < DAY).map(p => ({what: guarded({what: `Poke: ${p.what}`}).what, proof: p.proof.text}))),
        withLead: mattersOf({state, todos, settings, now}).filter(i => state.checks?.[i.id] && standing(state.checks[i.id], i, now).to === 'lead').length,
      };
    },
    /** What the lead saw when they looked themselves: still open, settled, put off until a day, or not the owner's. */
    needLooked: async ({id, is, saw, on, until}) => {
      notDuringSync();
      return locked(async () => {
        if (!['open', 'settled', 'later', 'notHis'].includes(is)) throw new Error('"is" says how it stands: "open", "settled", "later" or "notHis"');
        const back = is === 'later' ? Date.parse(`${until}T08:00:00`) : undefined;
        if (is === 'later' && !(back > Date.now())) throw new Error('"until" is the day it comes back, like 2027-01-04');
        if (!saw?.trim()) throw new Error('Say in "saw" what you read, where and from which day');
        const all = await read();
        const {state} = all;
        const about = (await needs.items()).find(i => i.id === id)?.source.about ?? id;
        // One that was closed with an answer such as "in January" can still be put off, and then comes back.
        const item = mattersOf(all).find(i => i.id === about) ?? (is === 'later' && (state.items.find(i => i.id === about && !i.closed) ?? (/^poke-/.test(about) && {id: about})));
        if (!item) throw new Error(`Nothing open from a message is called ${id}. \`needs\` and \`inbox\` with "all" list them.`);
        const [now, day] = [Date.now(), on ? Date.parse(`${on}T12:00:00`) : Date.now()];
        if (Number.isNaN(day)) throw new Error('"on" is the day it was settled, like 2027-01-04');
        if (is === 'later') delete item.settled;
        looked(state, item.id, {is, saw: saw.trim().slice(0, 300), day, until: back, now});
        const save = () => writePrivate(stateFile, state);
        closeSettled(state, now);
        await save();
        await tickSettled({state, tick, save, now});
        await exchange();
        return {id: item.id, is};
      });
    },
    /**
     * Before the lead asks the owner something themselves: when it comes from a message, it is looked at now, and refused when it is
     * settled or unclear. Gives what it is about, so that it stays one item with its history, or null for their own question.
     */
    relist: async given => {
      const all = await read();
      const items = await needs.items();
      const known = [...all.state.items.filter(i => ['ask', 'waiting'].includes(i.kind) && !i.forProgram), ...mattersOf(all).filter(i => i.kind === 'poke')];
      const item = given.about ? known.find(i => i.id === given.about) : messageBehind(given, known);
      if (given.about && !item) throw new Error(`Nothing from a message is called ${given.about}. \`inbox\` with "all" lists them.`);
      if (!item) return null;
      const saw = given.looked?.trim();
      const how = 'If it is open all the same, say what you read there, where and from which day, in "looked"';
      if (item === 'unknown') {
        if (saw) return null;
        throw new Error(`This comes from a message nobody has checked. Read that conversation to its end, and mail and Slack with the same person. ${how}.`);
      }
      notDuringSync();
      return locked(async () => {
        const now_ = await read();
        const {state} = now_;
        const mine = state.items.find(i => i.id === item.id);
        if (mine && todoOf(mine, now_.todos)?.done) throw new Error(`This is ticked on the ${mine.todo.area} list${mine.proof ? `: ${mine.proof.text}` : ''}. Open it there first if it is not done.`);
        const gone = mine && todoOf(mine, now_.todos) === 'gone';
        if (saw) {
          if (gone) Object.assign(mine, {todo: undefined, place: 'check'});
          if (mine) for (const k of ['closed', 'proof', 'settled']) delete mine[k];
          looked(state, item.id, {is: 'open', saw: saw.slice(0, 300), now: Date.now()});
          await writePrivate(stateFile, state);
          return {about: item.id, as: item.kind === 'poke' || item.kind === 'waiting' ? 'poke' : 'ask'};
        }
        if (gone) throw new Error(`This was taken off the ${mine.todo.area} list by hand. ${how}.`);
        const answer = items.find(i => i.source.about === item.id)?.answer;
        if (answer) throw new Error(`${OWNER} answered this on ${shortDay(answer.at)}: "${[answer.choice, answer.words].filter(Boolean).join('. ').slice(0, 300)}". ${how}.`);
        if (mine?.closed) throw new Error(`This is settled. ${mine.proof?.text ?? `It was closed on ${shortDay(mine.closed)}`}. ${how}.`);
        if (mine?.settled) throw new Error(`This was closed on ${shortDay(mine.settled.at)}${mine.settled.note ? `: ${mine.settled.note}` : ''}. ${how}.`);
        await passes(now_, mattersOf(now_).find(i => i.id === item.id), how);
        return {about: item.id, as: item.kind === 'poke' || item.kind === 'waiting' ? 'poke' : 'ask'};
      });
    },
    /** Signs Huskyline itself in to a service, to read only. The owner runs these. */
    syncConnect: async params => connect(await privateFolder(folder), params),
    syncDisconnect: params => disconnect(folder, params),
    settle,
  };
};
