import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {clearAsked} from './recall-asked.mjs';
import {DATA_DIR} from './util.mjs';

/**
 * What is read for the owner today: mail, calendars, Slack, notes and chats, each of which they can stop with a tap and start again.
 * The settings say what there is; what was stopped here lies in a file of its own, as a tap never changes the settings.
 */
export const FILE = 'sources-off.json';

/** {key: since when}, or null when the file cannot be read. */
const stoppedIn = folder => {
  try {
    const stopped = JSON.parse(readFileSync(join(folder, FILE), 'utf8'));
    return stopped && typeof stopped === 'object' && !Array.isArray(stopped) ? stopped : null;
  } catch (error) {
    return error.code === 'ENOENT' ? {} : null;
  }
};
/**
 * Whether the owner stopped this one. Asked again before every step, as "Stop" means at once and also ends what is running. While the
 * file cannot be read everything counts as stopped, rather than read what was.
 */
export const isStopped = (key, folder = DATA_DIR) => {
  const stopped = stoppedIn(folder);
  return !stopped || Object.hasOwn(stopped, key);
};
/** What is stopped now, to see later whether something came on top. Null when it cannot be read. */
export const stoppedNow = (folder = DATA_DIR) => {
  const stopped = stoppedIn(folder);
  return stopped && new Set(Object.keys(stopped));
};
export class Stopped extends Error {
  constructor() {
    super('It was stopped, so it is not read');
  }
}
export const refuseStopped = (key, folder) => {
  if (isStopped(key, folder)) throw new Stopped();
};

const KINDS = {mail: 'Mail', calendar: 'Calendar', slack: 'Slack', notes: 'Notes', texts: 'Texts'};
const LATE = 26 * 3_600_000;

/**
 * `sources` are all of the settings, `keyOf` names one as the sync does, `chats` says whether the memory reads them, `code` the projects
 * with code. `noteOf(key)` is what else ends with it, and `onChange` lets whoever holds a connection open or close it at once.
 */
export const createConnected = ({folder = DATA_DIR, sources, keyOf, chats = () => false, code = () => [], noteOf = () => undefined, onChange = () => {}, now = Date.now}) => {
  let queue = Promise.resolve();
  const known = () => sources().filter(s => !s.off);
  const view = async () => {
    const broken = stoppedIn(folder) === null;
    const {sources: marks = {}} = await readJsonFile(join(folder, 'sync/state.json'), {});
    const projects = code();
    return {...(broken && {broken}), sources: [
      ...known().map(s => {
        const key = keyOf(s);
        const okAt = marks[key]?.okAt ?? null;
        return {key, kind: s.type, name: KINDS[s.type] ?? s.type, who: s.address ?? s.name ?? '', ...(s.project && {project: s.project}), on: !isStopped(key, folder), okAt, ...(noteOf(key) && {note: noteOf(key)}), late: !isStopped(key, folder) && okAt !== null && now() - okAt > LATE};
      }),
      ...(chats() ? [{key: 'chats', kind: 'chats', name: 'Your chats', who: 'for the memory and its search', on: !isStopped('chats', folder), note: 'Your agents go on as they are', okAt: null, late: false}] : []),
      ...(projects.length ? [{key: 'code', kind: 'code', name: 'Code', who: projects.join(', '), on: true, fixed: true, okAt: null, late: false}] : []),
    ]};
  };
  return {
    view,
    set: ({key, on}) => (queue = queue.catch(() => {}).then(async () => {
      if (typeof on !== 'boolean') throw new Error('Say "on": true or false');
      if (key !== 'chats' && !known().some(s => keyOf(s) === key)) throw new Error('There is no such source');
      // One that cannot be read had stopped everything, and only what is started here reads again.
      const {[key]: since, ...rest} = stoppedIn(folder) ?? Object.fromEntries([...known().map(keyOf), 'chats'].map(k => [k, now()]));
      await writePrivate(join(folder, FILE), on ? rest : {...rest, [key]: since ?? now()});
      if (!on) await clearAsked(folder);
      await onChange();
      return view();
    })),
  };
};
