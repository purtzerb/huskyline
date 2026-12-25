import {createReadStream} from 'node:fs';
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {expand, HOME, inBatches, loadConfig, SETTINGS} from './util.mjs';

/** The folder names omp and Claude Code give the chats of a path. */
const namesOf = (path, home) => [path.replace(/[^A-Za-z0-9]/g, '-'), ...(path.startsWith(`${home}/`) ? [path.slice(home.length).replaceAll('/', '-')] : [])];

const LINES = 40;
/** Where a chat was held, as it says itself near its beginning. */
const heldIn = async file => {
  let n = 0;
  for await (const line of createInterface({input: createReadStream(file), crlfDelay: Infinity})) {
    const cwd = line.match(/"cwd":("(?:[^"\\]|\\.)*")/)?.[1];
    if (cwd) return JSON.parse(cwd);
    if (++n === LINES) return null;
  }
  return null;
};

/** A chat stays where it was held, so each is asked only until it says so. */
const known = new Map();
const placeOf = async file => {
  const held = known.get(file) ?? (await heldIn(file));
  if (held) known.set(file, held);
  return held;
};

/**
 * The folders in `base` that may hold chats of the projects, each with its chats that do. Private folders hold chats too,
 * which nobody asked to be read, so a path has to be a project's own or lie in it. A folder's name does not tell `garden/app`
 * from `garden-app`, and both may share one, so each chat says itself where it was held. `also` are further paths.
 * `memory.chats` in the settings names words that are enough, `words` more of them, and `memory.notChats` words that rule a
 * folder out.
 */
const look = async (base, {areas = loadConfig(), also = [], words = [], home = HOME} = {}) => {
  const {chats = [], notChats = []} = SETTINGS.memory ?? {};
  const paths = [...areas.flatMap(a => [...(a.folders ?? []), ...(a.repos ?? []), ...(a.extraRepos ?? []), a.tasks]), ...also].filter(Boolean).map(expand);
  const names = paths.flatMap(p => namesOf(p, home));
  const has = (folder, list) => list.some(w => folder.toLowerCase().includes(w.toLowerCase()));
  const found = [];
  for (const folder of await readdir(base).catch(() => [])) {
    if (has(folder, notChats)) continue;
    const byWord = has(folder, [...chats, ...words]);
    if (!byWord && !names.some(n => folder === n || folder.startsWith(`${n}-`))) continue;
    const files = (await readdir(join(base, folder)).catch(() => [])).filter(n => n.endsWith('.jsonl')).map(n => join(base, folder, n));
    const own = byWord ? files : (await inBatches(files, 32, async file => ({file, cwd: await placeOf(file)}))).filter(({cwd}) => cwd && paths.some(p => cwd === p || cwd.startsWith(`${p}/`))).map(f => f.file);
    found.push({folder, own, whole: byWord || (files.length > 0 && own.length === files.length)});
  }
  return found;
};

/** The files of the chats that were held in a project. */
export const projectChats = async (base, given) => (await look(base, given)).flatMap(f => f.own);
/** The folders where every chat was, for what lies beside the chats and belongs to none of them. */
export const projectFolders = async (base, given) => (await look(base, given)).filter(f => f.whole).map(f => f.folder);
