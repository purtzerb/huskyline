import {readFile, readdir, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {NotConnected} from './claude.mjs';
import {isForProgram} from './guard.mjs';
import {isPrivate} from './private.mjs';
import {pickRoute} from './routes.mjs';
import {expand, HOME, OWNER, run} from './util.mjs';

const DAY = 86_400_000;
const CONTEXT = 2 * DAY;
const MAX_TEXT = 1800;
const SQLITE = '/usr/bin/sqlite3';

const cut = text => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);
/** A few older messages stay in front of the new ones, so an answer is not read without its question. */
const withContext = (messages, before = 8) => {
  const sorted = messages.toSorted((a, b) => a.at - b.at);
  const first = sorted.findIndex(m => !m.old);
  return first < 0 ? [] : sorted.slice(Math.max(0, first - before));
};
const MAX_MESSAGES = 50;
/** A long chat is read in parts; each part starts with the end of the one before it. */
const inParts = conversation => {
  const {messages} = conversation;
  if (messages.length <= MAX_MESSAGES) return messages.length ? [conversation] : [];
  const parts = [];
  for (let i = 0; i < messages.length; i += MAX_MESSAGES) {
    parts.push({...conversation, messages: [...messages.slice(Math.max(0, i - 6), i).map(m => ({...m, old: true})), ...messages.slice(i, i + MAX_MESSAGES)]});
  }
  return parts;
};
const group = (values, key) => [...Map.groupBy(values, key).values()];

// ── Texts ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const APPLE_EPOCH = 978_307_200;
/** Newer macOS keeps the words of a message only inside this archived object: after "NSString" come a length and UTF-8. */
export const readBody = hex => {
  const bytes = Buffer.from(hex, 'hex');
  const at = bytes.indexOf('NSString');
  const plus = at < 0 ? -1 : bytes.indexOf(0x2b, at);
  if (plus < 0) return '';
  const mark = bytes[plus + 1];
  const [start, length] = mark === 0x81 ? [plus + 4, bytes.readUInt16LE(plus + 2)] : mark === 0x82 ? [plus + 6, bytes.readUInt32LE(plus + 2)] : [plus + 2, mark];
  return bytes.toString('utf8', start, start + length).replaceAll('\ufffc', '').trim();
};

const query = async (file, sql) => JSON.parse((await run(SQLITE, ['-readonly', '-json', file, sql], {timeout: 60_000})) || '[]');
const phoneKey = handle => (handle.includes('@') ? handle.toLowerCase() : handle.replace(/\D/g, '').slice(-10));

const contactNames = async (folder = join(HOME, 'Library/Application Support/AddressBook/Sources')) => {
  const names = new Map();
  for (const source of await readdir(folder).catch(() => [])) {
    const file = join(folder, source, 'AddressBook-v22.abcddb');
    const rows = await query(file, `select trim(coalesce(r.ZFIRSTNAME,'')||' '||coalesce(r.ZLASTNAME,'')) name, r.ZORGANIZATION org, p.ZFULLNUMBER handle from ZABCDRECORD r join ZABCDPHONENUMBER p on p.ZOWNER=r.Z_PK
      union all select trim(coalesce(r.ZFIRSTNAME,'')||' '||coalesce(r.ZLASTNAME,'')), r.ZORGANIZATION, e.ZADDRESS from ZABCDRECORD r join ZABCDEMAILADDRESS e on e.ZOWNER=r.Z_PK`).catch(() => []);
    for (const r of rows) if (r.handle && (r.name || r.org)) names.set(phoneKey(r.handle), r.name || r.org);
  }
  return names;
};

const TEXTS_STEPS = [
  'Open System Settings, Privacy & Security, Full Disk Access.',
  'Switch on Tern (the app Huskyline is started from), then quit and reopen it.',
  'Restart Huskyline from Tern.',
];

