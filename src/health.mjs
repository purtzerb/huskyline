import {createHash} from 'node:crypto';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {readFile, statfs} from 'node:fs/promises';
import {join} from 'node:path';
import {pushProblemsIn} from './alerts.mjs';
import {backupDays, damagedIn, dayOf} from './backup.mjs';
import {isLead} from './lead.mjs';
import {mapProblemsIn} from './map-night.mjs';
import {routineProblemsIn} from './routines.mjs';
import {linkedFrom, portHolders, readService, serverState, startsAtLogin} from './service.mjs';
import {BASE_URL, DATA_DIR, feature, loadConfig, ROOT, run, TERN} from './util.mjs';
import {slackSource} from './watch.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LEAST_FREE = 20e9;
const TIME_MACHINE = '/Library/Preferences/com.apple.TimeMachine.plist';

/** A fingerprint of the code the server is made of. The pages are read on every request, so they are never stale. */
export const codeVersion = (root = ROOT) => {
  const hash = createHash('sha256');
  for (const name of readdirSync(join(root, 'src')).filter(n => n.endsWith('.mjs')).sort()) hash.update(`${name}\0`).update(readFileSync(join(root, 'src', name)));
  return hash.digest('hex').slice(0, 12);
};

/** What another process learns about the server. One too old to say its version is reported as 'older'; 'taken' means another program has its port. */
export const askServer = async () => {
  const state = await serverState();
  if (state === 'down') return {state};
  if (state === 'up') {
    const res = await fetch(`${BASE_URL}/api/version`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}', signal: AbortSignal.timeout(3000)});
    if (res.ok) return {state, ...(await res.json())};
  }
  const other = (await portHolders()).find(h => !h.ours);
  if (other) return {state: 'taken', pid: other.pid};
  return state === 'up' ? {state, version: 'older'} : {state};
};

/** When a backup last finished, from Time Machine's own record; it can be read without the disk being attached. */
export const lastInTimeMachine = xml => {
  const times = [...xml.matchAll(/<key>SnapshotDates<\/key>\s*<array>([\s\S]*?)<\/array>/g)]
    .flatMap(([, list]) => [...list.matchAll(/<date>([^<]+)<\/date>/g)].map(([, date]) => Date.parse(date)));
  return times.length ? Math.max(...times) : null;
};

