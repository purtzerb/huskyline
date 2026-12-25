import {createHash} from 'node:crypto';
import {mkdir, readFile, realpath, rename, writeFile} from 'node:fs/promises';
import {join, relative, resolve, sep} from 'node:path';
import {mask} from './mask.mjs';
import {DATA_DIR, git} from './util.mjs';

/** What must never be read for the map. */
export const SECRET_PLACE = /(^|\/)(\.env[^/]*|creds[^/]*|[^/]*(secret|credential|password)[^/]*|id_(rsa|ed25519)[^/]*|[^/]*\.(pem|key|p8|p12|jks|keystore|jsonl)|\.claude\.json|\.netrc|\.pgpass|\.npmrc|\.[a-z]*_history|[^/]*INFRASTRUCTURE_OVERVIEW[^/]*)$|(^|\/)(certs|\.ssh|\.aws|\.docker|\.gnupg|dumps|security-review)(\/|$)/i;

// Code and runbooks name secrets without holding them: `${TOKEN}`, `process.env.KEY`, `<key>`, `api_key: POSTHOG_API_KEY`,
// or a table that describes `X_SECRET` in words. Only for documents that are read, never for what goes into the map.
const NAMED = /\$\{\{[^}\n]{0,80}\}\}|\$\{[^}\n]{0,80}\}|\$[A-Z_][A-Z0-9_]*\b|\b(?:process\.)?env\.[A-Z0-9_]+|<[A-Za-z][\w .-]{0,40}>|(?<=[:=][ \t]*["'`]?)[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b(?![ \t]*[:=])/g;
export const secretIn = text => {
  const bare = text.replace(NAMED, 'x').replace(/[`"']?\bBearer x\b[`"']?/g, 'x').replace(/(\||\bis\b)([ \t]*)[A-Z]?[a-z]+(?=[ \t,.;)|]|$)/gm, '$1$2x');
  return mask(bare) !== bare;
};

/** What a line of the map must not hold: secrets, logins, and whatever helps find or enter a machine or reach a person. */
const PRIVATE = [
  /\b(?!(?:127\.0\.0\.1|0\.0\.0\.0)\b)(?:\d{1,3}\.){3}\d{1,3}\b/,
  /\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){3,7}\b|\b[0-9a-f]{1,4}::[0-9a-f]{1,4}\b/i,
  /[\w.+-]+@[\w-]+\.[a-z]{2,}(?![\w:/])|\bssh\s+(?:-\w+\s+\S+\s+)*[\w.-]+@/i,
  /\bport\s+\d{2,5}\b|[a-z\]]:\d{4,5}\b|\s-p\s*\d{2,5}\b/i,
  /\+\d[\d ().-]{7,}\d|\(\d{3}\)\s?\d{3}-\d{4}|\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/,
  /\b(password|passwd|passcode|pwd|credentials?)\b\s*(is\b|[:=])|\blog[- ]?in\b[^|\n]{0,20}:|[\w.-]+ \/ (?=[a-z]*\d)[a-z\d!#$%^&*]{8,}/i,
];
export const leaks = text => mask(text) !== text || PRIVATE.some(p => p.test(text));

const MOST = 200_000;
const MOST_FILES = 20;
const real = path => realpath(path).catch(() => resolve(path));

/**
 * The files at `path` as committed on the live branch of one of the configured repos (`refOf` names it): the only text the
 * nightly run takes as evidence. Null when it is anywhere else, or not committed there.
 */
export const committed = async (repos, path, refOf = () => 'origin/HEAD') => {
  const target = await real(path);
  for (const repo of repos.toSorted((a, b) => b.length - a.length)) {
    const top = await real(repo);
    if (target !== top && !target.startsWith(`${top}${sep}`)) continue;
    const under = relative(top, target) || '.';
    const ref = refOf(repo);
    // With -z, names that are not plain ASCII come as they are instead of quoted.
    const names = (await git(repo, ['ls-tree', '-r', '-z', '--name-only', ref, '--', under]).catch(() => '')).split('\0').filter(Boolean);
    if (!names.length) return null;
    const files = await Promise.all(names.filter(n => !SECRET_PLACE.test(n)).slice(0, MOST_FILES).map(async name => ({path: join(repo, name), text: await git(repo, ['show', `${ref}:${name}`])})));
    return files.filter(f => f.text.length <= MOST);
  }
  return null;
};

const fingerprint = text => createHash('sha256').update(text).digest('hex');

/** `listed`: documents held back, each as it was then. `allowed`: false alarms, the same way. */
const file = folder => join(folder, 'map/withheld.json');
export const readWithheld = async (folder = DATA_DIR) => {
  try {
    return {listed: {}, allowed: {}, ...JSON.parse(await readFile(file(folder), 'utf8'))};
  } catch (error) {
    if (error.code === 'ENOENT') return {listed: {}, allowed: {}};
    throw error;
  }
};

let writing = Promise.resolve();
const change = (folder, work) => {
  const next = writing.then(async () => {
    const kept = await readWithheld(folder);
    if (work(kept) === false) return;
    await mkdir(join(folder, 'map'), {recursive: true, mode: 0o700});
    await writeFile(`${file(folder)}.tmp`, JSON.stringify(kept, null, 1), {mode: 0o600});
    await rename(`${file(folder)}.tmp`, file(folder));
  });
  writing = next.catch(() => {});
  return next;
};

/**
 * Whether a document may be handed to the agent. One that looks like it holds a secret is not, not even masked, unless
 * this very text was allowed as a false alarm. It is listed for the lead whenever it is held back with a new text.
 */
export const handOut = async ({path, text}, {folder = DATA_DIR, now = Date.now()} = {}) => {
  const id = fingerprint(text);
  if (!secretIn(text) || (await readWithheld(folder)).allowed[path] === id) return true;
  await change(folder, kept => {
    if (kept.listed[path]?.id === id) return false;
    kept.listed[path] = {id, at: now};
    delete kept.allowed[path];
  });
  return false;
};

/** For one false alarm, and only the text that was held back: a document that has changed since is listed again first. */
export const allowDocument = async (path, {folder = DATA_DIR, repos, refOf}) => {
  const listed = (await readWithheld(folder)).listed[path];
  if (!listed) throw new Error('Only a document that was held back can be allowed; `map` lists them by path');
  const [now] = (await committed(repos, path, refOf)) ?? [];
  if (!now || fingerprint(now.text) !== listed.id) throw new Error('It has changed since it was held back, so what was looked at is not what would be allowed. The next run lists it again.');
  await change(folder, kept => {
    kept.allowed[path] = listed.id;
    delete kept.listed[path];
  });
  return {allowed: path};
};

/** The lead has seen the list; a document stays on record, so the same text is not listed again. */
export const settleWithheld = (folder = DATA_DIR) => change(folder, kept => {
  for (const about of Object.values(kept.listed)) about.settled = true;
});
