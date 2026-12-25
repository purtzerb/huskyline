import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {DATA_DIR, HOME, ROOT} from './util.mjs';
import {clean} from './watch.mjs';

/**
 * Errors of a site in PostHog that are new, back after a quiet week, or far more than usual. PostHog is asked through the
 * connector omp is signed in to, which can only read: a short omp of its own is started for each look, so it does not matter
 * whether the lead chat is open. No model is asked.
 */

const OMP = join(HOME, '.local/bin/omp');
const POSTHOG = 'https://us.posthog.com';
const MINUTE = 60_000;
const DAY = 86_400_000;
/** The pages, the routines and the hourly picture ask at about the same time. */
const FRESH = 5 * MINUTE;
const MOST = 200;
/** Fewer people than this with a new error is one odd browser more often than a problem. */
const PEOPLE = 3;
/** When the server itself failed, fewer say enough. */
const FAILURES = 3;
/** What began with a few and is now everybody's is told once more, also on its first day. */
const MANY = 15;
/** Growing: so many people and times in a day, and so many times the usual. */
const GROWN = {people: 5, times: 20, usual: 5};
/** A sharp rise: so many in the last two hours, and so many times what two hours usually bring. */
const RISE = {times: 20, usual: 5};
const count = (n, word, more = `${word}s`) => `${n} ${n === 1 ? word : more}`;

/** One question to omp's connector; gives its answer as text. `server` is its name there, for a project with a sign-in of its own. */
export const askPostHog = ({server = 'posthog', project, query}) => new Promise((done, fail) => {
  const child = spawn(OMP, ['--mode', 'rpc', '--no-ui', '--no-session', '--no-extensions', '--no-skills', '--no-rules', '--no-context-files', '--no-lsp', '--no-title', '--only-mcp', server, '-e', join(ROOT, 'omp/posthog.ts')], {
    cwd: DATA_DIR, env: {...process.env, HUSKYLINE_POSTHOG: JSON.stringify({server, project, query})}, stdio: ['ignore', 'ignore', 'ignore', 'pipe'], timeout: 90_000,
  });
  const parts = [];
  child.stdio[3].on('data', part => parts.push(part));
  child.on('error', error => fail(new Error(error.code === 'ENOENT' ? 'omp is not installed' : `omp did not start: ${error.code}`)));
  child.on('close', () => {
    let answer;
    try {
      answer = JSON.parse(Buffer.concat(parts));
    } catch {
      return fail(new Error('omp gave no answer from PostHog'));
    }
    if (answer.error) fail(new Error(answer.error));
    else done(answer.text);
  });
});

const refusal = message => {
  if (/\b40[13]\b|unauthori[sz]ed|authenticat|reauth|invalid_(?:grant|token)/i.test(message)) {
    return Object.assign(new Error('omp is no longer signed in to PostHog'), {yours: {does: 'In the lead chat type /mcp reauth posthog and approve in the browser', fix: {what: 'lead', label: 'Open the lead chat'}}});
  }
  // omp wraps what went wrong in a few lines of its own.
  return new Error(clean(message.match(/^message: (.+)$/m)?.[1] ?? message.split('\n')[0]));
};

/** The rows of an answer: a head and a line for each, with | between the cells. */
export const rowsIn = text => {
  const unreadable = () => new Error('PostHog gave an answer that cannot be read');
  let results;
  try {
    ({results} = JSON.parse(text));
  } catch {
    throw unreadable();
  }
  if (typeof results !== 'string') throw unreadable();
  const [head, ...lines] = results.split('\n').filter(Boolean).map(l => l.split('|'));
  if (!head || lines.some(l => l.length !== head.length)) throw unreadable();
  return lines.map(l => Object.fromEntries(head.map((name, i) => [name, l[i] === '(null)' ? null : /^\d+$/.test(l[i]) ? Number(l[i]) : l[i]])));
};

/**
 * What somebody typed or is called has no place in a message: what stands in quotes or brackets or after "=", addresses,
 * phone and other long numbers. A name that stands bare in a sentence cannot be told from other words, and stays.
 */
const VARIES = String.raw`"[^"]*("|$)|“[^”]*(”|$)|\x60[^\x60]*(\x60|$)|(^|[\s:,])'[^']*('|$)|\([^)]*(\)|$)|https?://\S+|\s/\S+|\S+@\S+|\w+=[^&]+|[0-9]{2,}([ .-][0-9]{2,})+|[0-9][0-9.,-]{3,}|[|\r\n]+`;
const quoted = text => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

const utc = at => `toDateTime('${new Date(at).toISOString().slice(0, 19).replace('T', ' ')}', 'UTC')`;
const status = 'toInt(properties.http_status)';
/** Each error of the last 30 days on a line, by its words, with these numbers about it. */
const errorsBy = ({environment, hosts}, now, numbers, having) => {
  const text = value => `replaceRegexpAll(coalesce(${value}, ''), ${quoted(VARIES)}, ' • ')`;
  // What the site's server answered is one error by its words: PostHog puts many different ones together by where they were thrown.
  return `SELECT ${text('toString(properties.$exception_values.1)')} AS what, if(isNull(${status}), toString(properties.$exception_issue_id), '') AS own,
    argMax(toString(properties.$exception_issue_id), timestamp) AS issue, any(coalesce(issue_status, '')) AS state, any(replaceRegexpAll(coalesce(issue_description, ''), '[|\\r\\n]+', ' ')) AS described,
    ${numbers}
    FROM events WHERE event = '$exception' AND timestamp > ${utc(now)} - INTERVAL 30 DAY AND timestamp <= ${utc(now)}
    AND (properties.environment = ${quoted(environment)}${hosts.length ? ` OR (isNull(properties.environment) AND properties.$host IN (${hosts.map(quoted).join(', ')}))` : ''})
    GROUP BY what, own HAVING ${having} ORDER BY people DESC, times DESC LIMIT ${MOST}`;
};
/** How many there were in a time: all, people, the server's failures, what it refused, and what never reached it. */
const countsIn = time => `countIf(${time}) AS times, uniqIf(person_id, ${time}) AS people,
    countIf(${time} AND ${status} >= 500) AS failures, countIf(${time} AND ${status} >= 400 AND ${status} < 500) AS refused, countIf(${time} AND ${status} = 0) AS unreachable`;

