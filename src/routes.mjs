import {appleCalendarRoute} from './apple-calendar.mjs';
import {appleMailRoute} from './apple-mail.mjs';
import {driveSteps, googleSteps, slackSteps} from './accounts.mjs';
import {NotConnected, READS} from './claude.mjs';
import {paceOf as sharedPace} from './pace.mjs';
import {inBatches, OWNER} from './util.mjs';

const DAY = 86_400_000;
const MAX_PAGES = 15;
const tooMuch = what => new Error(`There is more ${what} than one run can read`);
const day = at => new Date(at).toLocaleDateString('en-CA');

// ── Huskyline's own sign-in: Google ──────────────────────────────────────────────────────────────────────────────────

const plain = html => html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(?:p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&#(?:x([\da-f]{1,6})|(\d{1,7}));/gi, (all, hex, number) => (parseInt(hex ?? number, hex ? 16 : 10) <= 0x10ffff ? String.fromCodePoint(parseInt(hex ?? number, hex ? 16 : 10)) : all))
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const partsOf = part => [part, ...(part.parts ?? []).flatMap(partsOf)];
const bodyOf = payload => {
  const parts = partsOf(payload).filter(p => p.body?.data && !p.filename);
  const text = type => parts.filter(p => p.mimeType === type).map(p => Buffer.from(p.body.data, 'base64url').toString('utf8')).join('\n');
  return text('text/plain') || plain(text('text/html'));
};
const people = value => (value ?? '').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.trim()).filter(Boolean);

/** What Google counts for each read of Gmail, and how much a minute: it allows 6,000 for each mailbox. */
const UNITS = {profile: 1, list: 10, headers: 40, whole: 120};
const GMAIL = {most: 5800, background: 4800};
/** Google says to wait longer after each refusal. It counts by the minute, so the sync has to outlast one; the lead does not. */
const PATIENCE = {background: 180_000, live: 12_000};
const MAX_LISTS = 100;
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const FILE = 'id,name,mimeType,modifiedTime,webViewLink,size,lastModifyingUser(displayName)';

/** A token for the next hour, from the lasting sign-in. */
export const googleAccess = async ({client, account, address, fetching = fetch, timeout = 30_000}) => {
  const res = await fetching('https://oauth2.googleapis.com/token', {method: 'POST', signal: AbortSignal.timeout(timeout), body: new URLSearchParams({grant_type: 'refresh_token', refresh_token: account.refresh, client_id: client.id, client_secret: client.secret})});
  const body = await res.json();
  if (body.error === 'invalid_grant') throw new NotConnected(`Google ended the sign-in of ${address}`, googleSteps(address));
  if (!res.ok) throw new Error(`Google sign-in: ${body.error_description ?? body.error}`);
  return body.access_token;
};

