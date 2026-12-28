import {existsSync} from 'node:fs';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {googleSteps, readAccounts} from './accounts.mjs';
import {appleCalendarRoute, askForCalendar} from './apple-calendar.mjs';
import {appleMailboxes, appleMailRoute, withMail} from './apple-mail.mjs';
import {openBudget} from './budget.mjs';
import {NotConnected, openConnectors, privateFolder} from './claude.mjs';
import {writePrivate} from './files.mjs';
import {createFirstMemory} from './first-memory.mjs';
import {createFirstRun} from './first-run.mjs';
import {lookAround, repositories} from './look-around.mjs';
import {pageKey, sameKey} from './needs-server.mjs';
import {Stale} from './needs.mjs';
import {slug} from './projects.mjs';
import {asTalk, propose} from './proposals.mjs';
import {pickRoute} from './routes.mjs';
import {add, FROM_MESSAGE} from './todos.mjs';
import {monthDay} from './inbox.mjs';
import {plain} from './names.mjs';
import {CONFIG, DATA_DIR, expand, HOME, inBatches, PRIVATE, SETTINGS, switchedOn} from './util.mjs';
import {offered} from './offered.mjs';

/** The first hour, put together from its parts: what each switched-on source gives, and where each answer is kept. */

const DAY = 86_400_000;
/** Enough to know who matters and what waits. The memory reads the rest, when it is allowed to. */
const TALKS = 300;
/** Through Claude each talk costs a little of the person's plan. */
const TALKS_THROUGH_CLAUDE = 40;
const LIMIT = 8 * 60_000;
const short = path => (path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path);
const monthAgo = now => `after:${Math.floor((now - 30 * DAY) / 1000)} -category:promotions -category:social -in:chats`;

const readAppleMail = ({now, tell, places}) => withMail(async place => {
  const boxes = await appleMailboxes(now - 30 * DAY, {folder: place});
  const used = boxes.filter(b => b.address && b.recent);
  if (!used.length) {
    const newest = Math.max(0, ...boxes.map(b => b.newest ?? 0));
    throw new Error(newest ? `Mail has received nothing new since ${new Date(newest).toLocaleDateString('en-US', {month: 'long', year: 'numeric'})}, so there is nothing to read here` : 'Mail has no messages from the last 30 days on this Mac');
  }
  const mine = used.map(b => b.address);
  const talks = await Promise.all(used.map(async ({address}) => {
    const route = appleMailRoute({address, folder: place});
    const ids = (await route.ids(monthAgo(now))).slice(0, TALKS);
    let done = 0;
    return inBatches(ids, 8, async ({id}) => {
      const talk = asTalk(await route.whole(id), mine);
      tell({text: `Reading mail for ${address}`, done: ++done, of: ids.length});
      return talk;
    });
  }));
  return {talks: talks.flat(), mine};
}, places);

/** The other ways go through the same doors as the sync, which only read and ask each time whose account it is. */
const routeTo = async ({type, way, address, now}) => {
  if (!address?.includes('@')) throw new Error(`Say which address, as "address": the one for your ${type === 'mail' ? 'mailbox' : 'calendar'}`);
  const folder = await privateFolder(DATA_DIR);
  const until = Date.now() + LIMIT;
  const left = () => until - Date.now();
  if (way === 'google') {
    const accounts = await readAccounts(DATA_DIR);
    if (!accounts.google.accounts?.[address]) throw new NotConnected(`There is no Google sign-in for ${address} yet`, googleSteps(address));
    return pickRoute({type, address}, {accounts, now, left});
  }
  const connectors = openConnectors({folder, model: SETTINGS.sync?.model ?? 'haiku', left, spend: await openBudget({folder, limits: {run: 0.5, day: 1}})});
  return pickRoute({type, address, viaClaude: true}, {accounts: {slack: {}, google: {}}, connectors, now, left});
};
const readMail = async ({way, address, now, tell, places, open = routeTo}) => {
  if (way === 'apple') return readAppleMail({now, tell, places});
  const route = await open({type: 'mail', way, address, now});
  const most = way === 'claude' ? TALKS_THROUGH_CLAUDE : TALKS;
  let whole;
  if (route.ids) whole = await inBatches((await route.ids(monthAgo(now))).slice(0, most), 4, ({id}) => route.whole(id));
  else {
    const {threads, whole: get} = await route.mail(monthAgo(now));
    whole = (await get(threads.slice(0, most))).map(t => t.messages);
  }
  return {talks: whole.map(messages => asTalk(messages.toSorted((a, b) => Number(a.internalDate) - Number(b.internalDate)), [address])), mine: [address]};
};
const readCalendar = async ({way, address, now, access = askForCalendar, route, open = routeTo}) => {
  const [from, to] = [now - 60 * DAY, now + 14 * DAY];
  if (way === 'apple') {
    if (!route) await access();
    return {events: await (route ?? appleCalendarRoute()).events(from, to)};
  }
  return {events: await (await open({type: 'calendar', way, address, now})).events(from, to), mine: [address]};
};

