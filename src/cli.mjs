#!/usr/bin/env node
import './node.mjs';
import {existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {BASE_URL, needsFeature, OWNER, PRIVATE, ROOT, run} from './util.mjs';
import {forgetCrashes, serverState, serviceOff, serviceOn, serviceStatus, startServer, stopServer, whileStopped} from './service.mjs';

/** Only the lead chat and the owner's own terminal change data. The id a chat gives can be faked; the question on the screen cannot. */
const dataChanges = async (from, {writing = false} = {}) => {
  needsFeature('data');
  const [{createDataChanges}, {listChats}, {covers, leadOf, outside}, {loadConfig}] = await Promise.all([import('./data-change.mjs'), import('./chats.mjs'), import('./lead.mjs'), import('./util.mjs')]);
  const chat = from && (await listChats()).find(c => c.id === from);
  const lead = chat && leadOf(chat);
  const project = loadConfig().find(a => a.data)?.name;
  if (lead && !covers(lead, project)) throw new Error(outside(lead, `The data of ${project ?? 'that project'}`));
  if (writing && from && !lead) throw new Error('Only the lead chat changes data. Tell it what you need.');
  // Without an id it may still be a program that lost it.
  if (writing && !from && !(process.stdin.isTTY && process.stdout.isTTY)) throw new Error(`Only the lead chat changes data, or ${OWNER} in Terminal.`);
  return createDataChanges({who: !from ? 'a terminal' : `${lead ? 'lead chat' : 'chat'} ${from}`});
};

/** The owner's memory is for the lead chat and for the owner at the keyboard, never for another chat, an agent or a script. */
const forLead = async from => {
  const {isMain, leadById} = await import('./lead.mjs');
  if (from ? !isMain(await leadById(from)) : !(process.stdin.isTTY && process.stdout.isTTY)) throw new Error(`Only the lead chat is given ${OWNER}'s memory. Ask it for what your work needs.`);
};
const memoryOf = async from => {
  needsFeature('memory');
  await forLead(from);
  return (await import('./memory.mjs')).createMemory();
};

/** What the owner decided about each thing: for their main chat, the talk of a thing, and the owner at the keyboard. */
const thingsOf = async from => {
  needsFeature('things');
  const {createThings, seatOf} = await import('./things.mjs');
  if (from ? !(await seatOf(from)) : !(process.stdin.isTTY && process.stdout.isTTY)) throw new Error(`Only ${OWNER}'s main chat and the talk of a thing use this record. Tell the lead what you learned.`);
  return createThings();
};

/** Every lead and agent reads these word for word, so only a lead or the owner writes them. */
const leads = async ({from}, what, work) => {
  const {isLeadId} = await import('./lead.mjs');
  if (from ? !(await isLeadId(from)) : !(process.stdin.isTTY && process.stdout.isTTY)) throw new Error(`Only a lead chat ${what}. Tell it what you learned.`);
  return work((await import('./lessons.mjs')).createLessons());
};

/** Tests of the memory, by runs of their own that see either the sources or the memory, never both. */
const checkOf = async from => {
  const memory = await memoryOf(from);
  const [{createCheck}, {createRecall}, {createGather, createMessages}] = await Promise.all([import('./memory-check.mjs'), import('./recall.mjs'), import('./recall-live.mjs')]);
  return createCheck({memory, recall: createRecall({memory, messages: createMessages({from})}).recall, gather: createGather({from})});
};

// These must work when the server does not, so they run here and never start it on the way. Loaded only when asked for,
// so that broken code elsewhere never stops the others.
const HERE = {
  // Here and not in the server, so a login is never held by a program that keeps running.
  dataPlan: async ({from, ...given}) => (await dataChanges(from)).plan(given),
  dataApply: async ({from, ...given}) => (await dataChanges(from, {writing: true})).apply(given),
  dataUndo: async ({from, ...given}) => (await dataChanges(from, {writing: true})).undo(given),
  dataLog: async ({from}) => (await dataChanges(from)).changes(),
  dataLogin: async given => {
    needsFeature('data');
    return (await import('./data-logins.mjs')).saveLogin(given);
  },
  health: async () => {
    const [{askServer, health}, {listChats}] = await Promise.all([import('./health.mjs'), import('./chats.mjs')]);
    return health({server: await askServer(), chats: await listChats()});
  },
  // Here as well: the access code stays out of the server's answers, and a start can take minutes.
  printer: async ({from, ...given}) => {
    needsFeature('printer');
    const {createPrinter} = await import('./printer.mjs');
    // Which chat asks matters only where the owner's word is read. Looking it up can take a minute, and stopping must not wait.
    if (!['start', 'resume', 'plateIsEmpty', 'cameraMayDecide', 'setup'].includes(given.do)) return createPrinter({warn: text => console.error(text)}).run({...given, chat: undefined});
    if (given.do === 'setup') {
      const {hiddenLine} = await import('./data-logins.mjs');
      return createPrinter().setup(given, {ask: hiddenLine, say: text => console.error(text)});
    }
    const [{listChats}, {isMain, leadOf}] = await Promise.all([import('./chats.mjs'), import('./lead.mjs')]);
    const chat = from && (await listChats()).some(c => c.id === from && isMain(leadOf(c))) ? from : undefined;
    return createPrinter().run({...given, chat});
  },
  // Here and not in the server: which chat asks, and from which folder, is known here only.
  trust: async ({from: _, ...given}) => {
    const {createTrust, whoRuns} = await import('./trust.mjs');
    const trust = createTrust();
    const who = whoRuns();
    if (given.bad) return trust.wentWrong(given, {who});
    if (given.undo) return trust.undo(given, {who});
    if (given.history) return trust.history(given);
    if (given.project) return trust.set(given, {who});
    const {projects, always, alone} = await trust.view();
    return {projects: projects.map(p => p.says), always, wentByThemselves: alone};
  },
  /** Turns the check of what leaves this Mac on or off, for omp, Claude Code and git. */
  trustSetup: async ({from, ...given}) => {
    if (!given.dryRun) await forLead(from).catch(() => {
      throw new Error('Only the main lead turns this on or off, or the owner of this Mac in Terminal');
    });
    return (await import('./trust-setup.mjs')).createTrustSetup()(given);
  },
  approve: async ({from: _, ...given}) => {
    const {createTrust, whoRuns} = await import('./trust.mjs');
    return createTrust().approve(given, {who: whoRuns()});
  },
  /** What was decided about a thing. The words a decision names have to be the owner's own, from the chat that writes it down. */
  thing: async ({from, id, ...given}) => {
    const things = await thingsOf(from);
    const [{seatOf, typedOnPage}, {readTurns}] = await Promise.all([import('./things.mjs'), import('./own-words.mjs')]);
    const seat = from && (await seatOf(from));
    if (!Object.keys(given).length) return things.one(id ?? seat?.about?.key);
    if (!from) throw new Error('A chat writes this down, with your words from it');
    return things.note({id, ...given}, {...seat, chat: from, turns: [...(await readTurns({agent: 'omp', id: from})), ...(seat.main ? typedOnPage() : [])]});
  },
  things: async ({from}) => (await thingsOf(from)).list(),
  workDisk: async ({from, ...given}) => {
    if (given.do) await forLead(from);
    return (await import('./work-disk.mjs')).workDiskCommand(given);
  },
  serviceOn,
  serviceOff,
  thenShow: async given => (await import('./then.mjs')).createThen().show(given),
  startPage: async ({project, cwd = process.cwd()}) => (await import('./start-page.mjs')).createStartPage().page({project, cwd}),
  serviceStatus,
  recall: async ({from, ...given}) => {
    const {createAsked} = await import('./recall-asked.mjs');
    const memory = await memoryOf(from).catch(async error => {
      if (given.job !== undefined) await createAsked().fail(given.job, error);
      throw error;
    });
    const [{createRecall}, {createLive, createMessages}] = await Promise.all([import('./recall.mjs'), import('./recall-live.mjs')]);
    const {recall} = createRecall({memory, live: createLive({from}), ...(given.live !== false && {messages: createMessages({from})})});
    if (given.job === undefined && given.more === undefined && given.asked === undefined) return recall(given);
    // In the owner's own Terminal it stays in this program: another one would be nobody it may answer.
    if (!from && given.asked !== undefined) return recall(given, {early: text => console.log(`${text}\n\nStill looking in mail and Slack …\n`)});
    const asked = createAsked();
    return given.job !== undefined ? asked.work(given.job, recall) : given.more !== undefined ? asked.more(given.more) : asked.ask(given);
  },
  memory: async ({from}) => {
    const {isMain, limitsOf} = await import('./lead.mjs');
    const lead = from && (await limitsOf(from));
    if (lead && !isMain(lead)) return (await (await import('./lead-memory.mjs')).createLeadMemory().availability()) || `Nothing is known about how ${OWNER} is available. The rest of their memory is the main lead's.`;
    return (await memoryOf(from)).always();
  },
  remember: async ({from, ...given}) => (await memoryOf(from)).remember(given),
  correct: async ({from, ...given}) => (await memoryOf(from)).correct(given),
  /** The topics in their groups, and what the owner says about them in the chat: where one belongs, or that two were joined wrongly. */
  topics: async ({from, move, places, split}) => {
    const memory = await memoryOf(from);
    const {createMemoryView} = await import('./memory-view.mjs');
    const view = createMemoryView({memory});
    if (split !== undefined) return view.split({joined: split});
    if (move !== undefined) {
      const [page] = memory.store().pagesNamed(move);
      return view.move({id: page?.id, places});
    }
    const name = p => `${p.name} (${p.facts}${p.open ? `, ${p.open} open` : ''})`;
    const tree = (await view.topics()).flatMap(p => [`# ${p.name}`, ...p.groups.map(g => `- ${g.name}: ${[...g.pages.map(name), ...(g.smaller.length ? [`smaller: ${g.smaller.map(s => s.name).join(', ')}`] : [])].join(', ')}`)]);
    return [...tree, '# Joined', ...(await view.joined()).map(j => `- ${j.id}: ${j.name} is now ${j.into.name}`)].join('\n');
  },
  forget: async ({from, ...given}) => (await memoryOf(from)).forget(given),
  // Prices are public, so any chat reads them. Reading all sources anew costs, so only a lead has it done.
  offers: async ({from, ...given}) => {
    const {createOffers} = await import('./offers.mjs');
    return given.check || given.again ? leads({from}, 'has prices and fees read anew', () => createOffers().offers(given)) : Object.entries((await createOffers().offers(given)).pages).map(([name, text]) => `# ${name}\n${text || 'Not written yet.'}`).join('\n\n');
  },
  // How the owner will be there, without what for. `add` for what they said, `drop` when it does not hold any more.
  available: async ({from, add, drop}) => {
    const memory = await memoryOf(from);
    const [{createAvailability}, {momentOf}] = await Promise.all([import('./availability.mjs'), import('./when.mjs')]);
    const times = e => ({...e, from: momentOf(e.from), until: momentOf(e.until, {end: true}) + (/^\d{4}-\d{2}-\d{2}$/.test(e.until) ? 1 : 0), allDay: /^\d{4}-\d{2}-\d{2}$/.test(e.from)});
    if (add) await createAvailability().note([times(add)]);
    if (drop) await createAvailability().drop(times(drop));
    return memory.availability();
  },
  lesson: async given => leads(given, 'saves lessons', l => l.lesson(given)),
  lessons: async ({from: _, ...given}) => (await import('./lessons.mjs')).createLessons().lessons(given),
  lessonsWeek: async () => (await import('./lessons.mjs')).createLessons().week(),
  prefer: async given => leads(given, `saves how ${OWNER} wants things`, l => l.prefer(given)),
  preferences: async ({from}) => {
    const all = await (await import('./lessons.mjs')).createLessons().preferences();
    // Their own words are for the main lead; what to do is enough for everybody else.
    return forLead(from).then(() => all, () => all.map(({words: _, ...p}) => p));
  },
  undo: async given => leads(given, `undoes how ${OWNER} wants things`, l => l.undo(given)),
  memoryExport: async ({from, to, private: open = false}) => {
    if (open && from) throw new Error(`Private facts are only written out for ${OWNER}, in Terminal`);
    return (await memoryOf(from)).exportTo({to: (await import('./util.mjs')).expand(to ?? ''), open});
  },
  memoryRestore: async ({from, day}) => {
    const memory = await memoryOf(from);
    return whileStopped(() => memory.restore(day)).finally(() => startServer());
  },
  memoryExam: async ({from, ...given}) => (await checkOf(from)).exam(given),
  memoryAudit: async ({from, ...given}) => (await checkOf(from)).audit(given),
  memoryMissed: async ({from, ...given}) => (await checkOf(from)).missed(given),
  memoryWeek: async ({from}) => (await checkOf(from)).week(),
  // Here as well: the first time takes the better part of an hour.
  memoryRead: async ({from, ...given}) => {
    const memory = await memoryOf(from);
    const [{createReader}, {syncSettings}] = await Promise.all([import('./memory-read.mjs'), import('./sync.mjs')]);
    return createReader({memory, settings: syncSettings}).read({...given, byHand: true});
  },
  smoke: async ({folder, seconds} = {}) => {
    const result = await (await import('./smoke.mjs')).smoke({folder: folder && resolve(folder), seconds});
    if (!result.ok) process.exitCode = 1;
    return result;
  },
  restart: async ({force} = {}) => {
    // With none that answers there is nothing to keep, and a new one can only be better.
    let slow;
    if (!force && (await serverState()) === 'up') {
      const {ok, problems, ...found} = await (await import('./smoke.mjs')).smoke();
      if (!ok) throw new Error(`Not restarted: the server that runs is kept, as the new one failed its check (\`huskyline smoke\`).\n- ${problems.join('\n- ')}\nPut that right, or \`huskyline restart '{"force":true}'\`.`);
      ({slow} = found);
    }
    await stopServer();
    forgetCrashes();
    await startServer();
    // Whoever set it up with install.sh gets what an update brought for omp, Claude Code and Tern. It makes every pane anew, and those
    // would show nothing while no server answers: so it comes after that.
    if (existsSync(join(PRIVATE, 'installed.json'))) await run(process.execPath, [join(ROOT, 'src/setup.mjs'), 'refresh']);
    return {restarted: true, ...(slow && {slow})};
  },
  sample: async ({off} = {}) => (await import('./sample.mjs')).sample({off}),
  backups: async () => (await import('./backup.mjs')).listBackups(),
  restore: async ({name, file}) => {
    // Only ever adds what is missing, so nothing has to stand still for it.
    if (file === 'then') return (await import('./then.mjs')).restoreThen(name);
    const {restoreBackup} = await import('./backup.mjs');
    try {
      return await whileStopped(() => restoreBackup(name, undefined, {file}));
    } finally {
      // Whether it worked or not. A failure to start is said, and does not hide why the restore failed.
      await startServer().catch(error => console.error(error.message));
    }
  },
};

let [asked = 'up', given = '{}'] = process.argv.slice(2);
/** `huskyline work` is the list of all work; one piece of it with an id. The page's own reading of chats and copies has the name on the server. */
const method = asked !== 'work' ? asked : /"id"/.test(given) ? 'workOne' : 'workPage';
try {
  // Anything after the name, like `tell?`, would reach the same command without its sender being set.
  if (!/^[A-Za-z]+$/.test(asked)) throw new Error(`There is no command called "${asked}"`);
  // Both agents tell their commands which chat they belong to, so a message carries its sender by itself.
  // Claude's comes first: a Claude started from an omp chat's shell still has that chat's id around.
  const from = process.env.CLAUDE_CODE_SESSION_ID || process.env.PI_SESSION_ID;
  // A lead for some projects says who it is with every command, as most of them answer it with less.
  const {isMain, limitsOf} = from ? await import('./lead.mjs') : {};
  const lead = from && (await limitsOf(from));
  const focused = lead && !isMain(lead);
  if (focused && Object.hasOwn(HERE, method)) {
    const {mainsOnly, noLeadNow, OPEN_HERE, readsOf} = await import('./focus.mjs');
    if (lead.former) throw new Error(noLeadNow);
    if (method === 'startPage') given = JSON.stringify(await readsOf(lead, JSON.parse(given)));
    if (!OPEN_HERE.has(method)) throw new Error(mainsOnly(lead, method));
  }
  // Every command says who sends it. A list of those that want to know was forgotten with each new one, which then took the lead for nobody.
  const params = JSON.stringify({...JSON.parse(given), from});
  if (method === 'heavy') {
    // Runs here, in the caller's own shell, so that it needs no server and the command keeps its folder and environment.
    const {listQueue, runHeavy} = await import('./heavy.mjs');
    const rest = process.argv.slice(3);
    const cut = rest.indexOf('--');
    if (!rest.length) console.log(JSON.stringify(await listQueue(), null, 2));
    else {
      const {kind, what, chats, forOwner} = JSON.parse(rest[0]);
      process.exitCode = await runHeavy({kind, what, chats, forOwner: forOwner === true, command: cut < 0 ? [] : rest.slice(cut + 1)});
    }
  } else if (method === 'far') {
    // As above. Alone it says whether tests can run on the other machine.
    const {farOff, farOn, farState, runFar} = await import('./far.mjs');
    const cut = process.argv.indexOf('--', 3);
    const {what, commit, on, off} = JSON.parse(given);
    if (on) await forLead(from);
    if (on || off || (cut < 0 && !what)) console.log(JSON.stringify(await (on ? farOn : off ? farOff : farState)(), null, 2));
    else process.exitCode = await runFar({what, commit, command: cut < 0 ? [] : process.argv.slice(cut + 1)});
  } else if (method === 'agy' || method === 'gemini') {
    // Also here: it can run for many minutes, and its answer is text.
    needsFeature('gemini');
    const {createGemini} = await import('./gemini.mjs');
    const {ok, report} = await createGemini()(JSON.parse(params));
    console.log(report);
    if (!ok) process.exitCode = 1;
  } else if (method === 'startPage') {
    // As the plain words a chat gets.
    console.log((await HERE.startPage(JSON.parse(given))) || 'This folder is in no project');
  } else if (method === 'recall' || method === 'memory') console.log(await HERE[method](JSON.parse(params)));
  else if (Object.hasOwn(HERE, method)) console.log(JSON.stringify(await HERE[method](JSON.parse(params)), null, 2));
  else if (method === 'up') {
    await startServer();
    console.log(BASE_URL + '/');
  } else {
    await startServer();
    const res = await fetch(`${BASE_URL}/api/${method}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: params});
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    console.log(method === 'workPage' ? body.text : JSON.stringify(body, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
