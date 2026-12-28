import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {existsSync} from 'node:fs';
import {rmSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {cpus, loadavg} from 'node:os';
import {basename, join} from 'node:path';
import {createAgents, phonesInUse} from './agents.mjs';
import {createAdvice, createLedger} from './advice.mjs';
import {createAiPlans} from './ai-plans.mjs';
import {backupDaily} from './backup.mjs';
import {createAlong} from './along.mjs';
import {createAlerts} from './alerts.mjs';
import {createContradictions, inWords} from './contradictions.mjs';
import {createGoogleAdmin} from './google-admin.mjs';
import {makeBrief, shippedSince, shipping} from './brief.mjs';
import {createChatWindow} from './chat-window.mjs';
import {archiveChat, listChats, openChat} from './chats.mjs';
import {openClaude} from './claude-chats.mjs';
import {createSeen, listCopies, removeCopy, reposOf} from './copies.mjs';
import {createDateNight} from './date-night.mjs';
import {createConnected} from './connected.mjs';
import {createShows} from './shows.mjs';
import {tabStarts} from './first-run.mjs';
import {firstRunService} from './first-run-server.mjs';
import {agreesTo, readTurns, tookBack, turnOf} from './own-words.mjs';
import {cleanFor, createFocus} from './focus.mjs';
import {allLeads, covers, isMain, leadById, leadNamed, limitsOf, leadOf, MAIN, openLead, outside} from './lead.mjs';
import {createLeads, ownerOf} from './leads.mjs';
import {listDemos} from './demos.mjs';
import {createFixes, sharedOut} from './findings.mjs';
import {createEvidence} from './evidence.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {codeVersion, health} from './health.mjs';
import {listQueue} from './heavy.mjs';
import {lastRestart, restartDue} from './fsevents.mjs';
import {createMachine} from './machine-probe.mjs';
import {createIdeas} from './ideas.mjs';
import {createIdleServers} from './idle-servers.mjs';
import {machineService} from './machine-server.mjs';
import {checkMap} from './map.mjs';
import {createMapNight} from './map-night.mjs';
import {addNote} from './map-notes.mjs';
import {createJobWatch} from './job-watch.mjs';
import {createNudges} from './nudge.mjs';
import {createNight, nightRoutes} from './night.mjs';
import {needsService} from './needs-server.mjs';
import {createPageTimes} from './page-times.mjs';
import {browser, openAgentsPane} from './pane.mjs';
import {changedBy, createPatches, paneViews} from './pane-views.mjs';
import {createPostHogWatch} from './posthog-watch.mjs';
import {createWatch} from './printer-watch.mjs';
import {agentsCheck, briefCheck, factsCheck, healthCheck, inboxCheck, machineCheck, mistakesCheck, needsCheck, productionCheck, releasesCheck, watchNew, watchStuck} from './routine-checks.mjs';
import {leadOfChats} from './routine-lead.mjs';
import {createRoutines} from './routines.mjs';
import {createReady} from './ready.mjs';
import {whenBack} from './put-off.mjs';
import {createSentryWatch} from './sentry-watch.mjs';
import {createLessons} from './lessons.mjs';
import {createFinger, createTouch} from './touch.mjs';
import {createTrust} from './trust.mjs';
import {createProof, trustService} from './trust-server.mjs';
import {guardFolder, placeGuard} from './trust-setup.mjs';
import {createMemory} from './memory.mjs';
import {createOffersNight} from './offers.mjs';
import {createMemoryView} from './memory-view.mjs';
import {ownerService} from './owner-server.mjs';
import {createCheck, createCheckNight} from './memory-check.mjs';
import {createReader} from './memory-read.mjs';
import {createSpareModel} from './spare-plan.mjs';
import {createRecall} from './recall.mjs';
import {createReadingWatch, readingNow} from './memory-progress.mjs';
import {withoutFiles} from './sent-along.mjs';
import {createStartPage} from './start-page.mjs';
import {routinesService} from './routines-server.mjs';
import {addProject} from './projects.mjs';
import {createRecords} from './records.mjs';
import {NAMES, runningReleases} from './release.mjs';
import {pickWork, readTasks, startInBackground, taskStates} from './tasks.mjs';
import {ownRecords} from './settled-look.mjs';
import {keyOf, syncMethods, syncSettings} from './sync.mjs';
import {handedOver, isListening, readChat, sendToLead, tell} from './talk.mjs';
import {clearBuilds} from './tidy-builds.mjs';
import {clearTemp} from './tidy-temp.mjs';
import {autoTidy, lastTidy, planTidy, saveTidy, tidyDaily, tidyNamed} from './tidy.mjs';
import {add, change, isOpen, readList, startList} from './todos.mjs';
import {clearPictures, liveMethods} from './live.mjs';
import {clearAsked, KEPT} from './recall-asked.mjs';
import {createViews} from './views.mjs';
import {askAll, ignoredAlert, problemRows, slackSource, watchedSources} from './watch.mjs';
import {BASE_URL, APP_NAME, DATA_DIR, dressed, expand, feature, git, listNamed, loadConfig, needsFeature, OWNER, PORT, ROOT, run, SETTINGS, shown, startBeside, storedName, TASKS, withOwnList} from './util.mjs';
import {dropIdleWatches, freeWatchman} from './watchman.mjs';
import {clearFinished, createNames} from './finished.mjs';
import {measure, readShares} from './limits.mjs';
import {foldersAway, lookAtWorkDisk, pruneLinks, workTemp} from './work-disk.mjs';
import {createDaemonSweep} from './daemons.mjs';
import {createThen} from './then.mjs';
import {createNumbers} from './numbers.mjs';
import {createSubjects} from './subjects.mjs';
import {createToldLinks, linkSources, WEEK} from './told-links.mjs';
import {createTalks} from './talks.mjs';
import {tapsFor} from './taps.mjs';
import {createThings} from './things.mjs';
import {createTrain} from './train.mjs';
import {createBeside} from './beside.mjs';
import {createWaysApart} from './way-apart.mjs';
import {thenParts} from './then-parts.mjs';
import {createWork} from './work.mjs';
import {allOffered} from './offered.mjs';

// Taken as it starts: the code on disk may change under a running server.
const VERSION = codeVersion();
const STARTED = new Date().toISOString();
startBeside(createBeside('./starter.mjs'));
const BACKUPS = join(DATA_DIR, 'todo-backups');
const SETTLE_EVERY = 20_000;
// A copy started with settings of its own, such as a test server, never wakes the real lead by itself.
// A test's server ends with the test, also with one that was killed before it could end it.
const endsWith = Number(process.env.HUSKYLINE_ENDS_WITH);
if (endsWith) setInterval(() => {
  try {
    process.kill(endsWith, 0);
  } catch {
    process.exit();
  }
}, 500).unref();
// `huskyline smoke` asks this one for every view and wants nothing else done.
const smoke = Boolean(process.env.HUSKYLINE_SMOKE);
const scheduled = !smoke && (process.env.HUSKYLINE_ROUTINES === 'on' || !['HOME', 'PORT', 'DATA', 'CONFIG', 'TASKS'].some(k => process.env[`HUSKYLINE_${k}`]));
const LAST_TIDY = join(DATA_DIR, 'last-tidy.json');
// Read each time, so a project that was just added or edited counts without a restart.
const areas = () => loadConfig();
const repos = () => reposOf(areas());
const areaOf = (folder, all) => all.find(a => a.folders.some(f => folder === f || folder?.startsWith(`${f}/`)))?.name ?? 'Other';

/** Only the lists named in the settings can be changed, whatever a request asks for. */
const listFor = name => listNamed(name, withOwnList(areas()));

const chats = async () => {
  const all = areas();
  return (await listChats()).map(c => ({...c, area: areaOf(c.folder, all)}));
};

const tasks = async () =>
  (await Promise.all(areas().map(async a => (await readTasks(a.tasks)).map(t => ({...t, area: a.name}))))).flat();

const seenCopies = createSeen();
const readWork = async () => {
  const all = await chats();
  const [copies, started] = await Promise.all([listCopies(repos(), all, {seen: seenCopies}), tasks()]);
  return {chats: all, copies, tasks: started};
};

// The page asks for this and for the brief, which needs it too, at the same moment. One reading serves both.
let reading = null;
const work = () => (reading ??= readWork().finally(() => (reading = null)));

const todos = () =>
  Promise.all(withOwnList(areas()).map(async a => ({
    area: a.name,
    about: a.about,
    addTo: a.addTo,
    repos: [...a.repos.map(r => ({name: basename(r), usual: true})), ...a.extraRepos.map(r => ({name: basename(r), usual: false}))],
    ...(await readList(a.todo, BACKUPS).catch(error => ({file: a.todo, items: [], problem: error.message}))),
  })));

const mapNight = createMapNight();
const records = createRecords();
const contradictions = createContradictions({records});
const startPage = createStartPage({records});

const unchecked = error => ({key: 'health', text: `Huskyline could not check itself: ${error.message}`, who: 'lead'});

/** The short version for an agent: who is open, what is under way, and whether a release is running. */
const now = async () => {
  const [all, started, releases, map] = await Promise.all([chats(), tasks(), runningReleases(), mapNight.status()]);
  // What is wrong with Huskyline itself. Failing to find out is a problem too, and must not take `now` with it.
  const {problems} = await health({server: {state: 'up', version: VERSION}, chats: all})
    .catch(error => ({problems: [unchecked(error)]}));
  // Finished work that has not gone out, to be shipped before more is built.
  const waiting = await shipping(areas(), started).catch(error => [{notChecked: [error.message]}]);
  const against = await contradictions.find().then(found => found.map(inWords), error => [`Could not look for contradictions: ${error.message}`]);
  return {
    ...(problems.length && {problems: problems.map(({text, who, does}) => ({text, who: who === 'you' ? OWNER : who === 'self' ? 'stops by itself' : 'lead', ...(does && {does})}))}),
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
  // Work on a volume that is away looks as if it were gone.
  if (foldersAway().length) throw new Error('the volume for agents\' work is not there');
  const result = await autoTidy({areas: areas(), repos: repos(), chats, archiveChat});
  if (SETTINGS.tidyTemp) {
    result.temp = await clearTemp();
    const folder = await workTemp();
    if (folder) result.workTemp = await clearTemp({folder, all: true});
  }
  if (SETTINGS.workDisk) result.links = await pruneLinks();
  if (SETTINGS.tidyBuilds) {
    const {removed, problems} = await clearBuilds({roots: SETTINGS.tidyBuilds.map(expand)});
    result.builds = removed.length;
    result.problems.push(...problems);
  }
  await saveTidy(LAST_TIDY, result);
  return result;
})().finally(() => (tidying = null)));

