import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {isStopped, refuseStopped} from './connected.mjs';
import {readAccounts} from './accounts.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {pickRoute} from './routes.mjs';
import {NO_TOKEN, openPush} from './slack-push.mjs';
import {DATA_DIR, OWNER} from './util.mjs';

/**
 * What programs post in the Slack channels named in config.json: alerts that fired, and deploys that never finished.
 * Slack pushes each message; reading the channels makes up for what was posted while nobody listened. Only the name, the
 * link, the size and the times of an alert are kept. Messages of people and of every other channel are dropped unread.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** PostHog looks every hour and posts again while an alert still fires. After a longer silence it is a new time. */
const QUIET = 6 * HOUR;
/** So many times what was last told is worth telling again. */
const MUCH = 5;
/** The Rails deploys of the last month took 6 minutes at most. */
const DEPLOY_LIMIT = 15 * MINUTE;
/** So long without a connection is worth saying. */
const DOWN_LIMIT = 10 * MINUTE;
const FILE = 'alerts.json';
const SPOKEN = new Set([undefined, 'bot_message', 'thread_broadcast']);

const at = m => Number(m.ts) * 1000;
/** All words of a message, its cards included. */
const wordsIn = value => (Array.isArray(value) ? value.map(wordsIn).join('') : value && typeof value === 'object' ? (typeof value.text === 'string' ? value.text : Object.values(value).map(v => (typeof v === 'object' ? wordsIn(v) : '')).join('')) : '');

/** An alert: {id, name, url, size, over}. Any other program can write about a customer, so of that only the channel is told. */
const readAlert = (m, channel) => {
  const cards = JSON.stringify(m.attachments ?? []);
  const words = `${m.text ?? ''}\n${wordsIn(m.attachments ?? [])}`;
  const named = words.match(/Insight alert ‘([^’\n]{1,120})’(?: (triggered))?/);
  if (!named) return {id: `other:${channel.id}`, name: `Message from another program in #${channel.name}`, url: `https://slack.com/app_redirect?channel=${channel.id}`, size: null, over: false};
  const url = cards.match(/https:\/\/(?:us|eu)\.posthog\.com\/project\/\d+\/[\w/-]+(?:\?alert_id=[\w-]+)?/)?.[0];
  const sizes = [...words.matchAll(/Reached ([\d.,]+)/g)].map(([, n]) => Number(n.replace(/[.,]$/, '').replaceAll(',', ''))).filter(Number.isFinite);
  return {id: url?.match(/alert_id=([\w-]+)/)?.[1] ?? named[1], name: named[1], url, size: sizes.length ? Math.max(...sizes) : null, over: !named[2]};
};

