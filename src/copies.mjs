import {existsSync, realpathSync} from 'node:fs';
import {appendFile, chmod, copyFile, lstat, mkdir, readFile, readdir, readlink, stat} from 'node:fs/promises';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {basesOf, batchItems, clearTaskFolder, hasOrigin, pendingBatch} from './tasks.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {resultIn} from './tidy-builds.mjs';
import {DATA_DIR, git, inBatches, namesOf, run, usualName} from './util.mjs';
import {foldersAway, pruneLinks} from './work-disk.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const IDLE_DAYS = 7;

const real = path => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
const inside = (path, folder) => path === folder || path.startsWith(`${folder}/`);
/** A task's chat sits one folder up, beside the copies made for it. */
const worksOn = (chatFolder, folder) => inside(chatFolder, folder) || (chatFolder === dirname(folder) && existsSync(join(chatFolder, 'TASK.md')));
const changedAt = path => stat(path).then(s => s.mtimeMs, () => 0);

const parseWorktrees = text =>
  text.split('\n\n').filter(Boolean).map(block => {
    const fields = Object.fromEntries(block.split('\n').map(l => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)]));
    return {path: fields.worktree, branch: fields.branch?.replace('refs/heads/', ''), locked: 'locked' in fields, missing: 'prunable' in fields};
  });

/** When git last moved this copy. The log file's own date is no use: git's cleanup rewrites every log at once. */
const lastMove = async gitDir => {
  const log = await readFile(join(gitDir, 'logs/HEAD'), 'utf8').catch(() => '');
  return Number(log.trimEnd().split('\n').at(-1).match(/> (\d+) [+-]\d{4}/)?.[1] ?? 0) * 1000;
};

/** Folders that running programs are working in. Throws rather than answer with a list that may be short. */
export const busyFolders = async () => {
  const lines = (await run('lsof', ['-a', '-d', 'cwd', '-Fpn'], {timeout: 60_000})).split('\n');
  // A listing without this very process has left others out too.
  if (!lines.includes(`p${process.pid}`)) throw new Error('lsof did not list the programs that are running');
  return new Set(lines.filter(l => l.startsWith('n/')).map(l => real(l.slice(1))));
};

/** Where every area's code is, and which branch of each users have: null when nobody knows. */
export const reposOf = areas =>
  areas.flatMap(a =>
    [...a.repos, ...a.extraRepos].filter(existsSync).map(path => ({
      path,
      area: a.name,
      live: a.liveUnknown.includes(path) ? null : a.branches?.find(b => b.repo === path)?.live,
    })),
  );

/** Brings what each repo knows of its server up to date. Where that fails, nothing of that repo counts as live. */
export const freshRepos = repos =>
  inBatches(repos, 4, async repo => {
    try {
      if (await hasOrigin(repo.path)) await git(repo.path, ['fetch', '--quiet', '--prune', 'origin'], {timeout: 120_000});
      return repo;
    } catch (error) {
      console.error(`Could not fetch ${repo.path}, so its copies stay: ${error.message}`);
      return {...repo, live: null};
    }
  });

/** Some copies borrow another copy's packages through a link; removing the lender would break them. */
const lenders = async paths => {
  const found = new Map();
  await Promise.all(paths.map(async path => {
    const target = await readlink(join(path, 'node_modules')).catch(() => null);
    if (target) found.set(real(dirname(resolve(path, target))), basename(path));
  }));
  return found;
};

const kept = async path => {
  const lists = await Promise.all(namesOf(usualName(dirname(path))).map(f => readFile(join(f, '.keep'), 'utf8').catch(() => '')));
  return lists.join('\n').split('\n').map(n => n.trim()).includes(basename(path));
};

const isSettings = name => name.startsWith('.env') && !/example|sample|template/.test(name);

/** Files git ignores vanish with the folder without any warning, so settings that exist nowhere else are saved first. */
const ownSettings = async (path, main) => {
  const names = (await readdir(path).catch(() => [])).filter(isSettings);
  const differs = await Promise.all(names.map(async name => {
    const [mine, theirs] = await Promise.all([path, main].map(p => readFile(join(p, name)).catch(() => null)));
    return mine && !(theirs && mine.equals(theirs)) ? name : null;
  }));
  return differs.filter(Boolean);
};