const googleRoute = ({client, account, address, left, background = false, paceOf = sharedPace, fetching = fetch}) => {
  let access;
  const pace = paceOf(`gmail:${address}`, GMAIL);
  const signIn = () => googleAccess({client, account, address, fetching, timeout: Math.min(left(), 30_000)});
  const get = async (url, params = {}, units = 0, as = 'json') => {
    let waited = 0;
    for (let attempt = 0; ; attempt++) {
      if (units) await pace.take(units, background);
      const res = await fetching(`${url}?${new URLSearchParams(params)}`, {headers: {authorization: `Bearer ${await (access ??= signIn())}`}, signal: AbortSignal.timeout(Math.min(left(), 30_000))});
      if (res.ok) return res[as]();
      const {message = `error ${res.status}`, errors} = (await res.json().catch(() => ({}))).error ?? {};
      const why = `${errors?.[0]?.reason ?? ''} ${message}`;
      if (/insufficient authentication scopes|insufficientPermissions/i.test(why)) throw new NotConnected(`The sign-in of ${address} does not cover this yet`, driveSteps(address));
      const tooFast = (res.status === 429 || /rate.?limit|quota exceeded/i.test(why)) && !/daily.?limit|per day/i.test(why);
      const wait = Math.max(Number(res.headers.get('retry-after')) * 1000 || 0, Math.min(1000 * 2 ** attempt, 32_000) + Math.random() * 1000);
      if (!(tooFast || res.status >= 500) || waited + wait > PATIENCE[background ? 'background' : 'live'] || wait >= left()) throw Object.assign(new Error(`Google: ${message}`), {status: res.status});
      if (tooFast) pace.hold(wait);
      waited += wait;
      await pace.sleep(wait);
    }
  };
  const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me';
  const check = async () => {
    const {emailAddress} = await get(`${gmail}/profile`, {}, UNITS.profile);
    if (emailAddress.toLowerCase() !== address) throw new NotConnected(`The sign-in belongs to ${emailAddress}, not ${address}`, googleSteps(address));
  };
  const messagesOf = thread => thread.messages.map(m => {
    const header = name => m.payload.headers?.find(h => h.name.toLowerCase() === name)?.value;
    return {
      id: m.id, internalDate: m.internalDate, labelIds: m.labelIds, subject: header('subject'), sender: header('from'), listId: header('list-id'), auto: header('auto-submitted') ?? header('x-autoreply'), toRecipients: people(header('to')), ccRecipients: people(header('cc')),
      plaintextBody: bodyOf(m.payload), snippet: plain(m.snippet ?? ''), attachments: partsOf(m.payload).map(p => p.filename).filter(Boolean), viewUrl: `https://mail.google.com/mail/?authuser=${address}#all/${m.threadId ?? m.id}`,
    };
  });
  const headers = async id => messagesOf(await get(`${gmail}/threads/${id}`, {format: 'metadata'}, UNITS.headers));
  const whole = async id => messagesOf(await get(`${gmail}/threads/${id}`, {format: 'full'}, UNITS.whole));
  return {
    headers, whole,
    /** The newest threads only, and of those no more than the headers and the first words. */
    list: async (query, limit) => {
      await check();
      const answer = await get(`${gmail}/threads`, {q: query, maxResults: String(limit)}, UNITS.list);
      return {threads: await inBatches(answer.threads ?? [], 6, async ({id}) => ({id, messages: await headers(id)})), more: Boolean(answer.nextPageToken)};
    },
    thread: async id => {
      await check();
      return whole(id);
    },
    /** Every thread that fits, newest first: its id, and a number that changes whenever something in it does. */
    ids: async query => {
      await check();
      const ids = [];
      let pageToken;
      for (let page = 0; ; page++) {
        if (page === MAX_LISTS) throw tooMuch('email');
        const answer = await get(`${gmail}/threads`, {q: query, maxResults: '100', ...(pageToken && {pageToken})}, UNITS.list);
        ids.push(...(answer.threads ?? []).map(({id, historyId}) => ({id, historyId})));
        if (!(pageToken = answer.nextPageToken)) return ids;
      }
    },
    events: async (from, to) => {
      await check();
      const events = [];
      let pageToken;
      do {
        const answer = await get('https://www.googleapis.com/calendar/v3/calendars/primary/events', {singleEvents: 'true', orderBy: 'startTime', timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), maxResults: '250', ...(pageToken && {pageToken})});
        events.push(...(answer.items ?? []));
        pageToken = answer.nextPageToken;
      } while (pageToken);
      return events;
    },
    /** Without words the files changed last, with words the ones Google finds fit best. */
    files: async (words, limit) => {
      await check();
      const {files = [], nextPageToken} = await get(DRIVE, {
        q: ['trashed = false', ...(words ? [`fullText contains '${words.replace(/[\\']/g, '\\$&')}'`] : [])].join(' and '), pageSize: String(limit), ...(!words && {orderBy: 'modifiedTime desc'}),
        supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', fields: `nextPageToken,files(${FILE})`,
      });
      return {files, more: Boolean(nextPageToken)};
    },
    file: async id => {
      await check();
      const about = of => get(`${DRIVE}/${of}`, {supportsAllDrives: 'true', fields: `${FILE},shortcutDetails(targetId)`});
      const found = await about(id);
      return found.shortcutDetails ? about(found.shortcutDetails.targetId) : found;
    },
    exported: (id, mimeType) => get(`${DRIVE}/${id}/export`, {mimeType}, 0, 'text'),
    content: id => get(`${DRIVE}/${id}`, {supportsAllDrives: 'true', alt: 'media'}, 0, 'text'),
    tabs: async id => (await get(`${SHEETS}/${id}`, {fields: 'sheets.properties(sheetId,title,hidden)'})).sheets.map(s => s.properties),
    /** The rows as they look on the page, not the formulas. */
    rows: async (id, title, most) => (await get(`${SHEETS}/${id}/values/${encodeURIComponent(`'${title.replace(/'/g, "''")}'!1:${most}`)}`)).values ?? [],
  };
};