/** A name out of a mail, without anything that could end the mark it stands in. */
const plainName = name => String(name ?? 'somebody').replace(/[()\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

/** What each source is called in the question before it is opened. */
const ASKED = {code: 'your code folders', calendar: 'your calendar', mail: 'your mail', chats: 'your chats with omp and Claude'};

/** Everything a project needs to be there, also one without any code. */
const areaOf = async ({name, about, details: {folders = [], branches = []} = {}}, {lists}) => {
  const id = slug(name ?? '');
  if (!id || name.length > 40) throw new Error('Give each project a name of up to 40 characters');
  const paths = folders.map(f => expand(f));
  const gone = paths.find(p => !existsSync(p));
  if (gone) throw new Error(`There is no folder ${short(gone)}`);
  const todo = join(lists, `${id}.txt`);
  if (!existsSync(todo)) {
    await mkdir(lists, {recursive: true, mode: 0o700});
    await writeFile(todo, '================ TODO ================\n', {mode: 0o600});
  }
  const repos = paths.filter(p => existsSync(join(p, '.git'))).map(short);
  return {
    name, ...(about && {about: about.slice(0, 100)}), todo: short(todo), addTo: 'TODO', folders: paths.map(short), repos: repos.slice(0, 3), ...(repos.length > 3 && {extraRepos: repos.slice(3)}),
    ...(branches.length && {branches: branches.map(({name: label, repo, live, next}) => ({name: label, repo, live, ...(next && {next})}))}),
  };
};

/** `setQuiet`, `setTrust` and `remember` are the server's own ways to do these; without one the answer is only kept. */
export const firstRunService = ({
  config = CONFIG, folder = DATA_DIR, lists = join(PRIVATE, 'todos'), backups = join(folder, 'todo-backups'), mail = {}, calendar = {}, look = lookAround, setQuiet, setTrust, proofOf, remember, memory, plan, isLead = async () => false, saidYes = async () => false, now = Date.now,
} = {}) => {
  const settings = async () => JSON.parse(await readFile(config, 'utf8'));
  const save = {
    /** Adds, changes and takes back only what these screens made. A project that was there before is never touched. */
    projects: async (value, before = {}) => {
      const all = await settings();
      all.areas ??= [];
      const ours = before.names ?? {};
      const names = {};
      for (const p of value) {
        const at = all.areas.findIndex(a => a.name === ours[p.id]);
        if (all.areas.some((a, i) => i !== at && slug(a.name) === slug(p.name ?? ''))) {
          if (at < 0) continue;
          throw new Error(`There is already a project called ${p.name}`);
        }
        const area = await areaOf(p, {lists});
        // Its list goes along when it only gets another name.
        if (at < 0) all.areas.push(area);
        else all.areas[at] = {...all.areas[at], ...area, todo: all.areas[at].todo};
        names[p.id ?? slug(p.name)] = area.name;
      }
      const taken = Object.entries(ours).filter(([id]) => !names[id]).map(([, name]) => name);
      all.areas = all.areas.filter(a => !taken.includes(a.name));
      await writePrivate(config, all);
      return {names};
    },
    trust: async (value, before = {}, {tap = false, proof} = {}) => {
      const loose = Object.entries(value).find(([, level]) => !['ask', 'prepare'].includes(level));
      if (loose) throw new Error(`Give ${loose[0]} more freedom in Permissions, or by telling the lead`);
      // Back to "ask" only where an answer here had made it stricter.
      const strict = Object.keys(value).filter(p => value[p] === 'prepare');
      for (const project of (before.strict ?? []).filter(p => value[p] === 'ask')) await setTrust?.({project, level: 'ask'}, {tap, proof});
      for (const project of strict) await setTrust?.({project, level: 'prepare'}, {tap});
      return {strict};
    },
    people: async (value, before = {}) => {
      const known = before.known ?? [];
      for (const {name, address, why} of value) if (!known.includes(address ?? name)) await remember?.({name, aka: address ? [address] : [], who: why, source: 'chosen in the first setup'});
      return {known: [...new Set([...known, ...value.map(p => p.address ?? p.name)])]};
    },
    quiet: async quiet => {
      await setQuiet?.({quiet});
    },
    todos: async (value, before = {}, {screen} = {}) => {
      const listed = new Set(before.listed);
      // What stands in somebody's mail stays theirs on the list as well, however it was changed on the way: nobody works on it before the owner says so.
      const theirs = (screen?.value ?? []).filter(i => i.from === 'mail');
      const mark = (id, text) => {
        const its = theirs.find(i => i.id === id) ?? theirs.find(i => plain(text).includes(plain(i.text)) || plain(i.text).includes(plain(text)));
        return its ? `${text.replaceAll(`(${FROM_MESSAGE}`, '(')} (${FROM_MESSAGE}${plainName(its.who)}, mail, ${monthDay(its.at)})` : text;
      };
      const news = value.filter(i => !listed.has(i.id ?? i.text));
      let all = await settings();
      // What belongs to no project still needs a place.
      if (news.some(i => !all.areas?.some(a => a.name === i.project)) && !all.areas?.some(a => a.name === 'Personal')) {
        all = {...all, areas: [...(all.areas ?? []), await areaOf({name: 'Personal', about: 'Everything that belongs to no project'}, {lists})]};
        await writePrivate(config, all);
      }
      for (const {id, text, project} of news) {
        const area = all.areas.find(a => a.name === project) ?? all.areas.find(a => a.name === 'Personal');
        await add({file: expand(area.todo), section: area.addTo, text: mark(id, text)}, backups);
        listed.add(id ?? text);
      }
      return {listed: [...listed]};
    },
  };
  const run = createFirstRun({
    folder, now, look, propose: given => propose({...given, now: now()}), save,
    read: {
      code: async ({work}) => ({repositories: await repositories(work)}),
      mail: given => readMail({...given, now: now(), ...mail}),
      calendar: given => readCalendar({...given, now: now(), ...calendar}),
    },
  });
  const grow = memory && createFirstMemory({
    memory, folder, now, plan, allowed: run.allowed, about: () => SETTINGS.sync?.me?.about ?? '',
    turnOn: async () => {
      const all = await settings();
      if (all.features?.memory !== true) await writePrivate(config, {...all, features: {...all.features, memory: true}});
      switchedOn('memory');
    },
  });
  /** What is forgotten is switched off as well, or the next reading would bring it back. */
  const memoryDoes = async given => {
    if (typeof (given.do ?? '') !== 'string') throw new Error('"do" is one word');
    if (['read', 'forget'].includes(given.do) && (await run.view()).before) throw new Error('This memory was there before the first look around, and is kept as it is');
    const result = await grow.act(given);
    if (given.do === 'forget' && (await run.allowed())[given.source]) await allow({id: given.source, on: false});
    return result;
  };
  const {view, look: firstLook, prepare, answer, leave} = run;
  const allow = async given => {
    const after = await run.allow(given);
    if (given.on === false) await grow?.halt(given.id);
    return after;
  };
  /** A tap says which state of things it means, or it could say yes to what was never shown. */
  const seen = (work, needed) => (given, ...more) => {
    if (needed(given) && typeof given.version !== 'string') throw new Error('Say which "version" was seen');
    return work(given, ...more);
  };
  const PAGE = {view, look: firstLook, allow: seen(allow, g => g.on === true), prepare, answer: seen(({client, ...given}, req) => answer(given, {tap: true, proof: proofOf?.(req, {client})}), () => true), leave, ...(grow && {memory: memoryDoes})};
  offered('/first/', PAGE);
  const listed = names => names.join(', ').replace(/, ([^,]*)$/, ' and $1');
  /** A chat's id can be anybody's, so what opens something needs the yes that was typed in that chat to exactly this question. */
  const withYes = async ({from, words}, question) => {
    if ((await view()).before) throw new Error('This was set up before there was a first look around. The Connections page shows what is read');
    const after = Math.max(await run.offAt(), await grow?.stoppedAt() ?? 0);
    if (!(await saidYes({from, words, question, after}))) throw new Error(`Nobody has said yes to exactly this. End your next message with this question, and give the answer as "words":\n${question}`);
  };
  /** Whoever was set up long ago stays so until they tap "Look around" themselves. */
  const forNew = work => async given => {
    if ((await view()).before) throw new Error('This was set up before there was a first look around. The owner can begin one with a tap on the Connections page');
    return work(given);
  };
  const leadAllows = async ({from, words, ...request}) => {
    if (request.on === true) {
      const offer = (await view()).offers.find(o => o.id === request.id);
      const way = offer?.ways?.find(w => w.id === request.way);
      if (offer?.ways && !way) throw new Error(`Choose one way: ${offer.ways.map(w => `"${w.id}" (${w.name})`).join(', ')}`);
      await withYes({from, words}, `May I read ${ASKED[request.id] ?? 'this'}${way ? `, through “${way.name}”` : ''}${request.address ? `, for ${request.address}` : ''}?`);
    }
    return allow(request);
  };
  const leadRemembers = async ({from, words, ...given}) => {
    if (typeof (given.do ?? '') !== 'string') throw new Error('"do" is one word');
    if (given.do === 'forget') throw new Error('Forgetting is a tap on the Connections page: "Stop and forget"');
    if (given.do === 'read') await withYes({from, words}, `May I read the last 30 days of ${listed(Object.keys(await run.allowed()).map(id => ASKED[id]).filter(Boolean))} into the memory?`);
    return grow.act(given);
  };
  /** Only the lead's own door gives `from` on. */
  const asLeadItself = work => async ({from, ...request} = {}) => asLead(given => work({...given, from}))({from, ...request});
  const asLead = work => async ({from, ...request} = {}) => {
    if (!(await isLead(from))) throw new Error('Only the lead chat or the pane can do this. Tell the lead what you need.');
    return work(request);
  };
  let key;
  return {
    begin: run.begin,
    /** For Huskyline itself: never handed out as it is. */
    view,
    memory: grow,
    /** What it holds has names and addresses in it, so that also looking is for the pane and the lead only. */
    methods: {firstRun: asLead(view), firstLook: asLead(forNew(firstLook)), firstAllow: asLeadItself(leadAllows), firstPrepare: asLead(forNew(prepare)), firstAnswer: asLead(forNew(given => answer(given))), firstLeave: asLead(forNew(leave)), ...(grow && {firstMemory: asLeadItself(leadRemembers)})},
    /** The taps of the pane, as `/first/answer`. The request's host and origin were already checked. */
    handle: async (req, res, pathname, {json, readBody}) => {
      const action = pathname.startsWith('/first/') && pathname.slice('/first/'.length);
      if (req.method !== 'POST' || !action || !Object.hasOwn(PAGE, action)) return false;
      try {
        if (!req.headers.origin || !sameKey(req.headers['x-needs-key'], await (key ??= pageKey(folder)))) json(403, {error: 'Only the pane can do this'});
        else if (req.headers['content-type'] !== 'application/json') json(415, {error: 'Send JSON'});
        else json(200, await PAGE[action](await readBody(req), req));
      } catch (error) {
        json(error instanceof Stale ? 409 : 400, {error: error.message});
      }
      return true;
    },
  };
};