/** Ignored things that installing or building makes again. */
const REBUILDABLE = new Set(['node_modules', '.next', '.expo', '.turbo', 'dist', 'build', 'coverage', 'Pods', '.gradle', '__pycache__', '.DS_Store', 'next-env.d.ts']);
/** As a file, one of these is somebody's own. */
const ONLY_FOLDERS = new Set(['dist', 'build', 'coverage']);

/**
 * The ignored files and folders that removing the copy would destroy for good (`lost`), and the folders that would be
 * made again (`remade`). Settings at the top are backed up instead.
 */
const ignoredIn = async path => {
  const entries = (await git(path, ['ls-files', '-o', '-i', '--exclude-standard', '--directory', '--no-empty-directory', '-z'])).split('\0').filter(Boolean);
  const remakeable = entry => (REBUILDABLE.has(basename(entry)) && (entry.endsWith('/') || !ONLY_FOLDERS.has(basename(entry)))) || /\.(tsbuildinfo|pyc)$/.test(entry);
  return {
    // artifacts/ has a reason of its own.
    lost: entries.filter(e => !remakeable(e) && e !== 'artifacts/' && !(e === basename(e) && isSettings(e))),
    remade: entries.filter(e => e.endsWith('/') && remakeable(e)),
  };
};

/** A repo someone put inside a folder that otherwise gets made again has commits that would not be. */
const repoInside = async (path, folders) => {
  if (!folders.length) return null;
  const found = (await run('find', [...folders.map(f => join(path, f)), '-name', '.git', '-print', '-quit'], {timeout: 120_000})).trim();
  return found ? relative(path, dirname(found)) : null;
};

/** Where commits were made on no branch and then left: only this copy's own log still leads to them. */
const leftBehind = async gitDir => {
  const log = await readFile(join(gitDir, 'logs/HEAD'), 'utf8').catch(() => '');
  return [...log.matchAll(/^([0-9a-f]{40,}) .*\tcheckout: moving from \1 to /gm)].map(m => m[1]);
};

