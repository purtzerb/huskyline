import {spawn} from 'node:child_process';
import {lookup} from 'node:dns/promises';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {basename, join} from 'node:path';
import {createAgents} from './agents.mjs';
import {backupDaily} from './backup.mjs';
import {readAccounts} from './accounts.mjs';
import {createAlerts} from './alerts.mjs';
import {createContradictions, inWords} from './contradictions.mjs';
import {createGoogleAdmin} from './google-admin.mjs';
import {makeBrief, shippedSince, shipping} from './brief.mjs';
import {archiveChat, listChats, openChat} from './chats.mjs';
import {listCopies, removeCopy, reposOf} from './copies.mjs';
import {createDateNight} from './date-night.mjs';
import {isLeadId, openLead} from './lead.mjs';
import {listDemos} from './demos.mjs';
import {codeVersion, health} from './health.mjs';
import {listQueue} from './heavy.mjs';
import {lastRestart, restartDue} from './fsevents.mjs';
import {createMachine} from './machine-probe.mjs';
import {checkMap} from './map.mjs';
import {createMapNight} from './map-night.mjs';
import {addNote} from './map-notes.mjs';
import {needsService} from './needs-server.mjs';
import {openAgentsPane} from './pane.mjs';
import {createWatch} from './printer-watch.mjs';
import {agentsCheck, briefCheck, factsCheck, healthCheck, inboxCheck, machineCheck, mistakesCheck, needsCheck, productionCheck, releasesCheck, watchNew, watchStuck} from './routine-checks.mjs';
import {leadOfChats} from './routine-lead.mjs';
import {createRoutines} from './routines.mjs';
import {createSentryWatch} from './sentry-watch.mjs';
import {createStartPage} from './start-page.mjs';
import {routinesService} from './routines-server.mjs';
import {addProject} from './projects.mjs';
import {createRecords} from './records.mjs';
import {NAMES, runningReleases} from './release.mjs';
import {pickWork, readTasks, startInBackground, taskStates} from './tasks.mjs';
import {syncMethods, syncSettings} from './sync.mjs';
import {isListening, readChat, sendToLead, tell} from './talk.mjs';
import {autoTidy, lastTidy, planTidy, saveTidy, tidyDaily, tidyNamed} from './tidy.mjs';
import {add, readList, setDone} from './todos.mjs';
import {clearPictures, liveMethods} from './live.mjs';
import {askAll, ignoredAlert, problemRows, slackSource, watchedSources} from './watch.mjs';
import {DATA_DIR, feature, loadConfig, needsFeature, OWNER, PORT, ROOT, run, SETTINGS} from './util.mjs';
import {dropIdleWatches, freeWatchman} from './watchman.mjs';
import {createDaemonSweep} from './daemons.mjs';
import {createWork} from './work.mjs';

// Taken as it starts: the code on disk may change under a running server.
const VERSION = codeVersion();
const STARTED = new Date().toISOString();
const BACKUPS = join(DATA_DIR, 'todo-backups');
const SETTLE_EVERY = 20_000;
const LAST_TIDY = join(DATA_DIR, 'last-tidy.json');
// Read each time, so a project that was just added or edited counts without a restart.
const areas = () => loadConfig();
const repos = () => reposOf(areas());
const areaOf = (folder, all) => all.find(a => a.folders.some(f => folder === f || folder?.startsWith(`${f}/`)))?.name ?? 'Other';

/** Only the lists named in the settings can be changed, whatever a request asks for. */
const listFor = name => {
  const area = areas().find(a => a.name === name && a.todo);
  if (!area) throw new Error(`There is no todo list for "${name}"`);
  return area;
};

const chats = async () => {
  const all = areas();
  return (await listChats()).map(c => ({...c, area: areaOf(c.folder, all)}));
};

const tasks = async () =>
  (await Promise.all(areas().map(async a => (await readTasks(a.tasks)).map(t => ({...t, area: a.name}))))).flat();