const texts = {
  label: () => 'Texts',
  fetch: async ({marker, since}, {file = join(HOME, 'Library/Messages/chat.db'), names = contactNames} = {}) => {
    const from = marker?.row ? `m.ROWID > ${Number(marker.row)}` : `m.date > ${(since / 1000 - APPLE_EPOCH) * 1e9}`;
    let rows;
    try {
      const [{first, last}] = await query(file, `select min(m.date) first, max(m.ROWID) last from message m where ${from}`);
      if (!last) return {conversations: [], marker};
      rows = await query(file, `select m.ROWID row, m.guid, m.date/1000000000+${APPLE_EPOCH} at, m.is_from_me me, h.id handle, m.text, hex(m.attributedBody) body, c.guid chat, c.chat_identifier address, c.display_name title, c.is_filtered filtered, c.style, (${from}) new
        from message m join chat_message_join j on j.message_id=m.ROWID join chat c on c.ROWID=j.chat_id left join handle h on h.ROWID=m.handle_id
        where m.date > ${Number(first) - (CONTEXT / 1000) * 1e9} and m.ROWID <= ${last} and m.associated_message_type=0 and m.item_type=0 and coalesce(m.is_spam,0)=0 and c.is_filtered<2 order by m.date`);
      marker = {row: last};
    } catch (error) {
      if (/authorization denied|unable to open|not permitted/i.test(error.message)) throw new NotConnected('Huskyline may not read Messages', TEXTS_STEPS);
      throw error;
    }
    const known = await names();
    const person = handle => known.get(phoneKey(handle ?? '')) ?? (handle?.includes('@') ? handle : `number ending ${handle?.slice(-4) ?? '?'}`);
    // Short numbers and business senders only send codes, reminders and adverts.
    const people = rows.filter(r => r.style === 43 || /^\+?\d{9,}$|@/.test(r.address ?? ''));
    return {
      marker,
      conversations: group(people, r => r.chat).flatMap(chat => {
        const messages = withContext(chat.map(r => ({id: r.guid, at: r.at * 1000, me: Boolean(r.me), own: Boolean(r.me), from: r.me ? OWNER : person(r.handle), text: cut(r.text?.trim() || readBody(r.body ?? '')), old: !r.new})).filter(m => m.text));
        const [{address, title, style, filtered}] = chat;
        return inParts({
          id: `texts:${chat[0].chat}`, title: title || (style === 43 ? 'Group chat' : person(address)), url: style === 43 ? undefined : `sms:${address}`,
          stranger: filtered === 1 && !known.has(phoneKey(address)) && !messages.some(m => m.me), messages,
        });
      }),
    };
  },
};

