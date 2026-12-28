import {mkdir} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {createLogins, withDatabase} from './data-logins.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {askProgram} from './offers.mjs';
import {appStore, playStore} from './stores.mjs';
import {DATA_DIR, git, loadConfig} from './util.mjs';
import {clean} from './watch.mjs';

/**
 * What says how far something really is and does not lie in git: the switches, the stores, which versions people run, and the oldest one the
 * server lets in. Each is read by itself every few minutes, with the time it was last read. It is never passed on as if it were still so: `get` says
 * whether it still counts.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FILE = 'evidence.json';
/** Older than this, nobody may call it the state. */
export const COUNTS_FOR = 60 * MINUTE;
const EVERY = {switches: 5 * MINUTE, apple: 10 * MINUTE, play: 10 * MINUTE, people: 30 * MINUTE, minimum: 30 * MINUTE, mine: 30 * MINUTE};
/** The database itself ends a question after this long. */
const MOST_IN_DATABASE = 8_000;
/** Whoever has not answered by then counts as not readable, and holds up nobody. */
const PATIENCE = 45_000;
/** Whether something of then is at most so old. A clock that was put back makes it neither new nor known. */
export const within = (at, most, now) => at !== undefined && at !== null && now - at >= 0 && now - at < most;
/** People count as active for this long after they last opened the app. */
export const ACTIVE_DAYS = 14;

const production = work => createLogins().open('read').then(uri => withDatabase(uri, 'production', work, {quick: true}));

