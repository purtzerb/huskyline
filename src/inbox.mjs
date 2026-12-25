import {createHash} from 'node:crypto';
import {guarded, guardedPartner} from './guard.mjs';
import {OWNS} from './util.mjs';

const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export const idOf = (kind, ...parts) => `${kind}-${createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 7)}`;
export const pokeId = name => `poke-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

const midnight = at => new Date(at).setHours(0, 0, 0, 0);
const localDate = by => new Date(`${by}T00:00:00`).getTime();
/** Weekdays that began after the first moment and up to the second one: from Friday to Monday is 1. */
export const workingDays = (from, to) => {
  let days = 0;
  const day = new Date(midnight(from));
  for (day.setDate(day.getDate() + 1); day <= to; day.setDate(day.getDate() + 1)) if (day.getDay() % 6) days++;
  return days;
};

/** When all the owner can do is remind them, it is a poke and not work of their own. */
const REMIND = /\b(?:nudge|remind|chase|poke|ping|follow(?:ing)?[ -]?up)\b/i;
const isOwner = name => OWNS.test(name ?? '');

/** The todo an item stands for, 'gone' when it was taken off the list by hand, or null when it is on none. */
export const todoOf = ({todo}, todos) => {
  if (!todo) return null;
  const items = todos.find(l => l.area === todo.area)?.items ?? [];
  return items.find(i => i.text === todo.text) ?? (todo.number ? items.find(i => i.number === todo.number) : null) ?? 'gone';
};

/** Still to be dealt with: not over, not settled since somebody last wrote about it, and not ticked on the owner's list. */
export const isOpen = (item, todos) => {
  if (item.closed || (item.settled && (item.lastAt ?? 0) <= item.settled.at)) return false;
  const todo = todoOf(item, todos);
  return !(todo === 'gone' || todo?.done);
};

/** Who has gone quiet, the quietest first. Only a suggestion: nothing here writes to anybody. */
const pokesDue = (state, {pokeAfterWorkingDays: limit, integrations}, todos, now) => {
  const poked = state.poked ?? {};
  /** Poking them starts the clock again; "not needed" stops it until there is contact again. */
  const quiet = (id, contact) => (poked[id]?.stopped && contact <= poked[id].at ? 0 : workingDays(Math.max(contact, poked[id]?.at ?? 0), now));
  const partners = integrations.flatMap(({name, people = []}) => {
    const known = state.integrations[name];
    const remind = isOwner(known?.next) && REMIND.test(known.about);
    if (!known?.next || known.doubt || (isOwner(known.next) && !remind)) return [];
    const id = pokeId(name);
    const since = known.contactAt || known.at;
    const quietDays = quiet(id, since);
    return quietDays >= limit ? [{id, kind: 'poke', integration: name, who: remind ? people[0] ?? name : known.next, what: known.about || known.state, quietDays, since, url: known.url}] : [];
  });
  const covered = new Set(partners.map(p => p.integration));
  const people = state.items.filter(i => i.kind === 'waiting' && !i.forProgram && isOpen(i, todos) && !covered.has(i.integration)).flatMap(i => {
    const since = Math.max(i.lastAt, state.integrations[i.integration]?.contactAt ?? 0);
    const quietDays = quiet(i.id, since);
    return quietDays >= limit ? [{...i, kind: 'poke', quietDays, since}] : [];
  });
  // One reminder per partner is enough: the quietest thing stands for the others.
  const seen = new Set();
  const byQuiet = (a, b) => b.quietDays - a.quietDays;
  return [...partners, ...people.sort(byQuiet).filter(p => !p.integration || (!seen.has(p.integration) && seen.add(p.integration)))].sort(byQuiet);
};

export const dayName = at => new Date(at).toLocaleDateString('en-US', {weekday: 'short', month: 'short', day: 'numeric'});
const clock = at => new Date(at).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit', timeZoneName: 'short'});

export const monthDay = at => new Date(at).toLocaleDateString('en-US', {month: 'short', day: 'numeric'});

/** Without a new word for this long, the lead looks at it before the owner sees it again. */
const OLD_WORD = 7 * DAY;
/** So long a look (settled.mjs) counts for showing something. The server looks again well before. */
export const LOOK_COUNTS = 30 * 60_000;
/**
 * Whether an item may reach the owner: 'show'. Else it is 'settled', put off until 'later', waits for Huskyline to look 'again',
 * stays 'quiet' because it is unclear, or, once it would have been their next, is for the 'lead' to look at. `why` says it.
 */
export const standing = (check, item, now) => {
  if (!check) return {to: 'again', why: 'Not looked at yet'};
  const doubtful = why => ({to: check.raised ? 'lead' : 'quiet', why});
  if (check.state === 'settled') return {to: 'settled', why: check.why};
  if (check.state === 'later') return now < check.until ? {to: 'later', why: check.why, until: check.until} : {to: 'again', why: `${check.why}. That day has come`};
  if (check.state !== 'open') return doubtful(check.why);
  // Somebody to poke has no message of their own, only the day since when it is quiet.
  const sign = Math.min(now, Math.max(item.lastAt ?? item.at ?? item.since, check.signAt ?? 0));
  if (now - sign > OLD_WORD && !(now - check.looked?.at < OLD_WORD)) return doubtful(`Nobody wrote about it since ${monthDay(sign)}`);
  if (now - check.at <= LOOK_COUNTS) return {to: 'show'};
  // Once is bad luck and is tried again.
  return check.fails > 1 && !check.looked ? doubtful('Huskyline could not look at it again, twice') : {to: 'again', why: 'The last look is too long ago'};
};

const weight = (item, now) => {
  const due = item.by ? (localDate(item.by) - midnight(now)) / DAY : null;
  return (due === null ? 0 : due <= 0 ? 60 : due <= 2 ? 40 : due <= 7 ? 15 : 0)
    + {high: 35, normal: 12, low: 0}[item.priority ?? 'normal'] - (item.old ? 200 : item.place === 'check' ? 8 : 0)
    + Math.min(10, (now - item.at) / DAY);
};

/**
 * What is open now, in order. This is the only way out: the inbox, the needs list and the pokes all start from here, so
 * nothing leaves without having been through the guard.
 */
export const sortInbox = ({state: {items, integrations, poked}, todos, settings, now}) => {
  const state = {poked, items: items.map(guarded), integrations: Object.fromEntries(Object.entries(integrations).map(([name, known]) => [name, guardedPartner(known)]))};
  const all = state.items.filter(i => isOpen(i, todos));
  // An invitation keeps its place in the day: the owner has to know that there is one.
  const open = all.filter(i => !i.forProgram || i.kind === 'meeting');
  const asks = open.filter(i => i.kind === 'ask').sort((a, b) => weight(b, now) - weight(a, now));
  const startOf = m => (m.allDay ? localDate(m.start.slice(0, 10)) : Date.parse(m.start));
  const meetings = open.filter(i => i.kind === 'meeting' && (i.allDay ? startOf(i) >= midnight(now) : Date.parse(i.end ?? i.start) + (i.end ? 0 : HOUR) > now)).sort((a, b) => startOf(a) - startOf(b));
  return {
    onList: asks.filter(i => i.todo),
    unsure: asks.filter(i => !i.todo),
    today: meetings.filter(m => startOf(m) < midnight(now) + DAY),
    later: meetings.filter(m => startOf(m) >= midnight(now) + DAY),
    finished: open.filter(i => i.kind === 'finished'),
    waiting: open.filter(i => i.kind === 'waiting'),
    pokes: pokesDue(state, settings, todos, now),
    forProgram: all.filter(i => !open.includes(i)),
    integrations: state.integrations,
  };
};

export const isDue = (item, now) => Boolean(item.by) && localDate(item.by) <= midnight(now);

/** What `mailRead` needs to open the thread a message stands in. */
const mailOf = ref => {
  const [, address, thread] = ref?.talk?.match(/^mail:(.+):([^:]+)$/) ?? [];
  return thread ? {thread, address} : undefined;
};

/**
 * What was found, short first: today's meetings, and a count of the rest. What needs an answer from the owner is handed to the
 * needs list and only marked here. `all` gives everything.
 */
export const makeInbox = ({state, todos, settings, now, labels = {}, handed = new Set(), all = false}) => {
  const stands = item => standing(state.checks?.[item.id], item, now);
  const withLead = item => stands(item).to === 'lead';
  const show = item => {
    const ref = item.refs?.at(-1);
    return Object.fromEntries(Object.entries({
      id: item.id,
      what: item.what,
      who: item.who || undefined,
      why: item.why || undefined,
      when: item.kind === 'meeting' ? (item.allDay ? `${dayName(localDate(item.start.slice(0, 10)))}, all day` : `${dayName(Date.parse(item.start))}, ${clock(Date.parse(item.start))}`) : undefined,
      zone: item.zone,
      due: item.by ? `${localDate(item.by) < midnight(now) ? 'was due ' : ''}${dayName(localDate(item.by))}` : undefined,
      priority: item.kind === 'ask' ? item.priority : undefined,
      project: item.todo?.area ?? item.project ?? undefined,
      onList: item.todo ? `${item.todo.area}${item.todo.number ? ` ${item.todo.number}` : ''}` : undefined,
      unsure: item.doubt && !item.todo ? item.doubt : item.unanswered ? 'You have not answered this invitation' : undefined,
      integration: item.integration ?? undefined,
      quiet: item.kind === 'poke' ? `${item.quietDays} working days, since ${dayName(item.since)}` : undefined,
      link: item.link ?? undefined,
      from: ref ? `${labels[ref.source] ?? ref.source}, ${dayName(ref.at)}` : undefined,
      url: ref?.url ?? item.url ?? undefined,
      onNeeds: handed.has(item.id) || undefined,
      lookedAt: state.checks?.[item.id] ? `${dayName(state.checks[item.id].at)}, ${clock(state.checks[item.id].at)}` : undefined,
      lookFirst: withLead(item) ? stands(item).why : undefined,
      unclear: stands(item).to === 'quiet' ? stands(item).why : undefined,
      putOffUntil: stands(item).to === 'later' ? dayName(stands(item).until) : undefined,
      mail: item.kind !== 'meeting' ? mailOf(ref) : undefined,
    }).filter(([, v]) => v !== undefined && v !== null));
  };

  const {onList, unsure, today, later, finished, waiting, pokes, forProgram, integrations} = sortInbox({state, todos, settings, now});
  const rest = list => list.filter(i => !handed.has(i.id));
  const notChecked = settings.sources.flatMap(({key, label}) => {
    const s = state.sources[key];
    if (s && !s.problem) return [];
    return [{source: label, why: s?.problem ?? 'It has never been read', lastRead: s?.okAt ? `${dayName(s.okAt)}, ${clock(s.okAt)}` : 'never', ...(all && s?.steps && {todo: s.steps})}];
  });
  // Counted, so the owner can look there when something seems to be missing.
  const leftOut = settings.sources.flatMap(({key, label}) => {
    const {day, messages} = state.sources[key]?.hidden ?? {};
    return messages && day === new Date(now).toLocaleDateString('en-CA') ? [{source: label, messagesToday: messages, why: 'They looked private'}] : [];
  });
  // Chats Slack lists but does not open. The rest of the source was read, so it is not among `notChecked`.
  const notOpened = settings.sources.flatMap(({key, label}) => (state.sources[key]?.skipped ? [{source: label, chats: state.sources[key].skipped}] : []));
  const catchingUp = settings.sources.flatMap(({key, label}) => (state.sources[key]?.behind ? [{source: label, conversationsLeft: state.sources[key].behind}] : []));
  const lastSync = state.lastRun ? {at: `${dayName(state.lastRun)}, ${clock(state.lastRun)}`, time: state.lastRun, ...(now - state.lastRun > 26 * HOUR && {old: true})} : 'never';

  if (all) {
    return {
      lastSync, notChecked, catchingUp, notOpened, leftOut,
      ...(settings.off?.length && {off: settings.off}),
      // Works only while the right Claude account is signed in. Huskyline's own sign-in replaces it.
      borrowed: settings.sources.filter(({key}) => state.sources[key]?.via?.startsWith('through')).map(s => s.label),
      today: today.map(show),
      onYourLists: onList.map(show),
      unsure: unsure.filter(i => !i.old).map(show),
      older: unsure.filter(i => i.old).map(show),
      meetings: later.map(show),
      pokes: pokes.map(show),
      looksFinished: finished.map(show),
      waiting: waiting.map(show),
      forProgram: forProgram.map(show),
      // What the owner is not asked before the lead has looked, and what closed itself.
      leadLooks: [...onList, ...unsure, ...pokes].filter(withLead).map(show),
      settled: state.items.filter(i => i.proof && now - i.closed < 7 * DAY).map(i => ({...show(guarded(i)), proof: i.proof.text, proofUrl: i.proof.url, proofMail: i.proof.read})),
      integrations: settings.integrations.map(({name}) => {
        const {state: where, next, about, contactAt, at, url, doubt} = integrations[name] ?? {};
        return {
          name, state: where ?? (contactAt ? 'There was contact, but nothing says where it stands' : 'Nothing found about it yet'),
          ...(where && {next: next ?? 'nobody', about: about || undefined, asOf: dayName(at), unsure: doubt}),
          lastContact: contactAt ? dayName(contactAt) : 'unknown', pokeDue: pokes.some(p => p.integration === name), url,
        };
      }),
    };
  }
  return {
    lastSync,
    meetings: today.map(show),
    onNeedsList: handed.size,
    more: {
      onYourLists: rest(onList).length, unsure: rest(unsure).filter(i => !i.old).length, older: rest(unsure).filter(i => i.old).length,
      pokes: rest(pokes).length, looksFinished: finished.length, laterMeetings: later.length, forProgram: forProgram.length,
    },
    notChecked,
    ...(catchingUp.length && {catchingUp}),
    ...(notOpened.length && {notOpened}),
    leftOut,
  };
};