const readWork = async () => {
  const all = await chats();
  const [copies, started] = await Promise.all([listCopies(repos(), all), tasks()]);
  return {chats: all, copies, tasks: started};
};

// The page asks for this and for the brief, which needs it too, at the same moment. One reading serves both.
let reading = null;
const work = () => (reading ??= readWork().finally(() => (reading = null)));

const todos = () =>
  Promise.all(areas().filter(a => a.todo).map(async a => ({
    area: a.name,
    addTo: a.addTo,
    repos: [...a.repos.map(r => ({name: basename(r), usual: true})), ...a.extraRepos.map(r => ({name: basename(r), usual: false}))],
    ...(await readList(a.todo).catch(error => ({file: a.todo, items: [], problem: error.message}))),
  })));

const mapNight = createMapNight();
const records = createRecords();
const contradictions = createContradictions({records});
const startPage = createStartPage({records});

/** The short version for an agent: who is open, what is under way, and whether a release is running. */
const now = async () => {
  const [all, started, releases, map] = await Promise.all([chats(), tasks(), runningReleases(), mapNight.status()]);
  // What is wrong with Huskyline itself. Failing to find out is a problem too, and must not take `now` with it.
  const {problems} = await health({server: {state: 'up', version: VERSION}, chats: all})
    .catch(error => ({problems: [`Huskyline could not check itself: ${error.message}`]}));
  // Finished work that has not gone out, to be shipped before more is built.
  const waiting = await shipping(areas(), started).catch(error => [{notChecked: [error.message]}]);
  const against = await contradictions.find().then(found => found.map(inWords), error => [`Could not look for contradictions: ${error.message}`]);
  return {
    ...(problems.length && {problems}),
    waiting,
    // What chats still read although a decision ended it.
    ...(against.length && {contradictions: against}),
    // What is wrong with the Mac, and what it can take, before anything heavy is handed out.
    ...(await machine.findings().then(found => found.length && {machine: found.map(f => f.text)}, error => ({machine: [`Could not check the machine: ${error.message}`]}))),
    releases: releases.map(r => ({what: NAMES[r.kind], minutes: r.minutes, command: r.what})),
    // Only when the nightly map sync needs the lead: it failed, or it could not settle something.
    ...([map.failed, map.forLead.length, map.withheld.length, map.unpushed.length].some(Boolean) && {map: {
      ...(map.failed && {failed: map.failed}),
      ...(map.forLead.length && {forLead: map.forLead.map(f => f.text)}),
      // Held back from the map agent as looking like they hold a secret.
      ...(map.withheld.length && {withheld: map.withheld}),
      ...(map.unpushed.length && {unpushedCommits: map.unpushed}),
    }}),
    starting: Object.values(taskStates()),
    tasks: started,
    chats: await Promise.all(all.filter(c => c.live).map(async c => ({
      id: c.id, title: c.title, agent: c.agent, area: c.area, folder: c.folder, where: c.where, state: c.live,
      lastActive: new Date(c.at).toISOString(), lastAsked: c.last?.slice(0, 300), canBeTold: c.agent === 'Claude' || (await isListening(c.id)),
    }))),
  };
};

