import {clean} from './watch.mjs';
import {askSentry, isNote, partOf, PRODUCTION} from './sentry-watch.mjs';

/**
 * How production did after a release, held against the time before, as one verdict. It is asked from what
 * was recorded, so it is the same whenever it is asked. It begins at the earliest the version can have been live, `at`, and ends
 * an hour after it surely was, `heard`. After that hour it is
 * told on for a day, or until `next`, the release after it, but an error that is new counts against it only when it began within the hour. {state: 'watching' | 'fine' | 'bad', text, url, until}
 */

const MINUTE = 60_000;
export const WATCHED = 60 * MINUTE;
const DAY = 24 * 60 * MINUTE;
/** Fewer answers than this say nothing about speed. */
const ANSWERS = 50;
/**
 * Slower: so many times the time before, and so many milliseconds more. The slowest few in a hundred swing between a sixth of
 * a second and one second by themselves, from one half hour to the next, so of those only a big jump counts.
 */
const SLOWER = [['p75(span.duration)', 'The server got slower', 2, 60], ['p95(span.duration)', 'The slowest answers got much slower', 3, 1000]];
/** More errors, and more crashes, than usual: at least so many, and so many times the usual. */
const MORE = {errors: [10, 5], crashes: [2, 3]};

const iso = at => new Date(at).toISOString().slice(0, 19);
const seconds = ms => `${(ms / 1000).toFixed(ms < 950 ? 2 : 1)} s`;
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const verdict = (problems, well, until, end, now, url, more = '') => {
  const left = Math.ceil((until - now) / MINUTE);
  if (problems.length) return {state: 'bad', text: `${problems.join('. ')}.`, url, until};
  if (left > 0) return {state: 'watching', text: `${well} so far${more}. Watched for ${left} more min.`, until};
  const hours = Math.max(1, Math.round((end - until + WATCHED) / WATCHED));
  return {state: 'fine', text: `${well} in the ${hours === 1 ? 'hour' : hours > 23 ? 'day' : `${hours} hours`} after${more}.`, until};
};

/**
 * `part`: which part of the product went out: app, api or jobs. An app update reaches only the phones with its own `version`,
 * so what happens in another one is not its doing. `fixing(id)` says whether somebody works on an issue.
 */
export const sentryVerdict = async ({at, heard = at, next = Infinity, part, version, settings: {org, projects}}, {fetching = askSentry, fixing = async () => false, now = Date.now()} = {}) => {
  const until = heard + WATCHED;
  const end = Math.max(Math.min(heard + DAY, next, now), at + MINUTE);
  const app = projects.filter(p => p.endsWith('-app'));
  // What the server breaks may only show in the app.
  const its = part === 'app' ? app : part === 'jobs' ? projects.filter(p => !app.includes(p)) : projects;
  const only = part === 'app' && version ? ` release.version:${version}` : '';
  const where = PRODUCTION.map(e => `environment=${e}`).join('&');
  const between = (from, to) => `start=${iso(from)}&end=${iso(to)}`;
  const events = (dataset, fields, query, from, to) => fetching(`organizations/${org}/events/?dataset=${dataset}&project=-1&per_page=10&${between(from, to)}&${where}&${fields.map(f => `field=${encodeURIComponent(f)}`).join('&')}&query=${encodeURIComponent(query)}`).then(a => a.data);
  const errors = async (from, to) => {
    const rows = await events('errors', ['level', 'count()'], `project:[${its.join(',')}] !dist:1 level:[error,fatal]${only}`, from, to);
    const n = level => rows.find(r => r.level === level)?.['count()'] ?? 0;
    return {errors: n('error'), crashes: n('fatal')};
  };
  const speed = async (from, to) => {
    const [row] = await events('spans', [...SLOWER.map(([field]) => field), 'count()'], `project:[${its.join(',')}] span.op:http.server`, from, to);
    return row ?? {'count()': 0};
  };
  const query = `project:[${its.join(',')}] firstSeen:>=${iso(at)} firstSeen:<=${iso(end)} !dist:1`;
  const issuesOf = search => fetching(`organizations/${org}/issues/?project=-1&limit=20&${between(at, end)}&${where}&query=${encodeURIComponent(search)}`);
  const [issues, wide, after, before, fast, usual] = await Promise.all([
    issuesOf(query + only), only ? issuesOf(query) : [],
    errors(at, end), errors(at - DAY, at),
    ...(part === 'api' ? [speed(at, end), speed(at - 3 * 60 * MINUTE, at)] : [null, null]),
  ]);
  // `firstSeen` only says when it was first seen within the time that was asked for.
  const all = issues.filter(i => !isNote(i) && !(Date.parse(i.lifetime?.firstSeen) < at) && (part !== 'jobs' || partOf(i) === 'jobs'));
  // What begins hours later has most likely another cause.
  const fresh = all.filter(i => !(Date.parse(i.firstSeen) > until));
  const later = all.length - fresh.length;
  const elsewhere = wide.filter(i => !isNote(i) && !issues.some(o => o.id === i.id));
  const known = (await Promise.all(elsewhere.map(i => fixing(i.shortId)))).filter(Boolean).length;
  const share = (end - at) / DAY;
  const problems = [];
  if (fresh.length) problems.push(`${count(fresh.length, 'new error')} since then: ${fresh[0].title === 'report' ? 'the app closed by itself' : clean(fresh[0].title)}`);
  for (const [name, says] of [['crashes', 'Crashes'], ['errors', 'Errors']]) {
    const [least, times] = MORE[name];
    // Of the jobs worker alone there is no count.
    if (part !== 'jobs' && after[name] >= least && after[name] >= times * before[name] * share) problems.push(`${says} went up: ${after[name]}, usually ${Math.round(before[name] * share)} in that time`);
  }
  const enough = fast && fast['count()'] >= ANSWERS && usual['count()'] >= ANSWERS;
  const slower = enough && SLOWER.find(([field, , times, by]) => fast[field] >= times * usual[field] && fast[field] - usual[field] >= by);
  if (slower) problems.push(`${slower[1]}: ${seconds(fast[slower[0]])}, ${seconds(usual[slower[0]])} before`);
  const speeds = enough ? ', and not much slower than before' : fast ? ', too few visitors to tell the speed' : '';
  const well = later ? `${count(later, 'new error')} later on, none in the hour after it, and no more crashes than usual` : 'No new errors or crashes';
  const calm = known ? `. ${count(known, 'known error')} in another version, with the fix on the way` : '';
  return verdict(problems, well, until, end, now, fresh[0]?.permalink ?? `https://${org}.sentry.io/issues/`, `${speeds}${calm}`);
};

/** `began` is what `createPostHogWatch` gives. */
export const postHogVerdict = async ({at, heard = at, settings}, {began, now = Date.now()}) => {
  const until = heard + WATCHED;
  const fresh = await began(settings, at, Math.max(Math.min(until, now), at + MINUTE));
  const problems = fresh.length ? [`${count(fresh.length, 'new error')} since then, for ${fresh[0].people === 1 ? '1 person' : `${fresh[0].people} people`}: ${fresh[0].text}`] : [];
  return verdict(problems, 'No new errors', until, until, now, fresh[0]?.url);
};
