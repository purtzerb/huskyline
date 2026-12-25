import {existsSync} from 'node:fs';
import {mask} from './mask.mjs';
import {HOME, program, run} from './util.mjs';

/**
 * Everything that is asked about problems in production, as one list: {area, check, what, ask}. `ask` gives
 * {items: [{key, text, meta, url, tone, urgent, night}], note} and throws when it cannot tell, so that nothing that was
 * not looked at passes for fine. An error with `yours`, {does, fix}, is one only the owner can end.
 */

const DAY = 86_400_000;
const VERCEL = program('vercel');
const count = (n, word, more = `${word}s`) => `${n} ${n === 1 ? word : more}`;

/** Order numbers, addresses and the like have no place in a message about an error. */
export const clean = text => mask(String(text ?? '')).replace(/\S+@\S+/g, '•').replace(/\d[\d-]{3,}/g, '•').replace(/\s+/g, ' ').trim().slice(0, 120);

// ── Vercel ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export const listDeploys = async ({project, scope}) => {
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

/** `alerts` is what `createAlerts` gives, `sentryWatch` what `createSentryWatch` does, `postHogWatch` what `createPostHogWatch` does. */
export const watchedSources = (areas, {alerts, sentryWatch, postHogWatch}) => areas.flatMap(({name: area, sentry, watch = {}}) => {
  const {slack, posthog, vercel, ignore = []} = watch;
  return [
    ...(sentry ? [{area, check: 'crashes', what: 'errors', ask: () => sentryWatch.ask(area)}] : []),
    ...(posthog ? [{area, check: 'errors', what: 'errors', ask: async () => {
      const {items, left} = await postHogWatch.ask({...posthog, ignore});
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
    return {...source, items: [], failed: error.message, ...(error.yours && {yours: error.yours})};
  }
}));

/** For the page: every area that is watched has a line, also when nothing is wrong. `real` ones are problems, `unchecked` ones may hide some. */
export const problemRows = (asked, areas) => areas.filter(a => asked.some(s => s.area === a.name) || a.watch?.nobody).flatMap(a => {
  const own = asked.filter(s => s.area === a.name);
  const found = own.flatMap(s => s.items);
  const well = own.filter(s => !s.failed);
  const nobody = a.watch?.nobody?.length ? `Watched by nobody: ${a.watch.nobody.join(', ')}` : null;
  const notes = [...own.map(s => s.note), nobody].filter(Boolean).join(' · ');
  return [
    ...found.map(i => ({text: `${i.where ?? a.name}: ${i.text}`, meta: i.meta, url: i.url, tone: i.tone, real: true})),
    ...own.filter(s => s.failed).map(s => ({text: `${a.name}: ${s.what} could not be checked`, meta: clean(s.failed), unchecked: true})),
    ...(!found.length && well.length ? [{text: `${a.name}: nothing new in ${well.map(s => s.what).join(', ')}`, meta: notes || 'In the last day'}] : notes ? [{text: `${a.name}: what is left out`, meta: notes}] : []),
  ];
});