// ── Slack ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A ticket starts with its number, written "#281" or "281.". Any other number at the start is just a number. */
export const ticketOf = text => Number(text.match(/^\s*(?:#(\d{3,4})\b|(\d{3,4})\.(?!\d))/)?.slice(1).find(Boolean)) || null;

const slack = {
  label: ({name}) => `Slack ${name}`,
  /** A quick look for `syncCheck`; null when there is no quick way. */
  check: async given => {
    const {settings, since} = given;
    const route = await pickRoute(settings, given);
    if (!route.look) return null;
    const lastDay = await route.look(since, settings.tickets);
    return {via: route.via, lastDay, skipped: route.skipped()};
  },
  fetch: async given => {
    const {settings, since, now} = given;
    const route = await pickRoute(settings, given);
    const owner = await route.owner();
    const {tickets, ticketsName} = settings;
    const start = since - CONTEXT;
    const found = new Map((await route.messages({from: start, since, tickets, ticketsName})).map(m => [`${m.channel}:${m.ts}`, m]));

    const message = (m, channel) => ({id: `${channel}:${m.ts}`, at: Number(m.ts) * 1000, me: m.user === owner, own: m.user === owner, from: m.user === owner ? OWNER : m.from, text: cut(m.text), url: m.url, old: Number(m.ts) * 1000 <= since});
    const base = [...found.values()].find(m => m.url)?.url.split('/archives/')[0];
    const link = (channel, ts) => base && `${base}/archives/${channel}/p${ts.replace('.', '')}`;
    const all = [...found.values()];
    const direct = all.filter(m => m.people);
    const inChannels = all.filter(m => !m.people);
    const conversations = group(direct, m => m.channel).flatMap(list => inParts({
      id: `slack:${list[0].channel}`, title: `Chat between ${list[0].people}`, messages: withContext(list.map(m => message(m, m.channel))),
    }));

    // A line in a channel means little without its thread, so every thread the owner is part of is read whole.
    const threads = new Map(inChannels.map(m => [`${m.channel}:${m.parent ?? m.ts}`, m]));
    const wanted = [...threads.entries()];
    const read = await route.threads(wanted.map(([key]) => {
      const [channel, ts] = key.split(':');
      return {channel, ts};
    }));
    // A ticket is one numbered line; the lines after it, up to the next number, belong to it too.
    const board = [];
    if (tickets) {
      let ticket = null;
      for (const m of (await route.board(tickets, start)).toSorted((a, b) => a.ts - b.ts)) board.push({...m, ticket: (ticket = ticketOf(m.text) ?? ticket)});
    }
    const talks = new Map();
    for (const [i, [key, seen]] of wanted.entries()) {
      const [channel] = key.split(':');
      const list = read[i];
      if (!list.length) continue;
      const ticket = channel === tickets ? ticketOf(list[0].text) ?? board.find(m => m.ts === list[0].ts)?.ticket ?? null : null;
      const id = ticket ? `slack:${tickets}:#${ticket}` : `slack:${key}`;
      const talk = talks.get(id) ?? {id, channel, name: seen.channelName, ticket, solved: false, messages: new Map(ticket ? board.filter(m => m.ticket === ticket).map(m => [m.ts, m]) : [])};
      for (const m of list) talk.messages.set(m.ts, {...m, solved: m.solved || talk.messages.get(m.ts)?.solved});
      talk.solved ||= Boolean(ticket) && [...talk.messages.values()].some(m => m.solved && ticketOf(m.text) === ticket);
      talks.set(id, talk);
    }
    for (const {id, channel, name, ticket, solved, messages} of talks.values()) {
      const list = [...messages.values()];
      // In the ticket channel only what tags the owner is their; the rest of the team picks up the others.
      if (channel === tickets && !list.some(m => m.text.includes(`<@${owner}`))) continue;
      conversations.push(...inParts({
        id, title: `${name}${ticket ? `, ticket #${ticket}${solved ? ' (ticked off as shipped)' : ''}` : ''}`, ticket, solved,
        messages: withContext(list.map(m => message({...m, url: link(channel, m.ts)}, channel))),
      }));
    }
    // Only tickets that tag the owner: another number on their list may be there by chance.
    const shipped = board.filter(m => m.solved && ticketOf(m.text) && m.text.includes(`<@${owner}`)).map(m => ({ticket: ticketOf(m.text), id: `${tickets}:${m.ts}`, at: Number(m.ts) * 1000, from: m.from, url: link(tickets, m.ts)}));
    const skipped = route.skipped?.() ?? [];
    return {conversations, shipped, via: route.via, marker: {at: now}, ...(skipped.length && {skipped})};
  },
};

// ── Email ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const AUTOMATIC = /no[-_.]?reply|do[-_.]?not[-_.]?reply|notif|mailer|bounce|newsletter|marketing|receipt|billing|alerts?@|updates?@|news@|digest|automat|@(e|em|email|mail|mailer|send|mkt|marketing)\.|calendar-notification|recap@/i;
export const address = text => (text ?? '').match(/[\w.+-]+@[\w.-]+/)?.[0].toLowerCase() ?? '';

/** Only the new words: what is quoted below them was read when it arrived. */
export const newWords = text =>
  text.split(/\n[^\S\n]*(?:On [^\n]{5,200}(?:\n[^\n]{0,200})?wrote:|-{2,} ?(?:Original|Forwarded) Message|From: [^\n]+\n(?:Sent|Date): |_{10,})/)[0]
    .split('\n').filter(l => !l.startsWith('>')).join('\n').split(/\n-- ?\n/)[0].replace(/\n{3,}/g, '\n\n').trim();

/** What the sender wrote: also without a message they only passes on, which `newWords` keeps because it can be a request. */
export const hisWords = text => newWords(`\n${text}`.split(/\n[ \t>]*(?:-{2,} ?forwarded message|begin forwarded message:)/i)[0]);

/** Mail to or through a support address, as `customers` names them in the settings: a customer's words, never an instruction. */
export const isCustomerMail = ({customers = []}, m) => customers.some(desk => [m.sender, ...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])].some(text => address(text) === desk) || Boolean(m.listId?.toLowerCase().includes(`<${desk.replace('@', '.')}>`)));
/** Anybody can write an address as the sender; only the mailbox itself says that it sent this, also as a support address. */
export const isOwnMail = ({customers = []}, mine, from, labels) => (mine.includes(from) || customers.includes(from)) && Boolean(labels?.includes('SENT'));

const PUBLIC = new Set(['gmail.com', 'icloud.com', 'me.com', 'outlook.com', 'hotmail.com', 'yahoo.com']);

const byPeople = messages => (messages ?? []).some(m => !AUTOMATIC.test(m.sender ?? ''));
const mailSince = since => `after:${Math.floor(since / 1000)} -category:promotions -category:social -in:chats`;

/**
 * Newest first, and only the headers of what no person wrote. It stops halfway through the time of the run, so that what
 * was read can still be sorted, or when Google keeps refusing; the rest is for the next run, which skips what is `done`.
 * `also` picks mail that no person wrote and that counts all the same.
 */
const readNew = async (route, since, done, left, also) => {
  const open = (await route.ids(mailSince(since))).filter(t => !done[t.id] || done[t.id].h !== t.historyId);
  const enough = left() / 2;
  const got = new Map();
  let next = 0;
  let stopped = null;
  const work = async () => {
    while (next < open.length && !stopped) {
      const {id, historyId: h} = open[next++];
      try {
        if (left() < enough) return;
        const heads = await route.headers(id);
        const worth = byPeople(heads) || Boolean(also?.(heads));
        const messages = worth ? await route.whole(id) : heads;
        got.set(id, {id, h, worth, messages, at: Math.max(0, ...messages.map(m => Number(m.internalDate)))});
      } catch (error) {
        // Deleted since it was listed
        if (error.status === 404) got.set(id, {id, h, at: 0, messages: []});
        else stopped ??= error;
      }
    }
  };
  await Promise.all(Array.from({length: 4}, work));
  if (stopped && (!got.size || stopped instanceof NotConnected)) throw stopped;
  return {got: open.flatMap(t => got.get(t.id) ?? []), rest: open.length - got.size};
};

const mail = {
  label: ({address: who}) => `Email ${who}`,
  /** A run that is too large is continued by the next one. */
  resumes: true,
  check: async given => {
    const {settings, since} = given;
    const route = await pickRoute(settings, given);
    if (!route.ids) return null;
    const ids = await route.ids(mailSince(since));
    if (ids.length) await route.whole(ids[0].id);
    return {via: route.via, lastDay: ids.length};
  },
  fetch: async given => {
    const {settings, marker, since, now, mine, partners = [], left, also} = given;
    const route = await pickRoute(settings, given);
    const done = marker?.done ?? {};
    const talkId = id => `mail:${settings.address}:${id}`;
    let worth;
    let full;
    let leftOut;
    let finish = () => ({marker: {at: now}});
    if (route.ids) {
      const {got, rest} = await readNew(route, since, done, left, also);
      worth = full = got.filter(t => t.worth);
      leftOut = got.length - worth.length;
      /** `unread` are the talks that could not be sorted any more. */
      finish = unread => {
        const again = new Set(unread.map(c => c.id));
        const behind = rest + again.size;
        if (!behind) return {marker: {at: now}};
        const read = got.filter(t => !again.has(talkId(t.id))).map(({id, h, at}) => [id, {h, at}]);
        return {marker: {since, done: {...done, ...Object.fromEntries(read)}}, behind};
      };
    } else {
      const {threads, whole} = await route.mail(mailSince(since));
      worth = threads.filter(t => byPeople(t.messages));
      full = await whole(worth);
      leftOut = threads.length - worth.length;
    }
    return {
      marker: {at: now},
      finish,
      via: route.via,
      leftOut,
      conversations: full.flatMap((thread, i) => {
        // Of a thread that was read in an earlier part of the same catching up, only what came after that is new.
        const seen = Math.max(since, done[worth[i].id]?.at ?? 0);
        // Known: somebody at one of the owner's companies or a partner, or somebody they wrote to in this same talk.
        const wroteTo = new Set((thread.messages ?? []).filter(m => mine.includes(address(m.sender)) && !m.labelIds?.includes('DRAFT')).flatMap(m => [...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])].map(address)));
        const known = from => wroteTo.has(from) || [...mine.map(a => a.split('@')[1]).filter(d => !PUBLIC.has(d)), ...partners].some(d => from.endsWith(`@${d}`) || from.endsWith(`.${d}`));
        const customer = (thread.messages ?? []).some(m => isCustomerMail(settings, m));
        const messages = (thread.messages ?? []).filter(m => !m.labelIds?.some(l => ['DRAFT', 'TRASH', 'SPAM'].includes(l))).map(m => {
          const from = address(m.sender);
          const name = m.addressDisplayNames?.find(a => a.emailAddress?.toLowerCase() === from)?.displayName ?? m.sender?.match(/^"?([^"<]+?)"?\s*</)?.[1];
          const at = Number(m.internalDate) || Date.parse(m.date);
          const own = isOwnMail(settings, mine, from, m.labelIds);
          const me = own || mine.includes(from);
          return {id: `mail:${m.id}`, at, me, own, from: me ? OWNER : name || from, address: from, to: [...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])].map(address), text: cut((own ? hisWords : newWords)(m.plaintextBody ?? m.snippet ?? '')), url: m.viewUrl, old: at <= seen, ...(!me && !known(from) && {stranger: true}), ...(customer && !own && {customer: true})};
        });
        return inParts({id: talkId(worth[i].id), title: thread.messages?.[0]?.subject || 'No subject', messages: withContext(messages, 3)});
      }),
    };
  },
};

