import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {readdir, readFile, stat} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {datedness, pathsIn, written} from './map-facts.mjs';
import {checkMap, liveRef} from './map.mjs';
import {git, HOME, inBatches} from './util.mjs';

/** What is so now, read from disk and git without asking a model. */
const hash = value => createHash('sha1').update(value).digest('hex').slice(0, 10);
const lines = text => text.split('\n').filter(Boolean);
const quiet = promise => promise.catch(() => '');
const json = file => readFile(file, 'utf8').then(JSON.parse, () => null);

export const mapFiles = async root => ['lead/projects.md', ...(await readdir(join(root, 'lead/map')).catch(() => [])).filter(f => f.endsWith('.md')).sort().map(f => `lead/map/${f}`)];

const SERVICES = /(?<![a-z])(stripe|twilio|sentry|posthog|resend|brevo|sendinblue|appsignal|paypal|authorizenet|mongoose|mongodb|elasticsearch|searchkick|redis|sidekiq|slack|fedex|ups|dhl|plaid|quickbooks|shopify|hubspot|mailgun|sendgrid|salesforce|netsuite|anthropic|openai|qdrant)(?![a-z])/gi;
const MANIFESTS = ['package.json', 'Gemfile', 'requirements.txt'];
const DEPLOY = ['.github/workflows', '.gitlab-ci.yml', 'config/deploy.yml', 'vercel.json'];
const LIVE = ['main', 'master', 'production', 'staging'];

