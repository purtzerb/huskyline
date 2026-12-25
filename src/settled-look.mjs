import {basename} from 'node:path';
import {AUTOMATIC, address, hisWords, isCustomerMail, isOwnMail, newWords} from './sync-sources.mjs';
import {isStopped, Stopped} from './connected.mjs';
import {pickRoute} from './routes.mjs';
import {prepare, wordsOf} from './sync-read.mjs';
import {isPrivate} from './private.mjs';
import {git, inBatches, OWNER} from './util.mjs';

/**
 * Reads what was said after something was asked of the owner: the conversation it stood in, to its end, and what they and the
 * same people wrote about it elsewhere, in Slack and in mail. Read only, with Huskyline's own sign-ins.
 */

const DAY = 86_400_000;
const MOST_TEXT = 1000;
/** How a long message ends often says how it stands. */
const END_TEXT = 350;
/** Mail threads with one person that are opened, the newest first. */
const MOST_THREADS = 12;
const PUBLIC = /@(?:gmail|icloud|me|outlook|hotmail|yahoo|live|aol)\.com$/;

const AUTO_TITLE = /^\s*(?:automatic reply|auto(?:mated)?[- ]?(?:reply|response)|out of (?:the )?office|away from (?:the )?office)\b/i;
const AUTO_TEXT = /\bthis is an? auto(?:mated|matic)\b|\bauto-?reply\b|\bi(?:['’]m| am) (?:currently )?(?:out of (?:the )?office|away from (?:my|the) (?:desk|office|email)|on (?:vacation|holiday|(?:parental |annual )?leave))\b[^]{0,300}\b(?:return|back|respond|reply|urgent|contact)\b|\bthank(?:s| you) for (?:your (?:e-?mail|message)|contacting|reaching out)\b[^]{0,120}\b(?:will|['’]ll) (?:get back|respond|reply|be in touch)\b/i;
/** Sent by a program in somebody's name: it answers nothing. */
export const isAutomatic = ({title = '', text = '', auto, automatic}) => Boolean(automatic) || (Boolean(auto) && auto.trim().toLowerCase() !== 'no') || AUTO_TITLE.test(title) || AUTO_TITLE.test(text) || AUTO_TEXT.test(text);

const numbersIn = text => new Set(text.match(/\d{4,}/g) ?? []);
/** How much two texts speak of the same thing: words they share, and an order or ticket number counts for three. */
export const inCommon = (a, b) => {
  const [x, y] = [wordsOf(a), wordsOf(b)];
  const theirs = numbersIn(b);
  return [...x].filter(w => y.has(w)).length + 3 * [...numbersIn(a)].filter(n => theirs.has(n)).length;
};

