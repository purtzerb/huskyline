import {createHash} from 'node:crypto';
import {readFile, realpath, stat} from 'node:fs/promises';
import {basename, join, sep} from 'node:path';
import {askConnector} from './connector.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {maskOnce} from './mask.mjs';
import {rowsIn} from './posthog-watch.mjs';
import {flat} from './requests.mjs';
import {DATA_DIR, expand, realPlaces, SETTINGS} from './util.mjs';
import {clean} from './watch.mjs';

/**
 * Numbers for the pages of subjects. The lead describes a question in a few words of JSON, so a new one needs no new code: a SELECT to
 * PostHog, a tool of another connector that only reads, or a JSON file an agent writes. They are asked on a clock here and never when a
 * page opens, which draws what came last, with its age. No model is asked, so asking costs nothing. What could name a person is dropped
 * before anything is kept.
 */

const MINUTE = 60_000;
const DAY = 86_400_000;
const EVERY = {usual: 60, least: 15, most: 1440};
const MOST_ASKED = 6;
export const MOST_FIGURES = 5;
const MOST_DAYS = 30;
const MOST_FILE = 1024 * 1024;
const MOST_KEPT = 200_000;
const NAME = /^[a-z][a-z0-9]{0,20}$/i;
/** `{new.today.people}`, with its words for one and for more `{new.today.people|person|people}`, or with what stands there for nothing or none `{new.today.people?nobody|person|people}`. */
const PLACE = /\{([^{}|?]+)(?:\?([^{}|]*))?(?:\|([^{}|]*)\|([^{}|]*))?\}/g;
/** `[, {new.today.abroad} from abroad]` stands there only when there is something to say. */
const MAYBE = /\[([^[\]]*)\]/g;
/** What names or finds a person is not asked for. */
const ABOUT_SOMEBODY = /e-?mail|phone|\$ip\b|(?:first|last|full|user|nick)_?name|properties\.\$?name\b|address|latitude|longitude|postal|\bzip|birth/i;
/** Nor kept, when it comes all the same: addresses, long numbers and ids. */
const NAMES_SOMEBODY = /@|:\/\/|\d{7,}|(?:\d[ .-]?){10,}|[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{16,}/i;

const dayOf = at => new Date(at).toLocaleDateString('sv');
const isRows = value => Array.isArray(value);

/** What came, with text that is JSON itself opened and numbers as numbers, and without what could name a person. */
const opened = value => {
  if (typeof value === 'string') {
    if (/^\s*[[{]/.test(value)) {
      try {
        return opened(JSON.parse(value));
      } catch {} // It only looks like JSON.
    }
    if (/^\s*-?\d+(?:\.\d+)?\s*$/.test(value) && value.trim().length < 10) return Number(value);
    return value.length > 120 || (NAMES_SOMEBODY.test(value) && !/^\d{4}-\d\d-\d\d(?:[T ][\d:.]+(?:Z|[+-][\d:]+)?)?$/.test(value)) || maskOnce(value) !== value ? null : value;
  }
  if (isRows(value)) return value.map(opened);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, opened(v)]));
  return value;
};
const within = (value, path) => String(path ?? '').split('.').filter(Boolean).reduce((v, key) => v?.[key], value);

/** One place in an answer. Of rows: `first`, `last`, `count`, `sum`, `today`, `yesterday`, or the one that begins with that word. */
const found = (value, [key, ...rest], at, counted) => {
  if (key === undefined) return value;
  if (!isRows(value)) return value === null || typeof value !== 'object' ? undefined : found(Object.hasOwn(value, key) ? value[key] : undefined, rest, at, counted);
  if (key === 'count') return value.length;
  if (key === 'sum') return value.reduce((all, row) => all + (Number(found(row, rest, at)) || 0), 0);
  if (key === 'first' || key === 'last') return found(value.at(key === 'first' ? 0 : -1), rest, at);
  const day = key === 'today' ? dayOf(at) : key === 'yesterday' ? dayOf(at - DAY) : null;
  const row = value.find(r => (day ? String(Object.values(r ?? {})[0]).startsWith(day) : String(Object.values(r ?? {})[0]) === key));
  // To a question, a day nobody is counted on has no row. A file may only not be written yet.
  return row === undefined && day && counted ? 0 : found(row, rest, at);
};
const isNone = value => (typeof value !== 'number' || !value) && (typeof value !== 'string' || !value);
const written = value => (typeof value === 'number' ? value.toLocaleString('en-US', {maximumFractionDigits: 2}) : typeof value === 'string' && value ? value : '–');

