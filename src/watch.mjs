import {existsSync} from 'node:fs';
import {mask} from './mask.mjs';
import {HOME, program, run} from './util.mjs';

/**
 * Everything that is asked about problems in production, as one list: {area, check, what, ask}. `ask` gives
 * {items: [{key, text, meta, url, tone, urgent, night}], note} and throws when it cannot tell, so that nothing that was
 * not looked at passes for fine.
 */

const DAY = 86_400_000;
const VERCEL = program('vercel');
const POSTHOG = 'https://us.posthog.com';
const count = (n, word, more = `${word}s`) => `${n} ${n === 1 ? word : more}`;

/** Order numbers, addresses and the like have no place in a message about an error. */
export const clean = text => mask(String(text ?? '')).replace(/\S+@\S+/g, '•').replace(/\d[\d-]{3,}/g, '•').replace(/\s+/g, ' ').trim().slice(0, 120);

// ── PostHog ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Fewer people than this with a new error is one odd browser more often than a problem. */
const PEOPLE = 3;
/** When the server itself failed, fewer say enough. */
const FAILURES = 3;
/** What began with a few and is now everybody's is told once more, also on its first day. */
const MANY = 15;
/** Growing: so many people and times in a day, and so many times the usual. */
const GROWN = {people: 5, times: 20, usual: 5};

const askPostHog = async (project, query, {key, fetching}) => {
  const res = await fetching(`${POSTHOG}/api/projects/${project}/query/`, {
    method: 'POST', headers: {authorization: `Bearer ${key}`, 'content-type': 'application/json'}, body: JSON.stringify({query: {kind: 'HogQLQuery', query}}), signal: AbortSignal.timeout(60_000),
  });
  if (res.status === 401 || res.status === 403) throw new Error('PostHog refuses the key');
  if (!res.ok) throw new Error(`PostHog: error ${res.status}`);
  const {results, columns} = await res.json();
  if (!Array.isArray(results)) throw new Error('PostHog gave an answer that cannot be read');
  return results.map(row => Object.fromEntries(columns.map((c, i) => [c, row[i]])));
};

const countsQuery = (environment, now) => {
  const time = `toDateTime('${new Date(now).toISOString().slice(0, 19).replace('T', ' ')}', 'UTC')`;
  const today = `timestamp > ${time} - INTERVAL 1 DAY`;
  const status = 'toInt(properties.http_status)';
  return `SELECT toString(properties.$exception_issue_id) AS id, countIf(${today}) AS times, uniqIf(person_id, ${today}) AS people,
    countIf(${today} AND ${status} >= 500) AS failures, countIf(${today} AND ${status} >= 400 AND ${status} < 500) AS refused, countIf(${today} AND ${status} = 0) AS unreachable,
    countIf(timestamp <= ${time} - INTERVAL 1 DAY AND timestamp > ${time} - INTERVAL 8 DAY) AS week, countIf(timestamp <= ${time} - INTERVAL 1 DAY) AS month
    FROM events WHERE event = '$exception' AND properties.environment = '${environment}' AND timestamp > ${time} - INTERVAL 30 DAY AND timestamp <= ${time}
    GROUP BY id HAVING times >= 3 ORDER BY people DESC, times DESC LIMIT 200`;
};

const reasonFor = e => {
  const enough = e.people >= PEOPLE || e.failures >= FAILURES;
  if (!e.month) return enough ? 'New' : null;
  if (!e.week) return enough ? 'Came back' : null;
  return e.people >= GROWN.people && e.times >= GROWN.times && e.times >= GROWN.usual * (e.week / 7) ? 'Grew much' : null;
};
/** Which kind of answer most of them got, for the rules in the settings. */
const answerOf = e => (e.refused * 2 > e.times ? '4xx' : e.unreachable * 2 > e.times ? 'none' : null);

/** Errors in the browser that are new, back after a quiet week, or far more than usual. */
export const postHogErrors = async ({project, environment, ignore}, {key, fetching = fetch, now = Date.now()}) => {
  if (!key) throw new Error('Huskyline has no PostHog key');
  if (!/^\d+$/.test(project) || !/^\w+$/.test(environment)) throw new Error('"posthog" in config.json needs a project number and an environment');
  const found = (await askPostHog(project, countsQuery(environment, now), {key, fetching})).map(e => ({...e, why: reasonFor(e)})).filter(e => e.why && /^[\w-]+$/.test(e.id));
  const loud = found.filter(e => (e.why === 'Grew much' && e.people >= MANY) || !ignore.some(r => r.answer && r.answer === answerOf(e)));
  if (!loud.length) return {items: [], left: found.length};
  const names = new Map((await askPostHog(project, `SELECT toString(id) AS id, name, description, status FROM system.error_tracking_issues WHERE toString(id) IN (${loud.map(e => `'${e.id}'`).join(', ')}) LIMIT 200`, {key, fetching})).map(n => [n.id, n]));
  const shown = loud.filter(e => {
    const {name, description, status} = names.get(e.id) ?? {};
    return status !== 'suppressed' && !ignore.some(r => r.text && `${name} ${description}`.includes(r.text));
  });
  return {
    left: found.length - shown.length,
    items: shown.map(e => ({
      key: `error:${e.id}:${e.why}${e.people >= MANY ? ':many' : ''}`, night: e.failures >= FAILURES, text: clean(`${names.get(e.id)?.name ?? 'Error'}: ${names.get(e.id)?.description ?? ''}`), url: `${POSTHOG}/project/${project}/error-tracking/${e.id}`,
      meta: `${e.why} · ${count(e.times, 'time')} in a day, ${count(e.people, 'person', 'people')}${e.failures ? ` · the server failed ${count(e.failures, 'time')}` : ''}`, tone: e.failures ? 'bad' : 'warn',
    })),
  };
};