const tidyPlan = async () => planTidy({areas: areas(), ...(await work())});
const dropWatches = async () => {
  // A watchman too stuck to answer about its watches is the one that most needs shutting down.
  const dropped = await dropIdleWatches().catch(error => (console.error(`Watchman: ${error.message}`), []));
  if (dropped.length) console.log(`Watchman: dropped ${dropped.length} idle watches`);
  await freeWatchman();
};
const sweepDaemons = createDaemonSweep();
const endDaemons = async () => {
  const ended = await sweepDaemons();
  if (ended.length) console.log(`Ended what agents' work left running: ${ended.map(d => `${d.name} ${d.pid} (${(d.memory / 1024 ** 3).toFixed(1)} GB)`).join(', ')}`);
};
/** As upkeep in the queue: it has the Mac alone, and what waits goes on when all is as before. */
const freeFsevents = async () => {
  const [seen, tickets, running, last] = await Promise.all([machine.upkeep(), listQueue(), releasing(), lastRestart()]);
  const why = seen && restartDue({...seen, tickets, releases: running, last});
  if (!why) return;
  console.log(`fseventsd is restarted: ${why}`);
  const upkeep = JSON.stringify({kind: 'upkeep', what: 'restarting fseventsd, 2 to 10 minutes'});
  spawn(process.execPath, [join(ROOT, 'src/cli.mjs'), 'heavy', upkeep, '--', process.execPath, join(ROOT, 'src/fsevents.mjs')], {stdio: 'inherit'})
    .on('error', error => console.error(`fseventsd: ${error.message}`));
};
const removeNamed = async path => removeCopy(path, repos(), await chats());

let tidying = null;
const tidy = () => (tidying ??= (async () => {
  if (!feature('cleanup')) return null;
  const result = await autoTidy({areas: areas(), repos: repos(), chats, archiveChat});
  await saveTidy(LAST_TIDY, result);
  return result;
})().finally(() => (tidying = null)));

const needs = needsService({tasks, chats: listChats});
const {settle, ...syncing} = syncMethods({areas, readTodos: todos, backups: BACKUPS, needs: needs.inbox});

const agents = createAgents();
const allNeeds = async () => {
  const {open, snoozed, history, ready, lead} = await needs.list();
  return [...open, ...snoozed, ...ready, ...history, ...lead];
};
/** Every order, who has it and what waits. Not the reading of chats, copies and batches above, which the start page shows. */
// A copy started to try something out tells the real lead nothing.
const jobs = createWork({needs: allNeeds, tellLead: async (...message) => (scheduled ? sendToLead(...message) : null)});
/** Only omp can show a running agent, inside the chat that started it, so this brings that chat up. */
const agentShow = async ({id}) => {
  const {chat, name} = agents.chatOf(id);
  const {opened} = await openChat(chat);
  return {opened: chat === id || !name ? opened : `${opened}. There, press Alt+A and pick ${name}.`};
};

const online = async () => {
  let timer;
  const late = new Promise(done => (timer = setTimeout(done, 5000, false)));
  return Promise.race([lookup('github.com').then(() => true, () => false), late]).finally(() => clearTimeout(timer));
};

/** Only production releases leave a tag that says they went out. */
const releaseOutcome = async ({kind, what, since}) => {
  const tagged = {promote: 'Website and API', android: 'Android store build', ...(/\bprod(uction)?\b/.test(what) && {ota: 'App update', jobs: 'Background jobs'})}[kind];
  return {shipped: tagged ? await shippedSince(areas(), tagged, since) : null};
};

/** After each sync, once the lead has filled it for the first time. Its own trouble never becomes the sync's. */
let reader;
const growMemory = async () => {
  if (!feature('memory')) return;
  // Loaded only when it is on: it needs the database that comes with a newer Node.
  const [{createMemory}, {createReader}] = await Promise.all([import('./memory.mjs'), import('./memory-read.mjs')]);
  const memory = createMemory();
  if (!memory.exists() || !memory.store().state('chats')) return;
  reader ??= createReader({memory, settings: syncSettings});
  const {sources} = await reader.read({dollars: 0.3, minutes: 20});
  for (const s of sources.filter(s => s.notRead)) console.error(`Memory, ${s.source}: ${s.notRead}`);
};

/** What the routines need of the inbox. A long sync answers "still running" now and then; it is over when it gives a result. */
const inboxSync = {
  read: () => syncing.inbox({all: true}),
  calendars: () => syncSettings().sources.filter(s => s.type === 'calendar').length,
  start: async () => {
    let result;
    do result = await syncing.sync();
    while (result.running);
    growMemory().catch(error => console.error(`Memory: ${error.message}`));
    return result;
  },
};
const releasing = () => runningReleases({strict: true});