/** Edits git was told to overlook. `status` leaves them out, and so would removing the folder. */
const overlooked = async path => {
  // `ls-files -v` marks them: a lower-case letter for assume-unchanged, S for skip-worktree.
  const marked = (await git(path, ['ls-files', '-v', '-z'])).split('\0').filter(l => /^[a-zS] /.test(l)).map(l => l.slice(2));
  // lstat, because a link that now points nowhere is still there.
  const found = await Promise.all(marked.map(async file => {
    const info = await lstat(join(path, file)).catch(() => null);
    return info && {file, link: info.isSymbolicLink()};
  }));
  const present = found.filter(Boolean);
  if (!present.length) return [];
  const staged = (await git(path, ['ls-files', '-s', '-z', '--', ...present.map(p => p.file)])).split('\0').map(l => l.split(' '));
  const files = present.filter(p => !p.link).map(p => p.file);
  const hashes = files.length ? (await git(path, ['hash-object', '--', ...files])).split('\n') : [];
  const changed = await Promise.all(present.map(async ({file, link}, i) => {
    const [mode, sha] = staged[i];
    if (link !== (mode === '120000')) return true;
    // What git keeps for a link is where it points.
    return link ? (await git(path, ['cat-file', 'blob', sha])) !== (await readlink(join(path, file))) : sha !== hashes[files.indexOf(file)];
  }));
  return present.filter((_, i) => changed[i]).map(p => p.file);
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What a copy has that a branch does not. Compares the changes themselves, so squashed or rebased work counts as there. */
const missingFrom = async (path, line) => {
  // That comparison leaves out merge commits, which can hold fixes of their own, so those count as missing.
  const [cherry, merges] = await Promise.all([git(path, ['cherry', '-v', line, 'HEAD']), git(path, ['log', '--merges', '--format=%s', `${line}..HEAD`])]);
  return [...cherry.split('\n').filter(l => l.startsWith('+')).map(l => l.slice(l.indexOf(' ', 2) + 1)), ...merges.split('\n').filter(Boolean)];
};

/** What git and the folder itself say of a copy: the slow part, and all that does not depend on who works in it. */
const examine = async ({path, branch}, {main, mainLines, liveLines}) => {
  const [status, head, gitDir, hidden, {lost, remade}] = await Promise.all([
    // Said outright: a repo set to hide untracked files would otherwise look clean and lose them.
    git(path, ['status', '--porcelain', '-z', '--untracked-files=normal']),
    git(path, ['log', '-1', '--format=%ct%x00%H%x00%s']),
    git(path, ['rev-parse', '--absolute-git-dir']),
    overlooked(path),
    ignoredIn(path),
  ]);
  const dirty = [...status.split('\0').filter(Boolean).map(l => l.slice(3)), ...hidden];
  const [committedAt, commit, subject] = head.trim().split('\0');
  const touched = await Promise.all([lastMove(gitDir.trim()), ...dirty.slice(0, 200).map(f => changedAt(join(path, f)))]);

  let ahead = Infinity;
  for (const line of mainLines) {
    ahead = Math.min(ahead, (await missingFrom(path, line)).length);
    if (!ahead) break;
  }
  // Merged is not the same as live: it may still be waiting on the branch users do not have yet.
  // Where it cannot be told, `onLive` stays null, which is never taken for yes.
  const absent = liveLines.length ? await Promise.all(liveLines.map(line => missingFrom(path, line))).catch(() => null) : null;
  const notLive = absent && [...new Set(absent.flat())];
  const tips = [...(await leftBehind(gitDir.trim())), ...(branch ? [] : ['HEAD'])];
  const loose = tips.length ? Number(await git(path, ['rev-list', '--count', '--ignore-missing', ...tips, '--not', '--branches', '--remotes', '--tags'])) : 0;
  return {
    commit, subject, at: Math.max(Number(committedAt) * 1000, ...touched), dirty: dirty.length, ahead: Number.isFinite(ahead) ? ahead : null,
    onLive: notLive && !notLive.length, notOnLive: notLive?.slice(0, 10) ?? [], loose, lost, remade,
    settings: await ownSettings(path, main), artifacts: (await readdir(join(path, 'artifacts')).catch(() => [])).length > 0,
  };
};

/** Says what would be lost with this copy, and so whether it can go. */
const inspect = async (tree, {liveLines, others, busy, borrowed, chats, facts}) => {
  const {path} = tree;
  const folder = real(path);
  const copy = {path, name: basename(path), branch: tree.branch, chats: chats.filter(c => c.folder && worksOn(real(c.folder), folder)).map(c => c.id)};
  if (tree.missing || !existsSync(path)) return {...copy, verdict: 'gone', reasons: ['The folder is already deleted']};

  const briefFile = join(dirname(path), 'TASK.md');
  const [found, brief, briefAt] = await Promise.all([facts(tree), readFile(briefFile, 'utf8').catch(() => null), changedAt(briefFile)]);
  const {loose, lost, remade, artifacts, at, nested: _, result: __, ...known} = found;
  const chatTimes = chats.filter(c => copy.chats.includes(c.id)).map(c => c.at);
  Object.assign(copy, known, {at: Math.max(at, briefAt, ...chatTimes), live: liveLines.join(' and ') || null, tasks: brief === null ? [] : batchItems(brief)});

  const using = [];
  if (chats.some(c => c.live && copy.chats.includes(c.id))) using.push('A chat is open in it');
  // A batch's chat works one folder up, and is not always recognised as open from its title.
  const batchFolder = brief === null ? null : real(dirname(path));
  if (!busy) using.push('Cannot tell whether a program is running in it');
  else if ([...busy].some(cwd => inside(cwd, folder) || cwd === batchFolder)) using.push('A program is running in it');
  if (Date.now() - copy.at < IDLE_DAYS * 24 * HOUR) using.push(`Used in the last ${IDLE_DAYS} days`);
  if (tree.locked) using.push('Locked in git');
  if (await kept(path)) using.push('On your .keep list');
  if (borrowed.has(folder)) using.push(`${borrowed.get(folder)} uses its packages`);

  const unsaved = [];
  if (copy.dirty) unsaved.push(`${plural(copy.dirty, 'file')} not committed`);
  if (loose) unsaved.push(`${plural(loose, 'commit')} on no branch`);
  if (artifacts) unsaved.push('Has screenshots or other files in artifacts/');
  if (lost.length) unsaved.push(`Ignored by git and only here: ${lost.slice(0, 3).join(', ')}${lost.length > 3 ? ` and ${lost.length - 3} more` : ''}`);
  // Looking through every package takes a while, so only for a copy that could otherwise go, and once for one reading of it.
  if (!using.length && !unsaved.length && found.nested === undefined) found.nested = await repoInside(path, remade);
  const nested = using.length || unsaved.length ? null : found.nested;
  if (nested) unsaved.push(`Holds a git repo of its own in ${nested}`);
  // Whoever names a copy may let its app go; by itself it stays. So does what somebody may have written into a folder with the name of a build.
  if (!using.length && !unsaved.length) {
    found.result ??= remade.find(f => ONLY_FOLDERS.has(basename(f)) && !/(?:^|\/)(?:ios|android)\//.test(f)) ?? relative(path, await resultIn(remade.map(f => join(path, f))) || path);
    copy.result = found.result;
  }
  const inner = others.filter(other => other !== folder && inside(other, folder) && existsSync(other));
  if (inner.length) unsaved.push(`Holds another code copy: ${inner.map(p => basename(p)).join(', ')}`);

  const unfinished = copy.ahead === null ? ['No main branch to compare with'] : copy.ahead ? [`${plural(copy.ahead, 'commit')} not merged`] : [];
  const pending = brief !== null && pendingBatch(brief);
  if (pending) unfinished.push(pending);
  const verdict = using.length ? 'active' : unsaved.length ? 'unsaved' : unfinished.length ? 'unfinished' : 'done';
  return {...copy, verdict, reasons: [...using, ...unsaved, ...unfinished]};
};

/**
 * Every code copy and what would be lost with it. `only` looks at one of them. `seen`, from `createSeen`, gives what is known
 * of the ones nothing happened in: good enough to show, never to remove one by.
 */
export const listCopies = async (repos, chats, {only, seen} = {}) => {
  // The list is still worth showing without it; nothing in it can then be removed.
  const busy = await busyFolders().catch(error => {
    console.error(error.message);
    return null;
  });
  const all = await inBatches(repos, seen ? 2 : repos.length, async repo => {
    const [main, ...trees] = parseWorktrees(await git(repo.path, ['worktree', 'list', '--porcelain']));
    // Git knows it by its real path; whoever names it may have the link.
    const wanted = only ? trees.filter(t => real(t.path) === real(only)) : trees;
    if (only && !wanted.length) return [];
    const mainLines = await basesOf(repo.path);
    // The configured live branch; without one, every main or master there is. Staging alone is never live.
    const liveLines = repo.live === null ? [] : repo.live ? [repo.live] : mainLines.filter(line => /(^|\/)(main|master)$/.test(line));
    const lines = {main: main.path, mainLines, liveLines};
    const facts = seen ? await seen.of(repo.path, lines) : tree => examine(tree, lines);
    const context = {liveLines, others: trees.map(t => real(t.path)), busy, borrowed: await lenders(trees.map(t => t.path)), chats, facts};
    const copies = await inBatches(wanted, 6, tree =>
      inspect(tree, context).catch(error => ({path: tree.path, name: basename(tree.path), branch: tree.branch, chats: [], verdict: 'unknown', reasons: [error.message]})),
    );
    return copies.map(c => ({...c, repo: repo.path, area: repo.area}));
  });
  await seen?.save();
  return all.flat();
};

/** Looked at again after this long also when nothing seems to have happened: an edit alone moves none of the dates below. */
const SEEN_FOR = {used: 15 * MINUTE, resting: 12 * HOUR};
const RESTING = 2 * 24 * HOUR;

/** What was found in each copy, kept until git or the folder says that something happened there. Also over a restart. */
export const createSeen = (folder = DATA_DIR) => {
  const file = join(folder, 'copies-seen.json');
  let known = null;
  let changed = false;
  const stampOf = async path => {
    const gitDir = (await readFile(join(path, '.git'), 'utf8')).match(/^gitdir: (.*)$/m)[1];
    const dates = await Promise.all([join(gitDir, 'logs/HEAD'), join(gitDir, 'HEAD'), join(gitDir, 'index'), path].map(changedAt));
    return {dates: dates.join(' '), last: Math.max(...dates)};
  };
  return {
    of: async (repo, lines) => {
      known ??= await readJsonFile(file, {}).catch(() => ({}));
      const refs = [...new Set([...lines.mainLines, ...lines.liveLines])];
      const tips = refs.length ? await git(repo, ['rev-parse', ...refs.map(r => `${r}^{commit}`)], {allowFailure: true}) : '';
      return async tree => {
        const {path} = tree;
        const {dates, last} = await stampOf(path);
        const stamp = `${dates} ${refs} ${tips}`;
        const before = known[path];
        // Spread out, so that not all of them come due at the same moment.
        const most = (Date.now() - last > RESTING ? SEEN_FOR.resting : SEEN_FOR.used) * (before?.share ?? 1);
        if (before?.stamp === stamp && Date.now() - before.readAt < most) return before.facts;
        const facts = await examine(tree, lines);
        known[path] = {stamp, readAt: Date.now(), share: 0.75 + Math.random() / 4, facts};
        changed = true;
        return facts;
      };
    },
    save: async () => {
      for (const path of Object.keys(known ?? {})) {
        if (existsSync(path)) continue;
        delete known[path];
        changed = true;
      }
      if (!changed) return;
      changed = false;
      await mkdir(folder, {recursive: true, mode: 0o700});
      await writePrivate(file, known);
    },
  };
};

/**
 * Removes one copy, checking everything again first: it may have gained work since the page was drawn. Its branch always
 * stays. `byItself`, for the daily run, takes only work that is live; a copy somebody named may also hold commits that are
 * not merged, since the branch keeps them, and what is or may hold a finished app or a result. Nothing uncommitted, ignored or in use ever goes either way.
 */
export const removeCopy = async (given, repos, chats, {byItself = false, data = DATA_DIR} = {}) => {
  // One that borrows its packages may lie on the volume.
  if (foldersAway().length) throw new Error('Not removed: the volume for agents\' work is not there');
  const [copy] = await listCopies(repos, chats, {only: given});
  if (!copy) throw new Error('That copy is no longer there');
  const {path} = copy;
  const allowed = byItself ? copy.verdict === 'done' && copy.onLive === true : copy.verdict === 'done' || copy.verdict === 'unfinished';
  if (byItself && copy.result) throw new Error(`Not removed: ${copy.result} is or may hold a finished app or a result`);
  if (!allowed) throw new Error(`Not removed: ${copy.reasons.join('. ') || `not all of it is on ${copy.live ?? 'a live branch'}`}`);
  if (copy.settings.length) {
    const backup = join(data, 'settings-backups', `${copy.name}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    await mkdir(backup, {recursive: true, mode: 0o700});
    for (const name of copy.settings) {
      await copyFile(join(path, name), join(backup, name));
      await chmod(join(backup, name), 0o600);
    }
  }
  // Written before anything goes: with these, `git worktree add <path> <branch or commit>` brings it back.
  await mkdir(data, {recursive: true});
  await appendFile(join(data, 'removed-copies.jsonl'), `${JSON.stringify({at: new Date().toISOString(), path, repo: copy.repo, branch: copy.branch ?? null, commit: copy.commit, subject: copy.subject})}\n`);
  // Git's own last look before deleting obeys the same setting, so it is overridden here too.
  await git(copy.repo, ['-c', 'status.showUntrackedFiles=normal', 'worktree', 'remove', path], {timeout: 300_000});
  await clearTaskFolder(dirname(path));
  // A link that led to it would keep its name from being used again.
  await pruneLinks();
  return {removed: path, branch: copy.branch};
};