/** The switches a file names, each with what it is for. */
export const switchesIn = code => new Map([...code.matchAll(/^ {2}(\w+):\s*(["'])((?:(?!\2)[^\n\\]|\\.)*)\2,/gm)].map(m => [m[1], m[3].replace(/\\(.)/g, '$1')]));

/**
 * Every switch of a project as it stands in production: {key: {on, at, about, only}}. One without a row is off, unless the settings say otherwise
 * (`onWithout`). `only`: how many single accounts or places it is on for while it is off for the rest.
 */
export const readSwitches = async (area, {code = (repo, ref, file) => git(repo, ['show', `${ref}:${file}`]), rows = collection => production(db => db.collection(collection).find({}, {projection: {key: 1, enabled: 1, audience: 1, updatedAt: 1, userOverrides: 1, locationOverrides: 1}, maxTimeMS: MOST_IN_DATABASE}).toArray())} = {}) => {
  const {repo, file, collection = 'featureflags', onWithout = []} = area.switches;
  const branch = area.branches.find(b => basename(b.repo) === repo);
  const [text, found] = await Promise.all([code(branch.repo, branch.live, file), rows(collection)]);
  const byKey = new Map(found.map(r => [r.key, r]));
  const named = switchesIn(text);
  // One that is on and no longer in the code is a fixed part by now.
  const fixed = found.filter(r => r.key && !named.has(r.key) && r.enabled === true && r.audience !== 'admins').map(r => [r.key, {on: true, was: true, at: r.updatedAt ? new Date(r.updatedAt).getTime() : null}]);
  return Object.fromEntries([...fixed, ...[...named].map(([key, about]) => {
    const r = byKey.get(key);
    const on = r ? r.enabled === true && r.audience !== 'admins' : onWithout.includes(key);
    const only = on || !r ? 0 : [...(r.userOverrides ?? []), ...(r.locationOverrides ?? [])].filter(o => o.value === true).length;
    return [key, {on, row: Boolean(r), about, at: r?.updatedAt ? new Date(r.updatedAt).getTime() : null, ...(only && {only}), ...(r?.enabled === true && r.audience === 'admins' && {team: true})}];
  })]);
};

/** How many people opened the app lately, by phone and version: {ios: {'1.2.0': 3, '': 1}}. Counts only; nobody is named. */
export const readPeople = async ({people: {versions}}, {now = Date.now, count = (collection, steps) => production(db => db.collection(collection).aggregate(steps, {maxTimeMS: MOST_IN_DATABASE}).toArray())} = {}) => {
  const {collection, platform, version, active, not = {}} = versions;
  const rows = await count(collection, [
    {$match: {[active]: {$gte: new Date(now() - ACTIVE_DAYS * DAY)}, [platform]: {$in: ['ios', 'android']}, ...Object.fromEntries(Object.entries(not).map(([k, v]) => [k, {$ne: v}]))}},
    {$group: {_id: {platform: `$${platform}`, version: `$${version}`}, n: {$sum: 1}}},
  ]);
  const all = {ios: {}, android: {}};
  for (const {_id, n} of rows) all[_id.platform][_id.version ?? ''] = n;
  return all;
};

/** The version on the owner's own phone, when the settings say which account is theirs: {platform, version}. */
export const readMine = async ({people: {versions}}, {count = (collection, steps) => production(db => db.collection(collection).aggregate(steps, {maxTimeMS: MOST_IN_DATABASE}).toArray())} = {}) => {
  const {collection, platform, version, active, mine} = versions;
  const [row] = await count(collection, [{$match: mine}, {$sort: {[active]: -1}}, {$limit: 1}, {$project: {_id: 0, platform: `$${platform}`, version: `$${version}`}}]);
  return {platform: row?.platform ?? null, version: row?.version ?? null};
};

/** The oldest versions the live server lets in: {ios, android, js}. Only a program that may ask the server knows. */
export const readMinimum = async ({minimum}, {ask = askProgram} = {}) => {
  const text = await ask(minimum);
  const {ios, android, js} = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  if (![ios, android].every(v => /^\d+(?:\.\d+)*$/.test(v))) throw new Error('The server did not say its oldest version');
  return {ios, android, js: Number(js) || 0};
};

const READERS = {
  switches: {has: a => a.switches, read: readSwitches}, apple: {has: a => a.stores?.apple, read: a => appStore(a.stores.apple)}, play: {has: a => a.stores?.play, read: a => playStore(a.stores.play)},
  people: {has: a => a.people?.versions, read: readPeople}, mine: {has: a => a.people?.versions?.mine, read: readMine}, minimum: {has: a => a.minimum, read: readMinimum},
};

/** The kinds of things that are read. */
export const KINDS_READ = Object.keys(READERS);

export const createEvidence = ({folder = DATA_DIR, areas = loadConfig, readers = {}, now = Date.now, patience = PATIENCE} = {}) => {
  const file = join(folder, FILE);
  const all = Object.fromEntries(Object.entries(READERS).map(([kind, r]) => [kind, {...r, ...(readers[kind] && {read: readers[kind]})}]));
  let known = null;
  const load = async () => (known ??= await readJsonFile(file, {}).catch(() => ({})));
  let saving = Promise.resolve();
  const save = () => (saving = saving.catch(() => {}).then(async () => {
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writePrivate(file, known);
  }));
  /** What is being read, each by itself: one that hangs is given up, and the others go on. */
  const reading = new Map();

  const readOne = async (key, area, kind, read) => {
    const triedAt = now();
    const began = performance.now();
    let late;
    try {
      const value = await Promise.race([read(area), new Promise((_, fail) => (late = setTimeout(() => fail(new Error(`No answer within ${Math.round(patience / 1000)} seconds`)), patience)))]);
      if (kind === 'switches') {
        // On for everybody, and then taken out of the code: it stays on, as nothing asks for it any more.
        for (const [k, s] of Object.entries(known[key]?.value ?? {})) if (s.on && !value[k]) value[k] = {...s, was: true};
      }
      known[key] = {value, at: triedAt, triedAt, took: Math.round(performance.now() - began)};
    } catch (error) {
      // What was read before stays, for "not checked since"; it no longer counts.
      const problem = clean(error.message);
      // Said when it begins or changes, not at every reading for as long as it lasts.
      if (known[key]?.problem !== problem) console.error(`States: ${key.replace(':', ', ')} could not be read: ${problem}`);
      known[key] = {...known[key], triedAt, problem};
    } finally {
      clearTimeout(late);
    }
    await save();
  };
  const refresh = async ({force = false} = {}) => {
    await load();
    await Promise.all(areas().flatMap(area => Object.entries(all).filter(([, r]) => r.has(area)).map(([kind, r]) => {
      const key = `${area.name}:${kind}`;
      if (!reading.has(key) && (force || !within(known[key]?.triedAt, EVERY[kind], now()))) reading.set(key, readOne(key, area, kind, r.read).finally(() => reading.delete(key)));
      return reading.get(key);
    })));
  };

  return {
    load, refresh,
    /** {value, at, counts} of one kind, or null when this project has no such thing. `value` only when it still counts. */
    get: (area, kind) => {
      if (!all[kind]?.has(area)) return null;
      const {value, at, problem, took} = known?.[`${area.name}:${kind}`] ?? {};
      const counts = !problem && within(at, COUNTS_FOR, now());
      return {counts, at: at ?? null, ...(took !== undefined && {took}), ...(counts && {value}), ...(problem && {problem})};
    },
  };
};
