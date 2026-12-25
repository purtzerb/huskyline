import {createHash} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR, run} from './util.mjs';

/**
 * What the owner's pane shows, kept ready. A view is answered at once with what was read last, also right after a restart, and is
 * read again behind that when somebody looks. One reading serves all who ask. A slow source holds up no page.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** So long an answer waits for the reading it has just begun: the fast ones are always fresh that way. */
export const PATIENCE = 60;
/** After a change they just made themselves, longer: an answer from before it would look as if they had not. */
const MINE = 1500;
/** After a failure a view rests, or a source that is down would be asked with every look. */
const REST = 30 * SECOND;
/** What says only when an answer was made is no change of it. */
const STAMPS = {now: undefined, lookedAt: undefined, madeAt: undefined};
/** Kept answers are written at most this often: a restart needs the last one, not every one. */
const WRITE = 15 * SECOND;
const TICK = MINUTE;

const revOf = (value, text) => createHash('sha1').update(value && typeof value === 'object' && !Array.isArray(value) ? JSON.stringify({...value, ...STAMPS}) : text).digest('hex').slice(0, 16);
/** An answer with the name of what it says, so that whoever has it already is not sent it again. */
export const answerOf = value => {
  const text = JSON.stringify(value ?? null);
  return {text, rev: revOf(value, text)};
};

const atMost = (ms, work) => {
  let timer;
  return Promise.race([work, new Promise(done => (timer = setTimeout(done, ms)))]).finally(() => clearTimeout(timer));
};

/** On battery nothing heavy is read that nobody asked for. */
const onBattery = () => run('/usr/bin/pmset', ['-g', 'batt'], {timeout: 5000}).then(text => text.includes("'Battery Power'"), () => false);

/**
 * `views` names each view: `run` reads it, `fresh` is how old it may be while somebody looks at it, `idle` how old while
 * nobody does (left out: then it is not read), `old` from when on its age is worth a word, `slim` leaves out what the pane
 * does not draw, and `disk: false` keeps it in memory only. `shape` goes up when an answer gets other parts, so that one the
 * version before kept is not given to a pane that cannot read it. `busy` says that the Mac has more
 * important things to do, for what was never read (`first`) or for the rest.
 */
export const createViews = ({views, folder = join(DATA_DIR, 'views'), busy = async () => false, battery = onBattery, now = Date.now, patience = PATIENCE}) => {
  const all = new Map(Object.entries(views).map(([name, view]) => [name, {
    name, old: 10 * MINUTE, slim: v => v, ...view,
    known: null, running: null, given: {}, stale: false, changed: false, version: 0, failedAt: -Infinity, writtenAt: -Infinity, writing: null,
  }]));
  const get = name => {
    const view = all.get(name);
    if (!view) throw new Error(`There is no view called ${name}`);
    return view;
  };
  const fileOf = view => join(folder, `${view.name}.json`);

  const write = view => {
    if (view.disk === false || view.writing) return;
    view.writing = setTimeout(async () => {
      view.writing = null;
      view.writtenAt = now();
      try {
        await mkdir(folder, {recursive: true, mode: 0o700});
        await writePrivate(fileOf(view), {at: view.known.at, shape: view.shape, value: view.known.value});
      } catch (error) {
        console.error(`Pane: ${view.name} could not be kept: ${error.message}`);
      }
    }, Math.max(0, view.writtenAt + WRITE - now()));
    view.writing.unref?.();
  };
  const take = (view, value, at = now()) => {
    const answer = answerOf(view.slim(value));
    const changed = answer.rev !== view.known?.rev;
    view.known = {at, value, ...answer};
    if (changed) write(view);
  };

  let loading = null;
  /** What was read before the restart. A damaged file is like none. */
  const load = () => (loading ??= Promise.all([...all.values()].filter(v => v.disk !== false).map(async view => {
    const kept = await readJsonFile(fileOf(view), null).catch(() => null);
    if (!kept || view.known || !Number.isFinite(kept.at) || kept.value == null || kept.shape !== view.shape) return;
    take(view, kept.value, kept.at);
    view.stale = true;
  })));

  /** One reading at a time. When something changed while it ran, its answer is old before it comes, so it reads again. */
  const renew = view => (view.running ??= (async () => {
    try {
      for (;;) {
        const {version, given} = view;
        view.given = {};
        const value = await view.run(given);
        if (version !== view.version) continue;
        take(view, value);
        view.stale = view.changed = false;
        view.failedAt = -Infinity;
        return value;
      }
    } catch (error) {
      Object.assign(view, {failedAt: now(), error});
      throw error;
    }
  })().finally(() => (view.running = null)));
  /** The same, for when nobody waits for it. */
  const behind = view => {
    if (!view.running && !view.changed && now() - view.failedAt < REST) return null;
    return renew(view).then(() => true, error => {
      if (view.said !== error.message) console.error(`Pane: ${view.name} could not be read: ${error.message}`);
      view.said = error.message;
      return false;
    });
  };

  const read = async (name, {fresh = false, quiet = false} = {}) => {
    const view = get(name);
    await load();
    if (!view.known && !fresh && !view.running && now() - view.failedAt < REST) throw view.error;
    if (fresh) {
      // One that runs already began before they asked.
      if (view.running) view.version++;
      view.given = {fresh};
    }
    if (!view.known || fresh) await renew(view);
    else if (view.changed) await atMost(MINE, renew(view).catch(() => {}));
    else {
      const most = quiet ? view.idle ?? Infinity : view.fresh ?? 0;
      if (view.running || (view.stale && !quiet) || now() - view.known.at >= most) {
        const reading = behind(view);
        if (reading && !quiet) await atMost(patience, reading);
      }
    }
    const {text, rev, at} = view.known;
    return {text, rev, at, coming: Boolean(view.running) || view.stale, old: now() - at >= view.old};
  };

  return {
    has: name => all.has(name),
    load,
    read,
    /** After a change. With `patch` what is known is put right at once, for a view that takes long to read. */
    changed: (name, patch) => {
      const view = get(name);
      view.version++;
      view.stale = true;
      if (view.known && patch) take(view, patch(view.known.value), view.known.at);
      else if (!patch) {
        view.changed = true;
        renew(view).catch(() => {});
      }
    },
    /** Reads what nobody looks at now and then, one after another, and only while the Mac has nothing better to do. */
    start: () => {
      let looking = false;
      const tick = async () => {
        if (looking) return;
        looking = true;
        try {
          await load();
          // One never read has nothing to show, not even after the next restart, so it does not wait for a quiet moment.
          const first = [...all.values()].filter(v => !v.known);
          const due = [...first, ...[...all.values()].filter(v => v.idle && v.known && now() - v.known.at >= v.idle)];
          if (!due.length || (await battery())) return;
          if (await busy({first: true})) return;
          if (await busy({first: false})) due.length = first.length;
          for (const view of due) await behind(view);
        } catch (error) {
          console.error(`Pane: ${error.message}`);
        } finally {
          looking = false;
        }
      };
      setInterval(tick, TICK);
      return tick();
    },
  };
};