// ── Huskyline's own sign-in: Slack ───────────────────────────────────────────────────────────────────────────────────

/** Slack allows some 50 of these a minute, each counted on its own. The sync makes most of them. */
const PACED = new Set(['conversations.history', 'conversations.replies']);
const SLACK = {most: Infinity, background: 35};

const slackRoute = ({token, address, left, background = false, paceOf = sharedPace, fetching = fetch}) => {
  const api = async (method, params = {}) => {
    for (let attempt = 0; ; attempt++) {
      if (PACED.has(method)) await paceOf(`slack:${address}:${method}`, SLACK).take(1, background);
      const res = await fetching(`https://slack.com/api/${method}`, {method: 'POST', headers: {authorization: `Bearer ${token}`}, body: new URLSearchParams(params), signal: AbortSignal.timeout(Math.min(left(), 30_000))});
      if (res.status === 429 && attempt < 8) {
        await new Promise(r => setTimeout(r, Math.min(left(), (Number(res.headers.get('retry-after')) || 5) * 1000)));
        continue;
      }
      const body = await res.json();
      if (body.ok) return body;
      if (['invalid_auth', 'token_revoked', 'token_expired', 'account_inactive', 'not_authed'].includes(body.error)) throw new NotConnected('Slack ended the sign-in', slackSteps(address));
      if (body.error === 'missing_scope') throw new NotConnected(`The Slack sign-in may not do this yet: it lacks ${body.needed ?? 'a permission'}`, slackSteps(address));
      throw Object.assign(new Error(`Slack, ${method}: ${body.error}`), {code: body.error});
    }
  };
  const pages = async (method, params, key) => {
    const all = [];
    let cursor;
    for (let page = 0; ; page++) {
      if (page === MAX_PAGES) throw tooMuch('in Slack');
      const answer = await api(method, {limit: '200', ...params, ...(cursor && {cursor})});
      all.push(...answer[key]);
      if (!(cursor = answer.response_metadata?.next_cursor)) return all;
    }
  };
  const start = async () => {
    const {user_id: owner, url} = await api('auth.test');
    const email = (await api('users.info', {user: owner})).user.profile.email?.toLowerCase();
    if (email !== address) throw new NotConnected(`The Slack sign-in belongs to ${email}, not ${address}`, slackSteps(address));
    const members = await pages('users.list', {}, 'members');
    return {owner, base: url.replace(/\/$/, ''), members, names: new Map(members.map(u => [u.id, u.profile?.real_name || u.name]))};
  };
  let known;
  // One failure, such as no network just after waking, is not remembered.
  const about = () => (known ??= start().catch(error => {
    known = null;
    throw error;
  }));
  const written = m => m.user && !m.bot_id && (!m.subtype || ['thread_broadcast', 'file_share', 'me_message'].includes(m.subtype));
  const shape = (m, {names}) => ({from: names.get(m.user) ?? 'Someone', user: m.user, ts: m.ts, text: m.text ?? '', solved: Boolean(m.reactions?.some(r => r.name === 'white_check_mark'))});
  const history = (channel, from) => pages('conversations.history', {channel, oldest: String(from / 1000)}, 'messages');
  const replies = (channel, ts) => pages('conversations.replies', {channel, ts}, 'messages');
  /** The bytes of an uploaded file. The sign-in goes to Slack's own file server only, and never along to another address. */
  const download = async (address, most) => {
    const url = new URL(address);
    if (url.protocol !== 'https:' || url.hostname !== 'files.slack.com') throw new Error('That file is not kept by Slack itself');
    const res = await fetching(url.href, {headers: {authorization: `Bearer ${token}`}, redirect: 'manual', signal: AbortSignal.timeout(Math.min(left(), 60_000))});
    if (res.status !== 200) throw new Error(`Slack did not give the file (${res.status})`);
    if (Number(res.headers.get('content-length')) > most) throw new Error('That file is too large');
    return Buffer.from(await res.arrayBuffer());
  };
  /** What kind of chat it is, never whose, so that a skipped one can be named anywhere. */
  const kindOf = (c, {members}) => {
    const them = members.find(u => u.id === c.user);
    const kind = c.is_im ? `direct chat with ${c.user === 'USLACKBOT' ? 'Slackbot' : !them ? 'somebody outside this Slack' : them.deleted ? 'a closed account' : them.is_bot ? 'an app' : 'a colleague'}` : c.is_mpim ? 'group chat' : 'channel';
    return `${kind}${c.is_ext_shared ? ', shared with another company' : ''}${c.is_archived ? ', archived' : ''}`;
  };
  const closed = new Map();
  const kinds = new Map();
  /** Slack lists some chats that it then will not open. Only such a one is passed over, and it is named; anything else still fails. */
  const ifOpen = async (channel, work) => {
    try {
      return await work();
    } catch (error) {
      if (error.code !== 'channel_not_found') throw error;
      closed.set(channel, kinds.get(channel) ?? 'channel');
      return [];
    }
  };
  return {
    api, pages, about, download,
    skipped: () => [...closed].map(([id, kind]) => `${kind} (${id})`),
    owner: async () => (await about()).owner,
    /** Proves that reading works without reading everything: how many conversations have something new. */
    look: async (since, tickets) => {
      const who = await about();
      const searches = await inBatches(['from:me', 'to:me', `<@${who.owner}>`], 3, words => api('search.messages', {query: `${words} after:${day(since - DAY)}`, sort: 'timestamp', count: '100'}));
      if (tickets) {
        kinds.set(tickets, 'the ticket channel');
        await ifOpen(tickets, () => api('conversations.history', {channel: tickets, limit: '1'}));
      }
      return new Set(searches.flatMap(s => s.messages.matches).filter(m => Number(m.ts) * 1000 >= since).map(m => m.channel.id)).size;
    },
    messages: async ({from, since, tickets, ticketsName}) => {
      const who = await about();
      const link = (channel, ts) => `${who.base}/archives/${channel}/p${ts.replace('.', '')}`;
      const chats = await pages('users.conversations', {types: 'im,mpim', exclude_archived: 'true'}, 'channels');
      for (const c of chats) kinds.set(c.id, kindOf(c, who));
      if (tickets) kinds.set(tickets, 'the ticket channel');
      const direct = await inBatches(chats, 4, c => ifOpen(c.id, async () => {
        const list = await history(c.id, from);
        if (!list.some(m => Number(m.latest_reply ?? m.ts) * 1000 > since)) return [];
        const threads = await inBatches(list.filter(m => Number(m.latest_reply) * 1000 > since), 2, m => replies(c.id, m.ts));
        const all = new Map([...list, ...threads.flat()].filter(written).map(m => [m.ts, m]));
        const others = c.is_im ? [who.names.get(c.user)] : [...new Set([...all.values()].map(m => who.names.get(m.user)))];
        return [...all.values()].map(m => ({channel: c.id, channelName: 'Direct message', people: others.filter(Boolean).join(', ') || OWNER, url: link(c.id, m.ts), ...shape(m, who)}));
      }));
      const found = [];
      // Slack leaves out the day that is named, so the day before is asked for and the rest is sorted out here.
      for (const words of [`<@${who.owner}>`, OWNER, 'from:me']) {
        for (let page = 1, last = 1; page <= last; page++) {
          if (page > MAX_PAGES) throw tooMuch('in Slack');
          const {messages} = await api('search.messages', {query: `${words} after:${day(since - DAY)}`, sort: 'timestamp', count: '100', page: String(page)});
          last = messages.paging.pages;
          for (const {channel} of messages.matches) if (!kinds.has(channel.id)) kinds.set(channel.id, kindOf(channel, who));
          found.push(...messages.matches.filter(m => !m.channel.is_im && !m.channel.is_mpim && Number(m.ts) * 1000 >= since)
            .map(m => ({channel: m.channel.id, channelName: `#${m.channel.name}`, parent: m.permalink?.match(/thread_ts=([\d.]+)/)?.[1], url: m.permalink, ...shape(m, who)})));
        }
      }
      if (tickets) {
        // Old tickets get new replies too.
        const board = (await ifOpen(tickets, () => history(tickets, since - 45 * DAY))).filter(m => Number(m.latest_reply ?? m.ts) * 1000 >= since);
        found.push(...board.filter(written).map(m => ({channel: tickets, channelName: `#${ticketsName}`, url: link(tickets, m.ts), ...shape(m, who)})));
      }
      return [...direct.flat(), ...found];
    },
    threads: async keys => {
      const who = await about();
      return inBatches(keys, 4, async ({channel, ts}) => (await ifOpen(channel, () => replies(channel, ts))).filter(written).map(m => shape(m, who)));
    },
    board: async (channel, from) => {
      const who = await about();
      return (await ifOpen(channel, () => history(channel, from))).filter(written).map(m => shape(m, who));
    },
  };
};

