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