const dayQuery = (settings, now) => {
  const time = utc(now);
  const today = `timestamp > ${time} - INTERVAL 1 DAY`;
  return errorsBy(settings, now, `${countsIn(today)}, uniqIf(person_id, ${today} AND person.created_at >= session.$start_timestamp - INTERVAL 1 MINUTE) AS fresh,
    countIf(timestamp > ${time} - INTERVAL 2 HOUR) AS recent, countIf(timestamp <= ${time} - INTERVAL 1 DAY AND timestamp > ${time} - INTERVAL 8 DAY) AS week, countIf(timestamp <= ${time} - INTERVAL 1 DAY) AS month,
    toUnixTimestamp(min(timestamp)) AS first`, 'times >= 3');
};
/** What is there after a moment and was not in the 30 days before the end of it. */
const sinceQuery = (settings, at, until) => errorsBy(settings, until, `${countsIn(`timestamp > ${utc(at)}`)}, countIf(timestamp <= ${utc(at)}) AS before`, 'times > 0 AND before = 0');

const reasonFor = e => {
  const enough = e.people >= PEOPLE || e.failures >= FAILURES;
  if (!e.month) return enough ? 'New' : null;
  if (!e.week) return enough ? 'Came back' : null;
  if (e.people >= PEOPLE && e.recent >= RISE.times && e.recent >= RISE.usual * (e.week / 84)) return 'Rising sharply';
  return e.people >= GROWN.people && e.times >= GROWN.times && e.times >= GROWN.usual * (e.week / 7) ? 'Grew much' : null;
};
const isRise = e => e.why === 'Rising sharply' || e.why === 'Grew much';
/** Which kind of answer most of them got, for the rules in the settings. */
const answerOf = e => (e.refused * 2 > e.times ? '4xx' : e.unreachable * 2 > e.times ? 'none' : null);
const firstSeen = (first, now) => (now - first * 1000 > 29 * DAY ? 'known for a month or longer' : `first seen ${new Date(first * 1000).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})}`);

/** `ask(settings)` gives {items, left}, `left` being how many are known noise. */
export const createPostHogWatch = ({asking = askPostHog, now = Date.now} = {}) => {
  const kept = new Map();

  const read = async ({project, environment, hosts = []}, query) => {
    if (!/^\d+$/.test(project) || !/^\w+$/.test(environment) || hosts.some(h => !/^[\w.:-]+$/.test(h))) throw new Error('"posthog" in config.json needs a project number, an environment and names of hosts');
    const answer = await asking({project: Number(project), query: query({environment, hosts})}).catch(error => {
      throw refusal(error.message);
    });
    return rowsIn(answer).filter(e => e.state !== 'suppressed');
  };
  const named = (e, ignore) => ignore.some(r => r.text && `${e.what} ${e.own ? e.described : ''}`.includes(r.text));
  const urlOf = (project, e) => `${POSTHOG}/project/${project}/error-tracking/${encodeURIComponent(e.issue)}`;

  const look = async settings => {
    const {project, ignore} = settings;
    const at = now();
    const found = (await read(settings, s => dayQuery(s, at))).map(e => ({...e, why: reasonFor(e)})).filter(e => e.why);
    const loud = found.filter(e => !named(e, ignore) && !ignore.some(r => r.answer && r.answer === answerOf(e) && !(isRise(e) && e.people >= MANY)));
    return {
      left: found.length - loud.length,
      items: loud.map(e => ({
        key: `error:${createHash('sha256').update(`${e.own}\n${e.what}`).digest('hex').slice(0, 12)}:${e.why}${e.people >= MANY ? ':many' : ''}`,
        night: e.failures >= FAILURES, text: clean(e.what) || 'An error without words', url: urlOf(project, e), tone: e.failures ? 'bad' : 'warn',
        meta: `${e.why} · ${count(e.times, 'time')} in a day, ${count(e.people, 'person', 'people')}${e.fresh ? ` (${e.fresh} on their first visit)` : ''}, ${firstSeen(e.first, at)}${e.failures ? ` · the server failed ${count(e.failures, 'time')}` : ''}`,
      })),
    };
  };

  return {
    /** The errors that began between a release and `until`: [{text, people, url}]. One browser with a new error is an odd browser more often than a problem. */
    began: async (settings, at, until) => (await read(settings, s => sinceQuery(s, at, until))).filter(e => (e.people > 1 || e.failures) && !named(e, settings.ignore) && !settings.ignore.some(r => r.answer && r.answer === answerOf(e)))
      .map(e => ({text: clean(e.what) || 'An error without words', people: e.people, url: urlOf(settings.project, e)})),
    ask: settings => {
      const id = JSON.stringify(settings);
      const before = kept.get(id);
      if (before && now() - before.at < FRESH) return before.reading;
      const reading = look(settings);
      kept.set(id, {at: now(), reading});
      // A failure is only shared with who asked meanwhile.
      reading.catch(() => kept.delete(id));
      return reading;
    },
  };
};
