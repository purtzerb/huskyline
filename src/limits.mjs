import {readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {diskRoom} from './heavy-needs.mjs';
import {DATA_DIR, expand, HOME, run, runWhole, SETTINGS} from './util.mjs';

/**
 * How much of the disk agents' work may take, in GB. This only measures and tells: over a limit, the lead hears what is largest and
 * decides. `devices` are the names of the simulators and emulators agents made; the owner's own count towards nothing.
 */
export const LIMITS = {agents: 150, phones: 40, caches: 40, free: 150, ...SETTINGS.limits};
const GB = 1e9;
const FILE = 'limits.json';
/** Measuring reads every folder, so a few times a day is enough. */
export const MEASURE_EVERY = 6 * 3_600_000;

const inside = async (folder, wanted = () => true) => (await readdir(expand(folder), {withFileTypes: true}).catch(() => [])).filter(e => e.isDirectory() && wanted(e.name)).map(e => join(expand(folder), e.name));
/** GB by path. A clone counts as if it were whole, so this is the most it can be. */
const sizesOf = async paths => {
  if (!paths.length) return [];
  const {out} = await runWhole('/usr/bin/nice', ['-n', '19', '/usr/bin/du', '-skx', ...paths], {timeout: 1_800_000});
  return out.split('\n').filter(Boolean).map(line => ({path: line.slice(line.indexOf('\t') + 1), gb: parseInt(line, 10) * 1024 / GB}));
};

/** What counts towards each limit: the path of each thing to the name it is told by. */
const readThings = async () => {
  const ours = name => LIMITS.devices?.some(d => new RegExp(d).test(name));
  const jobs = (await Promise.all((SETTINGS.tidyBuilds ?? []).map(f => inside(f)))).flat();
  const listed = await run('/usr/bin/xcrun', ['simctl', 'list', 'devices', '-j'], {timeout: 60_000}).then(JSON.parse, () => ({devices: {}})); // no Xcode here
  const simulators = Object.values(listed.devices).flat().filter(d => ours(d.name)).map(d => [join(HOME, 'Library/Developer/CoreSimulator/Devices', d.udid), d.name]);
  const emulators = (await inside('~/.android/avd', name => name.endsWith('.avd') && ours(name.slice(0, -4)))).map(path => [path, basename(path, '.avd')]);
  const temporary = await inside(tmpdir(), name => /^(?:jest_|maestro_xctestrunner_)/.test(name));
  const caches = ['Library/Caches/Homebrew', 'Library/Caches/Yarn', 'Library/Caches/pip', 'Library/Caches/CocoaPods', 'Library/pnpm', '.npm/_cacache', '.gradle/caches'].map(p => join(HOME, p));
  return {agents: new Map(jobs.map(p => [p, basename(p)])), phones: new Map([...simulators, ...emulators]), caches: new Map([...caches, ...temporary].map(p => [p, p.replace(`${HOME}/`, '')]))};
};

const round = n => Math.round(n * 10) / 10;

/** Measures all three, and what is free, unless that was done a short while ago. */
export const measure = async ({folder = DATA_DIR, limits = LIMITS, things = readThings, sizes = sizesOf, disk = diskRoom, now = Date.now()} = {}) => {
  const before = await readShares(folder);
  if (before && now - before.at < MEASURE_EVERY) return before;
  const state = {at: now, limits, largest: {}};
  for (const [name, named] of Object.entries(await things())) {
    const found = (await sizes([...named.keys()])).toSorted((a, b) => b.gb - a.gb);
    state[name] = round(found.reduce((sum, f) => sum + f.gb, 0));
    state.largest[name] = found.slice(0, 5).map(f => `${named.get(f.path)} ${round(f.gb)} GB`);
  }
  // What macOS can free when it is needed counts too: that is what the snapshots hold.
  const {now: free, room} = await disk();
  await writePrivate(join(folder, FILE), Object.assign(state, {free: free === null ? null : round(free), short: room !== null && room < limits.free}));
  return state;
};

export const readShares = (folder = DATA_DIR) => readJsonFile(join(folder, FILE), null).catch(() => null);

/** The lines for the Machine page. */
export const limitLines = state => (state ? [['agents', 'Agents’ work'], ['phones', 'Test phones of agents'], ['caches', 'Caches']] : [])
  .map(([key, name]) => ({key, name, used: state[key], limit: state.limits[key], over: state[key] > state.limits[key]}));

/** What the lead hears. */
export const limitProblems = state => !state ? [] : [
  ...limitLines(state).filter(l => l.over).map(l => ({key: l.key, text: `${l.name} take up to ${l.used} GB, and the limit is ${l.limit}`, action: `Nothing is deleted by itself. Largest: ${state.largest[l.key].join(', ')}`})),
  ...(state.short ? [{key: 'free', text: `Less than ${state.limits.free} GB of the disk can be freed, and so much agents should leave (${state.free} GB are free now)`, action: 'Start nothing that takes much room, and see what grew'}] : []),
];