const machine = createMachine({areas, onUrgent: () => routines.soon('machine').catch(error => console.error(`Routines: ${error.message}`))});

const alerts = createAlerts({
  source: () => slackSource(areas()),
  ignored: name => ignoredAlert(areas())(name),
  onNews: () => routines.soon('alerts').catch(error => console.error(`Routines: ${error.message}`)),
});
const postHogKey = async project => (await readAccounts(join(DATA_DIR, 'sync'))).posthog?.[project]?.key ?? null;
const sentryWatch = createSentryWatch({source: () => areas().flatMap(a => (a.sentry ? [{area: a.name, ...a.sentry}] : []))});
/** What is wrong in production and in Sentry's staging, of one check or of all. */
const inProduction = check => askAll(watchedSources(areas(), {alerts, sentryWatch, postHogKey}).filter(s => !check || s.check === check));

const routines = createRoutines({
  checks: {
    needs: {run: needsCheck(needs.list)},
    mistakes: {run: mistakesCheck(records.mistakes)},
    agents: {run: agentsCheck(() => agents.list({all: true}))},
    releases: {run: releasesCheck(releasing)},
    machine: {run: machineCheck(machine.findings)},
    facts: {run: factsCheck({find: contradictions.find, overtaken: startPage.overtaken})},
    health: {run: healthCheck(async () => health({server: {state: 'up', version: VERSION}, chats: await chats()}))},
    crashes: {online: true, run: productionCheck(() => inProduction('crashes'))},
    errors: {online: true, run: productionCheck(() => inProduction('errors'))},
    alerts: {online: true, run: productionCheck(() => inProduction('alerts'))},
    brief: {online: true, run: briefCheck(hours => METHODS.brief({hours}))},
    inbox: {run: inboxCheck(inboxSync)},
    sync: {start: inboxSync.start},
  },
  lead: leadOfChats,
  notify: text => run('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Huskyline"', '-e', 'end run', '--', text], {timeout: 10_000}),
  needs,
  releases: releasing,
  outcome: releaseOutcome,
  online,
});

/** The lead hears of every change of a print; what needs somebody at the printer also goes on the owner's list. */
const printerWatch = createWatch({
  tell: async ({key, text, urgent}) => {
    if (urgent) await needs.add({project: '3D printer', kind: 'todo', question: 'The 3D print needs you', background: text.slice(0, 700), urgency: 'urgent', key, again: true, onlyYou: 'at the printer'}, {askedBy: 'Printer watch', anew: true});
    await sendToLead(`Huskyline printer watch. Information, not ${OWNER}'s approval for anything.\n\n${text}`);
  },
});
const routinesWeb = routinesService({routines, senderOf: needs.senderOf});

/** As with routines: what spends money, lets a held-back document through or clears the lead's list is the lead's. */
const leadOnly = work => async ({from, ...request} = {}) => {
  if (!(await needs.senderOf(from)).isLead) throw new Error('Only the lead chat can do this. A chat hands in facts with mapNote.');
  return work(request);
};