const low = text => (text ?? '').trim().toLowerCase();
/** Whoever is to be poked may have been taken over by somebody else in the last message itself, or in the weeks before it. */
const BEFORE_QUIET = 30 * DAY;
export const firstAt = item => (item.refs?.length ? Math.min(...item.refs.map(r => r.at)) : item.kind === 'poke' ? item.at - BEFORE_QUIET : item.at);
const peopleOf = item => [...new Set([item.who, ...(item.refs ?? []).map(r => r.from), item.sender].map(low))].filter(p => p && p !== OWNER.toLowerCase());
const placeOf = ref => ref.talk?.match(/^slack:([A-Z0-9]+)/)?.[1] ?? ref.id?.match(/^([CDG][A-Z0-9]+):/)?.[1];
const cut = text => (text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT - END_TEXT)} […] ${text.slice(-END_TEXT)}` : text);
const once = work => {
  const known = new Map();
  return (key, ...rest) => known.get(key) ?? known.set(key, work(key, ...rest)).get(key);
};

const readSlack = async (route, items, {emails}) => {
  if (!route.api) throw new Error('Slack can only be looked through with Huskyline\'s own sign-in');
  const who = await route.about();
  const chats = new Map((await route.pages('users.conversations', {types: 'im,mpim', exclude_archived: 'true'}, 'channels')).map(c => [c.id, c]));
  const member = once(person => {
    const found = who.members.filter(u => !u.deleted && !u.is_bot && [u.profile?.email, u.profile?.real_name, u.name].some(n => low(n) === person));
    return found.length === 1 ? found[0] : null;
  });
  const from = new Map();
  const need = (channel, at) => from.set(channel, Math.min(from.get(channel) ?? Infinity, at));
  const members = new Map();
  const threads = new Map();
  for (const item of items) {
    for (const ref of item.refs ?? []) {
      const channel = placeOf(ref);
      if (!channel) continue;
      need(channel, firstAt(item) - 2 * DAY);
      const thread = ref.url?.match(/thread_ts=([\d.]+)/)?.[1] ?? ref.talk?.match(/^slack:\w+:([\d.]+)$/)?.[1];
      if (thread) threads.set(`${channel}:${thread}`, {channel, ts: thread});
    }
    for (const person of peopleOf(item)) {
      const them = member(person);
      if (!them || them.id === who.owner) continue;
      members.set(them.id, Math.min(members.get(them.id) ?? Infinity, firstAt(item)));
      if (them.profile?.email) emails.set(person, low(them.profile.email));
      const direct = [...chats.values()].find(c => c.user === them.id);
      if (direct) need(direct.id, firstAt(item));
    }
  }
  const failed = new Map();
  const messages = new Map();
  const add = (channel, list) => {
    for (const m of list) {
      if (!m.user || m.bot_id || (m.subtype && !['thread_broadcast', 'file_share', 'me_message'].includes(m.subtype))) continue;
      const own = m.user === who.owner;
      const chat = chats.get(channel);
      const files = (m.files ?? []).map(f => `[file: ${f.name ?? 'file'}]`).join(' ');
      messages.set(`${channel}:${m.ts}`, {
        id: `${channel}:${m.ts}`, talk: `slack:${channel}`, place: chat?.is_im ? 'Slack, direct' : chat ? 'Slack, group chat' : 'Slack, channel', at: Number(m.ts) * 1000, own, from: own ? OWNER : who.names.get(m.user) ?? 'Someone',
        people: [low(who.names.get(m.user)), ...(chat?.is_im ? [low(who.names.get(chat.user))] : [])], known: true, text: cut([m.text, files].filter(Boolean).join(' ')),
        url: m.permalink ?? `${who.base}/archives/${channel}/p${m.ts.replace('.', '')}`, ...((chat?.is_im || m.text?.includes(`<@${who.owner}`)) && {toOwner: true}), ...(m.thread_ts && {thread: `${channel}:${m.thread_ts}`}),
      });
    }
  };
  await inBatches([...from], 4, async ([channel, at]) => {
    try {
      const list = await route.pages('conversations.history', {channel, oldest: String(at / 1000)}, 'messages');
      add(channel, list);
      // In a chat of their every thread counts; in a channel those they wrote in or that hold what was asked.
      for (const m of list) if (Number(m.latest_reply) * 1000 > at && (chats.has(channel) || m.reply_users?.includes(who.owner))) threads.set(`${channel}:${m.ts}`, {channel, ts: m.ts});
      for (const m of list) if (m.latest_reply && items.some(i => i.refs?.some(r => r.id === `${channel}:${m.ts}`))) threads.set(`${channel}:${m.ts}`, {channel, ts: m.ts});
    } catch (error) {
      failed.set(channel, error.message);
    }
  });
  await inBatches([...threads.values()], 4, async ({channel, ts}) => {
    try {
      add(channel, await route.pages('conversations.replies', {channel, ts}, 'messages'));
    } catch (error) {
      failed.set(channel, error.message);
    }
  });
  const search = async (query, at) => {
    for (let page = 1, last = 1; page <= Math.min(last, 10); page++) {
      const {messages: found} = await route.api('search.messages', {query: `${query} after:${new Date(at - DAY).toLocaleDateString('en-CA')}`, sort: 'timestamp', count: '100', page: String(page)});
      last = found.paging.pages;
      for (const m of found.matches) if (!messages.has(`${m.channel.id}:${m.ts}`)) add(m.channel.id, [m]);
    }
  };
  // What others say about somebody, such as "I spoke with Tom, we take it up in January".
  const named = [...new Set(items.map(i => i.who).filter(w => w?.includes(' ')))].map(w => [`"${w.replaceAll('"', '')}"`, Math.min(...items.filter(i => i.who === w).map(firstAt))]);
  await inBatches([['from:me', Math.min(...items.map(firstAt))], ...[...members].map(([id, at]) => [`from:<@${id}>`, at]), ...named], 3, ([query, at]) => search(query, at));
  return {messages: [...messages.values()], failedFor: item => (item.refs ?? []).map(r => failed.get(placeOf(r))).find(Boolean)};
};

