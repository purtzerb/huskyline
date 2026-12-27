import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {NAMES, runningReleases} from './release.mjs';
import {DATA_DIR, HOME, program, run, SETTINGS} from './util.mjs';
import {clean} from './watch.mjs';

/**
 * Errors in Sentry, staging and production, read with the `sentry` tool and no model. What changed about an issue is
 * noted once: it is new, it is back after it was resolved, it rose sharply, or it is about something that never waits.
 * A crash in somebody's first session is told every time, however old or rare its issue is: that person is mostly gone.
 * Performance notes are only listed, for the daily rundown. Of an issue only its number, title and counts are read.
 */

const SENTRY = program('sentry');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FILE = 'sentry.json';
/** Preview and development builds are somebody trying something out. */
export const PRODUCTION = ['production', 'vercel-production'];
const ENVIRONMENTS = [['production', PRODUCTION], ['staging', ['staging', 'vercel-staging']]];
/** A sharp rise: so many events in the last two hours, and so many times what two hours usually bring. */
const RISE = {times: 20, usual: 5};
/** One slow answer is not Sentry being unreadable. */
const DOWN_AFTER = 6 * MINUTE;
/** A longer silence between two tries means the Mac slept, so the failure starts anew. */
const UNTRIED = 45 * MINUTE;
/** An issue without an event for so long is forgotten. */
const FORGET = 7 * DAY;
/** A rise is told at most once in so long, unless it grows much more, so that a job that fails every night wakes once. */
const RISE_AGAIN = 3 * DAY;
/** Much of what a release breaks shows after it has ended. */
const AFTER_RELEASE = 30 * MINUTE;
/** A phone sends a hard crash when the app is opened again, with the time it crashed: often days later. */
const LATE = '14d';
/** A crash that Sentry has not listed for so long is not listed again. */
const UNLISTED = 2 * DAY;
/** As many as one answer of Sentry holds. */
const MOST = 100;

/** From the settings: `topics` like {"backups": "backup|dump"}, and `watchdog`, the logger of a program that watches containers and calls all it finds production. */
const {topics: OWN_TOPICS = {}, watchdog: WATCHDOG} = SETTINGS.sentry ?? {};
/** What wakes the lead however old the issue is. Tried on its title, the place in the code and who logged it. */
const TOPICS = [
  ...Object.entries(OWN_TOPICS).map(([name, words]) => [name, new RegExp(words, 'i')]),
  ['sign-in', /sign(?:ed)?[-_ ]?(?:in|up)\b|\blog[-_ ]?in\b|\boauth\b|password|authentication|\/auth\/(?:sign|log|token|session|refresh|apple|google|register|password|verify)/i],
  ['payments', /payment|stripe|checkout|billing|subscription|payout|invoice|refund|purchase|revenuecat/i],
];
const topicOf = issue => TOPICS.find(([, words]) => words.test(`${issue.title}\n${issue.culprit ?? ''}\n${issue.logger ?? ''}`))?.[0];

/** N+1 queries and the like. */
export const isNote = issue => issue.level === 'info' || issue.level === 'debug' || String(issue.issueType).startsWith('performance_');
const isStaging = (issue, environment) => environment === 'staging' || (WATCHDOG && issue.logger === WATCHDOG && /-staging(?:-\d+)?\b/.test(issue.title));

export const askSentry = async path => {
  if (!existsSync(SENTRY)) throw new Error('the Sentry tool is not installed');
  const out = await run(SENTRY, ['api', path], {timeout: 30_000, cwd: HOME}).catch(error => {
    // Not the command line, which says nothing about what went wrong.
    const why = error.message.startsWith('Command failed') ? 'the sentry tool failed: try `sentry auth status`' : error.message.split('\n')[0];
    throw new Error(clean(why));
  });
  return JSON.parse(out);
};

const issuesPath = ({org, projects}, environments) => {
  const query = `project:[${projects.join(',')}] is:unresolved lastSeen:-24h`;
  return `organizations/${org}/issues/?project=-1&statsPeriod=24h&limit=${MOST}&${environments.map(e => `environment=${e}`).join('&')}&query=${encodeURIComponent(query)}`;
};