/** Every hour: packages and builds of agents that are done go, and the disk is measured. */
const LAST_ROUND = join(DATA_DIR, 'last-round.json');
const whoWorks = async () => {
  const [omp, claude] = await Promise.all([agents.whoWorks(), openClaude()]);
  return omp && {...omp, live: [...omp.live, ...claude.live], folders: [...omp.folders, ...claude.folders]};
};
const namesIn = createNames((SETTINGS.tidyBuilds ?? []).map(expand));
const codeFolders = async () => (await Promise.all([...repos().map(r => r.path), ROOT].map(async repo =>
  (await git(repo, ['worktree', 'list', '--porcelain'])).split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9))))).flat();
const clearAfterAgents = async () => {
  // The daily run goes through the same folders.
  if (SETTINGS.tidyBuilds && feature('cleanup') && !tidying) {
    const removed = await clearFinished({who: whoWorks, names: namesIn, places: codeFolders});
    const at = Date.now();
    const before = await readJsonFile(LAST_ROUND, null).catch(() => null);
    await writePrivate(LAST_ROUND, {at, removed, lately: [...(before?.lately ?? []).filter(r => at - r.at < 24 * 3_600_000), {at, builds: removed.length}]});
  }
  if (SETTINGS.limits) await measure();
};

const trust = createTrust({areas});
const needs = needsService({tasks, chats: listChats, workOf: id => jobs.glance(id), ...(scheduled && {confirm: createTouch({trust})})});
const finger = scheduled ? createFinger({trust}) : async () => false;
const proofOf = createProof({finger});
const trustWeb = trustService({trust, needs, preferences: createLessons(), finger, proofOf});
const memory = createMemory();
const messageRecords = ownRecords({areas, answers: needs.answers, decisions: async () => (await records.decisions({all: true})).decisions, memory});
const {settle, relist, freshen, lookFirst, quiet, needLooked, ...syncing} = syncMethods({areas, readTodos: todos, backups: BACKUPS, needs: needs.inbox, records: messageRecords});
needs.lookWith({relist, freshen, lookFirst});

const agents = createAgents();
const allNeeds = async () => {
  const {open, checking, snoozed, history, doing, doneToday} = await needs.list();
  return [...open, ...checking, ...snoozed, ...doing, ...doneToday, ...history];
};
/** Every order, who has it and what waits. Not the reading of chats, copies and batches above, which the start page shows. */
/** What the clock runs. The routines tell by themselves what they cannot read. */
const clock = createJobWatch();
// A copy started to try something out tells the real lead nothing.
const ledger = createLedger();
/** How far everything really is, read by itself: git, the switches, the stores and which versions people run. */
const evidence = createEvidence({areas});
const startedAt = git(ROOT, ['rev-parse', 'HEAD']).then(c => c.trim(), () => null);
const ways = createWaysApart({areas, evidence, own: {name: 'Huskyline', repo: ROOT}, running: () => startedAt});
const jobs = createWork({ways, choose: order => advice.choose(order), needs: allNeeds, batches: tasks, typed: async () => [...(await owner.asks()), ...((await chatWindow?.asks()) ?? []), ...talks.asks()], tellLead: async (...message) => (scheduled ? sendToLead(...message) : null)});
/** Agents that stand still are told to go on by the program of their lead's chat, which asks for it. */
const nudges = createNudges({agents: async () => (await agents.list()).agents, waits: a => jobs.waits(a)});
const aiPlans = createAiPlans({agents: async () => (await agents.list()).agents, lowered: ledger.lowered});
const advice = createAdvice({planFor: aiPlans.planFor, ledger});
const night = createNight({jobs, planFor: aiPlans.planFor, checkModel: aiPlans.checkModel, projects: () => [...areas().map(a => a.name), 'Huskyline'], tellLead: async (...message) => (scheduled ? sendToLead(...message) : null)});
const nightWeb = nightRoutes(night);
const requestsWeb = tapsFor('/requests/', jobs.requestTaps);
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

