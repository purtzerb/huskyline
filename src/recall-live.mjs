import {flat} from './memory-store.mjs';
import {BASE_URL} from './util.mjs';

/** Mail, Slack and calendars as they are this minute, asked of the server, which lets only the lead's chat through. */
const PATIENCE = 12_000;
const ask = async (method, params) => {
  const res = await fetch(`${BASE_URL}/api/${method}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(params), signal: AbortSignal.timeout(PATIENCE)});
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
};

const day = at => new Date(at).toLocaleDateString('en-CA');
/** Gmail and Slack count days, and both leave out the day named after "after:" or "before:" in part, so one more is asked for. */
const DAY = 86_400_000;

export const createLive = ({from, call = ask}) => async ({name, page, mails = [], since, until}) => {
  const [mailTime, slackTime] = since === undefined ? ['', ''] : [` after:${day(since)} before:${day(until + DAY)}`, ` after:${day(since - DAY)} before:${day(until + DAY)}`];
  const words = [name, ...(page?.aka ?? []).filter(a => a.length > 3)];
  const query = `{${[...mails.flatMap(m => [`from:${m}`, `to:${m}`]), ...words.map(w => `"${w.replaceAll('"', '')}"`)].join(' ')}} -category:promotions${mailTime}`;
  const notChecked = [];
  const part = (what, work) => work().then(lines => lines, error => {
    notChecked.push(`${what}: ${flat(error.name === 'TimeoutError' ? 'no answer in time' : error.message, 160)}`);
    return [];
  });
  const missed = (what, answer) => notChecked.push(...(answer.notChecked ?? []).map(n => `${what} ${n.account}: ${flat(n.why, 160)}`));
  const said = m => `${m.from}, ${m.at}: ${m.leftOut ? `(not shown: ${m.leftOut})` : flat(m.text, 350)}${m.url ? ` <${m.url}>` : ''}`;
  const lines = await Promise.all([
    part('mail', async () => {
      const answer = await call('mailSearch', {query, limit: 6, from});
      missed('mail', answer);
      return answer.threads.map(t => `- ${t.last.customer ? 'customer mail' : 'mail'} "${flat(t.subject ?? 'no subject', 90)}" (${t.messages} messages, ${t.account}), last ${said(t.last)}`);
    }),
    part('Slack', async () => (await call('slackSearch', {query: `"${words[0].replaceAll('"', '')}"${slackTime}`, limit: 6, from})).found.map(m => `- Slack, ${m.conversation}: ${said(m)}`)),
    part('calendars', async () => {
      const answer = await call('calendarSearch', {query: [...mails, ...words].join('|'), ...(since !== undefined && {back: Math.max(1, Math.ceil((Date.now() - since) / DAY))}), from});
      missed('calendar', answer);
      return answer.events.map(e => `- calendar ${day(e.start)}: ${flat(e.what, 120)}${e.who ? ` with ${flat(e.who, 120)}` : ''} <${e.url}>`);
    }),
  ]);
  return {lines: lines.flat(), notChecked};
};