/** Branch names, and what the live branch says about deploys and services. */
const repoState = async (repo, ref) => {
  const [head, refs, deploy, manifests] = await Promise.all([
    quiet(git(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])),
    quiet(git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin'])),
    quiet(git(repo, ['ls-tree', ref, '--', ...DEPLOY])),
    Promise.all(MANIFESTS.map(f => quiet(git(repo, ['show', `${ref}:${f}`])))),
  ]);
  return {
    branches: [`default ${head.trim()}`, ...lines(refs).map(r => r.replace(/^origin\//, '')).filter(b => LIVE.includes(b))].join(', '),
    deploy: lines(deploy).map(l => l.split(/\s+/)).map(([, , id, path]) => `${path}@${id.slice(0, 8)}`).join(', '),
    services: [...new Set(manifests.flatMap(t => t.match(SERVICES) ?? []).map(s => s.toLowerCase()))].sort().join(', '),
  };
};

/** Server names only: these files also hold keys, and nothing else is taken from them. */
const connectors = async home => {
  const [claude, omp] = await Promise.all([json(join(home, '.claude.json')), json(join(home, '.omp/agent/mcp.json'))]);
  const names = [claude, ...Object.values(claude?.projects ?? {}), omp].flatMap(c => Object.keys(c?.mcpServers ?? {}));
  return [...new Set(names)].sort().join(', ');
};

/** Repos beside the connected ones that the map does not name. A second clone of one it knows is not another repo. */
const strangers = async (areas, text) => {
  const known = areas.flatMap(a => [...a.repos, ...a.extraRepos]);
  const remote = async repo => (await quiet(git(repo, ['config', '--get', 'remote.origin.url']))).trim().replace(/\.git$/, '').replace(/^.*[/:]([^/]+\/[^/]+)$/, '$1');
  const seen = new Set((await Promise.all(known.map(remote))).filter(Boolean));
  const found = [];
  for (const folder of new Set(known.map(dirname))) {
    for (const e of await readdir(folder, {withFileTypes: true}).catch(() => [])) {
      const path = join(folder, e.name);
      if (!e.isDirectory() || known.includes(path) || text.includes(`\`${e.name}\``)) continue;
      // A folder is a repo of its own only when `.git` is a folder; in a worktree it is a file.
      if (!(await stat(join(path, '.git')).then(s => s.isDirectory(), () => false))) continue;
      const url = await remote(path);
      if (url && seen.has(url)) continue;
      if (url) seen.add(url);
      found.push(path);
    }
  }
  return found;
};

/** Paths the map names that are nowhere: not on disk, not beside a repo, not in any repo's main branch. */
export const deadPaths = async (texts, areas, {root, home = HOME} = {}) => {
  const repos = areas.flatMap(a => [...a.repos, ...a.extraRepos]).filter(r => existsSync(r));
  const tracked = (await Promise.all(repos.map(async r => lines(await quiet(git(r, ['ls-tree', '-r', '--name-only', 'origin/HEAD'])))))).flat();
  const bases = [root, join(root, 'lead'), home, ...new Set([...repos.map(dirname), ...repos])];
  const memories = (await readdir(join(home, '.claude/projects')).catch(() => [])).map(p => join(home, '.claude/projects', p, 'memory'));
  const alive = token => {
    const path = written(token, home);
    if (path.startsWith('/')) return existsSync(path);
    const end = path.replace(/\/$/, '');
    return [...bases, ...memories].some(b => existsSync(join(b, path))) || tracked.some(t => t === end || t.endsWith(`/${end}`) || t.startsWith(`${end}/`));
  };
  return texts.flatMap(({file, text}) => pathsIn(text).filter(p => !alive(p)).map(path => ({file, path})));
};

/**
 * Every way the map and the world differ, each with a `key` that stays the same while the difference does, and `next`,
 * what to remember once somebody has looked. `before` is what was remembered last time.
 */
export const compare = async ({root, areas, before = {}, home = HOME, now = Date.now()}) => {
  const texts = await Promise.all((await mapFiles(root)).map(async file => ({file, text: await readFile(join(root, file), 'utf8')})));
  const all = texts.map(t => t.text).join('\n');
  const sources = join(root, 'lead/map-sources.json');
  const findings = [];
  const add = (kind, id, text, more) => findings.push({kind, key: `${kind}:${id}`, text, ...more});

  const {changed, unmapped} = await checkMap(areas, {map: join(root, 'lead/projects.md'), sources});
  const recorded = (await json(sources)) ?? {};
  // The key holds what the source is now, so that every further change is noticed, not only the first.
  for (const {source, change, is} of changed) add('source', `${source}:${change}:${is}`, `${source} ${change === 'gone' ? 'is gone' : 'changed'} since the map was written`, {source, was: recorded[source], gone: change === 'gone'});

  const repos = areas.flatMap(a => [...a.repos, ...a.extraRepos]);
  for (const name of unmapped) add('repo', `unmapped:${name}`, `The repo \`${name}\` is connected to Huskyline but the map does not name it`, {repo: repos.find(r => basename(r) === name)});
  for (const path of repos.filter(r => !existsSync(r))) add('repo', `gone:${path}`, `The repo ${path} is connected to Huskyline but is not on disk`);
  for (const path of await strangers(areas, all)) add('repo', `found:${path}`, `There is a repo at ${path} that the map does not name`, {repo: path});

  const present = repos.filter(r => existsSync(r));
  const states = await inBatches(present, 4, async repo => [basename(repo), await repoState(repo, liveRef(areas, repo))]);
  const seen = {repos: Object.fromEntries(states), connectors: await connectors(home)};
  const WHAT = {branches: 'live branches', deploy: 'deploy workflows', services: 'services named in its manifests'};
  // The first look has nothing to compare with: it is what later ones are compared with.
  for (const [name, state] of Object.entries(seen.repos)) {
    for (const [field, what] of Object.entries(WHAT)) {
      const was = before.repos?.[name]?.[field];
      if (was !== undefined && was !== state[field]) add(field, `${name}:${hash(state[field])}`, `\`${name}\`: ${what} were "${was}" and are now "${state[field]}"`, {repo: present.find(r => basename(r) === name)});
    }
  }
  if (before.connectors !== undefined && before.connectors !== seen.connectors) add('connectors', hash(seen.connectors), `Connectors (MCP servers) were "${before.connectors}" and are now "${seen.connectors}"`);

  for (const {file, path} of await deadPaths(texts, areas, {root, home})) add('path', `${file}:${path}`, `${file} names \`${path}\`, which is nowhere`);
  for (const {file, text} of texts) {
    const {undated, due} = datedness(text, now);
    for (const f of due) add('due', `${file}:${hash(f.text)}`, `${file} line ${f.line}, last confirmed ${f.day}: check it again`, {fact: f.text, day: f.day});
    for (const f of undated) add('undated', `${file}:${hash(f.text)}`, `${file} line ${f.line} has no date: confirm it and add one`, {fact: f.text});
  }
  return {findings, next: seen, texts, sources: recorded};
};

