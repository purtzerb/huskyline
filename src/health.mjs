import {createHash} from 'node:crypto';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {readFile, statfs} from 'node:fs/promises';
import {join} from 'node:path';
import {isStopped} from './connected.mjs';
import {pushProblemsIn} from './alerts.mjs';
import {backupDays, damagedIn, dayOf} from './backup.mjs';
import {oneEach} from './findings.mjs';
import {failingJobsIn} from './job-watch.mjs';
import {isMain, leadOf} from './lead.mjs';
import {mapProblemsIn} from './map-night.mjs';
import {slowPagesIn} from './page-times.mjs';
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
  const sources = Object.entries(state.sources ?? {}).filter(([key]) => !isStopped(key, folder)).map(([key, s]) => ({key, okAt: s.okAt ?? null, problem: s.problem, steps: s.steps}));
  const ok = sources.map(s => s.okAt).filter(Boolean);
  return {at: ok.length ? Math.max(...ok) : null, lastRun: state.lastRun ?? null, sources};
};

const age = (at, now) => {
  const hours = Math.round((now - at) / HOUR);
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
};

/** Who can end that a source cannot be read. Only the owner can sign in; anything else the lead looks into. */
const unread = ({key, problem, steps}, others) => {
  const [type, address] = key.split(/:(.*)/);
  const google = type === 'mail' || type === 'calendar';
  const text = `Sync cannot read ${[key, ...others.map(s => s.key)].join(', ')}: ${problem}`;
  const known = {key: `sync:${steps ? address : problem.replace(/\d+/g, '#')}`, text, why: problem};
  if (!steps) return {...known, who: 'lead', does: 'Look why with `syncCheck`'};
  return {...known, who: 'you', does: google ? `Sign in as ${address} and allow reading` : 'The lead walks you through the sign-in', fix: google ? {what: `google:${address}`, label: 'Sign in to Google'} : {what: 'lead', label: 'Open the lead chat'}};
};

/** Only what is really wrong, as findings (see findings.mjs). */
export const problemsIn = (facts, now = Date.now()) => {
  const {server, service, cleanup, sync, damaged, leadOpen, freeBytes, timeMachine: backedUp, copy} = facts;
  const found = [];
  const lead = (key, text, does, more) => found.push({key, text, who: 'lead', ...(does && {does}), ...more});
  const urgent = {urgent: true};
  if (server.state === 'down') lead('server', 'The server is not running', 'Run `up`', urgent);
  else if (server.state === 'taken') lead('server-port', `Another program (process ${server.pid}) holds the server's port, so Huskyline cannot run`, 'Stop that program. `restart` leaves it alone', urgent);
  else if (server.state === 'stuck') lead('server', 'The server holds its port but does not answer', 'Run `restart`', urgent);
  else if (server.version !== server.onDisk) lead('server-old', 'The server runs older code than is on disk', 'Run `restart`');
  // Without Tern nothing here can start it by itself; the README says so.
  if (service.possible === false) {}
  else if (!service.on) lead('service', 'Starting by itself is off', 'Run `serviceOn`');
  else if (!service.atLogin) lead('at-login', 'Nothing starts after a reboot until Tern is opened', "Turn on Start at login in Tern's settings");
  if (service.starts >= 3) lead('server-stops', `The server keeps stopping: ${service.starts} starts without staying up`, 'See server.log', urgent);
  if (cleanup === undefined) {} // Switched off
  else if (!cleanup) lead('cleanup', 'The daily cleanup has never finished', 'See server.log');
  else if (now - cleanup > 2 * DAY) lead('cleanup', `The daily cleanup last finished ${age(cleanup, now)} ago`, 'See server.log');
  // Until the first run it is not in use.
  if (sync?.lastRun) {
    if (now - sync.lastRun > 26 * HOUR) lead('sync-old', `The sync last ran ${age(sync.lastRun, now)} ago`, 'Run `sync`');
    const out = sync.sources.filter(s => s.problem && (!s.okAt || now - s.okAt > 26 * HOUR));
    // Two mailboxes with one reason are one thing to do, but each sign-in is its own.
    for (const [first, ...others] of Object.values(Object.groupBy(out, s => `${s.problem}\n${s.steps ? s.key.split(/:(.*)/)[1] : ''}`))) found.push(unread(first, others));
  }
  if (damaged.length) lead('damaged', `Damaged data files: ${damaged.join(', ')}`, '`backups` lists the copies to restore', urgent);
  if (copy.has && (!copy.last || copy.last < dayOf(now - 2 * DAY))) lead('data-copy', copy.last ? `The newest copy of the data is from ${copy.last}` : 'There is no copy of the data yet', 'See server.log');
  if (leadOpen === false) found.push({key: 'no-lead', text: 'No lead chat is open', who: 'self', does: 'One opens by itself when there is something for it'});
  if (freeBytes < LEAST_FREE) lead('disk', `Only ${Math.round(freeBytes / 1e9)} GB of disk space is free`, 'Run the cleanup, and remove old build output', urgent);
  if (backedUp === null || (backedUp !== undefined && now - backedUp > 3 * DAY)) {
    found.push({
      key: 'time-machine', text: backedUp === null ? 'Time Machine has never finished a backup' : `Time Machine last finished ${age(backedUp, now)} ago`, who: 'you', about: 'Time Machine',
      does: 'Connect the backup drive; the backup then starts by itself', fix: {what: 'time-machine', label: 'Open Time Machine'},
    });
  }
  return found;
};

/** `server` is what `askServer` gives; `chats` the list of chats, to see whether the lead is open. */
export const health = async ({server, chats, folder = DATA_DIR, timeMachineFile = TIME_MACHINE, slack = slackSource(loadConfig()), now = Date.now()}) => {
  const [cleanup, sync, damaged, days, disk, backedUp, atLogin, needs, routines, map, push, pages, jobs] = await Promise.all([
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
    pushProblemsIn(folder, slack && !isStopped(`slack:${slack.address}`, folder) ? slack : null, now),
    slowPagesIn(folder, now),
    failingJobsIn(folder, now),
  ]);
  const facts = {
    server: {...server, onDisk: codeVersion()},
    service: {possible: existsSync(TERN), on: Boolean(linkedFrom()), atLogin, starts: readService(folder).starts},
    cleanup: feature('cleanup') ? cleanup : undefined,
    sync,
    damaged,
    leadOpen: chats.some(c => isMain(leadOf(c)) && c.live),
    freeBytes: disk.bavail * disk.bsize,
    timeMachine: backedUp,
    copy: {has: needs || cleanup !== null, last: days.at(-1) ?? null},
  };
  const when = at => (at ? new Date(at).toISOString() : at === null ? 'never' : 'unknown');
  return {
    problems: oneEach([...problemsIn(facts, now), ...routines, ...map, ...push, ...pages, ...jobs]),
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
