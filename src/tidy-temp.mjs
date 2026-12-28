import {lstat, readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {run, runWhole} from './util.mjs';

const DAY = 86_400_000;
const GB = 1024 ** 3;
/** Left behind by tests, phones and builds, each known by the name it gives. Whatever has another name is somebody else's. */
const LEFT = [/^wt-\d+$/, /^wbp-\w{6}$/, /^huskyline-[a-z-]+-\w{6}$/, /^date-night-\w{6}$/, /^mongo-mem-/, /^maestro_xctestrunner_xcodebuild_output\d+$/, /^tmp\d+\.apk$/];
const LEFT_FOR = 2 * DAY;
/** Jest keeps one cache of some 300 MB for each copy of a repo and never takes one away. One that is missed is made again. */
const JEST = /^jest_\w+$/;
/** Sooner than the rest: once the caches of one day held 23 GB, and a test run makes its own again. */
const JEST_FOR = DAY / 2;

/** The folder itself, also for a program that was started with another one. */
const ownFolder = async () => (await run('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'])).trim();
/** Every path some program has open, or null when that cannot be told: a listing without this very process has left others out too. */
export const openNow = async (list = () => runWhole('/usr/sbin/lsof', ['-n', '-w', '-Fpn'], {timeout: 120_000})) => {
  const {code, out} = await list().catch(() => ({}));
  return code <= 1 && `\n${out}`.includes(`\np${process.pid}\n`) ? out : null;
};

/** How much something holds and when it was last written, with all that is in it. Links are not followed. */
const measure = async path => {
  const own = await lstat(path);
  const all = {size: own.blocks * 512, at: own.mtimeMs};
  if (!own.isDirectory()) return all;
  for (const name of await readdir(path)) {
    const inner = await measure(join(path, name));
    all.size += inner.size;
    all.at = Math.max(all.at, inner.at);
  }
  return all;
};

/**
 * Clears the Mac's own temporary folder, which macOS empties only as it starts: what is known by its name, was not written for days and is
 * open in no program. When it cannot be told what is open, nothing goes. Gives how many went and the GB they held. `all` is for a
 * folder that only our own tests and builds use: nobody else empties it, so there the names do not matter.
 */
export const clearTemp = async ({folder, all = false, open = openNow, now = Date.now()} = {}) => {
  folder ??= await ownFolder();
  const used = await open();
  const done = {removed: 0, gb: 0};
  if (used === null) return done;
  const take = async (path, after = LEFT_FOR) => {
    try {
      const {size, at} = await measure(path);
      if (at >= now - after || used.includes(`${path}/`) || used.includes(`${path}\n`)) return;
      await rm(path, {recursive: true, force: true});
      done.removed++;
      done.gb += size / GB;
    } catch {} // It went by itself meanwhile, or belongs to somebody else.
  };
  for (const name of await readdir(folder)) {
    const path = join(folder, name);
    if (JEST.test(name)) {
      for (const cache of await readdir(path).catch(() => [])) await take(join(path, cache), JEST_FOR);
    } else if (all || LEFT.some(one => one.test(name))) await take(path);
  }
  return {...done, gb: Math.round(done.gb * 10) / 10};
};
