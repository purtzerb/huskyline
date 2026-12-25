import {link, readFile, rename, rm, stat, utimes, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {privateFolder} from './claude.mjs';
import {listQueue} from './heavy.mjs';
import {runningReleases} from './release.mjs';
import {DATA_DIR} from './util.mjs';

/**
 * Each question of the memory to a model is a program of its own, half a gigabyte and a core while it starts. So only a few run
 * at once, counted over all programs of this Mac: the exam, a reading, a lead that looks something up and whatever tries them.
 */

const AT_ONCE = 4;
/** While a release or the tests on the phones run: only somebody who waits for an answer goes on, and more slowly. */
const BESIDE_A_RELEASE = 2;
const LOOK = 15_000;
const PAUSE = 250;

/** The longest question ends itself after four minutes: a place held for longer was never given back. */
const TOO_LONG = 10 * 60_000;

/** One that this user may not even ask about is somebody else's program, which got the number of one of ours that is gone. */
const isAlive = pid => {
  try {
    return pid > 0 && process.kill(pid, 0);
  } catch {
    return false;
  }
};

let seen = {at: 0, busy: false};
const releaseRuns = async () => {
  if (Date.now() - seen.at > LOOK) {
    const [running, queue] = await Promise.all([runningReleases({strict: true}).catch(() => []), listQueue().catch(() => [])]);
    seen = {at: Date.now(), busy: running.length > 0 || queue.some(t => t.kind === 'release' && t.startedAt)};
  }
  return seen.busy;
};

export const createTurns = ({folder = join(DATA_DIR, 'memory/turns'), releasing = releaseRuns, pause = PAUSE, waitFor = LOOK, tooLong = TOO_LONG} = {}) => {
  // Of all that wait in this program, one at a time looks for a free place.
  const lines = {true: Promise.resolve(), false: Promise.resolve()};
  /** Resolves once nothing of this kind is held back by a release. */
  const ready = async (background = false) => {
    while (background && (await releasing())) await setTimeout(waitFor);
  };
  /** Takes a place away from `holder` alone: another program may have cleared it and taken it meanwhile. */
  const free = async (place, holder) => {
    const aside = `${place}.${randomUUID()}`;
    try {
      await rename(place, aside);
    } catch {
      return; // Somebody else was quicker
    }
    if ((await readFile(aside, 'utf8').catch(() => holder)) !== holder) await link(aside, place).catch(() => {});
    await rm(aside, {force: true});
  };
  const take = async background => {
    await privateFolder(folder);
    const own = join(folder, `${process.pid}.${randomUUID()}`);
    const me = `${process.pid} ${randomUUID()}`;
    await writeFile(own, me, {mode: 0o600});
    try {
      for (;;) {
        await ready(background);
        const most = (await releasing()) ? BESIDE_A_RELEASE : AT_ONCE;
        for (let i = 0; i < most; i++) {
          const place = join(folder, String(i));
          try {
            // Its age is that of the turn, not of the waiting.
            await utimes(own, new Date(), new Date());
            await link(own, place);
            return () => free(place, me);
          } catch (error) {
            if (error.code !== 'EEXIST') throw error;
            const [holder, since] = await Promise.all([readFile(place, 'utf8'), stat(place).then(s => s.mtimeMs)]).catch(() => []);
            // Its program is gone and never gave it back.
            if (holder !== undefined && (!isAlive(Number(holder.split(' ')[0])) || Date.now() - since > tooLong)) await free(place, holder);
          }
        }
        await setTimeout(pause);
      }
    } finally {
      await rm(own, {force: true});
    }
  };
  /** Runs `work` when a place is free. `background`: nobody waits for it, so it stays away while a release runs. */
  const inTurn = async (work, {background = false} = {}) => {
    const turn = lines[background].then(() => take(background));
    lines[background] = turn.catch(() => {});
    const give = await turn;
    try {
      return await work();
    } finally {
      await give();
    }
  };
  return {inTurn, ready};
};