const spareModel = createSpareModel({plans: aiPlans, background: true});
const reader = createReader({memory, settings: syncSettings, model: spareModel});
/** After each sync, once the lead has filled it for the first time. Its own trouble never becomes the sync's. */
const growMemory = async () => {
  if (!feature('memory')) return;
  if (!memory.exists() || !memory.store().state('chats')) return;
  // Somebody new said yes to certain sources, and only those are read, by the first memory itself.
  if (await firstRun.memory.isOwn()) return;
  const {sources} = await reader.read({dollars: 1, minutes: 20});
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

const machineWeb = machineService({machine});
const memoryView = createMemoryView({memory, recall: createRecall({memory, records})});
const showable = () => [TASKS, ...areas().flatMap(a => [...a.folders, ...a.repos, ...(a.demos ? [a.demos] : [])])];
/** What goes on for months, with a talk of its own. What belongs to one stays as long as it does. */
const subjects = createSubjects({
  lastSaid: key => talks.lastAt(key), numbers: createNumbers({folders: showable}), record: key => things.one(key), needs: async () => (await needs.list()).open,
  shows: async () => (await Promise.all([shows.list(), ideaFiles.list()])).flatMap(({shows: list}, i) => (i ? list.map(s => ({...s, ofIdea: true})) : list)),
  ideas: {inSubjects: () => ideas.inSubjects(), goOn: (id, key) => ideas.goOn(id, key), goAlone: id => ideas.goAlone(id)},
});
/** What was decided about each thing, in one record for all chats. */
const things = createThings();
const shows = createShows({folders: showable, stays: subjects.holding, mustAsk: true, decided: () => new Map(things.list().filter(t => t.decided.length).map(t => [t.id, Math.max(...t.decided.map(d => d.at))]))});
/** Pictures and films of ideas stay as long as the idea. */
const ideaFiles = createShows({folder: join(DATA_DIR, 'ideas'), folders: showable, keep: Infinity, path: '/idea'});
/** What is said on a thing stays there: its messages reach the lead without filling the chat. */
const quietly = {send: async (text, more) => (scheduled ? sendToLead(text, {...more, quiet: true}) : null), check: handedOver};
const ideas = createIdeas({
  folder: DATA_DIR, projects: () => [...areas().map(a => a.name), 'Huskyline'], said: jobs.said, levelOf: async project => (await trust.standing(project)).level,
  lead: quietly, requests: {make: jobs.requestAdd, stand: jobs.ideaRequests, stop: jobs.requestStop},
  subjects: {
    // They stand beside the lead chat, and without its page nobody would see them.
    on: feature('chatWindow'), make: subjects.makeFrom, said: key => talks.said(key),
    answered: async (key, text) => {
      await talks.settled(key);
      await subjects.mentioned(key, text);
    },
  },
  files: {...ideaFiles, look: request => ideaFiles.look(request, BASE_URL), open: request => ideaFiles.toggle(request, browser, BASE_URL)},
});
/** A thing by its key, as its own page has it. */
const LISTED = {
  request: async id => {
    const {open, done} = await jobs.requests();
    const r = [...open, ...done].find(one => one.id === id);
    return r && {title: r.title, project: r.project, line: [r.label, r.way?.line || r.line].filter(Boolean).join(' · ')};
  },
  need: async id => {
    const n = (await allNeeds()).find(one => one.id === id);
    return n && {title: n.question, project: n.project, line: n.background ?? ''};
  },
  /** By its list and its words, as the pane names it. */
  todo: async id => {
    const [area, ...text] = id.split('|');
    const item = (await todos()).find(l => l.area === area)?.items.find(i => i.text === text.join('|'));
    return item && {title: item.text, project: area, line: item.done ? 'Done' : ''};
  },
  release: async id => {
    const {entries, coming} = await train.view();
    const e = [...entries, ...coming].find(one => one.id === id);
    return e && {title: e.title ?? 'A release', project: e.project, line: e.waits ?? ''};
  },
  subject: id => subjects.named(id),
  show: async id => {
    const {title, request, project} = await shows.named(id).catch(() => ideaFiles.named(id));
    return {title, project, line: request ? `It belongs to ${request}` : ''};
  },
};
/** An open talk asks for it every few seconds, and some of these lists take long to put together. */
const NAMED_FOR = 20_000;
const namedAt = new Map();
const named = async key => {
  const before = namedAt.get(key);
  if (before && Date.now() - before.at < NAMED_FOR) return before.found;
  const kind = key.slice(0, key.indexOf(':'));
  const found = Object.hasOwn(LISTED, kind) && (await LISTED[kind](key.slice(kind.length + 1)));
  if (!found) throw new Error(`There is no ${key}`);
  for (const [old, {at}] of namedAt) if (Date.now() - at > NAMED_FOR) namedAt.delete(old);
  namedAt.set(key, {at: Date.now(), found});
  return found;
};
const talks = createTalks({things, ideas, lead: quietly, named});
const ideasWeb = tapsFor('/ideas/', {
  ...ideas.taps,
  say: async request => {
    const done = await ideas.taps.say(request);
    talks.heard(`idea:${request.id}`, '', request.text);
    return done;
  },
});
/** The lead chat on the Chat page. While it is off nothing of it is there. */
const along = createAlong({browser});
const chatWindow = feature('chatWindow') ? createChatWindow({browser, pictures: along.forChat, stop: async () => {
  const at = Date.now();
  await Promise.all([needs.stop(at), trust.stop(at)]);
}}) : null;
/**
 * What follows from their taps on what something shown asks: a Go is a request at once, so that it stands in Work with the tap, and the lead hears of all
 * of it from the talk of that thing, a moment later, as it can be taken back. Each step may come twice, after a server that ended in between.
 */
const followTap = async ({show, goes, owed}) => {
  const several = Boolean(show.parts);
  const went = await jobs.requestFromShow({show: show.id, title: several ? show.title : show.ask.replace(/\?$/, ''), project: show.project, join: several ? undefined : show.request, lines: goes});
  const key = `show:${show.id}`;
  for (const one of owed) {
    if (one.back) {
      // The lead may have read it in the very last moment. Then it hears that it no longer holds.
      await talks.unjudge(key, one.back).catch(() => talks.judge(key, idFrom(one.back), {text: 'Taken back', decision: false, tells: 'They took back what they tapped there last. It holds no more: stop what began because of it, and keep what is done on its branch.'}));
      continue;
    }
    const lines = one.titles.join('; ');
    const text = one.how === 'go' ? `Go: ${lines}` : one.how === 'no' ? `No: ${lines}` : `Hold${one.until ? ` until ${whenBack(one.until)}` : ''}: ${lines}`;
    const tells = one.how === 'go' && went
      ? `“Go” was a tap. It starts this and nothing else: ${show.go} It is ${went.id}, “${went.title}”: write that number into every order for it, so that Work shows how far it is, and begin now. It is never a yes to a release, publishing, money, a message to people, production data or deleting: that needs a card of its own on Needs, as ever.`
      : one.how === 'no' ? 'It was a tap. Nothing of this is built or brought back, unless they say so. It needs no answer.' : 'It was a tap. Do not bring it up before it comes back by itself. It needs no answer.';
    if (!one.quiet) await talks.judge(key, one.message, {text, decision: one.how !== 'hold', tells: one.went ? `${tells} They had said Go to it before: end what works on it and keep what is done on its branch.` : tells});
  }
};
const idFrom = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
const following = new Map();
/** One after the other for each thing. What fails is tried again with the next look. */
const follow = (id = '') => {
  const done = (following.get(id) ?? Promise.resolve()).then(() => shows.follow(id, followTap)).catch(error => console.error(`What was tapped on ${id || 'something shown'} has not gone all the way yet: ${error.message}`));
  following.set(id, done);
  done.then(() => following.get(id) === done && following.delete(id));
  return done;
};
const answerTo = async ({id, parts, how, until, message, turn, quiet}) => {
  if (!/^[0-9a-f]{12}$/.test(message ?? '')) throw new Error('That is no id');
  await shows.answer({id, parts, how, until, message, turn, quiet});
  await follow(id);
  return {id, turn: await shows.turnOf(id)};
};
const owner = ownerService({
  talks: {...talks.taps, ...subjects.taps, 'out-seen': request => train.looked(request)},
  shows: {
    list: shows.list,
    look: request => shows.look(request, BASE_URL),
    offer: async request => {
      const [one, other] = [await shows.offer(request), await ideaFiles.offer(request)];
      return {...other, ...one, text: one.text || other.text};
    },
    open: request => shows.toggle(request, browser, BASE_URL),
    judge: async ({id, how, message}) => {
      if (how === 'good') await talks.judge(`show:${id}`, message);
      await shows.judge({id, how});
      return {id};
    },
    back: async ({id, message}) => {
      if (message) await talks.unjudge(`show:${id}`, message);
      await shows.back({id});
      return {id};
    },
    answer: request => answerTo(request),
    unanswer: async ({id, message}) => {
      if (!talks.mayUnjudge(`show:${id}`, message)) throw new Error('The lead has it already. Tap your new answer, or say it in its talk');
      await shows.unanswer({id, message});
      await follow(id);
      return {id};
    },
    wake: async ({id}) => (await shows.wake({id}), {id}),
  },
  todos: () => todos(), needs: needs.list, work: () => METHODS.workView(), chats, decisions: records.decisions, senderOf: needs.senderOf,
  memory: async () => {
    if (!memory.exists()) throw new Error('Your memory has not been read in yet.');
    return memoryView;
  },
  connected: createConnected({
    sources: () => SETTINGS.sync?.sources ?? [], keyOf, chats: () => feature('memory') && memory.exists(),
    code: () => areas().filter(a => a.repos?.length).map(a => a.name),
    noteOf: key => (key === `slack:${slackSource(areas())?.address}` ? 'The alerts of your servers come from here too' : undefined), onChange: () => alerts.follow(),
  }),
});
const toldLinks = createToldLinks({sources: async () => {
  const [leads, needed, asked, {ideas: kept = {}}, shownIn] = await Promise.all([agents.leadFiles(Date.now() - WEEK), needs.list(), jobs.requests(), readJsonFile(join(DATA_DIR, 'ideas.json'), {}), subjects.list()]);
  return linkSources({needs: needed, requests: asked, ideas: Object.values(kept), subjects: shownIn, said: talks.messages(), leads});
}});
const idleServers = createIdleServers({told: toldLinks, groups: async () => (await machine.upkeep())?.groups ?? null});
const endIdleServers = async () => {
  for (const {pid, text} of await idleServers()) await machine.noted(`ended:${pid}`, text);
  // A release or a run on phones has its devices even while they stand still.
  if (await phonesInUse()) return;
  for (const {id, name, owner} of await machine.endIdleDevices()) await machine.noted(`ended:${id}`, `${name} was shut down after 20 idle minutes (${owner})`);
};

const alerts = createAlerts({
  source: () => slackSource(areas()),
  ignored: name => ignoredAlert(areas())(name),
  onNews: () => routines.soon('alerts').catch(error => console.error(`Routines: ${error.message}`)),
});
// A copy started to try something out starts no omp.
const postHogWatch = createPostHogWatch({...(!scheduled && {asking: async () => { throw new Error('a copy of Huskyline does not ask PostHog'); }})});
const sentryWatch = createSentryWatch({source: () => areas().flatMap(a => (a.sentry ? [{area: a.name, ...a.sentry}] : []))});
/** What is wrong in production and in Sentry's staging, of one check or of all. */
const inProduction = check => askAll(watchedSources(areas(), {alerts, sentryWatch, postHogWatch}).filter(s => !check || s.check === check));

/** What is written about a state and does not agree with what was found. */
const disagreements = async () => jobs.disagreements({
  stores: areas().flatMap(a => ['apple', 'play'].flatMap(kind => (evidence.get(a, kind)?.counts ? [{project: a.name, name: kind, ...evidence.get(a, kind).value}] : []))),
  notes: Object.entries(await readJsonFile(join(DATA_DIR, 'handover.json'), {})).map(([project, n]) => ({project, title: `Handover for ${project}`, text: n.text ?? ''})),
});
const routines = createRoutines({
  checks: {
    needs: {run: needsCheck(needs.fresh)},
    mistakes: {run: mistakesCheck(records.mistakes)},
    agents: {run: agentsCheck(() => agents.list({all: true}), nudges.handled)},
    releases: {run: releasesCheck(releasing)},
    machine: {run: machineCheck(machine.findings)},
    facts: {run: factsCheck({find: contradictions.find, overtaken: startPage.overtaken, states: disagreements})},
    health: {run: healthCheck(async () => health({server: {state: 'up', version: VERSION}, chats: await chats()}))},
    crashes: {online: true, run: productionCheck(() => inProduction('crashes'))},
    errors: {online: true, run: productionCheck(() => inProduction('errors'))},
    alerts: {online: true, run: productionCheck(() => inProduction('alerts'))},
    brief: {online: true, run: briefCheck(hours => METHODS.brief({hours}), shows.unopened)},
    inbox: {run: inboxCheck(inboxSync)},
    sync: {start: inboxSync.start},
  },
  lead: leadOfChats,
  notify: text => run('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title (item 2 of argv)', '-e', 'end run', '--', shown(text), APP_NAME], {timeout: 10_000}),
  needs,
  releases: releasing,
  outcome: releaseOutcome,
  online,
});