// ── For now: the connectors of the Claude account that is signed in ──────────────────────────────────────────────────

const unquote = text => text.split('\n').filter(l => l.startsWith('>') && !l.startsWith('> Reactions: ')).map(l => l.slice(2)).join('\n').trim();
/** The tick the team puts on a ticket once it has shipped. A sender could type this line too; it only ever makes a suggestion. */
const TICKED = /^> Reactions: .*\bwhite_check_mark \(\d+\)/m;
const field = (head, name) => head.match(new RegExp(`^${name}: (.*)$`, 'm'))?.[1];
/** Slack writes the ID behind the name, and a name can hold something that looks like one, so the last on the line counts. */
const sender = line => ({from: line?.replace(/\s*(<[^>]*>)?\s*\(.*$/, '').trim() || 'Someone', user: [...(line ?? '').matchAll(/\((?:ID: )?([UWB]\w+)\)/g)].at(-1)?.[1]});
const unquoted = block => block.split('\n').filter(l => !l.startsWith('>')).join('\n');

/** The connector answers in prose with quoted lines; only its own unquoted lines are trusted as facts. */
const prose = (answer, key) => {
  if (typeof answer?.[key] !== 'string') throw new Error('Slack gave an answer that cannot be read');
  return answer[key];
};
export const readSearch = answer => {
  const text = prose(answer, 'results');
  const blocks = text.split(/^### Result \d+ of \d+$/m).slice(1);
  if (!blocks.length && !/^No results found\.$/m.test(text)) throw new Error('Slack gave an answer that cannot be read');
  const found = blocks.map(block => {
    const [head, ...body] = block.split(/^Text: ?$/m);
    const url = head.match(/\]\((https:\/\/[^)\s]+)\)/)?.[1];
    return {
      channel: head.match(/^Channel: .*\(ID: (\w+)\)/m)?.[1], channelName: field(head, 'Channel')?.replace(/ \(ID.*/, ''),
      people: field(head, 'Participants')?.replace(/ \(ID: \w+\)/g, ''), ...sender(field(head, 'From')),
      ts: field(head, 'Message_ts'), parent: url?.match(/thread_ts=([\d.]+)/)?.[1], url, text: unquote(body.join('Text:').split(/^---$/m)[0]),
    };
  });
  if (found.some(m => !m.ts || !m.channel)) throw new Error('Slack gave an answer that cannot be read');
  return found;
};
const whole = messages => {
  if (messages.some(m => !m.ts)) throw new Error('Slack gave an answer that cannot be read');
  return messages;
};
/** Empty only when Slack says so: nothing but the channel's name, or that there are no messages. */
export const readChannel = answer => {
  const text = prose(answer, 'messages');
  const blocks = text.split(/^=== Message from /m).slice(1);
  if (!blocks.length && !/^(?:Channel: [^\n]+)?\s*(?:No messages[^\n]*)?$/i.test(text.trim())) throw new Error('Slack gave an answer that cannot be read');
  return whole(blocks.map(block => ({...sender(block.split('\n', 1)[0]), ts: field(unquoted(block), 'Message TS'), text: unquote(block), solved: TICKED.test(block)})));
};
/** A thread has at least the message it began with. */
export const readThread = answer => {
  const text = prose(answer, 'messages');
  const blocks = text.split(/^(?:=== THREAD PARENT MESSAGE ===|--- Reply \d+ of \d+ ---)$/m).slice(1);
  const replies = text.match(/^=== THREAD REPLIES \((\d+) of \d+ replies\) ===$/m)?.[1];
  if (!blocks.length || (replies && Number(replies) !== blocks.length - 1)) throw new Error('Slack gave an answer that cannot be read');
  return whole(blocks.map(block => ({...sender(field(unquoted(block), 'From')), ts: field(unquoted(block), 'Message TS'), text: unquote(block), solved: TICKED.test(block)})));
};
const cursorOf = answer => /`([^`]+)`/.exec(answer.pagination_info ?? '')?.[1];

const claudeSlack = ({connectors, address, now}) => {
  let known;
  const whose = me => {
    const profile = typeof me === 'string' ? me : JSON.stringify(me);
    if (!profile.toLowerCase().includes(`email: ${address}`)) throw new NotConnected(`Claude's Slack belongs to someone other than ${address}`, slackSteps(address));
    return profile.match(/User ID: (\w+)/)[1];
  };
  const me = {tool: READS.slackMe, input: {}};
  const owner = () => (known ??= connectors.read([me]).then(([answer]) => whose(answer)));
  // The owner can switch accounts while this runs, so every run says again whose Slack it read.
  const read = calls => connectors.read(calls, {call: me, check: whose});
  return {
    owner,
    messages: async ({from, since, tickets}) => {
      const id = await owner();
      // Each search gives 20 results at most, so every day is asked for on its own.
      const search = (input, first) => Array.from({length: Math.ceil((now - first) / DAY)}, (_, i) => ({
        limit: 20, sort: 'timestamp', include_context: false, ...input, after: String(Math.floor((first + i * DAY) / 1000)), before: String(Math.floor(Math.min(first + (i + 1) * DAY, now) / 1000)),
      }));
      const channels = {channel_types: 'public_channel,private_channel'};
      let open = [
        ...search({channel_types: 'im,mpim'}, from), ...search({...channels, keywords: [`<@${id}>`]}, since), ...search({...channels, keywords: [OWNER]}, since), ...search({...channels, filters: 'from:me'}, since),
        ...(tickets ? search({filters: `in:<#${tickets}>`}, since) : []),
      ];
      const found = [];
      for (let page = 0; open.length; page++) {
        if (page === MAX_PAGES) throw tooMuch('in Slack');
        const answers = await read(open.map(input => ({tool: READS.slackSearch, input})));
        found.push(...answers.flatMap(readSearch));
        open = open.flatMap((input, i) => (cursorOf(answers[i]) ? [{...input, cursor: cursorOf(answers[i])}] : []));
      }
      return found;
    },
    threads: async keys => (await read(keys.map(({channel, ts}) => ({tool: READS.slackThread, input: {channel_id: channel, message_ts: ts, limit: 1000}})))).map(readThread),
    board: async (channel, from) => readChannel((await read([{tool: READS.slackChannel, input: {channel_id: channel, oldest: String(Math.floor(from / 1000)), limit: 100}}]))[0]),
  };
};

