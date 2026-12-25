import {flat} from './memory-store.mjs';
import {BASE_URL, inBatches, OWNER, SETTINGS} from './util.mjs';

/** Mail, Slack and calendars as they are this minute, asked of the server, which lets only the lead's chat through. */
const PATIENCE = 12_000;
export const askServer = async (method, params, patience = PATIENCE) => {
  const res = await fetch(`${BASE_URL}/api/${method}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(params), signal: AbortSignal.timeout(patience)});
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
};

const day = at => new Date(at).toLocaleDateString('en-CA');
/** Gmail and Slack count days, and both leave out the day named after "after:" or "before:" in part, so one more is asked for. */
const DAY = 86_400_000;

export const createLive = ({from, call = askServer}) => async ({name, page, mails = [], since, until}) => {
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

const QUERIES = `You write searches that find in ${OWNER}'s Slack and mail what answers a question. ${SETTINGS.sync?.me?.about ?? ''}
The question is dictated and half remembered: names may be misheard (NAMES lists the known ones; use theirs), and the message uses other words than the question.
- Slack finds only messages that hold ALL words of a search, so give one to three words each. from:@name, in:#channel, in:@name, before:, after: and on:2027-01-31 work there
- Mail takes Gmail's search words: from:, to:, subject:, after:2027/01/31, before:, OR, and words that all have to be there
- Try different ways: the rare word alone, another word for it, the person with one word, the channel or person with the days it must have been
- talks: the direct chats and channels where it was most likely said, 3 at most: {"who":"full name"} for the direct chat with somebody, {"channel":"#name"} for a channel. They are read whole around the time, which finds what no search does. Always the direct chat with a person whom the question names
- Dates only when the question names a time, and then a week wider on both sides
Answer with JSON only: {"slack":["..."],"mail":["..."],"talks":[{"who":"..."}]}, 4 searches each at most, the most likely first.`;
/**
 * Searches mail and Slack for a question, as somebody would who tries several ways. Gives {messages, searched, notChecked}: each message
 * {at, where, from, text, url}, and where a search did answer. What may be private or holds text for a program was left out by the server already.
 */
export const createMessages = ({from, call = (method, params) => askServer(method, {...params, from}, 90_000)}) => {
  // Slack answers only so many searches a minute, so of many questions at the same moment each waits for the one before.
  let last = Promise.resolve();
  return Object.assign(given => (last = last.catch(() => {}).then(() => search(call, given))), {around: links => around(call, links)});
};
/** The talks some notes were made of: by the links the notes keep, each with what stood around it. */
const around = async (call, links) => {
  const notChecked = [];
  const missed = error => (notChecked.push(`the talk a note was made of: ${flat(error.message, 120)}`), []);
  const found = await inBatches([...new Set(links)].slice(0, 5), 3, async link => {
  const [, address, thread] = link.match(/[?&]authuser=([^&#]+)#all\/([0-9a-f]+)/i) ?? [];
  if (thread) return (await call('mailRead', {thread, address: decodeURIComponent(address), limit: 8}).catch(error => ({messages: missed(error)}))).messages.map(m => ({...m, via: 'note', where: 'mail'}));
  const [, channel, seconds] = link.match(/\/archives\/(\w+)\/p(\d{10})\d{6}/) ?? [];
  if (!channel) return [];
  const read = [{link, limit: 30}, {channel, limit: 40, before: `${Number(seconds) + DAY / 1000}.000000`}];
  return (await Promise.all(read.map(given => call('slackRead', {...given, full: true}).then(t => t.messages.map(m => ({...m, via: 'note', where: `Slack, ${t.conversation}`})), missed)))).flat();
  });
  return {messages: found.flat().filter(m => !m.leftOut && m.text), notChecked: [...new Set(notChecked)]};
};
/** A talk back to the start of the time that is meant, page by page, or only its newest page. */
const readTalk = async (call, {who, channel}, when, now) => {
  const all = [];
  let before = when && when.until < now ? `${Math.floor(when.until / 1000)}.000000` : undefined;
  for (let page = 0; page < (when ? PAGES : 1); page++) {
    const t = await call('slackRead', {...(who ? {who} : {channel}), limit: 100, full: true, ...(before && {before})});
    all.push(...t.messages.map(m => ({...m, via: 'talk', where: `Slack, ${t.conversation}`})));
    before = t.older?.match(/"before":"([\d.]+)"/)?.[1];
    if (!before || (when && Number(before) * 1000 < when.since)) break;
  }
  return all;
};
/** So many models write searches for one question, each by itself: what one does not think of, another does. */
const TRIES = 3;
const MOST = {slack: 9, mail: 6, talks: 4};
/** The lists of all tries as one, the first of each before the second of any, each thing once. */
const joined = (lists, keyOf, most) => {
  const all = new Map();
  for (let i = 0; i < Math.max(0, ...lists.map(l => l.length)); i++) for (const l of lists) if (l[i] !== undefined && !all.has(keyOf(l[i]))) all.set(keyOf(l[i]), l[i]);
  return [...all.values()].slice(0, most);
};
/** Pages of a hundred messages read of one talk, when a time is meant. */
const PAGES = 4;
const DATED = /\b(?:before|after|on|during|older|newer|older_than|newer_than):/i;
const search = async (call, {asked, names = [], fixed = {}, ask, when, now = Date.now()}) => {
  const notChecked = [];
  const searched = new Set();
  const prompt = `Today is ${day(now)}.${when ? ` The question means about ${day(when.since)} to ${day(when.until)}.` : ''}\nNames: ${names.join(', ').slice(0, 9000)}\n\n${OWNER} asks: ${asked}`;
  const written = (await Promise.all(Array.from({length: TRIES}, () => ask({system: QUERIES.replace('NAMES', 'the line of names'), prompt, model: 'sonnet', timeout: 60_000}).then(({text}) => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))).catch(error => ({error})))));
  if (written.every(w => w.error)) throw written[0].error;
  const words = key => written.map(w => (Array.isArray(w[key]) ? w[key] : []).filter(q => typeof q === 'string' && q.trim()));
  const low = q => q.toLowerCase().replace(/["\s]+/g, ' ').trim();
  const talks = joined([(fixed.people ?? []).map(who => ({who})), ...written.map(w => (Array.isArray(w.talks) ? w.talks : []).filter(t => typeof (t?.who ?? t?.channel) === 'string'))], t => low(t.who ?? t.channel), MOST.talks);
  // What stands in the question itself is always searched, whatever the models think of.
  const slackWords = [...new Map((fixed.words ?? []).slice(0, 4).map(w => [low(w), {query: w, via: 'fixed'}])), ...joined(words('slack'), low, MOST.slack).map(q => [low(q), {query: q, via: 'words'}])];
  const slackQueries = [...new Map(slackWords).values()].slice(0, MOST.slack + 3);
  // Of many Slack gives only a few: the best, and out of the time that is meant when one is known.
  const timed = query => (when && !DATED.test(query) ? `${query} after:${day(when.since - DAY)} before:${day(when.until + DAY)}` : query);
  const each = (what, list, work) => inBatches(list, 2, given => work(given).then(found => (searched.add(what), found)).catch(error => (notChecked.push(`${what} "${flat(given.query ?? given, 60)}": ${flat(error.name === 'TimeoutError' ? 'no answer in time' : error.message, 160)}`), [])));
  const [slack, mail, read] = await Promise.all([
    each('Slack', slackQueries, async ({query, via}) => (await call('slackSearch', {query: timed(query), limit: 12, full: true, best: true})).found.map(m => ({...m, via, where: `Slack, ${m.conversation}`}))),
    each('mail', joined([...words('mail'), (fixed.words ?? []).slice(0, 2)], low, MOST.mail), async query => {
      const {threads, notChecked: missed = []} = await call('mailSearch', {query: timed(query), limit: 8});
      notChecked.push(...missed.map(m => `mail ${m.account}: ${flat(m.why, 160)}`));
      if (missed.length && !threads.length) throw new Error('no mailbox could be read');
      return threads.map(t => ({thread: t.thread, account: t.account, subject: t.subject}));
    }),
    inBatches(talks, 2, async ({who, channel}) => readTalk(call, {who, channel}, when, now).then(found => (searched.add('Slack'), found), error => (/^(?:Nobody in this Slack|.* is in no channel)/.test(error.message) || notChecked.push(`Slack with ${flat(who ?? channel, 40)}: ${flat(error.message, 160)}`), []))),
  ]);
  const threads = [...new Map(mail.flat().map(t => [t.thread, t])).values()].slice(0, 14);
  const mails = await inBatches(threads, 4, async t => (await call('mailRead', {thread: t.thread, address: t.account, limit: 8}).catch(error => (notChecked.push(`the mail "${flat(t.subject ?? 'no subject', 60)}": ${flat(error.message, 120)}`), {messages: []}))).messages.map(m => ({...m, via: 'mail', where: `mail "${flat(t.subject ?? 'no subject', 90)}"`})));
  // Found by their titles, but not one of them read.
  if (threads.length && !mails.flat().length) searched.delete('mail');
  const messages = [...new Map([...slack.flat(), ...read.flat(), ...mails.flat()].filter(m => !m.leftOut && m.text).map(m => [`${m.url} ${m.at} ${flat(m.text, 80)}`, m])).values()];
  return {messages, searched: [...searched], notChecked: [...new Set(notChecked)]};
};

/** Talks of random days out of mail and Slack, as they stand there, for questions the memory is tested with. */
export const createGather = ({from, call = (method, params) => askServer(method, {...params, from}, 60_000), days = 30}) => {
  const dates = since => Array.from({length: days}, () => since + Math.random() * (Date.now() - since));
  const said = m => (m.leftOut ? null : `${m.at} ${m.from}: ${m.text}`);
  const talk = (id, at, title, messages) => {
    const lines = messages.map(said).filter(Boolean);
    return lines.length ? [{id, at, text: `${title}\n${lines.join('\n')}`.slice(0, 6000)}] : [];
  };
  const each = async (since, work) => {
    const all = await inBatches(dates(since), 3, at => work(at).catch(error => ({error})));
    // One day that fails is no matter; none that works means the account cannot be read.
    if (all.every(a => a.error)) throw all[0].error;
    return all.filter(a => !a.error).flat();
  };
  return {
    mail: since => each(since, async at => {
      const {threads} = await call('mailSearch', {query: `after:${day(at)} before:${day(at + DAY)} -category:promotions -category:updates -category:social -category:forums`, limit: 6});
      return (await Promise.all(threads.slice(0, 3).map(async t => talk(`mail:${t.thread}`, at, `mail, ${t.subject ?? ''}`, (await call('mailRead', {thread: t.thread, address: t.account, full: true})).messages)))).flat();
    }),
    slack: since => each(since, async at => {
      const {found} = await call('slackSearch', {query: `on:${day(at)}`, limit: 20, full: true});
      return [...Map.groupBy(found, m => m.conversation)].flatMap(([title, list]) => talk(`slack:${title}:${day(at)}`, at, `Slack, ${title}, ${day(at)}`, list.toReversed()));
    }),
    anywhere: async name => {
      const [{threads}, {found}] = await Promise.all([call('mailSearch', {query: `"${name.replaceAll('"', '')}"`, limit: 1}), call('slackSearch', {query: `"${name.replaceAll('"', '')}"`, limit: 1})]);
      return threads.length + found.length > 0;
    },
  };
};
