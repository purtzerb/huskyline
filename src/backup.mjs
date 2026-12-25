import {randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, open, readdir, readFile, rename, rm} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {DATA_DIR} from './util.mjs';

/**
 * A daily copy of what Huskyline remembers: every JSON file in the data folder and its `sync` folder. It protects from a
 * damaged or wrongly changed file, not from a lost disk; that is Time Machine's job.
 */

const KEEP = 14;
/**
 * What the first look found holds words of mail that were never confirmed, and has to be gone when its source is. What the owner stopped
 * stays stopped, whatever day is put back.
 */
const LEFT_OUT = new Set(['service.json', 'first-run-found.json', 'sources-off.json']);
const DAY_NAME = /^\d{4}-\d{2}-\d{2}$/;
const BEFORE_RESTORE = /^before-restore-[\dTZ-]+$/;

const namesIn = folder => readdir(folder).catch(error => {
  if (error.code === 'ENOENT') return [];
  throw error;
});

const allNames = async folder => [...(await namesIn(folder)), ...(await namesIn(join(folder, 'sync'))).map(n => `sync/${n}`)];

export const dataFiles = async folder => (await allNames(folder)).filter(n => /\.jsonl?$/.test(n) && !LEFT_OUT.has(n));

const sound = (name, text) => {
  try {
    for (const part of name.endsWith('l') ? text.split('\n').filter(Boolean) : [text]) JSON.parse(part);
    return true;
  } catch {
    return false;
  }
};

/** Files that cannot be read back, and the ones already set aside as damaged. */
export const damagedIn = async (folder = DATA_DIR) => {
  const bad = (await allNames(folder)).filter(n => n.includes('.damaged-'));
  for (const name of await dataFiles(folder)) if (!sound(name, await readFile(join(folder, name), 'utf8'))) bad.push(name);
  return [...bad, ...(await (await import('./then.mjs')).damagedDays(folder))];
};

/**
 * On the disk before it takes its name, so a crash or a power cut leaves the old file or the new one. Until then it has a
 * name nobody else uses, as two programs may write the same file at once.
 */
export const writeWhole = async (file, content) => {
  await mkdir(dirname(file), {recursive: true, mode: 0o700});
  const own = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    const handle = await open(own, 'wx', 0o600);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(own, file);
  } catch (error) {
    await rm(own, {force: true});
    throw error;
  }
};

export const dayOf = at => new Date(at).toLocaleDateString('en-CA');

export const backupDays = async (folder = DATA_DIR) => (await namesIn(join(folder, 'backups'))).filter(n => DAY_NAME.test(n)).sort();

/** Makes today's copy unless there is one. Gives its day, or null when nothing was done. */
export const makeBackup = async (folder = DATA_DIR, now = Date.now()) => {
  const root = join(folder, 'backups');
  const day = dayOf(now);
  if (existsSync(join(root, day))) return null;
  for (const name of await namesIn(root)) if (name.startsWith('.partial-')) await rm(join(root, name), {recursive: true, force: true});
  const partial = join(root, `.partial-${process.pid}`);
  let copied = 0;
  for (const name of await dataFiles(folder)) {
    const content = await readFile(join(folder, name));
    // A damaged file must not pass for a copy.
    if (!sound(name, content.toString())) continue;
    await writeWhole(join(partial, name), content);
    copied++;
  }
  if (!copied) return null;
  await rename(partial, join(root, day));
  // While something is damaged, the old copies may be the only good ones, so none is thrown away.
  if (!(await damagedIn(folder)).length) {
    for (const old of (await backupDays(folder)).slice(0, -KEEP)) await rm(join(root, old), {recursive: true});
  }
  return day;
};

export const listBackups = async (folder = DATA_DIR) => {
  const root = join(folder, 'backups');
  const names = (await namesIn(root)).filter(n => DAY_NAME.test(n) || BEFORE_RESTORE.test(n)).sort();
  return Promise.all(names.map(async name => ({name, files: await dataFiles(join(root, name))})));
};

/**
 * Puts one copy back, or only `file` of it. What is there now is kept first, under `before-restore-…`, which can be
 * restored the same way. That one holds whatever was there, so its damaged files are skipped and named; in a daily copy
 * they stop the restore. Call it only while no server runs.
 */
export const restoreBackup = async (name, folder = DATA_DIR, {file: only, now = Date.now()} = {}) => {
  if (!DAY_NAME.test(name ?? '') && !BEFORE_RESTORE.test(name ?? '')) throw new Error('Say which copy, as `backups` names it');
  const from = join(folder, 'backups', name);
  const held = await dataFiles(from);
  if (!held.length) throw new Error(`There is no copy called ${name}`);
  if (only !== undefined && !held.includes(only)) throw new Error(`That copy has no ${only}. It holds: ${held.join(', ')}`);
  const contents = [];
  const skipped = [];
  for (const file of only === undefined ? held : [only]) {
    const content = await readFile(join(from, file));
    if (sound(file, content.toString())) contents.push([file, content]);
    else if (only === undefined && BEFORE_RESTORE.test(name)) skipped.push(file);
    else throw new Error(`${file} in that copy is damaged, so nothing was changed`);
  }
  if (!contents.length) throw new Error('Every file in that copy is damaged, so nothing was changed');
  const files = contents.map(([file]) => file);
  const kept = `before-restore-${new Date(now).toISOString().replace(/[:.]/g, '-')}`;
  const aside = join(folder, 'backups', kept);
  for (const file of await dataFiles(folder)) await writeWhole(join(aside, file), await readFile(join(folder, file)));
  // What was set aside as damaged is dealt with once a good copy is back.
  for (const file of await allNames(folder)) {
    if (!files.includes(file.split('.damaged-')[0]) || !file.includes('.damaged-')) continue;
    await mkdir(dirname(join(aside, file)), {recursive: true, mode: 0o700});
    await rename(join(folder, file), join(aside, file));
  }
  for (const [file, content] of contents) await writeWhole(join(folder, file), content);
  return {restored: name, files, ...(skipped.length && {skippedAsDamaged: skipped}), before: kept};
};

/** The server looks every hour, so a Mac that slept through midnight still gets its copy. */
export const backupDaily = (folder = DATA_DIR) => {
  let running = false;
  const look = async () => {
    if (running) return;
    running = true;
    try {
      await makeBackup(folder);
      // Loaded only here, as the memory writes its own files with what this file offers, and not at all without a memory.
      if (existsSync(join(folder, 'memory/facts.db'))) await (await import('./memory-store.mjs')).backupStore(folder, dayOf(Date.now()));
      await (await import('./then.mjs')).backupThen(folder, dayOf(Date.now()));
    } catch (error) {
      console.error(`Backup failed: ${error.message}`);
    } finally {
      running = false;
    }
  };
  setInterval(look, 3_600_000);
  return look();
};