/** Only apps have sessions. */
const appsOf = projects => projects.filter(p => /(?:^|-)app$/.test(p));

/**
 * Crashes in the first session after an install, each on its own: in the counts of an issue they do not stand out. The
 * app tags them, except when it closes before it knows, and older versions leave out memory kills and native crashes: without
 * the tag it may have been one. Build 1 is one made on a Mac, which can report itself as production too.
 */
const firstCrashesPath = ({org, projects}, environments) => {
  const query = `project:[${appsOf(projects).join(',')}] (first_run:true OR first_run:unknown OR !has:first_run) level:fatal !dist:1`;
  const fields = ['id', 'timestamp', 'issue', 'title', 'device', 'release', 'user.id', 'first_run'];
  return `organizations/${org}/events/?dataset=errors&project=-1&statsPeriod=${LATE}&per_page=${MOST}&sort=-timestamp&${fields.map(f => `field=${f}`).join('&')}&${environments.map(e => `environment=${e}`).join('&')}&query=${encodeURIComponent(query)}`;
};

/** What a release can break, from the arguments of its script (`what`). */
export const releaseTarget = ({kind, what}) => {
  const words = what.split(/\s+/);
  if (kind === 'promote') return {env: 'production', part: 'api'};
  // A build for Play's internal testers reaches nobody else.
  if (kind === 'android') return words.includes('production') ? {env: 'production', part: 'app'} : null;
  const env = /^prod(?:uction)?$/.test(words[0]) ? 'production' : words[0] === 'staging' ? 'staging' : null;
  return env && {env, part: {ota: 'app', deploy: 'api', jobs: 'jobs'}[kind]};
};

/** The part of the product an issue is from. Null for what no release touches, such as another container. */
export const partOf = issue => {
  const words = `${issue.title}\n${issue.culprit ?? ''}\n${issue.logger ?? ''}`;
  if (/jobs[-_]worker/i.test(words)) return 'jobs';
  if (WATCHDOG && issue.logger === WATCHDOG) return null;
  return issue.project?.slug.endsWith('-app') ? 'app' : 'api';
};

/** "84 times, 6 people since Nov 3, 3 in a day". */
const countsOf = issue => {
  const {count: times = issue.count, userCount: people = issue.userCount, firstSeen = issue.firstSeen} = issue.lifetime ?? {};
  const first = new Date(firstSeen);
  const date = first.toLocaleDateString('en-US', {month: 'short', day: 'numeric', ...(first.getFullYear() !== new Date().getFullYear() && {year: 'numeric'})});
  return `${times} ${Number(times) === 1 ? 'time' : 'times'}${people ? `, ${people} ${people === 1 ? 'person' : 'people'}` : ''} since ${date}, ${issue.count} in a day`;
};

/** Events in the last two hours, and what two hours brought before that. */
const pace = issue => {
  const hours = (issue.stats?.['24h'] ?? []).map(([, n]) => n);
  const recent = hours.slice(-2).reduce((a, b) => a + b, 0);
  const before = hours.slice(0, -2);
  return {recent, usual: before.length ? (before.reduce((a, b) => a + b, 0) / before.length) * 2 : 0};
};

/** Takes in how an issue is now; gives why the lead is to hear of it, or null when nothing changed. */
/** `unseen`: not in this environment's book; `moved`: known from staging until now. */
const judge = (entry, issue, {unseen, moved, regressedSince}, now) => {
  const {recent, usual} = pace(issue);
  const sharp = recent >= RISE.times && recent >= RISE.usual * usual;
  const regressed = issue.substatus === 'regressed';
  const escalating = issue.substatus === 'escalating';
  let why = null;
  if (unseen) {
    const topic = topicOf(issue);
    // `firstSeen` only says when it was first seen within the day that was asked for.
    if (now - Date.parse(issue.lifetime?.firstSeen ?? issue.firstSeen) < DAY) why = 'New';
    else if (regressed) why = 'Regressed';
    else if (moved) why = 'Also in production';
    else if (sharp || escalating) why = 'Rising sharply';
    else if (issue.level === 'fatal') why = 'Crash';
    else if (topic) why = `About ${topic}`;
  } else if (regressed && (!entry.regressed || regressedSince)) why = 'Regressed';
  else if ((escalating && !entry.escalating) || (sharp && (!entry.rise || recent >= entry.rise * RISE.usual))) why = 'Rising sharply';
  // What it was as it was told, so that only a further rise is told again.
  if (sharp && (why || !entry.rise)) Object.assign(entry, {rise: recent, roseAt: now});
  else if (entry.rise && recent < RISE.times / 2 && now - entry.roseAt > RISE_AGAIN) delete entry.rise;
  Object.assign(entry, {regressed, escalating, gone: false, seen: now});
  return why;
};

