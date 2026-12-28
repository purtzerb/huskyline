import {existsSync} from 'node:fs';
import {lstat, readFile, readdir, readlink, realpath} from 'node:fs/promises';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {follow} from './follow.mjs';
import {diskFree} from './heavy-needs.mjs';
import {holdsMore, keptIn, onTheWay} from './tidy-builds.mjs';
import {openNow} from './tidy-temp.mjs';
import {expand, inBatches, run, runWhole, SETTINGS, usualName} from './util.mjs';
import {foldersAway} from './work-disk.mjs';

/**
 * Packages and builds of agents that are done go soon, and only those: never a whole copy, never a result. A job is a folder in one of
 * the agents' folders (`tidyBuilds` in the settings). Three things have to be so, and what cannot be read stops the round:
 * - It is finished: an agent that itself named it has ended by omp's own record, and nobody at work or in an open chat has named it, ever.
 * - Nothing happened in it for half an hour, no program has anything open there, and no link from elsewhere leads into it.
 * - The folder is one that a tool makes again exactly (`remade`).
 * All of it is asked again before each single folder.
 */
const MINUTE = 60_000;
const REST = 30 * MINUTE;
/** So long a search for links counts. It takes minutes, so what is left then waits for the next round. */
const LINKS_FOR = 10 * MINUTE;
/** With less free, in GB, deleting takes room while snapshots still hold it. */
const TIGHT = 20;
const LOCKS = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'];

/** The job a path lies in, as it is named in conversations; null elsewhere. */
const jobOf = (path, roots) => {
  const usual = usualName(path);
  const root = roots.map(usualName).find(r => usual.startsWith(`${r}/`));
  return root ? `${basename(root)}/${usual.slice(root.length + 1).split('/')[0]}` : null;
};