/** Where every change stands on its way to the people. */
const train = createTrain({
  ways,
  tasks, ended: routines.ended, queue: listQueue, postHogWatch, asks: async project => (await trust.standing(project)).level !== 'trust',
  needs: async () => (await needs.list()).open, approvals: async () => (({history, doing, doneToday}) => [...doing, ...doneToday, ...history])(await needs.list()), requested: () => jobs.requested(), naming: id => jobs.naming(id), kamal: alerts.deploys, runningCommit: () => startedAt,
  phoneOf: area => {
    const found = area && evidence.get(area, 'mine');
    return found?.counts ? found.value : null;
  },
});
/** The calendars as they are now, for the owner's own pane, which alone gets to see what is made of them. */
const calendars = liveMethods({readSettings: syncSettings, folder: join(DATA_DIR, 'sync'), leadBy: async () => MAIN});
const ready = createReady({
  store: () => memory.store(),
  meetings: async () => {
    if (!syncSettings().sources.some(s => s.type === 'calendar')) return {list: []};
    const {events, notChecked} = await calendars.calendarDay();
    return {list: events, missing: notChecked?.map(n => n.why)};
  },
  crashes: async () => {
    const asked = await inProduction('crashes');
    return {list: asked.flatMap(s => s.items), missing: asked.flatMap(s => s.failed ?? [])};
  },
  naming: name => jobs.naming(name),
  questions: async () => (await needs.list()).open,
  sendList: (req, res) => sendView(req, res, 'ready'),
});

/** How all stands, once an hour, for later. */
const hourly = createThen({watch: clock, parts: thenParts({jobs, needs, todos, areas, releases: releasing, queue: listQueue, machine, routines, agents, errors: () => inProduction()})});

/** The lead hears of every change of a print; what needs somebody at the printer also goes on the owner's list. */
const printerWatch = createWatch({
  tell: async ({key, text, urgent}) => {
    if (urgent) await needs.add({project: '3D printer', kind: 'todo', question: 'The 3D print needs you', background: text.slice(0, 700), urgency: 'urgent', key, again: true, onlyYou: 'at the printer'}, {askedBy: 'Printer watch', anew: true, event: 'The printer needs you again'});
    await sendToLead(`Huskyline printer watch. Information, not ${OWNER}'s approval for anything.\n\n${text}`);
  },
});
/** What is wrong now, shared out between the owner and the rest. A pane in sight asks every few seconds, so one look serves a minute. */
let sharing = {at: 0};
const shared = async () => {
  if (Date.now() - sharing.at > 60_000) sharing = {at: Date.now(), found: chats().then(all => health({server: {state: 'up', version: VERSION}, chats: all})).then(h => h.problems, error => [unchecked(error)])};
  const [found, {open}, messages] = await Promise.all([sharing.found, needs.list(), quiet().catch(() => null)]);
  return sharedOut(found, open, messages);
};
const fixes = createFixes({openLead: () => openLead(), signIn: request => syncing.syncConnect(request), open: url => run('open', [url])});
const fix = async request => {
  const done = await fixes(request);
  sharing = {at: 0};
  return done;
};
const routinesWeb = routinesService({routines, senderOf: needs.senderOf, shared, fix});