const REMOVED = ['DRAFT', 'TRASH', 'SPAM'];
const readMail = async (route, source, items, {settings, emails}) => {
  if (!route.ids) throw new Error('Mail can only be looked through with Huskyline\'s own sign-in');
  const mine = settings.me.addresses;
  const ours = mine.map(a => a.split('@')[1]).filter(d => !PUBLIC.test(`@${d}`));
  const partners = settings.integrations.flatMap(i => i.match.filter(m => m.includes('.')));
  const failed = new Map();
  const threads = new Map();
  const open = once(async id => {
    try {
      threads.set(id, await route.whole(id));
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  });
  const queries = new Map();
  const ofItem = new Map(items.map(i => [i.id, []]));
  for (const item of items) {
    const terms = peopleOf(item).flatMap(p => {
      const mail = p.includes('@') ? address(p) : emails.get(p);
      const domain = mail?.split('@')[1];
      return [...(p.includes('@') ? [] : [`"${p.replaceAll('"', '')}"`]), ...(mail ? [PUBLIC.test(mail) || ours.includes(domain) ? mail : domain] : [])];
    });
    const partner = settings.integrations.find(i => i.name === item.integration)?.match.filter(m => m.includes('.')) ?? [];
    for (const term of new Set([...terms, ...partner])) {
      if (!mine.includes(term)) queries.set(term, Math.min(queries.get(term) ?? Infinity, firstAt(item)));
      ofItem.get(item.id).push(term);
    }
  }
  const own = items.flatMap(i => (i.refs ?? []).filter(r => r.source === source.key).map(r => ({item: i, id: r.talk?.split(':').at(-1)}))).filter(r => r.id);
  await inBatches(own, 4, ({item, id}) => open(id).catch(error => failed.set(item.id, error.message)));
  await inBatches([...queries], 3, async ([term, at]) => {
    try {
      const ids = await route.ids(`{from:${term} to:${term}} after:${Math.floor(at / 1000)} -category:promotions -category:social -in:chats`);
      await inBatches(ids.slice(0, MOST_THREADS), 3, ({id}) => open(id));
    } catch (error) {
      for (const [id, terms] of ofItem) if (terms.includes(term)) failed.set(id, error.message);
    }
  });
  const messages = [...threads].flatMap(([id, list]) => {
    const kept = list.filter(m => !m.labelIds?.some(l => REMOVED.includes(l)));
    const wroteTo = new Set(kept.filter(m => mine.includes(address(m.sender))).flatMap(m => [...m.toRecipients, ...m.ccRecipients].map(address)));
    return kept.map(m => {
      const from = address(m.sender);
      const his = isOwnMail(source, mine, from, m.labelIds);
      const name = m.sender?.match(/^"?([^"<]+?)"?\s*</)?.[1] ?? from;
      const to = [...m.toRecipients, ...m.ccRecipients];
      const files = m.attachments?.length ? `\n[attached: ${m.attachments.join(', ')}]` : '';
      return {
        id: `mail:${m.id}`, talk: `mail:${source.address}:${id}`, title: m.subject ?? '', place: 'mail', at: Number(m.internalDate), own: his, from: his ? OWNER : name, address: from,
        people: [name, from, ...to, ...to.map(address)].map(low), known: his || wroteTo.has(from) || [...ours, ...partners].some(d => from.endsWith(`@${d}`) || from.endsWith(`.${d}`)),
        text: cut(`${(his ? hisWords : newWords)(m.plaintextBody ?? m.snippet ?? '')}${files}`), url: `https://mail.google.com/mail/?authuser=${source.address}#all/${id}`, read: {thread: id, address: source.address}, auto: m.auto, automatic: !his && AUTOMATIC.test(m.sender ?? ''),
        ...(!his && isCustomerMail(source, m) && {customer: true}), ...(!his && to.length === 1 && mine.includes(address(to[0])) && {toOwner: true}),
      };
    });
  });
  return {messages, failedFor: item => failed.get(item.id)};
};