const text = (value, name, most) => {
  const said = flat(value);
  if (!said) throw new Error(`Say "${name}"`);
  if (said.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
  if (maskOnce(said) !== said) throw new Error(`Leave codes and passwords out of "${name}"`);
  return said;
};
const calledOf = s => (s.file ? basename(s.file) : s.from.startsWith('posthog') ? 'PostHog' : s.from.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' '));
const keyOf = s => createHash('sha256').update(JSON.stringify(s)).digest('hex').slice(0, 16);

/** `connectors()` names those of omp that may be asked, `folders()` the places a file may be read from. */
export const createNumbers = ({folder = DATA_DIR, connectors = () => SETTINGS.numbersFrom ?? [], folders = () => [], asking = askConnector, now = Date.now} = {}) => {
  const file = join(folder, 'subject-numbers.json');
  let kept;
  const answers = async () => (kept ??= await readJsonFile(file, {}).catch(error => {
    // Only what was asked last is in it, and that comes again.
    console.error(`Numbers: ${error.message}`);
    return {};
  }));

  const source = ({from, query, project, tool, with: input = {}, file: path, rows, ...other}, name) => {
    if (Object.keys(other).length) throw new Error(`Not known in "${name}": ${Object.keys(other).join(', ')}`);
    if (path !== undefined) return {file: expand(String(path)), ...(rows && {rows: String(rows)})};
    if (!connectors().includes(from)) throw new Error(`"${name}" asks "from" one of: ${connectors().join(', ') || 'none yet'} ("numbersFrom" in config.json), or reads a "file"`);
    if (from.startsWith('posthog')) {
      const asked = String(query ?? '').trim();
      if (!/^SELECT\b/i.test(asked) || asked.includes(';') || asked.length > 4000) throw new Error(`"query" of "${name}" is one SELECT`);
      if (!Number.isInteger(project)) throw new Error(`"project" of "${name}" is the number of the PostHog project`);
      const personal = asked.match(ABOUT_SOMEBODY)?.[0];
      if (personal) throw new Error(`"${name}" asks for “${personal}”. Ask only for counts, nothing about single people`);
      return {from, project, query: asked};
    }
    if (!/^\w{3,80}$/.test(tool ?? '')) throw new Error(`"tool" of "${name}" is the name of one that only reads`);
    if (!input || typeof input !== 'object' || JSON.stringify(input).length > 4000 || maskOnce(JSON.stringify(input)) !== JSON.stringify(input)) throw new Error(`"with" of "${name}" is what the tool is given, without passwords`);
    return {from, tool, with: input, ...(rows && {rows: String(rows)})};
  };
  const places = (words, ask, name) => {
    for (const [, path] of words.matchAll(PLACE)) if (!Object.hasOwn(ask, path.split('.')[0].trim())) throw new Error(`"${name}" has {${path}}, but nothing in "ask" is called that`);
    return words;
  };

  const readFrom = async s => {
    if (s.file) {
      const real = await realpath(s.file).catch(() => {
        throw new Error('it is not there');
      });
      if (!(await realPlaces(folders())).some(p => real.startsWith(p + sep))) throw new Error('it is not in a folder of a project or a task');
      const {size, mtimeMs} = await stat(real);
      if (size > MOST_FILE) throw new Error('it is larger than 1 MB');
      let own;
      try {
        own = JSON.parse(await readFile(real, 'utf8'));
      } catch {
        throw new Error('it is no JSON');
      }
      const said = typeof own?.at === 'number' ? own.at : Date.parse(own?.at);
      return {value: own, at: Math.min(now(), said || mtimeMs)};
    }
    const called = calledOf(s);
    const answer = await asking(s.query ? {server: s.from, called, project: s.project, query: s.query} : {server: s.from, called, tool: s.tool, input: s.with});
    return {value: s.query ? rowsIn(answer) : answer, at: now()};
  };
  /** Its answer, as it may be kept. */
  const ask = async s => {
    try {
      const {value, at} = await readFrom(s);
      const answer = within(opened(value), s.rows);
      if (answer === null || typeof answer !== 'object') throw new Error(s.rows ? `it has no "${s.rows}"` : 'it gave no numbers');
      if (JSON.stringify(answer).length > MOST_KEPT) throw new Error('it answers too much. Ask for less');
      return {answer, at};
    } catch (error) {
      const signedOut = /\b40[13]\b|unauthori[sz]ed|authenticat|reauth|invalid_(?:grant|token)/i.test(error.message);
      throw new Error(signedOut ? 'omp is no longer signed in to it' : clean(error.message.match(/^message: (.+)$/m)?.[1] ?? error.message.split('\n')[0]).slice(0, 200));
    }
  };

  let looking = null;
  /** Asks what is due, one after the other, and forgets what nobody shows any more. */
  const look = blocks => (looking ??= (async () => {
    const all = await answers();
    const wanted = new Map();
    for (const b of blocks) for (const s of Object.values(b.ask)) wanted.set(keyOf(s), {s, every: Math.min(b.every * MINUTE, wanted.get(keyOf(s))?.every ?? Infinity)});
    let changed = false;
    for (const key of Object.keys(all)) if (!wanted.has(key)) changed = delete all[key];
    for (const [key, {s, every}] of wanted) {
      const before = all[key];
      const touched = s.file ? await stat(s.file).then(f => f.mtimeMs, () => null) : undefined;
      if (before && (s.file ? touched !== null && touched === before.touched : now() - before.triedAt < every)) continue;
      const tried = await ask(s).catch(error => ({answer: before?.answer, at: before?.at, problem: error.message}));
      if (s.file && tried.problem && tried.problem === before?.problem) continue;
      all[key] = {...tried, triedAt: now(), ...(s.file && {touched})};
      changed = true;
    }
    if (changed) await writePrivate(file, all);
  })().finally(() => (looking = null)));

  const daysOf = ({from, day, value, label}, given, s) => {
    // A file has them under "days".
    const list = isRows(given) ? given : given?.days;
    const rows = (isRows(list) ? list : []).map(r => [String(r?.[day]).slice(0, 10), Number(r?.[value])]).filter(([d, n]) => /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(n)).sort(([a], [b]) => a.localeCompare(b));
    if (!rows.length) return undefined;
    const by = new Map();
    for (const [d, n] of rows) by.set(d, (by.get(d) ?? 0) + n);
    const points = [];
    // A question counts until now, a file until its last day. At noon, so that no change of the clock skips a day.
    for (let at = Date.parse(`${rows[0][0]}T12:00`), end = s.query ? dayOf(now()) : rows.at(-1)[0]; dayOf(at) <= end; at += DAY) points.push({day: dayOf(at), value: by.get(dayOf(at)) ?? 0});
    return {label, points: points.slice(-MOST_DAYS)};
  };

  return {
    look,
    /** One question, asked now: what the lead looks at before it writes a sentence around it. */
    attempt: async given => ask(source(given, 'try')),
    /** What the lead wrote for a block, checked. */
    check: ({ask: asked, every = EVERY.usual, line, figures = [], days, compare}) => {
      const names = Object.keys(asked ?? {});
      if (!names.length || names.length > MOST_ASKED || !names.every(n => NAME.test(n))) throw new Error(`"ask" has a name for each question, ${MOST_ASKED} at most: {"new":{"from":"posthog","project":1,"query":"SELECT …"},"ad":{"file":"/path.json"}}`);
      const ask = Object.fromEntries(names.map(n => [n, source(asked[n] ?? {}, n)]));
      if (!Number.isInteger(every) || every < EVERY.least || every > EVERY.most) throw new Error(`"every" is in minutes, ${EVERY.least} to ${EVERY.most}`);
      const of = (from, name) => {
        if (!Object.hasOwn(ask, from ?? '')) throw new Error(`"${name}" says "from" which question it is`);
        return from;
      };
      const said = (value, name, most) => places(text(value, name, most), ask, name);
      const listed = (list, name) => {
        if (!isRows(list) || list.length > MOST_FIGURES) throw new Error(`Keep "${name}" to ${MOST_FIGURES}`);
        return list.map(f => ({label: text(f?.label, 'label', 30), value: said(f?.value, 'value', 120), ...(f.sub && {sub: said(f.sub, 'sub', 160)})}));
      };
      return {
        ask, every, line: said(line, 'line', 500), ...(compare && {compare: {label: text(compare.label, 'label', 60), rows: listed(compare.rows, 'compare')}}),
        figures: isRows(figures) ? listed(figures, 'figures')
          : {from: of(figures.from, 'figures'), label: text(figures.label, 'label', 40), value: text(figures.value, 'value', 40)},
        ...(days && {days: {from: of(days.from, 'days'), day: text(days.day ?? 'day', 'day', 40), value: text(days.value, 'value', 40), label: text(days.label, 'label', 60)}}),
      };
    },
    /** As its page shows it: from what came last, and nothing is asked. */
    draw: async ({ask: asked, line, figures, days, compare}) => {
      const all = await answers();
      const of = Object.fromEntries(Object.entries(asked).map(([name, s]) => [name, all[keyOf(s)]]));
      const problems = Object.entries(of).filter(([, a]) => a?.problem).map(([name, a]) => ({text: `${calledOf(asked[name])} gave no answer: ${a.problem}`, since: a.at ?? null}));
      const [there, waits] = [Object.values(of).filter(a => a?.answer), Object.values(of).some(a => !a)];
      if (!there.length) return {line: problems.length ? 'No numbers came yet' : 'The first numbers are on their way', figures: [], at: null, problems};
      const at = path => {
        const [name, ...rest] = path.trim().split('.').map(p => p.trim());
        return found(of[name]?.answer, rest, now(), Boolean(asked[name].query));
      };
      const say = words => words.replace(MAYBE, (_, part) => ([...part.matchAll(PLACE)].some(([, path]) => isNone(at(path))) ? '' : part)).replace(PLACE, (_, path, none, one, more) => {
        const value = at(path);
        if (none !== undefined && isNone(value)) return none;
        return one === undefined ? written(value) : `${written(value)} ${value === 1 ? one : more}`;
      });
      /** What says nothing is not there: three zeros beside each other tell nobody anything. */
      const those = list => list.map(f => ({label: f.label, value: say(f.value), ...(f.sub && say(f.sub) && {sub: say(f.sub)})})).filter(f => f.value);
      const top = () => (isRows(of[figures.from]?.answer) ? of[figures.from].answer : []).map(r => ({label: written(found(r, figures.label.split('.'))), n: Number(found(r, figures.value.split('.')))})).filter(r => r.label !== '–' && Number.isFinite(r.n)).sort((a, b) => b.n - a.n).slice(0, MOST_FIGURES).map(({label, n}) => ({label, value: written(n)}));
      const drawn = days && daysOf(days, of[days.from]?.answer, asked[days.from]);
      return {
        line: say(line), figures: isRows(figures) ? those(figures) : top(), ...(compare && those(compare.rows).length && {compare: {label: compare.label, rows: those(compare.rows)}}),
        ...(drawn && {days: drawn}), at: Math.min(...there.map(a => a.at)), ...(waits && {waits: true}), problems,
      };
    },
  };
};