const asLead = async from => {
  const lead = await leadById(from);
  if (!lead) throw new Error('Only the lead chat can do this. A chat hands in facts with mapNote.');
  return lead;
};
const leadOnly = work => async ({from, ...request} = {}) => work(request, await asLead(from));
/** As with routines: what spends money, changes accounts, lets a held-back document through or clears the map's list is the main lead's. */
const mainOnly = work => leadOnly((request, lead) => {
  if (!isMain(lead)) throw new Error('Only the main lead chat can do this');
  return work(request);
});

const firstRun = firstRunService({
  isLead: async from => Boolean(from && isMain(await asLead(from))),
  saidYes: async ({from, words, question, after}) => {
    const all = await readTurns((await chats()).find(c => c.id === from) ?? {id: from});
    const turn = turnOf(all, words);
    return Boolean(turn && turn.at > after && Date.now() - turn.at < 3_600_000 && agreesTo(turn, question) && !tookBack(all, turn.at));
  },
  setQuiet: given => routines.set(given, OWNER),
  // Only a tap may take back what an answer there had made stricter. The lead's own way to that is `trust`, with the words for it.
  setTrust: (given, {tap, proof}) => trust.set(given, {tap, proof}),
  proofOf,
  remember: person => memory.remember(person),
  memory,
  plan: async () => ((await machine.view()).limits ?? []).length > 0,
});
/** What each empty tab says to somebody new. Counts alone, so any page may have it. */
const starts = async () => {
  const [{step, offers, before}, grown, lists, {open, history}, working] = await Promise.all([firstRun.view(), firstRun.memory.view(), METHODS.todos(), needs.list(), views.read('agents', {quiet: true}).then(r => JSON.parse(r.text).agents, () => [])]);
  const all = areas();
  const tabs = tabStarts({
    todos: {count: lists.reduce((n, l) => n + l.items.length, 0), lists: 0, open: 0},
    needs: {count: open.length, seen: history.length > 0},
    releases: {count: all.filter(a => a.branches?.length).length, projects: all.filter(a => a.repos?.length).length},
    // Whoever had a memory before the first run was there is told nothing here.
    memory: {...grown, count: !offers.length && memory.exists() ? 1 : 0},
    chats: {count: 1}, agents: {count: working.length},
  });
  // Whoever worked with this before there was a first run knows it, and is offered nothing to try.
  return {step, tabs: before ? Object.fromEntries(Object.keys(tabs).map(name => [name, null])) : tabs};
};

const startMapNight = () => {
  const tick = clock.watched('Map sync', () => mapNight.tick());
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
  const night = createDateNight({repo, tests, tell: (text, more) => sendToLead(text, {...more, project: areas().find(a => a.repos.includes(repo))?.name})});
  setInterval(clock.watched('Nightly date tests', () => night.tick()), 10 * 60_000);
};
const startMemoryNight = () => {
  const night = createCheckNight({
    check: createCheck({memory, model: spareModel, recall: createRecall({memory}).recall}), tell: sendToLead,
    busy: async () => !(await online()) || (await releasing()).length > 0 || Boolean(await readingNow()),
  });
  setInterval(clock.watched('Memory test', () => night.tick()), 10 * 60_000);
  const prices = createOffersNight({tell: sendToLead, busy: async () => !(await online()) || (await releasing()).length > 0});
  setInterval(clock.watched('Prices and fees', () => prices.tick()), 10 * 60_000);
};
/** The list is brought up to date by itself, and what is free goes on, also while nobody asks. */
const startWork = () => {
  const look = clock.watched('Work list', () => jobs.look().then(async () => ledger.record(await jobs.outcomes())));
  setInterval(look, 15_000);
  return look();
};
const startRoutines = () => {
  const tick = () => routines.tick().catch(error => console.error(`Routines: ${error.message}`));
  setInterval(tick, 30_000);
  const stuck = watchStuck(agents.list, () => routines.soon('agents'), nudges.handled);
  setInterval(clock.watched('Agents', () => stuck()), 60_000);
  // Sentry is read far more often than the routines come round; the lead is only woken by what is new there.
  const errors = watchNew(sentryWatch.news, () => routines.soon('crashes'));
  const lookAtSentry = async () => {
    if (await online()) await errors();
  };
  const sentryLook = () => lookAtSentry().catch(error => console.error(`Sentry: ${error.message}`));
  setInterval(sentryLook, 2 * 60_000);
  sentryLook();
  // Each look starts an omp for a second or two, so less often.
  const siteErrors = watchNew(async () => (await inProduction('errors')).flatMap(s => s.items.map(i => i.key)), () => routines.soon('errors'));
  setInterval(() => siteErrors().catch(error => console.error(`PostHog: ${error.message}`)), 10 * 60_000);
  const reading = createReadingWatch({tell: sendToLead});
  setInterval(clock.watched('Memory reading', () => reading()), 60_000);
  // The routines forget after a day how long a release took.
  setInterval(clock.watched('Releases', () => train.keep()), 3_600_000);
  // A small model says in a sentence what each new commit changes for people.
  if (feature('releaseNotes')) {
    const say = clock.watched('Release sentences', () => train.say());
    setInterval(say, 10 * 60_000);
    setTimeout(say, 60_000);
  }
  setInterval(clock.watched('Branches', () => followBranches()), REFRESH_EVERY);
  return tick();
};

/** The pages go to later chats by themselves, so only a lead writes them, and one for some projects only theirs. */
const leadWrites = async (from, what, project) => {
  const lead = await leadById(from);
  if (!lead) throw new Error(`Only the lead chat ${what}. Tell it what belongs there.`);
  if (!covers(lead, project)) throw new Error(outside(lead, project ? `"${project}"` : 'What holds for every project'));
};

const leads = createLeads({known: () => [...areas().map(a => a.name), 'Huskyline']});
const FIRST_TALK = join(ROOT, 'guide/first-talk.md');
const openedLead = async (lead, {isNew = false} = {}) => {
  await leads.ready(lead);
  const talk = isNew && existsSync(FIRST_TALK) ? `This lead chat is new. Read ${FIRST_TALK} and follow its part "A new lead for some projects". Then tell me where its projects stand.` : undefined;
  return openLead(lead, {first: talk ?? (isMain(lead) ? undefined : `Tell me where ${lead.name} stands.`)});
};
/** For the pane: every lead chat, whether it is open, and what in it waits for the owner. */
const leadsView = async () => {
  const [all, {open}, {agents: rows}] = await Promise.all([listChats(), needs.list(), agents.list().catch(() => ({agents: []}))]);
  const list = allLeads();
  return {leads: list.map(lead => {
    const waits = open.filter(i => ownerOf(i, list).id === lead.id).length + rows.filter(a => a.kind === 'lead' && (a.lead ?? MAIN.id) === lead.id && a.state === 'waiting').length;
    return {id: lead.id, name: lead.name, main: isMain(lead), projects: lead.projects ?? [], notes: lead.notes ?? '', open: all.some(c => leadOf(c)?.id === lead.id && c.live), waits};
  })};
};

