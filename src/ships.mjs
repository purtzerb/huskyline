import {existsSync, readFileSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {ANY} from './shell.mjs';
import {git, loadConfig, ROOT} from './util.mjs';

/** Which project, place and commit something that leaves this Mac belongs to. */

const LIVE = /^(?:main|master|prod(?:uction)?|live|release|stable|gh-pages)$/i;
const STAGING = /^(?:stag(?:ing|e)|stg|preprod|uat)$/i;
const NOTHING = /^0+$/;

/** "owner/repo", the same however the address is written. Null for a folder on this Mac: nothing leaves it. */
export const repoKey = url => {
  if (/^(?:file:|[/.~])/.test(url)) return null;
  return url.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).filter(Boolean).slice(-2).join('/').toLowerCase();
};
const addressesOf = repo => {
  try {
    return [...readFileSync(join(repo, '.git/config'), 'utf8').matchAll(/^\s*(?:push)?url\s*=\s*(.+?)\s*$/gim)].map(m => repoKey(m[1])).filter(Boolean);
  } catch {
    return [];
  }
};

/** All that knows about the projects, read once for one command. */
export const createShips = ({areas = loadConfig(), root = ROOT} = {}) => {
  const repos = new Map();
  for (const area of areas) {
    for (const path of new Set([...(area.branches ?? []).map(b => b.repo), ...area.repos, ...(area.extraRepos ?? []), ...(area.ships?.repos ?? [])])) {
      const branches = area.branches?.find(b => b.repo === path);
      for (const key of [path, ...addressesOf(path)]) if (!repos.has(key)) repos.set(key, {project: area.name, path, live: branches?.live, next: branches?.next});
    }
  }
  // Huskyline runs from this folder: what its own repo holds elsewhere is a copy, and nothing goes live from there.
  for (const key of [root, ...addressesOf(root)]) if (!repos.has(key)) repos.set(key, {project: 'Huskyline', path: root, backup: true});

  const mainCopy = async dir => (dir && existsSync(dir) ? dirname((await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'], {allowFailure: true})).trim() || '/x/.') : null);
  const inFolder = path => areas.flatMap(a => a.folders.map(folder => ({folder, project: a.name}))).filter(f => path === f.folder || path?.startsWith(`${f.folder}/`)).sort((a, b) => b.folder.length - a.folder.length)[0];

  /** The repo of an address, or of the folder a command runs in. A repo of no project stands for itself. */
  const repoOf = async ({url, dir}) => {
    const key = url && repoKey(url);
    if (key && repos.has(key)) return repos.get(key);
    const copy = await mainCopy(dir);
    if (!key && copy) {
      for (const path of [copy, ...addressesOf(copy)]) if (repos.has(path)) return repos.get(path);
    }
    const near = !key && (inFolder(copy) ?? inFolder(dir));
    return near ? {project: near.project, path: copy ?? dir} : key ? {project: key, path: copy, own: true} : copy && copy !== '/x' ? {project: addressesOf(copy)[0] ?? basename(copy), path: copy, own: true} : null;
  };

  const nameOf = ref => ref.replace(/^(?:refs\/)?heads\//, '');
  const placeOf = (repo, branch) => {
    if (repo.backup) return 'away';
    // A pattern takes the live branch along, and other corners of `refs/` nobody means by accident.
    if (branch.includes(ANY) || /[*?^:~\s]|^refs\/(?!tags\/)/.test(branch)) return 'unclear';
    if (/^(?:refs\/)?tags\//.test(branch)) return 'away';
    if (`origin/${branch}` === repo.live) return 'live';
    if (`origin/${branch}` === repo.next) return 'staging';
    return LIVE.test(branch) ? 'live' : STAGING.test(branch) ? 'staging' : 'away';
  };

  const commitOf = async (dir, ref) => {
    if (!dir || !ref || ref.includes(ANY) || ref.startsWith('-') || !existsSync(dir)) return undefined;
    return (await git(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {allowFailure: true})).trim() || undefined;
  };

  /** What a `git push` would move, as `{project, repo, to, branch, commit}` each. */
  const ofPush = async ({dir, args, remote: host}) => {
    if (host) {
      const area = areas.find(a => a.ships?.hosts?.includes(host));
      return [{project: area?.name, to: 'unclear', branch: '?'}];
    }
    const takes = /^(?:-o|--push-option|--repo|--receive-pack|--exec)$/;
    const names = args.filter((a, i) => !a.startsWith('-') && !takes.test(args[i - 1] ?? ''));
    const flags = args.filter(a => a.startsWith('-'));
    const flagged = args.find(a => a.startsWith('--repo='))?.slice(7) ?? (args.includes('--repo') ? args[args.indexOf('--repo') + 1] : undefined);
    const [given = flagged, ...specs] = names;
    if (!dir || !existsSync(dir)) return [{to: 'unclear', branch: '?'}];
    const say = async (...a) => (await git(dir, a, {allowFailure: true})).trim();
    const current = await say('symbolic-ref', '--quiet', '--short', 'HEAD');
    const remote = given ?? ((await say('config', `branch.${current}.pushRemote`)) || (await say('config', 'remote.pushDefault')) || (await say('config', `branch.${current}.remote`)) || 'origin');
    if (remote.includes(ANY)) return [{to: 'unclear', branch: '?'}];
    const url = (await say('remote', 'get-url', '--push', remote)) || remote;
    if (repoKey(url) === null) return [];
    // A remote nobody set up yet, or a folder that is not the repo any more.
    if (url === remote && !/[:/]/.test(url)) return [{to: 'unclear', branch: '?'}];
    const repo = await repoOf({url, dir});
    const home = (await repoOf({dir}))?.project;
    const all = flags.some(f => /^--(?:all|mirror|branches)$/.test(f));
    const deletes = flags.some(f => /^(?:-d|--delete)$/.test(f));
    const upstream = async () => {
      const push = await say('rev-parse', '--abbrev-ref', '@{push}');
      return push && push !== '@{push}' ? push.slice(push.indexOf('/') + 1) : current;
    };
    const refs = all ? [['HEAD', repo.live?.replace('origin/', '') ?? 'main']]
      : specs.length ? specs.map(s => s.replace(/^\+/, '')).map(s => (s.includes(':') ? [s.slice(0, s.indexOf(':')), s.slice(s.indexOf(':') + 1)] : deletes ? ['', s] : [s, s === 'HEAD' || s === '@' ? current : s]))
        : flags.includes('--tags') ? [['HEAD', 'refs/tags/all']] : [['HEAD', await upstream()]];
    return Promise.all(refs.map(async ([from, to]) => {
      const branch = nameOf(to);
      return {project: repo.project, own: repo.own, repo, branch, to: branch ? placeOf(repo, branch) : 'unclear', commit: from ? await commitOf(dir, from) : undefined, deletes: !from, dir, from: home};
    }));
  };

  /** The same for the lines git gives its `pre-push` hook, where nothing has to be guessed. */
  const ofHook = async ({url, dir, lines}) => {
    if (repoKey(url) === null) return [];
    const repo = await repoOf({url, dir});
    const home = (await repoOf({dir}))?.project;
    return Promise.all(lines.filter(l => l.trim()).map(l => l.trim().split(/\s+/)).map(async ([, commit, ref, old]) => {
      const branch = nameOf(ref);
      const deletes = NOTHING.test(commit);
      const rewrites = !deletes && !NOTHING.test(old) && (await git(dir, ['merge-base', '--is-ancestor', old, commit]).then(() => false, () => true));
      return {project: repo.project, own: repo.own, repo, branch, to: placeOf(repo, branch), commit: deletes ? undefined : commit, old: NOTHING.test(old) ? undefined : old, deletes: deletes && !branch.startsWith('refs/tags/'), rewrites: rewrites && !branch.startsWith('refs/tags/'), dir, from: home};
    }));
  };

  const ofDeploy = async ship => {
    if (ship.remote) return {...ship, project: areas.find(a => a.ships?.hosts?.includes(ship.remote))?.name};
    const repo = await repoOf({url: ship.url, dir: ship.dir});
    // What ran before it in the same command may have put another commit in its place.
    const commit = ship.ref && !ship.after ? await commitOf(ship.dir, ship.ref) : undefined;
    // What takes the folder as it lies there takes along what no commit holds.
    const loose = ship.tree && commit && Boolean((await git(ship.dir, ['status', '--porcelain'], {allowFailure: true})).trim());
    // Older than what is live: it goes back, which an old yes does not cover.
    const live = ship.to === 'live' && commit && repo?.live && (await commitOf(ship.dir, repo.live));
    const behind = Boolean(live) && live !== commit && (await git(ship.dir, ['merge-base', '--is-ancestor', commit, live]).then(() => true, () => false));
    return {...ship, ...(behind && {behind}), ...(repo?.backup && ship.act !== 'always' && {to: 'away'}), project: repo?.project, own: repo?.own, repo, commit: loose ? undefined : commit, loose};
  };

  /** The repo of a project that holds this commit. */
  const holding = async (project, commit, dir) => {
    const own = [...new Map([...repos.values()].filter(r => r.project === project).map(r => [r.path, r])).values()];
    const here = await repoOf({dir});
    for (const repo of [...(here?.project === project ? [here] : []), ...own]) {
      const full = await commitOf(repo.path, commit);
      if (full) return {repo, commit: full};
    }
    return null;
  };

  return {
    ofPush, ofHook, ofDeploy, holding, repoOf,
    /** The addresses of a project's repos. */
    known: name => [...repos].filter(([key, r]) => r.project === name && !key.startsWith('/')).map(([key]) => key),
    /** The projects something of can leave this Mac. */
    leaving: areas.map(a => a.name).filter(name => [...repos].some(([key, r]) => r.project === name && !key.startsWith('/'))),
  };
};
