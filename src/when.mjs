/** The time somebody means: "last month", "in spring 2027", "March", "2026-11-03", "two weeks ago". */

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const SEASONS = {spring: 2, summer: 5, fall: 8, autumn: 8, winter: 11};
const NUMBERS = {a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6};
const PATTERN = new RegExp([
  String.raw`(?<day>\d{4}-\d{2}-\d{2})`, String.raw`(?<ym>\d{4}-\d{2})(?!\d)`, String.raw`(?<near>today|yesterday)`,
  String.raw`(?<which>last|this|past)\s+(?<unit>week|month|year)`, String.raw`(?<count>\d+|a|one|two|three|four|five|six)\s+(?<ago>day|week|month|year)s?\s+ago`,
  String.raw`(?<seen>last|this)?\s*(?<season>${Object.keys(SEASONS).join('|')})(?:\s+(?:of\s+)?(?<sy>20\d\d))?`,
  String.raw`(?<seenMonth>last\s+)?(?<month>${MONTHS.map(m => (m === 'may' ? String.raw`(?:(?<=\bin\s)may|may(?=\s+20\d\d))` : m)).join('|')})(?:\s+(?:of\s+)?(?<my>20\d\d))?`,
  String.raw`(?<year>20\d\d)`,
].map(p => `(?:${p})`).join('|').replace(/^/, String.raw`\b(?:`).replace(/$/, String.raw`)\b`), 'i');

const from = (y, m = 0, d = 1) => new Date(y, m, d).getTime();

/** `{since, until, said, rest}` for the first time named in a text, where `rest` is the text without it, or null. */
export const periodIn = (text, now = Date.now()) => {
  const found = text.match(PATTERN);
  if (!found) return null;
  const g = found.groups;
  const today = new Date(now);
  const [y, m, d] = [today.getFullYear(), today.getMonth(), today.getDate()];
  const [since, until] = (() => {
    if (g.day) {
      const [a, b, c] = g.day.split('-').map(Number);
      return [from(a, b - 1, c), from(a, b - 1, c + 1)];
    }
    if (g.ym) {
      const [a, b] = g.ym.split('-').map(Number);
      return [from(a, b - 1), from(a, b)];
    }
    if (g.near) return /yes/i.test(g.near) ? [from(y, m, d - 1), from(y, m, d)] : [from(y, m, d), from(y, m, d + 1)];
    if (g.which) {
      const back = /this/i.test(g.which) ? 0 : 1;
      const unit = g.unit.toLowerCase();
      if (unit === 'year') return [from(y - back), from(y - back + 1)];
      if (unit === 'month') return [from(y, m - back), from(y, m - back + 1)];
      const monday = d - ((today.getDay() + 6) % 7);
      return [from(y, m, monday - 7 * back), from(y, m, monday - 7 * back + 7)];
    }
    if (g.count) {
      const n = Number(g.count) || NUMBERS[g.count.toLowerCase()];
      const unit = g.ago.toLowerCase();
      // Nobody means the exact day, so what lies around it counts too.
      if (unit === 'day') return [from(y, m, d - n - 1), from(y, m, d - n + 2)];
      if (unit === 'week') return [from(y, m, d - 7 * n - 5), from(y, m, d - 7 * n + 6)];
      if (unit === 'month') return [from(y, m - n), from(y, m - n + 1)];
      return [from(y - n), from(y - n + 1)];
    }
    // Without a year, the latest one that has begun.
    const latest = (month, length, year) => {
      const start = year ? Number(year) : from(y, month) > now ? y - 1 : y;
      return [from(start, month), from(start, month + length)];
    };
    if (g.season) return latest(SEASONS[g.season.toLowerCase()], 3, g.sy);
    if (g.month) return latest(MONTHS.indexOf(g.month.toLowerCase()), 1, g.my);
    return [from(Number(g.year)), from(Number(g.year) + 1)];
  })();
  const rest = `${text.slice(0, found.index).replace(/\b(?:in|on|during|since|from|about)\s*$/i, '')} ${text.slice(found.index + found[0].length)}`.replace(/\s+/g, ' ').trim();
  return {since, until, said: found[0].trim(), rest};
};

/** There is no February 30. */
const isDay = day => {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.getMonth() === m - 1 && date.getDate() === d;
};