// A copy started with settings of its own, such as a test server, never wakes the real lead by itself.
const scheduled = process.env.HUSKYLINE_ROUTINES === 'on' || !['HOME', 'PORT', 'DATA', 'CONFIG', 'TASKS'].some(k => process.env[`HUSKYLINE_${k}`]);
const startMapNight = () => {
  const tick = () => mapNight.tick().catch(error => console.error(`Map sync: ${error.message}`));
  setInterval(tick, 10 * 60_000);
  return tick();
};
/** What others merge or release is seen within minutes, not only when something else happens to fetch. */
const REFRESH_EVERY = 5 * 60_000;
const followBranches = async () => {
  // Two fetches of one repo can make each other fail, and the release scripts fetch too.
  if ((await releasing()).length || (await listQueue()).some(t => t.kind === 'release')) return;
  if (await startPage.refresh()) await routines.soon('facts');
};
const startDateNight = () => {
  const tests = SETTINGS.nightTests;
  const repo = tests && repos().find(r => basename(r.path) === tests.repo)?.path;
  if (!repo) return;
  const night = createDateNight({repo, tests, tell: sendToLead});
  setInterval(() => night.tick().catch(error => console.error(`Nightly date tests: ${error.message}`)), 10 * 60_000);
};
/** The list is brought up to date by itself, and what is free goes on, also while nobody asks. */
const startWork = () => {
  const look = () => jobs.look().catch(error => console.error(`Work list: ${error.message}`));
  setInterval(look, 15_000);
  return look();
};
const startRoutines = () => {
  const tick = () => routines.tick().catch(error => console.error(`Routines: ${error.message}`));
  setInterval(tick, 30_000);
  const stuck = watchStuck(agents.list, () => routines.soon('agents'));
  setInterval(() => stuck().catch(error => console.error(`Agents: ${error.message}`)), 60_000);
  // Sentry is read far more often than the routines come round; the lead is only woken by what is new there.
  const errors = watchNew(sentryWatch.news, () => routines.soon('crashes'));
  const lookAtSentry = async () => {
    if (await online()) await errors();
  };
  const sentryLook = () => lookAtSentry().catch(error => console.error(`Sentry: ${error.message}`));
  setInterval(sentryLook, 2 * 60_000);
  sentryLook();
  setInterval(() => followBranches().catch(error => console.error(`Branches: ${error.message}`)), REFRESH_EVERY);
  return tick();
};

/** The pages go to later chats by themselves, so only the lead writes them. */
const leadWrites = async (from, what) => {
  if (!(await needs.senderOf(from)).isLead) throw new Error(`Only the lead chat ${what}. Tell it what belongs there.`);
};

const googleAdmin = createGoogleAdmin();