const claudeGoogle = ({connectors, address}) => ({
  mail: async query => {
    /** Known by the address inside the mailbox's own links, never by its place in a list of accounts. */
    const check = answer => {
      const threads = answer?.threads ?? [];
      if (typeof answer !== 'object' || Array.isArray(answer) || !Array.isArray(threads) || (!answer.threads && Object.keys(answer).length)) throw new Error('Gmail gave an answer that cannot be read');
      for (const url of threads.flatMap(t => [t.viewUrl, ...(t.messages ?? []).map(m => m.viewUrl)]).filter(Boolean)) {
        const owner = new URL(url).searchParams.get('authuser');
        if (owner?.toLowerCase() !== address) throw new NotConnected(`Claude's Gmail belongs to ${owner ?? 'an unknown account'}, not ${address}`, googleSteps(address));
      }
      return threads;
    };
    // An empty answer has no links, so any mail at all has to say first whose mailbox this is. Asked in every run.
    const anyMail = {tool: READS.mail, input: {pageSize: 1}};
    const known = answer => {
      if (!check(answer).some(t => t.viewUrl || t.messages?.some(m => m.viewUrl))) throw new Error('It could not be told whose mailbox this is');
    };
    const read = calls => connectors.read(calls, {call: anyMail, check: known});
    const threads = [];
    let pageToken;
    for (let page = 0; ; page++) {
      if (page === MAX_PAGES) throw tooMuch('email');
      const [answer] = await read([{tool: READS.mail, input: {query, pageSize: 50, ...(pageToken && {pageToken})}}]);
      threads.push(...check(answer));
      if (!(pageToken = answer.nextPageToken)) break;
    }
    return {
      threads,
      whole: async list => (await read(list.map(t => ({tool: READS.thread, input: {threadId: t.id, messageFormat: 'PLAIN_TEXT'}})))).map(thread => {
        if (!Array.isArray(thread?.messages)) throw new Error('Gmail gave an answer that cannot be read');
        check({threads: [thread]});
        return thread;
      }),
    };
  },
  events: async (from, to) => {
    const input = {startTime: new Date(from).toISOString(), endTime: new Date(to).toISOString(), pageSize: 250, orderBy: 'startTime'};
    const [answer] = await connectors.read([{tool: READS.events, input}]);
    if (answer.summary?.toLowerCase() !== address) throw new NotConnected(`Claude's Google Calendar belongs to ${answer.summary ?? 'an unknown account'}, not ${address}`, googleSteps(address));
    if (answer.events && !Array.isArray(answer.events)) throw new Error('Google Calendar gave an answer that cannot be read');
    return answer.events ?? [];
  },
});

