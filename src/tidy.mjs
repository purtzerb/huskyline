import {existsSync} from 'node:fs';
import {readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {busyFolders, freshRepos, IDLE_DAYS, listCopies, removeCopy} from './copies.mjs';
import {OWNER} from './util.mjs';
import {foldersAway} from './work-disk.mjs';

const DAY = 86_400_000;
const EVERY = 20 * 3_600_000;
/** How the phone test tool names a run's folder. Anything else in there was put there by hand. */
const TEST_RUN = /^\d{4}-\d{2}-\d{2}_\d+$/;

const oldRuns = async (folder, before) => {
  const names = (await readdir(folder).catch(() => [])).filter(n => TEST_RUN.test(n));
  const dated = await Promise.all(names.map(async n => ({path: join(folder, n), at: (await stat(join(folder, n))).mtimeMs})));
  return dated.filter(r => r.at < before).map(r => r.path);
};

/**
 * What the daily run takes by itself, and what is left for the owner to decide (`candidates`, one at a time). By itself it takes
 * only copies that are clean, idle and unused, with every commit on the live branch, and old test runs, in areas that turn
 * it on in config.json (`tidy.copies`, `tidy.testRuns`, `tidy.chats`). Age alone is never enough.
 */
export const planTidy = async ({areas, chats, copies}, now = Date.now()) => {
  const before = now - IDLE_DAYS * DAY;
  const runs = await Promise.all(areas.flatMap(a => a.tidy?.testRuns ?? []).map(folder => oldRuns(folder, before)));
  const turnedOn = (area, what) => Boolean(areas.find(a => a.name === area)?.tidy?.[what]);
  const byItself = c => c.verdict === 'done' && c.onLive === true && !c.result && c.at < before && turnedOn(c.area, 'copies');
  const gone = chats.filter(c => c.agent === 'Claude' && c.folderGone && !c.live && c.at < before);
  return {
    copies: copies.filter(byItself).map(c => c.path),
    chats: gone.filter(c => turnedOn(c.area, 'chats')).map(c => ({id: c.id, title: c.title})),
    testRuns: runs.flat(),
    candidates: {
      copies: copies.filter(c => !byItself(c) && !['active', 'gone'].includes(c.verdict) && !(c.at >= before)).map(c => ({
        path: c.path,
        area: c.area,
        branch: c.branch ?? null,
        commit: c.commit,
        lastCommit: c.subject,
        lastUsed: c.at ? new Date(c.at).toISOString() : null,
        tasks: c.tasks?.map(t => `${t.number ? `${t.number}. ` : ''}${t.text}`) ?? [],
        // Uncommitted or ignored work would be lost, so those cannot be removed until it is dealt with.
        removable: c.verdict === 'done' || c.verdict === 'unfinished',
        reasons: [...(c.reasons ?? []), ...(c.result ? [`${c.result} is or may hold a finished app or a result`] : [])],
        backedUpFirst: c.settings ?? [],
        liveBranch: c.live ?? null,
        onLive: c.onLive ?? null,
        notOnLive: c.notOnLive ?? [],
      })),
      chats: gone.filter(c => !turnedOn(c.area, 'chats')).map(c => ({id: c.id, title: c.title, area: c.area})),
    },
  };
};

/**
 * The daily run. It removes nothing at all when it cannot see which programs are running, and fetches first, so that a
 * copy is judged by what the server has now.
 */
export const autoTidy = async ({areas, repos, chats, archiveChat, data}) => {
  await busyFolders();
  const fresh = await freshRepos(repos);
  const all = await chats();
  const plan = await planTidy({areas, chats: all, copies: await listCopies(fresh, all)});
  // Fetching takes minutes. With the volume gone meanwhile, chats and copies on it only look as if they were gone.
  if (foldersAway().length) throw new Error('the volume for agents\' work is not there');
  return runTidy(plan, {removeCopy: async path => removeCopy(path, fresh, await chats(), {byItself: true, data}), archiveChat: async id => {
    // The volume may have been away just as the chats were read.
    if (!existsSync(all.find(c => c.id === id).folder)) await archiveChat(id);
  }});
};

/** Removes exactly the copies named, each checked again first. There is no "all of them". */
export const tidyNamed = (paths, removeCopy) => {
  if (!Array.isArray(paths) || !paths.length) {
    throw new Error(`Nothing is removed without its path. See \`tidyPlan\`, ask ${OWNER} about one, then run copyRemove '{"path":"..."}'.`);
  }
  return runTidy({copies: paths, chats: [], testRuns: []}, {removeCopy});
};

/** Does the plan one thing at a time. Something that cannot go is reported and never stops the rest. */
export const runTidy = async (plan, {removeCopy, archiveChat}) => {
  const done = {at: Date.now(), copies: [], chats: [], testRuns: 0, problems: []};
  const attempt = async (what, work) => {
    try {
      await work();
    } catch (error) {
      done.problems.push(`${what}: ${error.message}`);
    }
  };
  for (const path of plan.copies) await attempt(path, async () => done.copies.push((await removeCopy(path)).removed));
  for (const {id, title} of plan.chats) await attempt(title, async () => {
    await archiveChat(id);
    done.chats.push({id, title});
  });
  for (const path of plan.testRuns) await attempt(path, async () => {
    await rm(path, {recursive: true});
    done.testRuns++;
  });
  return done;
};

export const lastTidy = file => readFile(file, 'utf8').then(JSON.parse, () => null);

/**
 * A launchd job of our own may not read Documents (see tern-server/host.luau), so the server, which can, looks every hour
 * whether a day has passed. `hourly` is what is cleaned up that often.
 */
export const tidyDaily = (file, tidy, hourly = async () => {}) => {
  const look = async () => {
    const last = await lastTidy(file);
    if (last && Date.now() - last.at < EVERY) return;
    await tidy();
  };
  const failed = error => console.error(`Cleanup failed: ${error.message}`);
  // Each on its own, so that one that fails does not hold back the other.
  const safely = () => Promise.all([look().catch(failed), hourly().catch(failed)]);
  setInterval(safely, 3_600_000);
  return safely();
};

export const saveTidy = (file, result) => writeFile(file, JSON.stringify(result, null, 2));
