import {readFile, readdir, readlink, realpath, stat} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import {diskFree} from './heavy-needs.mjs';
import {openNow} from './tidy-temp.mjs';
import {git, namesOf, run, usualName} from './util.mjs';

const IDLE_FOR = 2 * 86_400_000;
/** In GB. */
const TIGHT = 20;

const APP_BUILD = /\/android\/(?:.+\/)?build\/(?:intermediates|generated)$|\/android\/app\/\.cxx$/;
/** What only Xcode names so, in a DerivedData folder. Its products and logs lie beside them. */
const XCODE = new Set(['ModuleCache.noindex', 'Index.noindex', 'Intermediates.noindex']);
/** What a build of an app makes on the way. Beside it lie the finished app, test results and reports, so a build folder never goes whole. */
export const onTheWay = path => XCODE.has(basename(path)) || APP_BUILD.test(path);

const JEST = /^jest_\w+$/;
/** What a folder has beside it when installing or building makes it again. `beside` is all that lies next to it. */
const madeAgain = (path, beside) => {
  const name = basename(path);
  if (name === 'node_modules' || name === '.next') return beside.has('package.json');
  if (name === 'target') return beside.has('Cargo.toml');
  if (JEST.test(name)) return true;
  const parent = basename(dirname(path));
  return onTheWay(path) || (name === '.gradle' && (parent === 'android' || (parent === 'app' && basename(dirname(dirname(path))) === 'android')));
};

const changedAt = path => stat(path).then(s => Math.max(s.mtimeMs, s.ctimeMs), () => 0);

/** All in one folder that can be made again, when anything else in it last changed, and where its links to packages lead. */
const look = async folder => {
  const found = {path: folder, builds: [], links: [], at: await changedAt(folder)};
  const walk = async path => {
    const entries = await readdir(path, {withFileTypes: true});
    const beside = new Set(entries.map(e => e.name));
    const files = [];
    for (const entry of entries) {
      const inner = join(path, entry.name);
      if (entry.isSymbolicLink()) {
        if (entry.name === 'node_modules') found.links.push(await realpath(inner).catch(async () => resolve(path, await readlink(inner))));
      } else if (!entry.isDirectory()) files.push(inner);
      else if (madeAgain(inner, beside)) found.builds.push(inner);
      else if (entry.name === '.git') files.push(join(inner, 'index'), join(inner, 'logs/HEAD'));
      else await walk(inner);
    }
    // In parts, so that a folder of thousands of pictures does not fill the queue of the whole server.
    for (let i = 0; i < files.length; i += 64) found.at = Math.max(found.at, ...(await Promise.all(files.slice(i, i + 64).map(changedAt))));
  };
  await walk(folder);
  return found;
};

const RESULTS = ['*.apk', '*.aab', '*.ipa', '*.app', '*.dmg', '*.xcresult', '*.xcarchive', '*.dSYM', 'mapping.txt', 'reports', '*[tT]est-results', '.env*'];
const firstIn = async (paths, names) => (await run('/usr/bin/find', [...paths, '(', ...names.flatMap(n => ['-o', '-name', n]).slice(1), ')', '-print', '-quit'], {timeout: 300_000})).trim();
/** The first finished app, test result or settings file in these folders, or ''. Packages come with such files, and with them again; in `.next` a page can have such a name. */
export const resultIn = async paths => {
  const builds = paths.filter(p => !['node_modules', 'Pods', '.next'].includes(basename(p)));
  return builds.length ? firstIn(builds, RESULTS) : '';
};
/** Something in it that no tool brings back: a repo somebody works on in place, files git keeps or has not been told to ignore, or a result. */
export const holdsMore = async path => {
  const kept = await git(dirname(path), ['ls-files', '--cached', '--others', '--exclude-standard', '--', basename(path)]).catch(error => {
    if (/not a git repository/.test(error.message)) return '';
    throw error;
  });
  return Boolean(kept || (await firstIn([path], ['.git'])) || (await resultIn([path])));
};

/** The names in `.keep`, whichever name of the folder it was written under. */
export const keptIn = async folder => {
  const lists = await Promise.all(namesOf(usualName(folder)).map(f => readFile(join(f, '.keep'), 'utf8').catch(() => '')));
  return lists.join('\n').split('\n').map(n => n.trim()).filter(Boolean);
};

const uses = (open, path) => open.includes(`${path}/`) || open.includes(`${path}\n`);
const remove = path => run('/usr/bin/nice', ['-n', '19', '/bin/rm', '-rf', path], {timeout: 3_600_000});

/**
 * Takes packages, build output and test caches out of the folders agents worked in, once nothing else in a folder changed for two
 * days, no program has anything open there and no other folder borrows its packages. The work itself stays, also when it is not
 * committed. `roots` hold one folder for each job; one named in a root's `.keep` stays whole. When it cannot be told what is open,
 * nothing goes. `dry` only tells what would go.
 *
 * While local Time Machine snapshots hold what was deleted, deleting millions of files takes room instead of giving it. Once
 * that took the Mac from 21 to 12 GB free. So on a tight disk it stops as soon as free space falls; the next day does the rest.
 */
export const clearBuilds = async ({roots, open = openNow, free = diskFree, now = Date.now(), dry = false}) => {
  const done = {removed: [], problems: []};
  const freeBefore = await free();
  const folders = [];
  for (const given of roots) {
    const root = await realpath(given).catch(() => null);
    if (!root) {
      // What lies behind a link that leads nowhere now may borrow from any other.
      if (await readlink(given).catch(() => null)) return {...done, problems: [`${given} leads nowhere, so nothing was cleared`]};
      continue;
    }
    const keep = await keptIn(given);
    for (const entry of await readdir(root, {withFileTypes: true})) {
      if (!entry.isDirectory()) continue;
      const path = join(root, entry.name);
      try {
        folders.push({...(await look(path)), keep: keep.includes(entry.name)});
      } catch (error) {
        // One that cannot be read whole may borrow from any other, so this time nothing goes.
        if (error.code !== 'ENOENT') return {...done, problems: [`${path}: ${error.message}`]};
      }
    }
  }
  const idle = f => !f.keep && f.at < now - IDLE_FOR;
  const lent = new Set();
  const lend = borrower => {
    for (const lender of folders) {
      if (lent.has(lender) || !borrower.links.some(link => link.startsWith(`${lender.path}/`))) continue;
      lent.add(lender);
      lend(lender);
    }
  };
  folders.filter(f => !idle(f)).forEach(lend);
  let used;
  let readAt = -Infinity;
  for (const folder of folders) {
    if (!folder.builds.length || !idle(folder) || lent.has(folder)) continue;
    // A reading takes many seconds, so one serves the folders that go within a minute of it.
    if (performance.now() - readAt > 60_000) {
      used = await open();
      readAt = performance.now();
    }
    if (used === null) return done;
    if (uses(used, folder.path)) continue;
    for (const path of folder.builds) {
      const left = await free();
      if (left !== null && left < TIGHT && left < freeBefore - 1) {
        done.problems.push(`Stopped with ${Math.round(left)} GB free: snapshots still hold what was deleted`);
        return done;
      }
      try {
        if (await holdsMore(path)) continue;
        if (!dry) await remove(path);
        done.removed.push(path);
      } catch (error) {
        done.problems.push(`${path}: ${error.message}`);
      }
    }
  }
  return done;
};