export const TEMPORARY = 'through the Claude account that is signed in, for now';
const NEEDS = {slack: READS.slackSearch, mail: READS.mail, calendar: READS.events};

export const hasSignIn = ({type, address}, accounts) => Boolean(type === 'slack' ? accounts.slack[address] : accounts.google.accounts?.[address]);

/**
 * How a source is read: with Huskyline's own sign-in when there is one. Otherwise, only where the settings allow it,
 * through Claude's connector, which is asked every time whose account it is. The sync reads in the `background`.
 */
export const pickRoute = async (source, {accounts, connectors, now, left, background, paceOf, fetching}) => {
  const {type, address} = source;
  // What this Mac has already. Apple keeps no notes of calls, so there is nothing to give for those.
  if (source.via === 'apple') return {via: 'this Mac', ...(type === 'mail' ? appleMailRoute({address, folder: source.folder}) : type === 'calendar' ? appleCalendarRoute() : {})};
  const own = {address, left, background, paceOf, fetching};
  if (hasSignIn(source, accounts)) return {via: 'own sign-in', ...(type === 'slack' ? slackRoute({token: accounts.slack[address].token, ...own}) : googleRoute({client: accounts.google.client, account: accounts.google.accounts[address], ...own}))};
  const steps = type === 'slack' ? slackSteps(address) : googleSteps(address);
  if (!source.viaClaude) throw new NotConnected(`Huskyline has no sign-in for ${address}`, steps);
  if (!(await connectors.has(NEEDS[type]))) throw new NotConnected(`Huskyline has no sign-in for ${address}, and the Claude account in use has no connector for it`, steps);
  return {via: TEMPORARY, ...(type === 'slack' ? claudeSlack : claudeGoogle)({connectors, address, now})};
};