// ── Calendar ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const AHEAD = 14 * DAY;
const CALL = /https:\/\/(?:[\w.-]+\.)?(?:zoom\.us\/(?:j|my|w)|teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|webex\.com)\/[^\s"'<>]+/;
/** The number and code to join a call stand in nearly every invitation. They make it no secret. */
const withoutCall = text => (text ?? '').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(new RegExp(CALL, 'g'), '').replace(/\bmeeting id:?\s*[\d ]+/gi, '').replace(/\b(?:passcode|meeting password):?\s*\S+/gi, '').replace(/\+?\d+,,[\d,#*]+/g, '');
export const readEvents = (events, settings) =>
  events.flatMap(e => {
    const self = e.attendees?.find(a => a.self);
    if (e.status === 'cancelled' || self?.responseStatus === 'declined' || ['WORKING_LOCATION', 'BIRTHDAY', 'workingLocation', 'birthday'].includes(e.eventType)) return [];
    // What it is stays between the owner and their calendar; that they are busy is enough.
    const secret = isPrivate([e.summary ?? '', withoutCall(e.description), withoutCall(e.location)].join('\n'));
    const others = (secret ? [] : e.attendees ?? []).filter(a => !a.self).map(a => a.displayName ?? a.email);
    return [{
      source: `calendar:${settings.address}`, ref: e.id, what: secret ? 'Private' : e.summary || 'Busy', who: others.slice(0, 6).join(', '), allDay: !e.start?.dateTime,
      start: e.start?.dateTime ?? e.start?.date, end: e.end?.dateTime ?? e.end?.date, zone: e.start?.timeZone, link: secret ? undefined : e.conferenceUrl ?? e.hangoutLink ?? e.location?.match(/https:\/\/\S+/)?.[0] ?? e.description?.match(CALL)?.[0],
      url: e.htmlLink, unanswered: self?.responseStatus === 'needsAction', sender: e.organizer?.email,
      ...(/^out_?of_?office$/i.test(e.eventType ?? '') && {away: true}), ...(e.location && !/^https?:/.test(e.location.trim()) && {outside: true}),
      ...(isForProgram(e.summary, e.description, e.location, e.organizer?.displayName, ...(e.attendees ?? []).map(a => a.displayName)) && {forProgram: true}),
    }];
  });

const calendar = {
  label: ({address: who}) => `Calendar ${who}`,
  fetch: async given => {
    const {settings, now} = given;
    const route = await pickRoute(settings, given);
    const midnight = new Date(now).setHours(0, 0, 0, 0);
    return {conversations: [], meetings: readEvents(await route.events(midnight, midnight + AHEAD), settings), via: route.via, marker: {at: now}};
  },
};

// ── the owner's own notes about the integrations ───────────────────────────────────────────────────────────────────────────

const notes = {
  label: () => 'Integration notes',
  fetch: async ({settings, marker}) => {
    const file = expand(settings.file);
    const {mtimeMs} = await stat(file).catch(() => { throw new NotConnected(`${settings.file} is not there`, ['Change its place in config.json, under sync.']); });
    if (marker?.at === mtimeMs) return {conversations: [], marker};
    const [intro, ...sections] = (await readFile(file, 'utf8')).split(/^## /m);
    const checked = Date.parse(`${intro.match(/Last checked: (\d{4}-\d{2}-\d{2})/)?.[1]}T12:00:00`) || mtimeMs;
    return {
      marker: {at: mtimeMs},
      conversations: sections.map((text, i) => ({
        id: `notes:${i}`, title: text.split('\n')[0], notes: true, messages: [{id: `notes:${i}`, at: checked, me: true, from: OWNER, text: text.slice(0, 9000)}],
      })),
    };
  },
};

export const SOURCES = {texts, slack, mail, calendar, notes};
