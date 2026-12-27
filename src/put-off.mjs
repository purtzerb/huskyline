import {SMALL, wordsIn} from './names.mjs';
import {likeness} from './sync-read.mjs';

/**
 * What the owner put off: until when it stays away, what belongs to it, and what may bring it back sooner. One item has its own time
 * in `snoozedUntil`, with who set it in `snooze`; a whole project has one entry in the list's `putOff`: {project, until, at, by}.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Up at two in the morning, it is still the evening before. */
const NIGHT = 5 * HOUR;
const STARTS = 8;

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const GROUPS = {daily: [0, 1, 2, 3, 4, 5, 6], weekdays: [1, 2, 3, 4, 5], weekends: [0, 6]};
export const weekdaysOf = (days, name = 'days') => {
  if (typeof days === 'string' && GROUPS[days]) return GROUPS[days];
  const found = Array.isArray(days) ? days.map(d => DAYS.indexOf(String(d).toLowerCase().slice(0, 3))) : [-1];
  if (!found.length || found.includes(-1)) throw new Error(`"${name}" is daily, weekdays, weekends, or a list like ["mon","thu"]`);
  return found;
};

/**
 * When the next working week begins: {until, label, direct}. `direct` from noon of the last working day on, when nobody wants to
 * think of work before then. Null when there are no days off.
 */
export const nextWeek = (days, now) => {
  const today = new Date(now - NIGHT);
  const day = (n, hour = STARTS) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + n, hour);
  const works = n => days.includes(day(n).getDay());
  for (let n = 1; n <= 8; n++) {
    if (!works(n) || works(n - 1)) continue;
    return {until: day(n).getTime(), label: day(n).toLocaleDateString('en-US', {weekday: 'long'}), direct: !works(0) || (!works(1) && now >= day(0, 12).getTime())};
  }
  return null;
};

const clock = at => new Date(at).toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'});
const isStart = at => clock(at) === '08:00';
/** For chats: "Mon, Dec 28, 08:00". */
export const whenBack = at => `${new Date(at).toLocaleDateString('en-US', {weekday: 'short', month: 'short', day: 'numeric'})}, ${clock(at)}`;
/** For the owner: "Monday", "Monday 15:00", "18:00" today, "Jan 23" when it is further away. */
export const dayBack = (at, now) => {
  if (new Date(at).toDateString() === new Date(now).toDateString()) return clock(at);
  const day = new Date(at).toLocaleDateString('en-US', at - now < 7 * DAY ? {weekday: 'long'} : {month: 'short', day: 'numeric'});
  return isStart(at) ? day : `${day} ${clock(at)}`;
};

// ── What belongs together ────────────────────────────────────────────────────────────────────────────────────────────

const low = text => String(text ?? '').trim().toLowerCase();
/** Lists of things that say only in their words what project they are for. */
const LOOSE = new Set(['reminder', 'inbox']);
const names = (text, project) => new RegExp(`(?<![\\p{L}\\p{N}])${project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text);
export const belongs = (item, project) => low(item.project) === low(project) || (LOOSE.has(low(item.project)) && names(item.question, project));

/** What is done with a thing, and where: that alone never makes two of them the same. */
const COMMON = new Set('answer app apps ask asked call check confirm deploy due fix going live look need needs new open order orders page poke production put release reply review send sent staging submit test update write yours'.split(' '));
const bare = text => text.replace(/^Is this yours to do\?\s*/, '');
const longNumbers = text => new Set(text.match(/\d{4,}/g) ?? []);
const subject = text => new Set(wordsIn(bare(text)).filter(w => !SMALL.has(w) && !COMMON.has(w) && !/^\d{1,3}(?:st|nd|rd|th)?$/.test(w)).map(w => (w.length > 4 ? w.replace(/s$/, '') : w)));
const apart = (a, b) => a.size > 0 && b.size > 0 && ![...a].some(n => b.has(n));

/** Whether two things are about the same matter: most of their words, or due together and named with its project. Doubt means no. */
export const sameMatter = (a, b) => {
  const loose = [a, b].find(i => LOOSE.has(low(i.project)));
  if (low(a.project) !== low(b.project) && !loose) return false;
  if (apart(longNumbers(a.question), longNumbers(b.question))) return false;
  const [x, y] = [subject(a.question), subject(b.question)].sort((p, q) => p.size - q.size);
  const shared = [...x].filter(w => y.has(w)).length;
  if (shared >= 2 && shared / x.size >= 0.6) return true;
  const other = loose === a ? b : a;
  return Boolean(shared && loose && a.due && b.due && !LOOSE.has(low(other.project)) && names(loose.question, other.project) && Math.abs(Date.parse(a.due) - Date.parse(b.due)) <= DAY);
};

// ── Until when ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The put-off project that keeps an item away. A fault in production that hurts people now passes, and what the owner brought back. */
export const holdOf = (item, putOff = [], now) =>
  putOff.find(p => p.until > now && belongs(item, p.project) && !(item.production && item.urgency === 'urgent') && !(item.woken?.at > p.at));
/** Until when an item stays away, or 0. */
export const awayUntil = (item, putOff, now) => Math.max(item.snoozedUntil > now ? item.snoozedUntil : 0, holdOf(item, putOff, now)?.until ?? 0);

// ── What may bring it back ───────────────────────────────────────────────────────────────────────────────────────────

const PLACES = /\b(?:staging|production)\b/gi;
const marks = text => [...new Set([...longNumbers(text), ...(text.match(PLACES) ?? []).map(low)])].sort().join();
const reworded = (before, after, least) => before === after || (marks(before) === marks(after) && likeness(before, after) >= least);
/**
 * Says what is really asked differently now, or null: another wording, a new commit, more background, a due day or an urgency are
 * no reason to come back before the time the owner chose.
 */
export const realChange = (before, after) => {
  if (before.kind !== after.kind) return after.kind === 'approval' ? 'It asks for your approval now' : 'Something else is asked of you now';
  if (!reworded(before.question, after.question, 0.6)) return `The question changed. Before: “${before.question}”`;
  if (after.kind !== 'approval') return null;
  const [was, is] = [before.covers ?? {}, after.covers ?? {}];
  if (low(was.target ?? 'production') !== low(is.target ?? 'production')) return `It is for ${is.target ?? 'production'} now`;
  if ((was.command ?? '') !== (is.command ?? '')) return 'Another command would run';
  if (!reworded(was.changes ?? '', is.changes ?? '', 0.5)) return 'What it changes is different now';
  return reworded(was.risk ?? '', is.risk ?? '', 0.5) ? null : 'The risk is different now';
};