const itemOf = (area, issue, entry) => {
  const {where, why, cause} = entry.change;
  return {
    key: `sentry:${area}:${entry.env}:${issue.shortId}:${entry.n}`,
    // Said first, and with it what most likely caused it.
    where: `${where === 'staging' ? 'Staging' : 'Production'} (${area})`,
    text: clean(issue.title),
    url: issue.permalink,
    meta: `${why} · ${issue.shortId} · ${countsOf(issue)}${cause ? ` · likely cause: the ${cause}` : ''}`,
    tone: where === 'production' ? 'bad' : 'warn',
    night: where === 'production',
    // The most wakes a day do not hold back what is wrong in production.
    exempt: where === 'production',
  };
};

/** A crash that goes on stays listed after it was told. */
const crashOf = (area, issue) => ({
  key: `sentry-crash:${area}:${issue.shortId}`, quiet: true, where: `Production (${area})`, text: clean(issue.title), url: issue.permalink, tone: 'bad',
  meta: `Still crashing · ${issue.shortId} · ${countsOf(issue)}`,
});

/**
 * Takes the crashes read just now into those known. What the same person's phone reports again is one with the first;
 * without a person it stands alone, as telling twice is better than missing somebody. Only a crash from after `start`,
 * when this began to look, is told: what came before was seen to some other way.
 */
const takeFirstCrashes = (before, rows, start, now) => {
  const known = before ?? [];
  for (const row of rows.toSorted((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))) {
    const told = Date.parse(row.timestamp) > start ? now : null;
    // Only to tell people apart, so nothing that leads to one is kept.
    const person = row['user.id'] ? createHash('sha256').update(String(row['user.id'])).digest('hex').slice(0, 12) : null;
    const crash = {told, at: Date.parse(row.timestamp), sure: row.first_run === 'true', device: row.device, release: row.release, title: clean(row.title), issue: row.issue, issueId: row['issue.id']};
    const same = known.find(c => c.ids.includes(row.id)) ?? (person && known.find(c => c.person === person));
    if (!same) {
      known.push({ids: [row.id], listed: now, person, ...crash});
      continue;
    }
    same.listed = now;
    // The memory kill comes without the tag, the app's own note of it with it.
    same.sure ||= crash.sure;
    if (same.ids.includes(row.id)) continue;
    // Of somebody known without being told, this is the crash to tell of.
    if (!same.told && told) Object.assign(same, crash, {ids: [row.id, ...same.ids]});
    // It happened again after it was solved, and was not only sent late.
    else if (same.solved < crash.at) Object.assign(same, crash, {ids: [row.id, ...same.ids], solved: undefined});
    else same.ids.push(row.id);
  }
  return known.filter(c => now - c.listed < UNLISTED);
};

/** How long something could not be read; a longer silence between two tries starts it anew. */
const downSince = (down, now) => ({...(down && now - down.last < UNTRIED ? down : {since: now}), last: now});

const clock = at => new Date(at).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});

