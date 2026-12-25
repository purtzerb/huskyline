import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {expand, git, PRIVATE} from './util.mjs';

/** The project map the lead chat loads, and what each document it was written from looked like at the time. */
const MAP = join(PRIVATE, 'lead/projects.md');
const SOURCES = join(PRIVATE, 'lead/map-sources.json');

/**
 * A repo's file or folder is read from its live branch on the server as last fetched (the daily cleanup fetches), so switching
 * branches or half-done edits are not changes. Anything outside git is read as it is. Null when it is not there.
 */
/** The branch that says what is live for the repo a path is in: the configured live branch, else the server's main one. */
export const liveRef = (areas, path) =>
  areas.flatMap(a => a.branches ?? []).find(b => path === b.repo || path.startsWith(`${b.repo}/`))?.live ?? 'origin/HEAD';

export const fingerprint = async (path, ref = 'origin/HEAD') => {
  const tracked = await git(dirname(path), ['rev-parse', '--verify', '--quiet', `${ref}:./${basename(path)}`]).catch(() => '');
  if (tracked) return tracked.trim();
  return readFile(path).then(content => createHash('sha1').update(content).digest('hex'), () => null);
};

const readSources = async (file, areas) => Promise.all(
  Object.entries(JSON.parse(await readFile(file, 'utf8'))).map(async ([source, seen]) => ({source, seen, is: await fingerprint(expand(source), liveRef(areas, expand(source)))})),
);

/** What the lead has to look at again: sources that changed or went away, and repos the map does not name. */
export const checkMap = async (areas, {map = MAP, sources = SOURCES} = {}) => {
  const [text, read] = await Promise.all([readFile(map, 'utf8'), readSources(sources, areas)]);
  return {
    changed: read.filter(s => s.is !== s.seen).map(({source, is}) => ({source, change: is ? 'changed' : 'gone', is})),
    unmapped: areas.flatMap(a => [...a.repos, ...a.extraRepos]).map(repo => basename(repo)).filter(name => !text.includes(`\`${name}\``)),
  };
};
