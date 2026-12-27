import {git} from './util.mjs';

/** What git knows of releases: the tags that name them, how a live branch moved, and what lies between two of them. */

const DAY = 86_400_000;
const lines = text => text.split('\n').filter(Boolean).map(l => l.split('\x1f'));
/** A field of a release tag, which stands on a line of its own. */
const field = (body, name) => body.match(new RegExp(`^${name}: (.*)$`, 'm'))?.[1];

/** A tag is made once all is checked; the time in its name is when the version it stands for was made, and errors may begin there. */
export const startOf = tag => {
  const [, y, m, d, hour, minute] = tag.name.match(/(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})$/) ?? [];
  const named = y ? Date.UTC(y, m - 1, d, hour, minute) : NaN;
  return named < tag.at && tag.at - named < DAY / 4 ? named : tag.at;
};

export const log = async (repo, range, paths) => lines(await git(repo, ['log', '--no-merges', '-500', '--format=%h%x1f%ct%x1f%s', ...range, ...(paths ? ['--', ...paths] : [])])).map(([id, at, subject]) => ({id, at: Number(at) * 1000, subject}));

const between = new Map();
/** The changes between two releases, which never change any more. `from` null: only the last one. */
export const changes = (repo, from, to, paths) => {
  const key = [repo, from, to, ...(paths ?? [])].join('\n');
  if (!between.has(key)) {
    const read = log(repo, from ? [`${from}..${to}`] : ['-1', to], paths);
    between.set(key, read);
    read.catch(() => between.delete(key));
    if (between.size > 2000) between.delete(between.keys().next().value);
  }
  return between.get(key);
};

export const tagsOf = async (repo, prefix, most = 60) =>
  (await git(repo, ['for-each-ref', '--sort=-creatordate', `--count=${most}`, '--format=%(refname:short)%1f%(creatordate:unix)%1f%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)%1f%(contents)%1e', `refs/tags/${prefix}${prefix.endsWith('/') ? '' : '*'}`])).split('\x1e').map(l => l.trim()).filter(Boolean).map(l => {
    const [name, at, id, body] = l.split('\x1f');
    return {name, at: Number(at) * 1000, id, body, message: field(body, 'message'), commit: body.match(/^commit: ([0-9a-f]{40})$/m)?.[1]};
  });

/**
 * How a branch of the server moved, the newest first: {ref, at, heard, before}. `heard` is when this Mac learned of it. One
 * that was fetched moved some time before that: when the commit was made there, but not before the move before.
 */
export const movesOf = async (repo, ref, most = 200) => {
  const all = lines(await git(repo, ['reflog', 'show', `-${most}`, '--date=unix', '--format=%H%x1f%gd%x1f%gs%x1f%ct', ref]).catch(() => ''))
    .map(([id, when, how, made]) => ({ref: id, heard: Number(when.match(/@\{(\d+)\}/)?.[1]) * 1000, fetched: how.startsWith('fetch'), forced: /forced-update/.test(how), made: Number(made) * 1000}));
  return all.map((m, i) => ({
    ref: m.ref, heard: m.heard, forced: m.forced, at: m.fetched ? Math.min(m.heard, Math.max(m.made, all[i + 1]?.heard ?? 0)) : m.heard, ...(all[i + 1] && {before: {ref: all[i + 1].ref, at: all[i + 1].heard}}),
  }));
};

export const contains = (repo, ref, commit) => git(repo, ['merge-base', '--is-ancestor', commit, ref]).then(() => true, () => false);
export const commitOf = (repo, ref) => git(repo, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).then(id => id.trim() || null, () => null);

/** A page with the changes, where the repo has one. */
export const compareLink = async (repo, from, to) => {
  const [, host, path] = (await git(repo, ['remote', 'get-url', 'origin']).catch(() => '')).trim().match(/(git(?:hub|lab)\.com)[:/](.+?)(?:\.git)?$/) ?? [];
  if (!host) return null;
  const [a, b] = await Promise.all([from && commitOf(repo, from), commitOf(repo, to)]);
  if (!b) return null;
  const base = `https://${host}/${path}${host === 'gitlab.com' ? '/-' : ''}`;
  return a ? `${base}/compare/${a.slice(0, 12)}...${b.slice(0, 12)}` : `${base}/commit/${b}`;
};