/**
 * One moment, in milliseconds: "2026-12-25T00:30" where the owner is, the same with a zone exactly, or a day or period in words,
 * which means its beginning, and with `end` its last moment.
 */
export const momentOf = (value, {end = false, now = Date.now()} = {}) => {
  const text = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text)) {
    const at = Date.parse(text.replace(' ', 'T'));
    if (Number.isFinite(at) && isDay(text.slice(0, 10))) return at;
  } else {
    const period = periodIn(text, now);
    // The whole of it has to be a time.
    if (period && !period.rest && (!/^\d{4}-\d{2}-\d{2}$/.test(text) || isDay(text))) return end ? period.until - 1 : period.since;
  }
  throw new Error('Say when, like "2026-12-25T00:30", "2026-12-25", "yesterday" or "last month"');
};

const SHORT = MONTHS.map(m => m.slice(0, 3)).join('|');
const DATES = new RegExp(String.raw`\b(\d{4})-(\d{2})-(\d{2})\b|\b(${SHORT})(?:[a-z]*)\.? ?(\d{1,2})(?:st|nd|rd|th)?\b(?:,? (20\d\d))?`, 'gi');
/** The latest day a text names that is not after `now`, or null: how old the text says it is, whatever its file says. */
export const latestDay = (text, now = Date.now()) => {
  let last = null;
  for (const [, y, m, d, month, day, year] of text.matchAll(DATES)) {
    const at = y ? from(Number(y), Number(m) - 1, Number(d)) : (() => {
      const index = MONTHS.findIndex(x => x.startsWith(month.toLowerCase()));
      const own = Number(year) || new Date(now).getFullYear();
      const that = from(own, index, Number(day));
      return !year && that > now ? from(own - 1, index, Number(day)) : that;
    })();
    if (Number.isFinite(at) && at <= now && at > (last ?? 0)) last = at;
  }
  return last;
};

const ANY_FORM = MONTHS.map(m => (m === 'september' ? 'sept?(?:ember)?' : m === 'may' ? 'may' : `${m.slice(0, 3)}(?:${m.slice(3)})?`));
const MONTH = `(?<month>${ANY_FORM.join('|')})\\b\\.?`;
const ABOUT_DAY = new RegExp(`\\b(?:${MONTH}\\s+(?<day>\\d{1,2})(?:st|nd|rd|th)?\\b(?!:))`, 'i');
const ABOUT_PART = new RegExp(`\\b(?<part>early|mid|middle of|late|end of|beginning of|start of|in|since|during|around)[\\s-]+${MONTH}`, 'i');
const PARTS = {early: [1, 12], 'beginning of': [1, 12], 'start of': [1, 12], mid: [9, 23], 'middle of': [9, 23], late: [19, 32], 'end of': [19, 32]};
/** The days somebody remembers only about, as in "dec 11", "mid dec" or "around thanksgiving": {since, until}, a few days wider on both sides. */
export const aboutWhen = (text, now = Date.now()) => {
  const wide = (y, m, first, last) => ({since: from(y, m, first - 4), until: from(y, m, last + 5)});
  const monthOf = name => MONTHS.findIndex(m => m.startsWith(name.toLowerCase().slice(0, 3)));
  const year = new Date(now).getFullYear();
  const latest = (m, d) => (from(year, m, d) > now ? year - 1 : year);
  const day = text.match(ABOUT_DAY)?.groups;
  if (day && day.day >= 1 && day.day <= 31) {
    const m = monthOf(day.month);
    return wide(latest(m, Number(day.day)), m, Number(day.day), Number(day.day));
  }
  const part = text.match(ABOUT_PART)?.groups;
  if (part) {
    const m = monthOf(part.month);
    const [first, last] = PARTS[part.part.toLowerCase()] ?? [1, 31];
    return wide(latest(m, first), m, first, last);
  }
  // The fourth Thursday of November.
  if (/\bthanksgiving\b/i.test(text)) for (const y of [year, year - 1]) {
    const d = 22 + ((4 - new Date(y, 10, 22).getDay() + 7) % 7);
    if (from(y, 10, d) <= now) return wide(y, 10, d, d);
  }
  if (/\b(?:christmas|xmas)\b/i.test(text)) return wide(latest(11, 25), 11, 25, 25);
  const named = periodIn(text, now);
  return named && {since: named.since - 4 * 86_400_000, until: named.until + 4 * 86_400_000};
};