const firstCrashOf = ({area, org}, crash) => ({
  key: `sentry-first:${area}:${crash.ids[0]}`,
  where: `Production (${area})`,
  // When it happened, which for a hard crash can be days before the phone sends it.
  text: `The app crashed ${crash.sure ? 'in' : 'maybe in'} a new user's first session${crash.at ? `, ${clock(crash.at)}` : ''}: ${clean(crash.title)}`,
  url: `https://${org}.sentry.io/issues/${crash.issueId}/events/${crash.ids[0]}/`,
  // The version without the app's name before it, which would be taken for an address and masked.
  meta: clean(`${[crash.issue, crash.device, crash.release?.split('@').at(-1)].filter(Boolean).join(' · ')}${crash.ids.length > 1 ? ` · ${crash.ids.length} reports` : ''}`),
  tone: 'bad', night: true, exempt: true,
});

const noteOf = (area, issue, env) => ({
  key: `sentry-note:${area}:${env}:${issue.shortId}`,
  quiet: true,
  where: `${isStaging(issue, env) ? 'Staging' : 'Production'} (${area})`,
  text: clean(`${issue.title}${issue.culprit ? ` in ${issue.culprit}` : ''}`),
  url: issue.permalink,
  meta: `Performance note, for the daily rundown only · ${issue.shortId} · ${countsOf(issue)}`,
});

/**
 * `source` gives [{area, org, projects}] from the settings. `ask(area)` reads Sentry and gives the items of that area;
 * what it cannot read it names in `failed`, and after some minutes as an item of its own.
 */