/** The Rails deploys say when they start and when they are done; the admin's are only announced once they are live. */
const readDeploy = m => {
  const text = m.text ?? '';
  if (/^\s*Deploy finished/.test(text)) return {done: true};
  const [, url] = text.match(/Deploying \*Production\* \(<(https:\/\/github\.com\/[\w-]+\/[\w./-]+)/) ?? [];
  return url ? {url, id: url.replace(/^.*github\.com\//, '').replace(/\.\.\..*$/, ''), what: url.split('/')[4]} : null;
};

const empty = () => ({channels: {}, seen: [], alerts: {}, deploys: {}, push: null});

/** Notes one message; gives the name of what is to be told right away. */
const take = (book, channel, m) => {
  if (channel.kind === 'deploys') {
    const deploy = readDeploy(m);
    if (deploy?.done) {
      const last = Object.values(book.deploys).filter(d => !d.finished && d.at < at(m)).sort((a, b) => b.at - a.at)[0];
      // A deploy that worked settles the earlier ones of its repo too. The message does not name the repo.
      if (last) for (const d of Object.values(book.deploys)) if (d.what === last.what && d.at <= last.at) d.finished = true;
    } else if (deploy) {
      const before = book.deploys[deploy.id];
      // Tried again from the same version: still the same problem.
      book.deploys[deploy.id] = {...deploy, at: at(m), first: before && !before.finished ? before.first : at(m), tries: before && !before.finished ? before.tries + 1 : 1};
    }
    return null;
  }
  const {id, over, ...found} = readAlert(m, channel);
  const before = book.alerts[id];
  if (over) {
    // One read late says nothing about what fired since.
    if (before && at(m) >= before.last) before.over = true;
    return null;
  }
  if (!before || before.over || at(m) - before.last > QUIET) {
    book.alerts[id] = {...found, first: at(m), last: at(m), times: 1, told: found.size, grown: 0};
    return found.name;
  }
  Object.assign(before, {last: Math.max(before.last, at(m)), times: before.times + 1, size: found.size, url: found.url ?? before.url});
  if (!(before.told > 0 && found.size >= before.told * MUCH)) return null;
  Object.assign(before, {told: found.size, grown: before.grown + 1});
  return found.name;
};

const unfinished = (deploy, now) => !deploy.finished && now - deploy.at >= DEPLOY_LIMIT;
const clock = time => new Date(time).toLocaleString('en-US', {weekday: 'short', hour: 'numeric', minute: '2-digit'});

/** What happened in the last day, in the shape that every source of production problems gives. */
const problemsOf = (book, now, ignored) => {
  const alerts = Object.entries(book.alerts).filter(([, a]) => now - a.last < DAY && !ignored(a.name));
  const deploys = Object.entries(book.deploys).filter(([, d]) => unfinished(d, now) && now - d.at < DAY);
  return [
    ...alerts.map(([id, a]) => ({
      key: `alert:${id}:${a.first}:${a.grown}`, id, night: true, why: 'Alert', text: `Alert: ${a.name}`, url: a.url, tone: 'bad',
      meta: `${a.grown ? 'Grew much · ' : ''}${a.times === 1 ? 'Fired' : `Fired ${a.times} times, first`} ${clock(a.first)}${a.times > 1 ? `, last ${clock(a.last)}` : ''}${a.size === null ? '' : ` · reached ${a.size}`}${a.over ? ' · over now' : ''}`,
    })),
    ...deploys.map(([id, d]) => ({
      key: `deploy:${id}:${d.first}`, id, night: true, why: 'Deploy', text: `Production deploy of ${d.what} did not finish`, url: d.url, tone: 'bad',
      meta: `Started ${clock(d.at)}${d.tries > 1 ? `, try ${d.tries}` : ''}, and nothing says that it is done`,
    })),
  ];
};

/**
 * `source` gives {address, channels: [{id, name, kind}]} from the settings, or null; `onNews` is called when a push or a
 * late deploy brings something the lead should hear now.
 */
export const createAlerts = ({source, ignored = () => false, onNews = () => {}, folder = DATA_DIR, accounts = readAccounts, now = Date.now, fetching = fetch, push: pushOptions = {}}) => {
  const file = join(folder, FILE);
  /** The same Slack is one of the owner's sources, and when they stop that, its alerts end with it. */
  const slackOff = address => isStopped(`slack:${address}`, folder);
  const active = () => {
    const found = source();
    return found && !slackOff(found.address) ? found : null;
  };
  let turn = Promise.resolve();
  /** One after another, as each of them reads the book and writes it back. */
  const inTurn = work => (turn = turn.catch(() => {}).then(work));
  const edit = work => inTurn(async () => {
    const book = {...empty(), ...(await readJsonFile(file, {}))};
    const before = JSON.stringify(book);
    const result = await work(book);
    if (JSON.stringify(book) !== before) {
      await mkdir(folder, {recursive: true, mode: 0o700});
      await writePrivate(file, book);
    }
    return result;
  });
  const signIns = () => accounts(join(folder, 'sync'));
  /** False for what was there before, so that a message that comes twice counts once. */
  const once = (book, channel, m) => {
    const id = `${channel}:${m.ts}`;
    if (book.seen.includes(id) || Number(m.ts) <= Number(book.channels[channel] ?? 0)) return false;
    book.seen.push(id);
    return true;
  };
  /** Whether it is new, counted, and to be told now. */
  const isNews = (book, channel, m) => {
    const name = once(book, channel.id, m) && take(book, channel, m);
    return Boolean(name && !ignored(name));
  };
  const wanted = m => Boolean(m.bot_id && m.ts && SPOKEN.has(m.subtype));
  let connection = null;
  let begun = false;
  /** Reading found something that the open connection should have brought. */
  let deaf = false;

  /** Reads what was posted since the last reading. What a push brought already is not counted again. */
  const readMissed = () => edit(async book => {
    const found = active();
    if (!found) return {news: false, missed: false, failed: ''};
    const {address, channels} = found;
    const route = await pickRoute({type: 'slack', address}, {accounts: await signIns(), fetching, left: () => {
      refuseStopped(`slack:${address}`, folder);
      return 45_000;
    }});
    const connected = connection?.since();
    const failed = [];
    let news = false;
    let missed = false;
    for (const channel of channels) {
      const {id, name} = channel;
      const from = book.channels[id] ?? ((now() - DAY) / 1000).toFixed(6);
      const list = await route.pages('conversations.history', {channel: id, oldest: from}, 'messages').catch(error => void failed.push(`#${name}: ${error.message}`));
      if (!list) continue;
      for (const m of list.toSorted((a, b) => a.ts - b.ts)) {
        if (!wanted(m)) continue;
        const known = book.seen.length;
        news = isNews(book, channel, m) || news;
        missed ||= Boolean(connected && book.seen.length > known && at(m) > connected && now() - at(m) > MINUTE);
      }
      // Only as far as it has really been read: a push can be ahead of one that was lost.
      book.channels[id] = list.reduce((last, m) => (Number(m.ts) > Number(last) ? m.ts : last), from);
    }
    book.seen = book.seen.filter(s => {
      const [channel, ts] = s.split(':');
      return Number(ts) >= Number(book.channels[channel] ?? 0);
    });
    for (const [id, a] of Object.entries(book.alerts)) if (now() - a.last > 2 * DAY) delete book.alerts[id];
    for (const [id, d] of Object.entries(book.deploys)) if (now() - d.at > 2 * DAY) delete book.deploys[id];
    if (missed && book.push) deaf = book.push.deaf = true;
    return {news, missed, failed: failed.join('; ')};
  });

  const onEvent = event => {
    // Whatever it is, it proves that Slack pushes again.
    if (deaf) {
      deaf = false;
      edit(book => void delete book.push?.deaf).catch(error => console.error(`Slack alerts: ${error.message}`));
    }
    if (event.type !== 'message') return;
    if (!wanted(event)) return;
    // Within the chain, as the settings may be unreadable while somebody saves them.
    edit(book => {
      const channel = active()?.channels.find(c => c.id === event.channel);
      return Boolean(channel && isNews(book, channel, event));
    }).then(news => news && onNews()).catch(error => console.error(`Slack alerts: ${error.message}`));
  };

  const onState = ({up, why, rarely}) => {
    edit(book => {
      if (up) book.push = {up, since: now(), ...(deaf && {deaf})};
      // The time it went down stays, however often it is tried since.
      else book.push = {up, why, ...(rarely && {rarely}), since: book.push && !book.push.up ? book.push.since : now()};
    }).then(async () => {
      if (up && (await readMissed()).news) await onNews();
    }).catch(error => console.error(`Slack alerts: ${error.message}`));
  };

  const start = () => {
    begun = true;
    if (connection) return;
    try {
      if (!active()) return;
    } catch {
      // Unreadable settings: connecting is tried again until they can be read.
    }
    connection = openPush({token: async () => (await signIns()).push?.[active()?.address]?.token ?? null, onEvent, onState, fetching, now, ...pushOptions});
    // Nothing is posted when a deploy hangs, so that is looked for.
    let late = new Set();
    const look = setInterval(() => edit(book => Object.values(book.deploys).filter(d => unfinished(d, now()) && now() - d.at < DAY).map(d => `${d.id}:${d.first}`)).then(found => {
      const news = found.some(id => !late.has(id));
      late = new Set(found);
      if (news) return onNews();
    }).catch(error => console.error(`Slack alerts: ${error.message}`)), MINUTE);
    connection.end = () => clearInterval(look);
  };
  const stop = async () => {
    connection?.stop();
    connection?.end();
    connection = null;
    await turn.catch(() => {});
  };

  return {
    /** What to show now, read from Slack first. When that fails, what was pushed is still told, together with why. */
    ask: async () => {
      const off = (() => {
        try {
          return !active();
        } catch {
          return false; // Unreadable settings are told below.
        }
      })();
      if (off) return {items: []};
      const {missed, failed} = await readMissed().catch(error => ({failed: error.message}));
      if (missed) connection?.again();
      return {items: await edit(book => problemsOf(book, now(), ignored)), ...(failed && {failed})};
    },
    start,
    /** After the owner stopped or started this Slack: the connection closes or opens at once. */
    follow: async () => {
      if (!begun) return;
      if (active()) start();
      else await stop();
    },
    /** The production deploys of the last two days: {what, id, at, finished}. */
    deploys: () => inTurn(async () => Object.values({...empty(), ...(await readJsonFile(file, {}))}.deploys)),
    /** For a token that was just given. */
    again: () => connection?.again(),
    stop,
  };
};

/** What is wrong with the push, as findings (see findings.mjs). Nothing is lost meanwhile: the channels are still read. */
export const pushProblemsIn = async (folder, source, now = Date.now()) => {
  if (!source) return [];
  const {push} = await readJsonFile(join(folder, FILE), {}).catch(() => ({}));
  const names = source.channels.map(c => `#${c.name}`).join(' and ');
  const still = `${names} are read with every watch routine meanwhile`;
  const token = `Give it an app token once ${OWNER} is signed in to Slack in the browser`;
  if (!push) return [{key: 'push', text: `Slack does not push alerts: it was never connected. ${still}`, who: 'lead', does: token}];
  if (!push.up && now - push.since >= DOWN_LIMIT) {
    const owner = push.why === NO_TOKEN ? {who: 'lead', does: token} : push.rarely ? {who: 'lead', does: 'Look at the app Huskyline reader at api.slack.com/apps'} : {who: 'self', does: 'It is tried again every few minutes'};
    return [{key: 'push', text: `Slack does not push alerts since ${clock(push.since)} (${push.why}). ${still}`, ...owner}];
  }
  if (push.up && push.deaf) return [{key: 'push-deaf', text: `Slack is connected but does not push the messages of ${names}. ${still}`, who: 'lead', does: 'Check Event Subscriptions of the app Huskyline reader'}];
  return [];
};