/** What only passes on what somebody else said: the output of a command, or the report of an agent. */
const PASSED_ON = /"role":"toolResult"|"customType":"(?:async-result|fleet-receipt|job_result|irc:incoming)"/;
/** `d{one,two}` as a shell would take it. */
const spelledOut = text => {
  const [, before, choices, after] = text.match(/^([^{]*)\{([^{}]*)\}(.*)$/) ?? [];
  if (choices?.includes('..')) return spelledOut(`${before}*${after}`);
  return choices === undefined ? [text] : choices.split(',').flatMap(choice => spelledOut(before + choice + after));
};

/**
 * Which jobs conversations name, each read once and then only what is new. For each job when it was last `said` by anybody there, 0 when it
 * was only passed on, and whether the conversation's `own` side named it. A name can hold `*`, as in `ls job-*`.
 */
export const createNames = roots => {
  const names = [...new Set(roots.map(r => basename(usualName(r))))].join('|').replaceAll('.', '\\.');
  // Also `"…/root"/job` and `cd …/root && cd job`. A line is JSON, so a new line in a command is written \n.
  const pattern = new RegExp(`(${names})(?:\\.main)?(?:["'\\\\]*/["'\\\\]*|/?["'\\\\]*\\s*(?:&&|;|\\\\n)\\s*cd ["'\\\\]*)((?:[\\w.*?-]|\\{[^{}]*\\})+)`, 'g');
  const readers = new Map();
  const make = () => {
    const jobs = new Map();
    return {jobs, add: line => {
      let at;
      for (const [, root, text] of line.matchAll(pattern)) {
        at ??= PASSED_ON.test(line) ? 0 : Date.parse(line.match(/"timestamp":"([^"]+)"/)?.[1]) || Infinity;
        for (const name of spelledOut(text).flatMap(n => [n, n.replace(/[.?-]+$/, '')]).filter(n => /\w/.test(n))) {
          const before = jobs.get(`${root}/${name}`);
          jobs.set(`${root}/${name}`, {said: Math.max(before?.said ?? 0, at), own: Boolean(before?.own) || line.includes('"role":"assistant"')});
        }
      }
    }};
  };
  return async file => {
    if (!readers.has(file)) readers.set(file, follow(file, make, text => text));
    await readers.get(file).update();
    return readers.get(file).state.jobs;
  };
};

const matcher = name => new RegExp(`^${name.replace(/[.+^${}()|[\]\\-]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')}$`);

/**
 * The finished jobs. `who` is `whoWorks` of agents.mjs with Claude's open chats. An agent that ended speaks only for jobs it named itself:
 * a listing shows it others' as well. A lead's chat has every job in it in time, so there counts what the lead or the owner said after the
 * job's agent had ended, and not the reports.
 */
export const finishedJobs = async (who, names, roots, now = Date.now()) => {
  const ended = new Map();
  const busy = new Set(who.folders.map(f => jobOf(f, roots)));
  for (const {file, at} of who.ended) for (const [job, {own}] of await names(file)) if (own && !/[*?]/.test(job)) ended.set(job, Math.max(ended.get(job) ?? 0, at));
  const named = [];
  for (const file of who.live) for (const job of (await names(file)).keys()) named.push([job, Infinity]);
  for (const file of who.leads) for (const [job, {said}] of await names(file)) if (said) named.push([job, said]);
  for (const [name, said] of named) for (const job of !/[*?]/.test(name) ? [name] : [...ended.keys()].filter(j => matcher(name).test(j))) if (said >= (ended.get(job) ?? 0)) busy.add(job);
  return new Set([...ended].filter(([job, at]) => !busy.has(job) && at < now - REST).map(([job]) => job));
};

/** The jobs that a link from anywhere else in `places` leads into, also from within packages. Throws when not all of it could be seen in time. */
export const lentJobs = async (places, roots) => {
  const {out, err} = await runWhole('/usr/bin/nice', ['-n', '19', '/usr/bin/find', ...places, '-type', 'l', '-print0'], {timeout: LINKS_FOR});
  // Only what went away meanwhile may be missing.
  const unseen = err.split('\n').find(line => line && !line.endsWith('No such file or directory'));
  if (unseen) throw new Error(`Cannot tell who borrows packages: ${unseen}`);
  const lent = new Set();
  const gone = error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  };
  await inBatches(out.split('\0').filter(Boolean), 64, async link => {
    const text = await readlink(link).catch(gone);
    if (text === null) return;
    const from = jobOf(link, roots);
    const to = resolve(dirname(link), text);
    // Where it stays in its job, whatever leads out of that is a link of its own.
    if (from && jobOf(to, roots) === from) return;
    for (const path of [to, await realpath(to).catch(gone)]) {
      const job = path && jobOf(path, roots);
      if (job && job !== from) lent.add(job);
    }
  });
  return lent;
};

/** A lock file that git left with a conflict, or that was cut short, brings nothing back. */
const lockText = async path => {
  const text = await readFile(path, 'utf8').catch(() => '');
  return /^(?:<{7}|>{7}) /m.test(text) ? '' : text;
};
/** Whether this lock file holds the packages of the folder `path`, named from where it lies; '' is its own folder. */
const locks = async (file, path) => {
  const text = await lockText(file);
  if (!text) return false;
  if (basename(file) === 'package-lock.json') {
    try {
      const lock = JSON.parse(text);
      return path === '' || Boolean(lock.packages?.[path]);
    } catch {
      return false;
    }
  }
  if (path === '') return true;
  const name = `["']?${matcher(path).source.slice(1, -1)}["']?`;
  // A dependency can have the same name. In Bun's file only a folder has an object, and in pnpm's only `importers` holds folders.
  if (basename(file) === 'bun.lock') return new RegExp(`^    ${name}: \\{`, 'm').test(text.match(/^  "workspaces": \{\n[\s\S]*?^  \}/m)?.[0] ?? '');
  if (basename(file) === 'pnpm-lock.yaml') return new RegExp(`^  ${name}:`, 'm').test(text.match(/^importers:\n(?:(?: .*)?\n)*/m)?.[0] ?? '');
  return false;
};
/** Whether a tool makes this folder again exactly. `beside` are the names next to it, and `job` is where its packages may be locked. */
const remade = async (path, beside, job) => {
  const name = basename(path);
  if (name === 'node_modules') {
    if (!beside.has('package.json')) return false;
    // One further up only counts when it speaks of this package, as it does of those in its workspace.
    for (let at = dirname(path); at.startsWith(job); at = dirname(at)) {
      for (const lock of LOCKS.map(l => join(at, l)).filter(existsSync)) if (await locks(lock, relative(at, dirname(path)))) return true;
    }
    return false;
  }
  if (name === '.next') return beside.has('package.json');
  if (name === 'Pods') return beside.has('Podfile.lock');
  return onTheWay(path);
};