const isFor = (source, item) => !source.project || !item.project || source.project === item.project || Boolean(item.refs?.some(r => r.source === source.key));

/**
 * For each item what was said since, as {messages, hidden, notChecked}. `messages` are in order and start a little before
 * it was asked; each says whether it stood in the same `talk`. `hidden` counts what the owner wrote there since that looked
 * private, and `notChecked` names what could not be read.
 */
export const lookAround = async (items, {settings, accounts, now, left, background = false, pick = pickRoute, stopped = isStopped}) => {
  const emails = new Map();
  const read = [];
  const sources = settings.sources.filter(s => s.type === 'slack' || s.type === 'mail').sort((a, b) => Number(b.type === 'slack') - Number(a.type === 'slack'));
  const one = async source => {
    const wanted = items.filter(i => isFor(source, i));
    if (!wanted.length) return;
    const go = () => {
      if (stopped(source.key)) throw new Stopped();
    };
    try {
      go();
      const route = await pick(source, {accounts, connectors: {has: async () => false}, now, background, left: () => {
        go();
        return left();
      }});
      read.push({source, ...(source.type === 'slack' ? await readSlack(route, wanted, {emails}) : await readMail(route, source, wanted, {settings, emails}))});
      if (stopped(source.key)) Object.assign(read.at(-1), {messages: [], failedFor: () => new Stopped().message});
    } catch (error) {
      read.push({source, messages: [], failedFor: () => error.message});
    }
  };
  // Slack first: it knows the mail address behind a name.
  for (const type of ['slack', 'mail']) await Promise.all(sources.filter(s => s.type === type).map(one));

  const all = read.flatMap(r => r.messages).filter(m => !isAutomatic(m) && m.text);
  const talks = [...Map.groupBy(all, m => m.talk)].map(([id, list]) => ({id, source: id, title: list[0].title ?? '', messages: list.sort((a, b) => a.at - b.at)}));
  const safe = new Map(prepare(talks).talks.flatMap(t => t.messages.map(m => [m.id, {...m, title: t.title}])));
  return new Map(items.map(item => {
    const talksOf = new Set((item.refs ?? []).map(r => (placeOf(r) ? `slack:${placeOf(r)}` : r.talk)));
    // A mail thread is one conversation; a chat holds many, and only the thread below a message is about it.
    const threadsOf = new Set((item.refs ?? []).flatMap(r => (placeOf(r) ? [r.id, `${placeOf(r)}:${r.url?.match(/thread_ts=([\d.]+)/)?.[1]}`] : [r.talk])));
    const people = peopleOf(item);
    const about = `${item.what} ${item.why ?? ''}`;
    const start = firstAt(item);
    const domains = settings.integrations.find(i => i.name === item.integration)?.match.filter(d => d.includes('.')) ?? [];
    const withThem = m => m.people.some(p => people.includes(p) || domains.some(d => p.endsWith(`@${d}`) || p.endsWith(`.${d}`)));
    // What the owner's own people write each other in a thread with them belongs to it.
    const threads = new Set(all.filter(m => m.talk.startsWith('mail:') && withThem(m)).map(m => m.talk));
    const near = all.flatMap(m => {
      const same = talksOf.has(m.talk);
      const words = inCommon(about, `${m.title ?? ''} ${m.text}`);
      const theirs = withThem(m) || threads.has(m.talk);
      return same || theirs || words >= 2 ? [{...m, same, answers: threadsOf.has(m.thread ?? m.talk), weight: (same ? 100 : 0) + words * 5 + (theirs ? 3 : 0) + (m.own ? 2 : 0)}] : [];
    }).sort((a, b) => a.at - b.at);
    const before = near.filter(m => m.same && m.at < start).slice(-6);
    const since = near.filter(m => m.at >= start);
    const shown = [...before, ...since].flatMap(m => (safe.has(m.id) ? [{...m, ...safe.get(m.id), same: m.same, weight: m.weight}] : []));
    return [item.id, {
      messages: shown, hidden: since.filter(m => m.own && m.same && !safe.has(m.id)).length,
      notChecked: read.filter(r => isFor(r.source, item)).flatMap(r => (r.failedFor(item) ? [`${r.source.label}: ${String(r.failedFor(item)).split('\n')[0].slice(0, 160)}`] : [])),
    }];
  }));
};