export const createSentryWatch = ({source, folder = DATA_DIR, fetching = askSentry, releases = runningReleases, now = Date.now}) => {
  const file = join(folder, FILE);
  let turn = Promise.resolve();

  const look = async settings => {
    const {area} = settings;
    const book = await readJsonFile(file, {});
    const kept = (book[area] ??= {issues: {}});
    let read;
    let failed;
    try {
      read = await Promise.all(ENVIRONMENTS.map(async ([env, names]) => {
        const issues = await fetching(issuesPath(settings, names));
        if (!Array.isArray(issues)) throw new Error('Sentry gave an answer that cannot be read');
        return [env, issues];
      }));
    } catch (error) {
      failed = error.message;
    }
    // Apart, so that a fault in one of the two hides nothing of the other.
    let firstCrashes;
    let crashesFailed;
    try {
      firstCrashes = appsOf(settings.projects).length ? (await fetching(firstCrashesPath(settings, ENVIRONMENTS[0][1])))?.data : [];
      if (!Array.isArray(firstCrashes)) throw new Error('Sentry gave an answer that cannot be read');
    } catch (error) {
      crashesFailed = error.message;
    }
    const at = now();
    const notes = [];
    const current = new Map();
    if (crashesFailed) kept.crashesDown = downSince(kept.crashesDown, at);
    else {
      delete kept.crashesDown;
      kept.crashesSince ??= at;
      kept.firstCrashes = takeFirstCrashes(kept.firstCrashes, firstCrashes, kept.crashesSince, at);
      if (firstCrashes.length >= MOST) {
        notes.push({key: `sentry-first-cut:${area}`, quiet: true, where: `Sentry (${area})`, tone: 'warn', text: 'More crashes in first sessions than are read', meta: `Only the newest ${MOST} of ${LATE} are looked at`});
      }
    }
    // Its issue was marked as resolved after it was told. When that cannot be read it stays.
    for (const crash of kept.firstCrashes ?? []) {
      if (!crash.told || crash.solved || at - crash.told >= DAY) continue;
      const issue = await fetching(`organizations/${settings.org}/issues/${crash.issueId}/`).catch(() => null);
      const solved = issue?.status === 'resolved' ? Math.max(0, ...(issue.activity ?? []).filter(a => a.type.startsWith('set_resolved')).map(a => Date.parse(a.dateCreated))) : 0;
      if (solved > crash.told) crash.solved = solved;
    }
    if (failed) kept.down = downSince(kept.down, at);
    else {
      delete kept.down;
      // What was released lately, by where it went and which part it was.
      kept.shipping ??= {};
      for (const release of await releases().catch(() => [])) {
        const target = releaseTarget(release);
        if (target) kept.shipping[`${target.env} ${target.part}`] = {at, name: `${NAMES[release.kind]} (${target.env})`};
      }
      for (const [target, release] of Object.entries(kept.shipping)) if (at - release.at > AFTER_RELEASE) delete kept.shipping[target];
      for (const [env, issues] of read) {
        for (const issue of issues) {
          if (isNote(issue)) {
            notes.push(noteOf(area, issue, env));
            continue;
          }
          const id = `${env}:${issue.shortId}`;
          current.set(id, issue);
          const unseen = !kept.issues[id];
          const moved = env === 'production' && Boolean(kept.issues[`staging:${issue.shortId}`]);
          const entry = (kept.issues[id] ??= {env, n: 0});
          // Marked as regressed before, then not listed: resolved and back once more, or only quiet for a day.
          const regressedSince = entry.gone && entry.regressed && issue.substatus === 'regressed'
            && await fetching(`organizations/${settings.org}/issues/${issue.id}/`).then(found => found.activity?.some(a => a.type === 'set_regression' && Date.parse(a.dateCreated) > entry.seen), () => true);
          const why = judge(entry, issue, {unseen, moved, regressedSince}, at);
          if (why) {
            entry.n++;
            const where = isStaging(issue, env) ? 'staging' : 'production';
            const cause = kept.shipping[`${where} ${partOf(issue)}`]?.name;
            entry.change = {at, why, where, ...(cause && {cause})};
          }
          if (entry.change) entry.change.item = itemOf(area, issue, entry);
          if (issue.level === 'fatal' && !isStaging(issue, env)) entry.crash = crashOf(area, issue);
          else delete entry.crash;
        }
      }
      const cut = read.filter(([, issues]) => issues.length >= MOST).map(([env]) => env);
      if (cut.length) {
        notes.push({key: `sentry-cut:${area}`, quiet: true, where: `Sentry (${area})`, tone: 'warn', text: `More issues than are read in ${cut.join(' and ')}`, meta: `Only the first ${MOST} with events in a day are looked at`});
      }
      for (const [id, entry] of Object.entries(kept.issues)) {
        // One that was cut off the answer is not one that is gone.
        if (current.has(id) || cut.includes(entry.env)) continue;
        entry.gone = true;
        if (at - entry.seen > FORGET) delete kept.issues[id];
      }
    }
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writePrivate(file, book);

    // What could not be read just now is still what was last seen; what was resolved is left out.
    const items = Object.values(kept.issues).filter(e => !e.gone).flatMap(e => (e.change && at - e.change.at < DAY ? e.change.item : e.crash ?? []));
    items.unshift(...(kept.firstCrashes ?? []).filter(c => c.told && !c.solved && at - c.told < DAY).map(c => firstCrashOf(settings, c)));
    if (kept.down && at - kept.down.since >= DOWN_AFTER) {
      items.push({
        key: `sentry-down:${area}:${kept.down.since}`, where: `Staging and production (${area})`, night: true, exempt: true, tone: 'bad',
        text: 'Sentry cannot be read, so new errors are not being seen', meta: clean(failed),
      });
    } else if (!failed && kept.crashesDown && at - kept.crashesDown.since >= DOWN_AFTER) {
      items.push({
        key: `sentry-first-down:${area}:${kept.crashesDown.since}`, where: `Production (${area})`, night: true, exempt: true, tone: 'bad',
        text: 'Crashes of new users cannot be read from Sentry', meta: clean(crashesFailed),
      });
    }
    const why = failed ?? (crashesFailed && `crashes of new users: ${crashesFailed}`);
    return {items: [...items, ...notes], ...(why && {failed: why})};
  };

  /** One after another, as each reads the book and writes it back. */
  const ask = area => (turn = turn.catch(() => {}).then(() => {
    const settings = source().find(s => s.area === area);
    return settings ? look(settings) : {items: []};
  }));

  return {
    ask: async area => ({title: `Sentry, ${area} staging and production`, ...(await ask(area))}),
    /** The keys of all that the lead is to hear of, in every area. */
    news: async () => (await Promise.all(source().map(s => ask(s.area)))).flatMap(found => found.items.filter(i => !i.quiet).map(i => i.key)),
  };
};