/** What of a job may go, and when anything else in it last changed. A batch's folder is left to its batch. */
const look = async job => {
  const found = {folders: [], at: 0};
  const see = async path => (found.at = Math.max(found.at, await lstat(path).then(s => Math.max(s.mtimeMs, s.ctimeMs))));
  const walk = async path => {
    const entries = await readdir(path, {withFileTypes: true});
    const beside = new Set(entries.map(e => e.name));
    if (beside.has('TASK.md')) found.at = Infinity;
    for (const entry of entries) {
      const inner = join(path, entry.name);
      if (entry.name === '.git') {
        const dir = entry.isDirectory() ? inner : resolve(path, (await readFile(inner, 'utf8')).match(/^gitdir: (.*)$/m)[1]);
        for (const file of ['index', 'logs/HEAD']) if (existsSync(join(dir, file))) await see(join(dir, file));
      } else if (!entry.isDirectory()) {
        if (!entry.isSymbolicLink()) await see(inner);
      } else if (await remade(inner, beside, job)) {
        found.folders.push(inner);
        // Just installed or built: whoever did it is about to use it.
        for (const file of [inner, ...(await readdir(inner)).map(n => join(inner, n))]) await see(file);
      } else if (entry.name !== 'node_modules') await walk(inner);
    }
  };
  await walk(job);
  return found;
};

const isOpen = (open, path) => open.includes(`${path}/`) || open.includes(`${path}\n`);

/**
 * One round, to be done every hour. `who` gives who works now, or null when nobody can say. `places` are the code folders outside the
 * agents' own, whose links count too. Gives the folders that went.
 */
export const clearFinished = async ({
  who, places = async () => [], roots = (SETTINGS.tidyBuilds ?? []).map(expand), names = createNames(roots), open = openNow, free = diskFree,
  remove = path => run('/usr/bin/nice', ['-n', '19', '/bin/rm', '-rf', path], {timeout: 60 * MINUTE}),
}) => {
  const removed = [];
  const finished = async () => {
    // Work on a volume that went away looks as if it were over.
    const now = foldersAway().length ? null : await who();
    return now ? finishedJobs(now, names, roots) : new Set();
  };
  const over = await finished();
  const real = [...new Set(await Promise.all(roots.filter(existsSync).map(r => realpath(r))))];
  const jobs = [];
  for (const root of real) {
    const keep = await keptIn(root);
    for (const entry of await readdir(root, {withFileTypes: true})) {
      const path = join(root, entry.name);
      if (entry.isDirectory() && !keep.includes(entry.name) && over.has(jobOf(path, roots)) && (await look(path)).folders.length) jobs.push(path);
    }
  }
  if (!jobs.length) return removed;
  const until = Date.now() + LINKS_FOR;
  const lent = await lentJobs([...real, ...(await places()).filter(p => existsSync(p) && !jobOf(p, roots))], roots);
  for (const job of jobs.filter(j => !lent.has(jobOf(j, roots)))) {
    const left = new Set();
    for (;;) {
      const {folders, at} = await look(job);
      const next = folders.find(f => !left.has(f));
      if (!next || at > Date.now() - REST) break;
      left.add(next);
      if (await holdsMore(next)) continue;
      const room = await free();
      if (Date.now() > until || room === null || room < TIGHT) return removed;
      const used = await open();
      if (used === null) return removed;
      if (isOpen(used, job) || !(await finished()).has(jobOf(job, roots))) break;
      await remove(next);
      removed.push(next);
    }
  }
  return removed;
};