/** null: it never finished, or is not set up. undefined: this Mac would not say. */
const timeMachine = async file => {
  try {
    return lastInTimeMachine(await run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', file], {timeout: 10_000}));
  } catch {
    return undefined;
  }
};

/** What inbox-sync left behind; null until it has run once. */
const syncState = async folder => {
  let state;
  try {
    state = JSON.parse(await readFile(join(folder, 'sync/state.json'), 'utf8'));
  } catch (error) {
    // A damaged one is reported with the other damaged files.
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
  const sources = Object.entries(state.sources ?? {}).map(([key, s]) => ({key, okAt: s.okAt ?? null, problem: s.problem}));
  const ok = sources.map(s => s.okAt).filter(Boolean);
  return {at: ok.length ? Math.max(...ok) : null, lastRun: state.lastRun ?? null, sources};
};

const age = (at, now) => {
  const hours = Math.round((now - at) / HOUR);
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
};

/** Only what is really wrong, in sentences. */
export const problemsIn = (facts, now = Date.now()) => {
  const {server, service, cleanup, sync, damaged, leadOpen, freeBytes, timeMachine: backedUp, copy} = facts;
  const found = [];
  if (server.state === 'down') found.push('The server is not running');
  else if (server.state === 'taken') found.push(`Another program (process ${server.pid}) holds the server's port, so Huskyline cannot run: stop that program. \`restart\` leaves it alone`);
  else if (server.state === 'stuck') found.push('The server holds its port but does not answer: run `restart`');
  else if (server.version !== server.onDisk) found.push('The server runs older code than is on disk: run `restart`');
  // Without Tern nothing here can start it by itself; the README says so.
  if (service.possible === false) {}
  else if (!service.on) found.push('Starting by itself is off: run `serviceOn`');
  else if (!service.atLogin) found.push("Tern's Start at login is off, so after a reboot nothing starts until Tern is opened");
  if (service.starts >= 3) found.push(`The server keeps stopping: ${service.starts} starts without staying up. See server.log`);
  if (cleanup === undefined) {} // Switched off
  else if (!cleanup) found.push('The daily cleanup has never finished');
  else if (now - cleanup > 2 * DAY) found.push(`The daily cleanup last finished ${age(cleanup, now)} ago`);
  // Until the first run it is not in use.
  if (sync?.lastRun) {
    if (now - sync.lastRun > 26 * HOUR) found.push(`The sync last ran ${age(sync.lastRun, now)} ago`);
    for (const s of sync.sources) {
      if (s.problem && (!s.okAt || now - s.okAt > 26 * HOUR)) found.push(`Sync cannot read ${s.key}: ${s.problem}`);
    }
  }
  if (damaged.length) found.push(`Damaged data files: ${damaged.join(', ')}. \`backups\` lists the copies to restore`);
  if (copy.has && (!copy.last || copy.last < dayOf(now - 2 * DAY))) found.push(copy.last ? `The newest copy of the data is from ${copy.last}` : 'There is no copy of the data yet');
  if (leadOpen === false) found.push('No lead chat is open');
  if (freeBytes < LEAST_FREE) found.push(`Only ${Math.round(freeBytes / 1e9)} GB of disk space is free`);
  if (backedUp === null) found.push('Time Machine has never finished a backup');
  else if (backedUp !== undefined && now - backedUp > 3 * DAY) found.push(`Time Machine last finished ${age(backedUp, now)} ago`);
  return found;
};

/** `server` is what `askServer` gives; `chats` the list of chats, to see whether the lead is open. */
export const health = async ({server, chats, folder = DATA_DIR, timeMachineFile = TIME_MACHINE, slack = slackSource(loadConfig()), now = Date.now()}) => {
  const [cleanup, sync, damaged, days, disk, backedUp, atLogin, needs, routines, map, push] = await Promise.all([
    readFile(join(folder, 'last-tidy.json'), 'utf8').then(t => JSON.parse(t).at ?? null, () => null).catch(() => null),
    syncState(folder),
    damagedIn(folder),
    backupDays(folder),
    statfs(folder).catch(() => statfs('/')),
    timeMachine(timeMachineFile),
    startsAtLogin(),
    readFile(join(folder, 'needs.json')).then(() => true, () => false),
    routineProblemsIn(folder, now),
    mapProblemsIn(folder, now),
    pushProblemsIn(folder, slack, now),
  ]);
  const facts = {
    server: {...server, onDisk: codeVersion()},
    service: {possible: existsSync(TERN), on: Boolean(linkedFrom()), atLogin, starts: readService(folder).starts},
    cleanup: feature('cleanup') ? cleanup : undefined,
    sync,
    damaged,
    leadOpen: chats.some(c => isLead(c) && c.live),
    freeBytes: disk.bavail * disk.bsize,
    timeMachine: backedUp,
    copy: {has: needs || cleanup !== null, last: days.at(-1) ?? null},
  };
  const when = at => (at ? new Date(at).toISOString() : at === null ? 'never' : 'unknown');
  return {
    problems: [...problemsIn(facts, now), ...routines, ...map, ...push],
    server: facts.server,
    startsByItself: facts.service,
    lastCleanup: when(cleanup),
    lastSync: sync ? when(sync.at) : 'not set up',
    damagedFiles: damaged,
    leadChatOpen: facts.leadOpen,
    freeDiskGB: Math.round(facts.freeBytes / 1e9),
    timeMachineLastFinished: when(backedUp),
    newestDataCopy: facts.copy.last ?? 'none',
  };
};