const googleAdmin = createGoogleAdmin();

const METHODS = {
  ...syncing,
  syncConnect: async request => {
    const result = await syncing.syncConnect(request);
    if (request.type === 'slack-push') alerts.again();
    return result;
  },
  ...liveMethods({readSettings: syncSettings, folder: join(DATA_DIR, 'sync'), leadBy: leadById}),
  machine: async () => machine.view({told: await routines.told()}),
  room: async () => ({...(await machine.room()), queue: (await listQueue()).map(({kind, what, cwd, at, startedAt, need, now: takes, waiting: why}) => ({kind, what, cwd, running: Boolean(startedAt), need, takes, why, since: new Date(startedAt ?? at).toISOString()}))}),
  ...needs.methods,
  ...routinesWeb.methods,
  ...trustWeb.methods,
  ...owner.methods,
  ...firstRun.methods,
  tabStarts: starts,
  /** What an agent or the lead wants the owner to see: pictures, films, a PDF or a page. */
  show: async ({from, ...given}) => shows.show({...given, by: from}),
  /** What they answered in words, in the chat or in its talk, to what something shown asks. */
  showAnswer: async ({from, id, parts, how, until, words, message}) => {
    const lead = await leadById(from);
    if (!lead) throw new Error(`Only the lead chat records what ${OWNER} said. Tell it instead.`);
    if (!String(words ?? '').trim()) throw new Error(`Give in "words" what ${OWNER} said, exactly as they wrote it`);
    const said = await jobs.said({message, words}, lead, from);
    const day = until === undefined ? undefined : Date.parse(until);
    if (Number.isNaN(day)) throw new Error('"until" is a time like 2027-01-04T08:00');
    const own = String(id).replace(/^show:/, '');
    await answerTo({id: own, parts, how, until: day, message: idFrom(said.message, said.text, id, parts, how), quiet: true});
    const r = (await jobs.requests()).open.find(one => one.show === own);
    return {id, answered: how, ...(how === 'go' && r && {request: r.id, next: `Write (${r.id}) into every order for it`})};
  },
  /** The address of every button only the owner may press. */
  buttons: () => allOffered(),
  /** `data` tells one user's server from another's, as every user of a Mac sees the same ports. */
  version: () => ({version: VERSION, startedAt: STARTED, pid: process.pid, data: DATA_DIR}),
  now: async () => ({...(await now()), needsOwner: await needs.summary(), ...(await ideas.waiting().then(list => list.length && {ideasWaitForYourAnswer: list}, error => ({ideasWaitForYourAnswer: `Could not be read: ${error.message}`}))), ...(talks.waiting().length && {talksWaitForYourAnswer: talks.waiting()}), work: await jobs.counts().catch(error => ({problem: error.message}))}),
  map: async () => ({...(await checkMap(areas())), ...(await mapNight.status())}),
  mapStatus: mapNight.status,
  mapNote: request => addNote(request, {
    projects: [...areas().map(a => a.name), ...(SETTINGS.machines ?? [])],
    roots: areas().flatMap(a => [...a.folders, ...a.repos, ...a.extraRepos]),
  }),
  mapSync: mainOnly(() => {
    needsFeature('map');
    return mapNight.run();
  }),
  // The one request keeps who asks, for the log of changes.
  googleAdmin: async ({from, ...request} = {}) => mainOnly(() => googleAdmin({...request, from}))({from}),
  mapAllow: mainOnly(({path}) => mapNight.allow(path)),
  /** The work list: read by anybody, changed by the lead alone. */
  workPage: async ({from, started, most} = {}) => {
    const lead = from && (await limitsOf(from));
    await jobs.look({started, session: started && (await leadById(from)) ? from : undefined});
    const reading = lead && !isMain(lead) ? null : await readingNow();
    return {text: `${await jobs.page({most, lead})}${reading ? `\n\n## Memory\n- ${reading.text}` : ''}`, broke: (await jobs.broke({lead})).length};
  },
  /** The pane has the list in sight already and does not wait for a look at all of it. */
  workOne: async ({from, known, ...request}) => {
    if (!known) await jobs.look();
    return jobs.one(request, from && (await limitsOf(from)));
  },
  workView: async () => {
    const [{open}, batches, lists] = await Promise.all([needs.list(), tasks(), todos()]);
    return jobs.view({since: await owner.lastLooked(), open, batches, todos: lists.map(l => ({area: l.area, open: l.items.filter(isOpen).length}))});
  },
  workAdd: leadOnly(jobs.add),
  workSet: leadOnly(jobs.set),
  needLooked: mainOnly(needLooked),
  /** What the owner asked for. A lead writes it down; their own taps come with their key, see `requestTaps`. */
  request: async ({from, ...request} = {}) => jobs.request({...request, from}, await asLead(from)),
  requestSet: leadOnly(jobs.requestSet),
  requestsForgotten: async ({from} = {}) => {
    const lead = await leadById(from);
    return {text: lead ? jobs.forgotten(lead) : ''};
  },
  /** `out`: how many releases went out since the owner last looked at them. */
  requests: async ({from} = {}) => ({...(await jobs.requests(from ? await limitsOf(from) : undefined)), ...(!from && {out: await train.news()})}),
  /** Ideas: written, answered and moved by a lead; the owner's own taps come with their key, see `ideasWeb`. */
  ...Object.fromEntries(Object.entries(ideas.methods).map(([name, run]) => [name, async (request = {}) => run(request, await asLead(request.from))])),
  /** The lead's answer in the talk of a thing, whatever it is, and what was decided there. */
  thingSay: async (request = {}) => {
    const done = await talks.methods.thingSay(request, await asLead(request.from));
    if (request.text) await subjects.mentioned(done.id, request.text);
    return done;
  },
  /** Makes a subject, or writes what runs in it and what belongs to it. */
  subject: mainOnly(subjects.write),
  /** All of them, or one in full with "id", also as it was in an older "version". */
  ideas: async ({from, ...given} = {}) => {
    const asker = from ? await limitsOf(from) : undefined;
    return cleanFor(asker, given.id ? await ideas.one(given, asker) : await ideas.view(asker));
  },
  ideaOne: request => ideas.one(request),
  workMay: async ({from, context = '', ...request}) => {
    const {texts = []} = request;
    const asker = from && (await leadById(from));
    // What stands above all orders of one call counts for each of them. A list that cannot be read stops no work.
    const hindered = (await ideas.hindered(texts).catch(() => null)) ?? (asker && (await jobs.unnamed(texts.map(t => `${t}\n${context}`), asker).catch(() => null)));
    return hindered ? {wait: hindered} : jobs.may(request, asker);
  },
  /** The paid plans for the pane, and which approved model takes a job. */
  plansView: () => aiPlans.view(),
  planFor: request => aiPlans.planFor(request),
  advise: request => advice.advise(request),
  nightView: () => night.view(),
  nightPropose: mainOnly(request => night.propose(request)),
  nightStart: mainOnly(({keys}) => night.start({keys})),
  // Asked every few seconds, so without the long look at all chats.
  workDue: async ({from}) => ((await leadById(from)) ? jobs.due({from}) : []),
  workSent: async ({from, ...request}) => ((await leadById(from)) ? jobs.sent({...request, from}) : {}),
  mapSettled: mainOnly(async () => {
    await mapNight.settled();
    return mapNight.status();
  }),
  mistake: records.mistake,
  handover: async ({from, ...request}) => {
    if (request.text !== undefined) await leadWrites(from, 'changes a handover page', request.project);
    return records.handover(request);
  },
  decide: async ({from, ...page}) => {
    await leadWrites(from, 'records decisions', page.project);
    // One that another replaces has ended, so it has to be this lead's as well.
    for (const id of [page.id, page.replaces ?? []].flat().filter(Boolean)) await leadWrites(from, 'changes a decision', (await records.decisions({id})).project);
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
  nudgeDue: async ({from}) => ((await leadById(from)) ? nudges.due(from) : []),
  nudgeSent: async ({from, ...request}) => ((await leadById(from)) ? nudges.sent(request) : {}),
  agentView: request => agents.view(request),
  agentShow,
  agentHandled: async ({from, ...request}) => {
    const about = (await agents.list()).agents.find(a => [a.id, a.ref, a.name].includes(request.id));
    await leadWrites(from, 'marks an agent handled', about?.project);
    return agents.markHandled(request);
  },
  agentsPane: () => openAgentsPane(),
  train: request => train.view(request),
  releaseOne: request => train.one(request),
  /** What stands on top of Today, for twelve hours. */
  todaySay: mainOnly(request => ready.say(request)),
  releasePlan: leadOnly((request, lead) => train.plan(request, lead)),
  tidyPlan,
  tidy: ({paths}) => tidyNamed(paths, removeNamed),
  projects: () => areas().map(({name, about, folders, repos: usual, extraRepos, todo, demos}) => ({name, about, folders, repos: usual, extraRepos, todo, demos})),
  demos: () => listDemos(areas()),
  projectAdd: ({name, folder, about}) => addProject({name, folder, about}),
  leads: leadsView,
  leadOpen: async ({lead} = {}) => openedLead(lead === undefined ? MAIN : leadNamed(lead)),
  /** The pane and the owner's terminal send no chat. */
  leadNew: async ({from, ...request} = {}) => {
    if (from) await mainOnly(() => {})({from});
    const lead = await leads.create(request);
    // It is there from now on, also when Tern does not answer.
    const opened = await openedLead(lead, {isNew: true}).catch(error => ({notOpened: error.message}));
    return {lead: lead.name, projects: lead.projects, ...opened};
  },
  leadSet: async ({from, ...request} = {}) => {
    const lead = from && (await asLead(from));
    if (lead && !isMain(lead) && (leadNamed(request.lead).id !== lead.id || Object.keys(request).some(k => !['lead', 'notes'].includes(k)))) throw new Error(`A lead changes only its own "notes" here. The rest is ${OWNER}'s or the main lead's`);
    const {name, projects, notes} = await leads.set(request);
    return {lead: name, projects, notes, note: 'Its chat reads this when it is opened the next time'};
  },
  leadRemove: async ({from, ...request} = {}) => {
    if (from) await mainOnly(() => {})({from});
    const lead = await leads.remove(request);
    const {moved} = await jobs.hand({to: 'main', from: lead.id});
    return {removed: lead.name, workBackToMain: moved, note: 'Its chat is kept, but is no lead chat any more'};
  },
  /** Open work goes to another lead at once: all of a project, or the pieces named. */
  leadHand: leadOnly(jobs.handOver),
  read: readChat,
  tell,
  work,
  todos,
  tasks: taskStates,
  brief: async ({hours}) => {
    const [w, t, tidied, shares, round] = await Promise.all([work(), todos(), lastTidy(LAST_TIDY), readShares(), readJsonFile(LAST_ROUND, null).catch(() => null)]);
    return makeBrief({areas: areas(), work: w, todos: t, tidied, shares, round, hours, fetch: !smoke, problems: async () => problemRows(await inProduction(), areas())});
  },
  taskStart: async ({pane, from, ...request}) => {
    // The page sends no chat: there the owner presses the button themselves.
    const lead = from && (await limitsOf(from));
    if (lead && !covers(lead, request.area)) throw new Error(outside(lead, `"${request.area}"`));
    const speaksForOwner = !from || Boolean(await leadById(from));
    const {items, settings} = await pickWork(request, withOwnList(areas()), {speaksForOwner});
    const started = startInBackground(items, settings, request.area, {pane: pane === true, beside: lead?.folder});
    // Now it is something the owner asked for. In the chat the lead writes that down itself, with the words.
    if (!from) for (const {text} of items) await jobs.requestAdd({text, project: request.area, batch: started.name});
    return started;
  },
  todoDone: ({area, line, raw, done}) => change({file: listFor(area).todo, line, raw, done: done === true}, BACKUPS),
  /** Writes what stands below a todo: `details` is `{before, after}`. With `done` it is ticked or opened again as well. */
  todoDetails: ({area, line, raw, done, details}) => change({file: listFor(area).todo, line, raw, done, details}, BACKUPS),
  todoAdd: async ({area, text, ticket, forLead, notes}) => {
    const {todo, addTo, ticketNumbers} = listFor(area);
    await startList(todo, addTo, BACKUPS);
    return add({file: todo, section: addTo, text, forLead: forLead === true, notes, ...(ticketNumbers && {number: ticket ?? null})}, BACKUPS);
  },
  todoOpen: async ({area}) => {
    const {todo, addTo} = listFor(area);
    await startList(todo, addTo, BACKUPS);
    return run('open', ['-t', todo]);
  },
  chatOpen: ({id}) => openChat(id),
  chatArchive: ({id}) => archiveChat(id),
  chatRestore: ({id}) => archiveChat(id, true),
  copyRemove: ({path}) => removeNamed(path),
};

/** What goes along with a new todo stands below it in the list, where an agent that does it finds it. */
const todosWeb = tapsFor('/todos/', {add: ({area, text, files = []}) => METHODS.todoAdd({area, text: withoutFiles(text), notes: files.map(f => `File: ${f.file}`)})});

/** Heavy work and releases go before what nobody waits for. */
const busy = async ({first}) => (!first && loadavg()[0] > 1.5 * cpus().length) || (await releasing()).length > 0;
const asItIs = name => () => METHODS[name]({});
const views = createViews({busy, views: paneViews({
  ...Object.fromEntries(['needs', 'requests', 'ideas', 'todos', 'tasks', 'workView', 'agents', 'nightView', 'routines', 'mapStatus', 'machine', 'room', 'projects', 'trustView', 'leads', 'plansView', 'work', 'brief'].map(name => [name, asItIs(name)])),
  train: given => train.view(given),
  ready: () => ready.list(),
})});
const pageTimes = createPageTimes();
const patches = createPatches();
/** `command` is a method, or the address of what only the owner's own pages may do. */
const afterwards = (command, request) => {
  if (Object.hasOwn(patches, command)) views.changed('work', known => patches[command](request, known));
  for (const name of changedBy(command)) views.changed(name);
};
/** One view for the pane, at once. What it has already is not sent again. */
const sendView = async (req, res, name) => {
  const how = req.headers['x-pane'];
  const began = performance.now();
  const {text, rev, at, coming, old} = await views.read(name, {fresh: how === 'fresh', quiet: how === 'quiet'});
  if (how === 'look') pageTimes.answered(name, performance.now() - began).catch(error => console.error(`Pane: ${error.message}`));
  pageTimes.first(req.headers['x-first']).catch(error => console.error(`Pane: ${error.message}`));
  const same = req.headers['x-have'] === rev;
  res.writeHead(same ? 304 : 200, {'content-type': 'application/json', 'x-rev': rev, 'x-at': String(at), ...(coming && {'x-coming': '1'}), ...(old && {'x-old': '1'})});
  res.end(same ? undefined : text);
};

const focus = createFocus({areas, needs: needs.list, chats, ideas: ideas.waiting, talks: talks.waiting});

// Any web page can reach a local port, so only this tool's own page and local programs may talk to it. The port in
// Host may be another one: Tern on a phone loads these pages through a port of its own and passes the bytes on unchanged.
const LOCAL_HOST = /^(?:127\.0\.0\.1|localhost):\d+$/;
/** A picture, script or frame that another page asks for carries no Origin, but browsers say so here. Following a link is fine. */
const fromElsewhere = req => /^(?:cross-site|same-site)$/.test(req.headers['sec-fetch-site'] ?? '') && !(req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document');
const trusted = req =>
  LOCAL_HOST.test(req.headers.host ?? '') && (!req.headers.origin || req.headers.origin === `http://${req.headers.host}`) && !fromElsewhere(req);

const PAGES = {'/': ['index.html', 'text/html'], '/agents': ['agents.html', 'text/html'], '/agents.js': ['agents.js', 'text/javascript'], '/keep.js': ['keep.js', 'text/javascript'], '/name.js': ['name.js', 'text/javascript'], '/icon.svg': ['icon.svg', 'image/svg+xml']};

/** The owner's own name for this tool, given as a project, means the one that is stored, unless a project of theirs is really called that. */
const asStored = request => {
  const known = name => (areas().some(a => a.name === name) ? name : storedName(name));
  if (!request || typeof request !== 'object' || Array.isArray(request)) return request;
  for (const field of ['project', 'area']) if (typeof request[field] === 'string') request[field] = known(request[field]);
  if (Array.isArray(request.projects)) request.projects = request.projects.map(known);
  return request;
};

const readBody = async req => {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? asStored(JSON.parse(body)) : {};
};

const answer = async (req, res, json) => {
  if (!trusted(req)) return json(403, {error: 'Not allowed'});
  const [pathname] = req.url.split('?');
  // The buttons of the owner's own pages: what they changed is read again before anybody is told how it stands.
  if (req.method === 'POST' && !pathname.startsWith('/api/')) res.once('finish', () => res.statusCode === 200 && afterwards(pathname.slice(1), {}));
  const reading = along.reading(res, readBody);
  if (await needs.handle(req, res, pathname, {json, readBody: reading})) return;
  if (await machineWeb(req, res, pathname, {json, readBody})) return;
  if (await routinesWeb.handle(req, res, pathname, {json, readBody})) return;
  if (await trustWeb.handle(req, res, pathname, {json, readBody})) return;
  if (await shows.handle(req, res, pathname, {readBody})) return;
  if (await ideaFiles.handle(req, res, pathname, {readBody})) return;
  if (await ideasWeb(req, res, pathname, {json, readBody: reading})) return;
  if (await owner.handle(req, res, pathname, {json, readBody: reading})) return;
  if (await along.handle(req, res, pathname, {json, readBody})) return;
  if (await chatWindow?.handle(req, res, pathname, {json, readBody})) return;
  if (await nightWeb(req, res, pathname, {json, readBody})) return;
  if (await requestsWeb(req, res, pathname, {json, readBody: reading})) return;
  if (await todosWeb(req, res, pathname, {json, readBody: reading})) return;
  if (await firstRun.handle(req, res, pathname, {json, readBody})) return;
  if (await ready.handle(req, res, pathname, {json, readBody})) return;
  if (req.method === 'GET' && Object.hasOwn(PAGES, pathname)) {
    const [file, type] = PAGES[pathname];
    res.writeHead(200, {'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-frame-options': 'DENY'});
    const page = await readFile(join(ROOT, 'web', file), 'utf8');
    return res.end(type === 'text/html' ? dressed(page) : page);
  }
  const method = pathname.startsWith('/api/') && pathname.slice('/api/'.length);
  if (req.method !== 'POST' || !Object.hasOwn(METHODS, method)) return json(404, {error: 'Not found'});
  // Browsers cannot send this type across sites without asking first.
  if (req.headers['content-type'] !== 'application/json') return json(415, {error: 'Send JSON'});
  try {
    const request = await readBody(req);
    if (req.headers['x-pane'] && views.has(method) && !Object.keys(request).length) return await sendView(req, res, method);
    const lead = request.from && (await limitsOf(request.from));
    const result = await (lead && !isMain(lead) ? focus.call(lead, method, METHODS[method], request) : METHODS[method](request));
    afterwards(method, request);
    json(200, result);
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
// Known before the first question, which would else wait behind all that begins with the server.
await views.load();
server.listen(PORT, '127.0.0.1', () => {
  chatWindow?.warm().catch(error => console.error(`The Chat page: ${error.message}`));
  if (smoke) {
    // Whoever tries it may be ended at any moment. Then this one goes too, with its copy of the data.
    const parent = process.ppid;
    setInterval(() => {
      if (process.ppid === parent) return;
      if (/-smoke-\d+$/.test(DATA_DIR)) rmSync(DATA_DIR, {recursive: true, force: true});
      process.exit();
    }, 500);
    return;
  }
  // A test server leaves the Mac's own watches alone.
  tidyDaily(LAST_TIDY, tidy, scheduled && feature('watchman') ? dropWatches : undefined);
  // More often than the rest of the tidying, as it has to see for how long a daemon has done nothing.
  if (scheduled) setInterval(clock.watched('After agents', () => clearAfterAgents()), 3_600_000);
  if (scheduled && SETTINGS.workDisk) {
    const lookAtDisk = clock.watched('Work disk', () => lookAtWorkDisk());
    lookAtDisk();
    setInterval(lookAtDisk, 3_600_000);
  }
  if (scheduled && feature('daemons')) setInterval(clock.watched('Daemons', () => endDaemons()), 5 * 60_000);
  if (scheduled && feature('daemons')) setInterval(clock.watched('Idle servers', () => endIdleServers()), 5 * 60_000);
  if (scheduled && feature('fsevents')) setInterval(clock.watched('fseventsd', () => freeFsevents()), 5 * 60_000);
  needs.start();
  backupDaily();
  const clearShown = clock.watched('What was shown', () => Promise.all([shows.clean(), ideaFiles.clean()]));
  clearShown();
  setInterval(clearShown, 24 * 3_600_000);
  const pictures = clock.watched('Pictures', () => Promise.all([clearPictures(), clearAsked(undefined, {olderThan: KEPT})]));
  pictures();
  setInterval(pictures, 3_600_000);
  // Answers go back to the inbox, and ticked todos leave the needs list, without waiting for the next sync.
  setInterval(clock.watched('Inbox', () => settle()), SETTLE_EVERY);
  setInterval(clock.watched('Permissions', () => trustWeb.look()), SETTLE_EVERY);
  // The copy of the guard that chats use goes with this version, where it was set up.
  if (scheduled && existsSync(guardFolder())) placeGuard().then(() => trust.tellGuard()).catch(error => console.error(`Permissions: ${error.message}`));
  if (scheduled) {
    const look = clock.watched('States', () => evidence.refresh());
    evidence.load().then(look);
    setInterval(look, 60_000);
    // Measured first, so that the first routine does not call the Mac unmeasured.
    machine.start().finally(() => {
      startRoutines();
      hourly.start();
    });
    startWork();
    setInterval(clock.watched('Ideas', () => ideas.tick()), 15_000);
    setInterval(clock.watched('Talks', () => talks.tick()), 15_000);
    setInterval(clock.watched('Numbers', () => subjects.tick()), 60_000);
    // What a tap still owes, after a server that ended in between or a step that failed.
    setInterval(clock.watched('Decide', () => follow()), 60_000);
    follow();
    setInterval(clock.watched('Night shift', () => night.tick()), 5 * 60_000);
    if (feature('map')) startMapNight();
    const grow = clock.watched('Memory', () => firstRun.memory.tick());
    grow();
    setInterval(grow, 30 * 60_000);
    startDateNight();
    startMemoryNight();
    alerts.start();
    if (feature('printer')) printerWatch.start();
    views.start();
  }
});