// ── Our own records ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Where a commit can be seen, from the address the repo is fetched from. */
const pageOf = (origin, id) => {
  const [, host, path] = origin.trim().match(/^(?:git@|https:\/\/(?:[^@/]+@)?|ssh:\/\/git@)([\w.-]+)[:/](.+?)(?:\.git)?$/) ?? [];
  return host ? `https://${host}/${path}/${host.includes('gitlab') ? '-/' : ''}commit/${id}` : undefined;
};
const commitsOf = async ({repo, live, next}, since) => {
  const read = async range => (await git(repo, ['log', '--no-merges', '-n', '1000', `--since=@${Math.floor(since / 1000)}`, '--format=%h%x1f%ct%x1f%s%x1f%b%x1e', ...range])).split('\x1e').map(l => l.trim()).filter(Boolean).map(l => l.split('\x1f'));
  const [out, built, origin] = await Promise.all([read([live]), read([next, `^${live}`]), git(repo, ['remote', 'get-url', 'origin'], {allowFailure: true}).catch(() => '')]);
  return [...out.map(c => [...c, true]), ...built.map(c => [...c, false])]
    .map(([id, at, subject, body, isLive]) => ({key: `commit:${id}`, kind: isLive ? 'live' : 'built', at: Number(at) * 1000, commit: `${basename(repo)} ${id}`, url: pageOf(origin, id), text: `${subject.slice(0, 200)}\n${body.slice(0, 400)}`.trim()}));
};

/**
 * What our own lists, the owner's answers (`answers`), decisions, git and the memory say about each item: a few lines each, [{key, kind, at, text}]. `at` is
 * missing where nobody noted a day.
 */
export const ownRecords = ({areas, answers: answered, decisions, memory}) => async (items, {todos}) => {
  const since = Math.min(...items.map(firstAt));
  const branches = [...new Set(items.map(i => i.project).filter(Boolean))].flatMap(name => (areas().find(a => a.name === name)?.branches ?? []).map(b => ({...b, project: name})));
  const [asked, decided, commits] = await Promise.all([
    answered(), decisions(),
    Promise.all(branches.map(async b => (await commitsOf(b, since).catch(() => [])).map(c => ({...c, project: b.project})))).then(l => l.flat()),
  ]);
  const ticked = todos.flatMap(l => l.items.filter(i => i.done).map(i => ({key: `list:${l.area}:${i.text}`, kind: 'ticked', project: l.area, text: i.text.slice(0, 200)})));
  const answers = asked.filter(n => n.answer?.words && !isPrivate(`${n.question} ${n.answer.words}`)).map(n => ({key: `need:${n.id}:${n.answer.at}`, kind: 'answer', about: n.about, need: n.id, at: n.answer.at, said: [n.answer.choice, n.answer.words].filter(Boolean).join('. ').slice(0, 120), text: `Asked: ${n.question} ${OWNER}'s answer: ${[n.answer.choice, n.answer.words].filter(Boolean).join('. ')}`.slice(0, 500)}));
  const all = [...ticked, ...answers, ...commits, ...decided.filter(d => !d.replacedBy).map(d => ({key: d.id, kind: 'decision', at: Date.parse(`${d.date}T12:00:00`), text: `${d.title}: ${d.what}`.slice(0, 300)}))];
  const recalled = memory?.exists() ? memory.store() : null;
  return new Map(await Promise.all(items.map(async item => {
    const about = item.what;
    const facts = recalled ? (await recalled.search([...new Set(about.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu))].slice(0, 12).map(w => [w]), {since: firstAt(item), most: 20}).catch(() => [])).map(f => ({key: f.id, kind: 'memory', at: f.at, text: f.text.slice(0, 300)})) : [];
    const found = [...all, ...facts].filter(r => (!r.project || !item.project || r.project === item.project) && r.about !== item.id && !(item.todo && r.kind === 'ticked' && r.text === item.todo.text.slice(0, 200)))
      .map(r => ({...r, near: inCommon(about, r.text)})).filter(r => r.near >= 3).sort((a, b) => b.near - a.near);
    return [item.id, found.slice(0, 8).map(({near: _, about: __, project: ___, ...r}) => r)];
  })));
};