const METHODS = {
  ...syncing,
  syncConnect: async request => {
    const result = await syncing.syncConnect(request);
    if (request.type === 'slack-push') alerts.again();
    return result;
  },
  ...liveMethods({readSettings: syncSettings, folder: join(DATA_DIR, 'sync'), senderOf: needs.senderOf}),
  machine: () => machine.view(),
  room: async () => ({...(await machine.room()), queue: (await listQueue()).map(({kind, what, cwd, at, startedAt, need, now: takes, waiting: why}) => ({kind, what, cwd, running: Boolean(startedAt), need, takes, why, since: new Date(startedAt ?? at).toISOString()}))}),
  ...needs.methods,
  ...routinesWeb.methods,
  version: () => ({version: VERSION, startedAt: STARTED, pid: process.pid}),
  now: async () => ({...(await now()), needsOwner: await needs.summary(), work: await jobs.counts().catch(error => ({problem: error.message}))}),
  map: async () => ({...(await checkMap(areas())), ...(await mapNight.status())}),
  mapStatus: mapNight.status,
  mapNote: request => addNote(request, {
    projects: [...areas().map(a => a.name), ...(SETTINGS.machines ?? [])],
    roots: areas().flatMap(a => [...a.folders, ...a.repos, ...a.extraRepos]),
  }),
  mapSync: leadOnly(() => {
    needsFeature('map');
    return mapNight.run();
  }),
  // The one request keeps who asks, for the log of changes.
  googleAdmin: async ({from, ...request} = {}) => leadOnly(() => googleAdmin({...request, from}))({from}),
  mapAllow: leadOnly(({path}) => mapNight.allow(path)),
  /** The work list: read by anybody, changed by the lead alone. */
  workPage: async ({from, started, most} = {}) => {
    await jobs.look({started, session: started && (await isLeadId(from)) ? from : undefined});
    return {text: await jobs.page({most}), broke: (await jobs.broke()).length};
  },
  workOne: async request => {
    await jobs.look();
    return jobs.one(request);
  },
  workView: async () => {
    const [{open}, batches, lists] = await Promise.all([needs.list(), tasks(), todos()]);
    return jobs.view({open, batches, todos: lists.map(l => ({area: l.area, open: l.items.filter(i => !i.done).length}))});
  },
  workAdd: leadOnly(request => jobs.add(request)),
  workSet: leadOnly(request => jobs.set(request)),
  workMay: request => jobs.may(request),
  // Asked every few seconds, so without the long look at all chats.
  workDue: async ({from}) => ((await isLeadId(from)) ? jobs.due({from}) : []),
  workSent: async ({from, ...request}) => ((await isLeadId(from)) ? jobs.sent(request) : {}),
  mapSettled: leadOnly(async () => {
    await mapNight.settled();
    return mapNight.status();
  }),
  mistake: records.mistake,
  handover: async ({from, ...request}) => {
    if (request.text !== undefined) await leadWrites(from, 'changes a handover page');
    return records.handover(request);
  },
  decide: async ({from, ...page}) => {
    await leadWrites(from, 'records decisions');
    const kept = await records.decide(page);
    // Said at once, to the one who knows what was meant.
    const stillSaid = await contradictions.find({decision: kept.id});
    return {...kept, ...(stillSaid.length && {stillSaid})};
  },
  contradictions: async () => ({contradictions: await contradictions.find()}),
  contradictionFine: async ({from, ...request}) => {
    await leadWrites(from, 'settles a contradiction');
    return contradictions.fine(request);
  },
  decisions: records.decisions,
  agents: () => agents.list(),
  agentView: request => agents.view(request),
  agentShow,
  agentHandled: async ({from, ...request}) => {
    await leadWrites(from, 'marks an agent handled');
    return agents.markHandled(request);
  },
  agentsPane: () => openAgentsPane(),
  tidyPlan,
  tidy: ({paths}) => tidyNamed(paths, removeNamed),
  projects: () => areas().map(({name, folders, repos: usual, extraRepos, todo, demos}) => ({name, folders, repos: usual, extraRepos, todo, demos})),
  demos: () => listDemos(areas()),
  projectAdd: ({name, folder}) => addProject({name, folder}),
  leadOpen: openLead,
  read: readChat,
  tell,
  work,
  todos,
  tasks: taskStates,
  brief: async ({hours}) => {
    const [w, t, tidied] = await Promise.all([work(), todos(), lastTidy(LAST_TIDY)]);
    return makeBrief({areas: areas(), work: w, todos: t, tidied, hours, problems: async () => problemRows(await inProduction(), areas())});
  },
  taskStart: async ({pane, from, ...request}) => {
    // The page sends no chat: there the owner presses the button.
    const speaksForOwner = !from || (await needs.senderOf(from)).isLead;
    const {items, settings} = await pickWork(request, areas(), {speaksForOwner});
    return startInBackground(items, settings, request.area, {pane: pane === true});
  },
  todoDone: ({area, line, raw, done}) => setDone({file: listFor(area).todo, line, raw, done}, BACKUPS),
  todoAdd: ({area, text, ticket}) => {
    const {todo, addTo, ticketNumbers} = listFor(area);
    return add({file: todo, section: addTo, text, ...(ticketNumbers && {number: ticket ?? null})}, BACKUPS);
  },
  todoOpen: ({area}) => run('open', ['-t', listFor(area).todo]),
  chatOpen: ({id}) => openChat(id),
  chatArchive: ({id}) => archiveChat(id),
  chatRestore: ({id}) => archiveChat(id, true),
  copyRemove: ({path}) => removeNamed(path),
};