// ── Vercel ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const listDeploys = async ({project, scope}) => {
  if (!existsSync(VERCEL)) throw new Error('the Vercel tool is not installed');
  // With this Node, as the one a shell would pick is not known to a program started at login.
  return JSON.parse(await run(process.execPath, [VERCEL, 'ls', project, '--scope', scope, '--environment', 'production', '--format', 'json', '--limit', '30', '--non-interactive'], {timeout: 60_000, cwd: HOME})).deployments;
};

/** Failed since the last one that worked. A channel about deploys often hears only of those that worked. */
export const failedDeploys = async (settings, {list = listDeploys, now = Date.now()} = {}) => {
  const all = (await list(settings)).filter(d => d.createdAt <= now).sort((a, b) => b.createdAt - a.createdAt);
  const worked = all.findIndex(d => d.state === 'READY');
  const failed = all.slice(0, worked < 0 ? all.length : worked).filter(d => d.state === 'ERROR');
  if (!failed.length || now - failed[0].createdAt > DAY) return {items: []};
  const first = failed.at(-1);
  return {items: [{
    key: `deploy:${first.id}`, night: true, text: `Production deploy of ${settings.project} failed`, url: `https://${failed[0].url}`, tone: 'bad',
    meta: `${count(failed.length, 'time')} since the last one that worked, last ${new Date(failed[0].createdAt).toLocaleString('en-US', {weekday: 'short', hour: 'numeric', minute: '2-digit'})}`,
  }]};
};

// ── All of them ──────────────────────────────────────────────────────────────────────────────────────────────────────

const slackAreas = areas => areas.filter(a => a.watch?.slack);
/** The Slack channels to listen to, or null. One sign-in, so one area has them. */
export const slackSource = areas => slackAreas(areas)[0]?.watch.slack ?? null;
/** Whether an alert of this name is known noise. */
export const ignoredAlert = areas => name => slackAreas(areas).some(a => a.watch.ignore?.some(r => r.text && name.includes(r.text)));

/** `alerts` is what `createAlerts` gives, `sentryWatch` what `createSentryWatch` does; `postHogKey(project)` reads the key from the Keychain. */
export const watchedSources = (areas, {alerts, sentryWatch, postHogKey}) => areas.flatMap(({name: area, sentry, watch = {}}) => {
  const {slack, posthog, vercel, ignore = []} = watch;
  return [
    ...(sentry ? [{area, check: 'crashes', what: 'errors', ask: () => sentryWatch.ask(area)}] : []),
    ...(posthog ? [{area, check: 'errors', what: 'errors', ask: async () => {
      const {items, left} = await postHogErrors({...posthog, ignore}, {key: await postHogKey(posthog.project)});
      return {items, ...(left && {note: `${count(left, 'error')} left out as known noise (watch.ignore in config.json)`})};
    }}] : []),
    ...(slack ? [{area, check: 'alerts', what: `alerts in ${slack.channels.map(c => `#${c.name}`).join(' and ')}`, ask: alerts.ask}] : []),
    ...(vercel ? [{area, check: 'alerts', what: 'deploys on Vercel', ask: () => failedDeploys(vercel)}] : []),
  ];
});

/** Asks each on its own: one that fails is named and hides none of the others. */
export const askAll = sources => Promise.all(sources.map(async ({ask, ...source}) => {
  try {
    return {...source, ...(await ask())};
  } catch (error) {
    return {...source, items: [], failed: error.message};
  }
}));

/** For the page: every area that is watched has a line, also when nothing is wrong. */
export const problemRows = (asked, areas) => areas.filter(a => asked.some(s => s.area === a.name) || a.watch?.nobody).flatMap(a => {
  const own = asked.filter(s => s.area === a.name);
  const found = own.flatMap(s => s.items);
  const well = own.filter(s => !s.failed);
  const nobody = a.watch?.nobody?.length ? `Watched by nobody: ${a.watch.nobody.join(', ')}` : null;
  const notes = [...own.map(s => s.note), nobody].filter(Boolean).join(' · ');
  return [
    ...found.map(i => ({text: `${i.where ?? a.name}: ${i.text}`, meta: i.meta, url: i.url, tone: i.tone})),
    ...own.filter(s => s.failed).map(s => ({text: `${a.name}: ${s.what} could not be checked`, meta: clean(s.failed), tone: 'warn'})),
    ...(!found.length && well.length ? [{text: `${a.name}: nothing new in ${well.map(s => s.what).join(', ')}`, meta: notes || 'In the last day'}] : notes ? [{text: `${a.name}: what is left out`, meta: notes}] : []),
  ];
});
