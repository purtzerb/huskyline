import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {appendFile, copyFile, mkdir, open, readdir, readFile, rename, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {brotliCompressSync, brotliDecompressSync, constants as zlib} from 'node:zlib';
import {dayOf, writeWhole} from './backup.mjs';
import {createJobWatch} from './job-watch.mjs';
import {leaks} from './map-safety.mjs';
import {mask} from './mask.mjs';
import {isHealth, isKey, isMoney} from './private.mjs';
import {DATA_DIR} from './util.mjs';
import {momentOf} from './when.mjs';

/**
 * How things stood, once an hour, for the question "how was it then?". It cannot be made up later, so it is kept for years:
 * a line of JSON per hour, a file per day, packed once the day is over. Nothing is thrown away here.
 *
 * Times are told as the memory tells them: kept in milliseconds, a day begins and ends at midnight where the owner is, and what
 * was true "on" a day is what was true at its end.
 */

const HOUR = 3_600_000;
const LOOK_EVERY = 5 * 60_000;
/** One slow source must not cost the hour all the others. */
const PATIENCE = 90_000;
/** Without a picture for longer than this, things may have changed unseen. */
const GAP = 1.5 * HOUR;
const LONGEST = 160;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl(\.br)?$/;
const LEFT_OUT = '(left out)';

const placeOf = folder => join(folder, 'then');
const namesIn = folder => readdir(folder).catch(error => {
  if (error.code === 'ENOENT') return [];
  throw error;
});
const readOr = file => readFile(file).catch(error => {
  if (error.code === 'ENOENT') return null;
  throw error;
});
const hourOf = at => Math.floor(at / HOUR);

/** One line, cut short. What looks like a secret, a code, money or health is left out whole: this is kept for years. */
export const plainLine = text => {
  const line = String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  if (leaks(line) || mask(line) !== line || isKey(line) || isMoney(line) || isHealth(line)) return LEFT_OUT;
  return line.length > LONGEST ? `${line.slice(0, LONGEST - 1).trimEnd()}…` : line;
};

const linesOf = text => text.split('\n').flatMap(line => {
  try {
    const found = JSON.parse(line);
    return Number.isFinite(found?.at) ? [found] : [];
  } catch {
    return []; // Empty, or cut off when the Mac went down
  }
});
/**
 * One hour is much like the last. Brotli sees that far back and gzip does not, which makes a day some fifteen times smaller.
 * It has no checksum of its own, so one stands in the last line.
 */
const sumOf = text => createHash('sha256').update(text).digest('hex');
const packed = text => brotliCompressSync(`${text}${JSON.stringify({sum: sumOf(text)})}\n`, {params: {[zlib.BROTLI_PARAM_LGWIN]: 24, [zlib.BROTLI_PARAM_QUALITY]: 9}});
const unpacked = content => {
  const whole = brotliDecompressSync(content).toString();
  const cut = whole.lastIndexOf('\n', whole.length - 2) + 1;
  const text = whole.slice(0, cut);
  if (JSON.parse(whole.slice(cut)).sum !== sumOf(text)) throw new Error('It is not what was packed');
  return text;
};
const joined = (...lists) => [...new Map(lists.flat().map(l => [l.at, l])).values()].sort((a, b) => a.at - b.at);

/** What was kept of one day, from the packed file and the open one. */
const readDay = async (place, day) => {
  const [closed, plain] = await Promise.all([readOr(join(place, `${day}.jsonl.br`)), readOr(join(place, `${day}.jsonl`))]);
  let damaged = false;
  let before = [];
  if (closed) {
    try {
      before = linesOf(unpacked(closed));
    } catch {
      damaged = true;
    }
  }
  return {lines: joined(before, plain ? linesOf(plain.toString()) : []), damaged};
};
const daysIn = async place => [...new Set((await namesIn(place)).flatMap(n => n.match(DAY_FILE)?.[1] ?? []))].sort();

/** The open file goes only once the packed one is on the disk and can be read back. */
const packDay = async (place, day, lines) => {
  const file = join(place, `${day}.jsonl.br`);
  const text = lines.map(l => `${JSON.stringify(l)}\n`).join('');
  await writeWhole(file, packed(text));
  if (unpacked(await readFile(file)) !== text) throw new Error(`${file} could not be read back`);
  await rm(join(place, `${day}.jsonl`), {force: true});
};
const pack = async (place, today) => {
  for (const name of await namesIn(place)) {
    const [, day, closed] = name.match(DAY_FILE) ?? [];
    if (!day || closed || day >= today) continue;
    const {lines, damaged} = await readDay(place, day);
    if (damaged) await rename(join(place, `${day}.jsonl.br`), join(place, `${day}.jsonl.br.damaged-${Date.now()}`));
    if (lines.length) await packDay(place, day, lines);
  }
};

/** Added at the end, behind a line that a crash may have cut off. */
const append = async (place, day, entry) => {
  await mkdir(place, {recursive: true, mode: 0o700});
  const file = join(place, `${day}.jsonl`);
  const handle = await open(file, 'a+', 0o600);
  let cut = false;
  try {
    const {size} = await handle.stat();
    if (size) cut = (await handle.read(Buffer.alloc(1), 0, 1, size - 1)).buffer[0] !== 10;
  } finally {
    await handle.close();
  }
  await appendFile(file, `${cut ? '\n' : ''}${JSON.stringify(entry)}\n`, {mode: 0o600});
};

/** `parts` are the sources by name, each asked anew for every picture. */
export const createThen = ({parts = {}, folder = DATA_DIR, now = Date.now, patience = PATIENCE, watch = createJobWatch({folder, now})} = {}) => {
  const place = placeOf(folder);

  const take = async () => {
    const at = now();
    const entry = {at};
    const missing = [];
    await Promise.all(Object.entries(parts).map(async ([name, read]) => {
      let timer;
      const late = new Promise((_, fail) => (timer = setTimeout(fail, patience, new Error('it took too long'))));
      try {
        entry[name] = await Promise.race([read(), late]);
        await watch.ran(`Hourly picture, ${name}`);
      } catch (error) {
        // Told apart from "there was nothing".
        missing.push(name);
        await watch.ran(`Hourly picture, ${name}`, error);
      } finally {
        clearTimeout(timer);
      }
    }));
    if (missing.length) entry.missing = missing.sort();
    await append(place, dayOf(at), entry);
    return entry;
  };

  const lastAt = async () => {
    // A clock that was once ahead leaves pictures of a time to come, which are not the last one.
    const day = (await daysIn(place)).findLast(d => d <= dayOf(now()));
    return day ? (await readDay(place, day)).lines.findLast(l => l.at <= now())?.at ?? 0 : 0;
  };
  /** Takes this hour's picture unless there is one, also after a restart. */
  const look = async () => {
    if (hourOf(await lastAt()) === hourOf(now())) return null;
    const entry = await take();
    await pack(place, dayOf(now()));
    return entry;
  };

  return {
    look,
    start: () => {
      let looking = false;
      const tick = async () => {
        if (looking) return;
        looking = true;
        await watch.watched('Hourly picture', look)();
        looking = false;
      };
      setInterval(tick, LOOK_EVERY);
      return tick();
    },
    /** The last picture taken at or before that moment. `part` gives only one part of it. */
    show: async ({at: said, part} = {}) => {
      const at = Math.min(momentOf(said, {end: true, now: now()}), now());
      const days = await daysIn(place);
      const damaged = [];
      let found;
      for (const day of days.filter(d => d <= dayOf(at)).reverse()) {
        const kept = await readDay(place, day);
        if (kept.damaged) damaged.push(day);
        found = kept.lines.findLast(l => l.at <= at);
        if (found) break;
      }
      const broken = damaged.length ? `The file of ${damaged.join(' and ')} is damaged. \`huskyline restore '{"name":"<a day from huskyline backups>","file":"then"}'\` puts it back.` : null;
      if (!found) {
        const first = days.length ? (await readDay(place, days[0])).lines[0] : null;
        throw new Error(broken ?? (first ? `Nothing was kept that early: it begins ${new Date(first.at).toLocaleString('en-CA', {hour12: false})}` : 'Nothing has been kept yet'));
      }
      const {at: taken, missing, ...rest} = found;
      if (part !== undefined && !Object.hasOwn(rest, part)) throw new Error(`That picture has no "${part}". It has: ${Object.keys(rest).join(', ')}`);
      return {
        asked: new Date(at).toISOString(), at: new Date(taken).toISOString(),
        ...(at - taken > GAP && {gap: `Nothing was kept for the ${Math.round((at - taken) / HOUR)} hours before that moment, so things may have changed unseen`}),
        ...(broken && {damaged: broken}),
        ...(missing && {missing}),
        ...(part === undefined ? rest : {[part]: rest[part]}),
      };
    },
  };
};

/** Days found sound, by size and time: one that is over never changes. */
const checked = new Map();
const isSound = async file => {
  const handle = await open(file);
  let stamp;
  try {
    const {size, mtimeMs} = await handle.stat();
    stamp = `${size}:${mtimeMs}`;
  } finally {
    await handle.close();
  }
  if (checked.get(file) === stamp) return true;
  try {
    unpacked(await readFile(file));
  } catch {
    return false;
  }
  checked.set(file, stamp);
  return true;
};
const packedIn = async place => (await namesIn(place)).filter(n => n.endsWith('.jsonl.br'));

/** Packed days that cannot be read back, and those set aside as such. While there are any, no old backup is thrown away. */
export const damagedDays = async folder => {
  const place = placeOf(folder);
  const bad = (await namesIn(place)).filter(n => n.includes('.damaged-'));
  for (const name of await packedIn(place)) if (!(await isSound(join(place, name)))) bad.push(name);
  return bad.map(n => `then/${n}`);
};

/** Into the daily backup, only what can be read back. A copy takes no room on this Mac's disk until one of the two changes, and past days never do. */
export const backupThen = async (folder, day) => {
  const to = join(folder, 'backups', day);
  if (!(await namesIn(to)).length || (await namesIn(join(to, 'then'))).length) return false;
  const damaged = await damagedDays(folder);
  const names = (await namesIn(placeOf(folder))).filter(n => DAY_FILE.test(n) && !damaged.includes(`then/${n}`));
  if (!names.length) return false;
  const partial = join(to, '.then-partial');
  await rm(partial, {recursive: true, force: true});
  await mkdir(partial, {recursive: true, mode: 0o700});
  for (const name of names) await copyFile(join(placeOf(folder), name), join(partial, name), constants.COPYFILE_FICLONE);
  await rename(partial, join(to, 'then'));
  return true;
};

/** Puts back what a copy has and the folder has not. What was kept since stays, so nothing is ever replaced by less. */
export const restoreThen = async (name, folder = DATA_DIR, now = Date.now()) => {
  const from = join(folder, 'backups', name, 'then');
  const days = await daysIn(from);
  if (!days.length) throw new Error(`The copy ${name} holds no hourly pictures`);
  const place = placeOf(folder);
  await mkdir(place, {recursive: true, mode: 0o700});
  let back = 0;
  for (const day of days) {
    const [old, kept] = await Promise.all([readDay(from, day), readDay(place, day)]);
    const there = new Set(kept.lines.map(l => l.at));
    const fresh = old.lines.filter(l => !there.has(l.at));
    // The server may be writing to today's, so that one is only added to.
    if (day >= dayOf(now)) for (const line of fresh) await append(place, day, line);
    else if (fresh.length) {
      await packDay(place, day, joined(old.lines, kept.lines));
      // Nothing could be read from those, and the day is whole again.
      for (const aside of await namesIn(place)) if (aside.startsWith(`${day}.jsonl.br.damaged-`)) await rm(join(place, aside));
    }
    back += fresh.length;
  }
  return {restored: name, pictures: back};
};
