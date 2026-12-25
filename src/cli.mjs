#!/usr/bin/env node
import {BASE_URL, needsFeature, OWNER} from './util.mjs';
import {forgetCrashes, serviceOff, serviceOn, serviceStatus, startServer, stopServer, whileStopped} from './service.mjs';

/** Only the lead chat and the owner's own terminal change data. The id a chat gives can be faked; the question on the screen cannot. */
const dataChanges = async (from, {writing = false} = {}) => {
  needsFeature('data');
  const [{createDataChanges}, {listChats}, {isLead}] = await Promise.all([import('./data-change.mjs'), import('./chats.mjs'), import('./lead.mjs')]);
  const lead = from && (await listChats()).some(c => c.id === from && isLead(c));
  if (writing && from && !lead) throw new Error('Only the lead chat changes data. Tell it what you need.');
  // Without an id it may still be a program that lost it.
  if (writing && !from && !(process.stdin.isTTY && process.stdout.isTTY)) throw new Error(`Only the lead chat changes data, or ${OWNER} in Terminal.`);
  return createDataChanges({who: !from ? 'a terminal' : `${lead ? 'lead chat' : 'chat'} ${from}`});
};

/** The owner's memory is for the lead chat and for the owner at the keyboard, never for another chat, an agent or a script. */
const forLead = async from => {
  const {isLeadId} = await import('./lead.mjs');
  if (from ? !(await isLeadId(from)) : !(process.stdin.isTTY && process.stdout.isTTY)) throw new Error(`Only the lead chat is given ${OWNER}'s memory. Ask it for what your work needs.`);
};
const memoryOf = async from => {
  needsFeature('memory');
  await forLead(from);
  return (await import('./memory.mjs')).createMemory();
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
    const [{listChats}, {isLead}] = await Promise.all([import('./chats.mjs'), import('./lead.mjs')]);
    const chat = from && (await listChats()).some(c => c.id === from && isLead(c)) ? from : undefined;
    return createPrinter().run({...given, chat});
  },
  serviceOn,
  serviceOff,
  startPage: async ({project}) => (await import('./start-page.mjs')).createStartPage().page({project, cwd: process.cwd()}),
  serviceStatus,
  recall: async ({from, ...given}) => {
    const memory = await memoryOf(from);
    const [{createRecall}, {createLive}] = await Promise.all([import('./recall.mjs'), import('./recall-live.mjs')]);
    return createRecall({memory, live: createLive({from})}).recall(given);
  },
  memory: async ({from}) => (await memoryOf(from)).always(),
  remember: async ({from, ...given}) => (await memoryOf(from)).remember(given),
  forget: async ({from, ...given}) => (await memoryOf(from)).forget(given),
  memoryExport: async ({from, to, private: open = false}) => {
    if (open && from) throw new Error(`Private facts are only written out for ${OWNER}, in Terminal`);
    return (await memoryOf(from)).exportTo({to: (await import('./util.mjs')).expand(to ?? ''), open});
  },
  memoryRestore: async ({from, day}) => {
    const memory = await memoryOf(from);
    return whileStopped(() => memory.restore(day)).finally(() => startServer());
  },
  // Here as well: the first time takes the better part of an hour.
  memoryRead: async ({from, ...given}) => {
    const memory = await memoryOf(from);
    const [{createReader}, {syncSettings}] = await Promise.all([import('./memory-read.mjs'), import('./sync.mjs')]);
    return createReader({memory, settings: syncSettings}).read(given);
  },
  restart: async () => {
    await stopServer();
    forgetCrashes();
    await startServer();
    return {restarted: true};
  },
  backups: async () => (await import('./backup.mjs')).listBackups(),
  restore: async ({name, file}) => {
    const {restoreBackup} = await import('./backup.mjs');
    try {
      return await whileStopped(() => restoreBackup(name, undefined, {file}));
    } finally {
      // Whether it worked or not. A failure to start is said, and does not hide why the restore failed.
      await startServer().catch(error => console.error(error.message));
    }
  },
};

const [asked = 'up', given = '{}'] = process.argv.slice(2);
/** `huskyline work` is the list of all work; one piece of it with an id. The page's own reading of chats and copies has the name on the server. */
const method = asked !== 'work' ? asked : /"id"/.test(given) ? 'workOne' : 'workPage';
try {
  // Anything after the name, like `tell?`, would reach the same command without its sender being set.
  if (!/^[A-Za-z]+$/.test(asked)) throw new Error(`There is no command called "${asked}"`);
  // Both agents tell their commands which chat they belong to, so a message carries its sender by itself.
  // Claude's comes first: a Claude started from an omp chat's shell still has that chat's id around.
  const from = process.env.CLAUDE_CODE_SESSION_ID || process.env.PI_SESSION_ID;
  const signed = ['dataPlan', 'dataApply', 'dataUndo', 'dataLog', 'printer', 'taskStart', 'tell', 'need', 'needAnswer', 'needClose', 'routineSet', 'routineRemove', 'routineRun', 'remindMe', 'remindCancel', 'slackRecent', 'slackRead', 'slackSearch', 'slackImage', 'mailSearch', 'mailRead', 'calendarDay', 'driveSearch', 'driveRead', 'mapNote', 'mapSync', 'mapAllow', 'mapSettled', 'googleAdmin', 'handover', 'decide', 'contradictionFine', 'recall', 'memory', 'remember', 'forget', 'memoryExport', 'memoryRestore', 'memoryRead', 'workPage', 'workAdd', 'workSet', 'workDue', 'workSent'].includes(method);
  const params = signed ? JSON.stringify({...JSON.parse(given), from}) : given;
  if (method === 'heavy') {
    // Runs here, in the caller's own shell, so that it needs no server and the command keeps its folder and environment.
    const {listQueue, runHeavy} = await import('./heavy.mjs');
    const rest = process.argv.slice(3);
    const cut = rest.indexOf('--');
    if (!rest.length) console.log(JSON.stringify(await listQueue(), null, 2));
    else {
      const {kind, what} = JSON.parse(rest[0]);
      process.exitCode = await runHeavy({kind, what, command: cut < 0 ? [] : rest.slice(cut + 1)});
    }
  } else if (method === 'gemini') {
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