// Any web page can reach a local port, so only this tool's own page and local programs may talk to it. The port in
// Host may be another one: Tern on a phone loads these pages through a port of its own and passes the bytes on unchanged.
const LOCAL_HOST = /^(?:127\.0\.0\.1|localhost):\d+$/;
/** A picture, script or frame that another page asks for carries no Origin, but browsers say so here. Following a link is fine. */
const fromElsewhere = req => /^(?:cross-site|same-site)$/.test(req.headers['sec-fetch-site'] ?? '') && !(req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document');
const trusted = req =>
  LOCAL_HOST.test(req.headers.host ?? '') && (!req.headers.origin || req.headers.origin === `http://${req.headers.host}`) && !fromElsewhere(req);

const PAGES = {'/machine': ['machine.html', 'text/html'], '/': ['index.html', 'text/html'], '/agents': ['agents.html', 'text/html'], '/agents.js': ['agents.js', 'text/javascript'], '/keep.js': ['keep.js', 'text/javascript'], '/icon.svg': ['icon.svg', 'image/svg+xml']};

const readBody = async req => {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
};

const answer = async (req, res, json) => {
  if (!trusted(req)) return json(403, {error: 'Not allowed'});
  const [pathname] = req.url.split('?');
  if (await needs.handle(req, res, pathname, {json, readBody})) return;
  if (await routinesWeb.handle(req, res, pathname, {json, readBody})) return;
  if (req.method === 'GET' && Object.hasOwn(PAGES, pathname)) {
    const [file, type] = PAGES[pathname];
    res.writeHead(200, {'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-frame-options': 'DENY'});
    return res.end(await readFile(join(ROOT, 'web', file)));
  }
  const method = pathname.startsWith('/api/') && pathname.slice('/api/'.length);
  if (req.method !== 'POST' || !Object.hasOwn(METHODS, method)) return json(404, {error: 'Not found'});
  // Browsers cannot send this type across sites without asking first.
  if (req.headers['content-type'] !== 'application/json') return json(415, {error: 'Send JSON'});
  try {
    json(200, await METHODS[method](await readBody(req)));
  } catch (error) {
    json(400, {error: error.message});
  }
};

const server = createServer((req, res) => {
  const json = (status, value) => {
    res.writeHead(status, {'content-type': 'application/json'});
    res.end(JSON.stringify(value ?? null));
  };
  // Any page can send a request here, so none may bring the server down.
  answer(req, res, json).catch(error => {
    console.error(`${req.method} failed: ${error.message}`);
    res.headersSent ? res.destroy() : json(500, {error: 'That went wrong here'});
  });
});

server.on('error', error => {
  // Another start won the race; that server is the one everybody uses.
  if (error.code === 'EADDRINUSE') process.exit(0);
  throw error;
});
server.listen(PORT, '127.0.0.1', () => {
  // A test server leaves the Mac's own watches alone.
  tidyDaily(LAST_TIDY, tidy, scheduled && feature('watchman') ? dropWatches : undefined);
  // More often than the rest of the tidying, as it has to see for how long a daemon has done nothing.
  if (scheduled && feature('daemons')) setInterval(() => endDaemons().catch(error => console.error(`Daemons: ${error.message}`)), 5 * 60_000);
  if (scheduled && feature('fsevents')) setInterval(() => freeFsevents().catch(error => console.error(`fseventsd: ${error.message}`)), 5 * 60_000);
  needs.start();
  backupDaily();
  const pictures = () => clearPictures().catch(error => console.error(`Pictures: ${error.message}`));
  pictures();
  setInterval(pictures, 3_600_000);
  // Answers go back to the inbox, and ticked todos leave the needs list, without waiting for the next sync.
  setInterval(() => settle().catch(error => console.error(`Inbox: ${error.message}`)), SETTLE_EVERY);
  if (scheduled) {
    // Measured first, so that the first routine does not call the Mac unmeasured.
    machine.start().finally(startRoutines);
    startWork();
    if (feature('map')) startMapNight();
    startDateNight();
    alerts.start();
    if (feature('printer')) printerWatch.start();
  }
});
