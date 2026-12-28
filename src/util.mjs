import {execFile} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {realpath} from 'node:fs/promises';
import {homedir, tmpdir, userInfo} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const HOME = homedir();
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.HUSKYLINE_DATA ?? join(HOME, '.local/state/huskyline');
export const PORT = Number(process.env.HUSKYLINE_PORT ?? 4737);
export const BASE_URL = `http://127.0.0.1:${PORT}`;
/** Tern's installer takes the home folder's Applications where the Mac's own cannot be written. */
export const TERN = process.env.HUSKYLINE_TERN ?? join(existsSync('/Applications/Tern.app') || !existsSync(join(HOME, 'Applications/Tern.app')) ? '/' : HOME, 'Applications/Tern.app/Contents/MacOS/tern');
/** How a chat calls Huskyline. */
export const WB = `node ${ROOT}/src/cli.mjs`;

/** The owner's own folder: settings, and `lead/` with rules, project map and notes. Beside the code when it has them there. */
export const PRIVATE = process.env.HUSKYLINE_HOME ?? (existsSync(join(ROOT, 'config.json')) ? ROOT : join(HOME, '.config/huskyline'));
export const CONFIG = process.env.HUSKYLINE_CONFIG ?? join(PRIVATE, 'config.json');
export const TASKS = process.env.HUSKYLINE_TASKS ?? join(HOME, '.cache/huskyline-tasks');

export const expand = path => path.replace(/^~(?=\/|$)/, HOME);

const readSettings = () => {
  try {
    return JSON.parse(readFileSync(CONFIG, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`${CONFIG} cannot be read: ${error.message}`);
  }
};
/** As they were at the start. Projects are read afresh by `loadConfig`. */
export const SETTINGS = readSettings();

/** Who all of this works for, as chats and pages say it. */
export const OWNER = SETTINGS.me?.name ?? 'the owner';
/** What the owner calls all of this. Ids, folders, commands and what is stored keep the name below; only what they see says this one. */
export const APP_NAME = SETTINGS.appName ?? 'Huskyline';
/** As it is stored. The app at Slack, the helper for Mail and the project at Google are called that by others, and keep it. */
const STORED = 'Huskyline';
const STORED_NAME = new RegExp(`(?<!\\b(?:project|called) )\\b${STORED}\\b(?! (?:reader|Mail)\\b)`, 'g');
export const shown = text => text.replace(STORED_NAME, () => APP_NAME);
/** A page as it is sent: with what every page has (`web/name.js`). */
export const dressed = html => html.replace('</title>', `</title>\n<script src="/name.js" data-name="${encodeURIComponent(APP_NAME)}"></script>`);
const CALLED = new Set([APP_NAME, 'Husky', 'Huskyline'].map(n => n.toLowerCase()));
/** A project named the way they call it is the one that is stored. */
export const storedName = name => (typeof name === 'string' && CALLED.has(name.trim().toLowerCase()) ? STORED : name);
/** What a search looks through: whichever of the names somebody types, a text with one of them is found. */
export const underAllNames = text => (new RegExp(`\\b(?:${[...CALLED, STORED].join('|')})\\b`, 'i').test(text) ? `${text} ${[...CALLED, STORED].join(' ')}` : text);
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const OWNER_WORDS = escaped(OWNER);
/** Whether a name is the owner's: "Kim" and "Kim Lee", not "Kimberly". */
export const OWNS = new RegExp(`^${OWNER_WORDS}\\b`, 'i');
/** Where new projects are made. */
export const CODE_FOLDER = SETTINGS.codeFolder ?? '~/Projects';

/** Parts that cost money, need another program, or tidy up by themselves. Each is off until the settings turn it on. */
export const FEATURES = {
  chatWindow: 'shows the lead chat on the Chat page and takes what you write there; without it, Chat opens the lead chat in Tern',
  map: 'checks the project map every night with a small Claude model (at most $0.60 a night)',
  cleanup: 'removes merged, idle code copies and archives chats of deleted folders once a day',
  watchman: 'drops the folders Watchman no longer needs to follow, and restarts it when it grows',
  daemons: 'ends idle Gradle and Kotlin daemons and test databases that agents left behind',
  queue: 'refuses whole test suites and builds that an agent starts outside the queue, and says how to put them in',
  fsevents: 'restarts macOS\' fseventsd when it holds more than 8 GB and nothing heavy runs (needs a sudo rule, and can unmount disk images for minutes)',
  simulators: 'shows booted iOS simulators on the Machine page (needs Xcode)',
  gemini: 'hands reviews and builds to Google\'s `agy`',
  printer: 'prepares and watches prints on a Bambu Lab H2D',
  memory: 'keeps what it reads in mail, Slack, calendars, meeting notes and your chats as facts on this Mac, sorted by Claude (at most $1 after each sync and $2 a day)',
  releaseNotes: 'has a small Claude model say in one sentence what each commit changes for people, on the Releases page (at most $0.80 a day)',
  things: 'puts what you decided about each idea, request or question before your lead chat again, also after it was shortened',
  data: 'plans, applies and undoes changes to a MongoDB database',
};
export const feature = name => SETTINGS.features?.[name] === true;
/** For a part that somebody switched on in the running server, once it stands in the settings. */
export const switchedOn = name => {
  SETTINGS.features = {...SETTINGS.features, [name]: true};
};
export const needsFeature = name => {
  if (!feature(name)) throw new Error(`This part is off. It ${FEATURES[name]}. To turn it on, set "features": {"${name}": true} in ${CONFIG} and run \`restart\``);
};

/** Where the volume for agents' work is, or null on a Mac without one. */
export const WORK_MOUNT = SETTINGS.workDisk ? join('/Volumes', SETTINGS.workDisk.name ?? 'Agents') : null;
/** Folders that lie on the volume for work, see work-disk.mjs: each is a link, and what was in it before lies beside it. */
const MOVED = (SETTINGS.workDisk?.folders ?? []).map(expand);
const OTHER_NAMES = MOVED.map(path => ({path, others: [join(WORK_MOUNT, basename(path)), `${path}.main`]}));
const under = (path, folder) => path === folder || path?.startsWith(`${folder}/`);
/** The name everybody uses for it, whichever it was given by. */
export const usualName = path => {
  for (const {path: usual, others} of OTHER_NAMES) for (const other of others) if (under(path, other)) return usual + path.slice(other.length);
  return path;
};
/** All names of a folder. Programs say where they are by the real one, which a link hides. */
export const namesOf = path => {
  const usual = usualName(path);
  return [usual, ...OTHER_NAMES.filter(o => under(usual, o.path)).flatMap(o => o.others.map(other => other + usual.slice(o.path.length)))];
};
/**
 * Where these folders really lie, for whoever checks that a file is in one of them: `realpath` of the file has to begin with one of
 * these. A folder of agents lies in two places, the volume and beside its link, and the link leads to only one of them.
 */
export const realPlaces = async folders => {
  const names = [...new Set(folders.flatMap(namesOf))];
  return [...new Set((await Promise.all(names.map(n => realpath(n).catch(() => null)))).filter(Boolean))];
};

const BIN = [join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', join(HOME, '.bun/bin')];
/** A program by its full path. One started at login has a short PATH, so the usual folders are looked in first. */
export const program = name => process.env[`HUSKYLINE_${name.toUpperCase()}`] ?? BIN.map(folder => join(folder, name)).find(existsSync) ?? (name === 'node' ? process.execPath : name);

/** Only name, folders and repos are needed. `extraRepos` are copied for a batch only when picked; `demos` is where videos go; `liveUnknown` names repos whose copies are never removed unasked; `branches` say where each repo is live and what is next: `tags` begin the names of its production releases, `errors` says where its errors are seen and `back` how a release is taken back; `workers` are parts of a repo that go out on their own, by tags; `workDays` are the days somebody works on it, like "weekdays", so that its questions can wait until they begin again; `data` marks the project whose database `huskyline dataPlan` changes; `switches` is the file of one repo that says what each feature switch is for; `ships` names what else goes live for it: `repos` no batch copies, and `hosts` reached by ssh. */
export const loadConfig = (file = CONFIG) => {
  if (!existsSync(file)) throw new Error(`Huskyline is not set up yet: there is no ${file}. Run: ${ROOT}/install.sh`);
  const {areas = []} = JSON.parse(readFileSync(file, 'utf8'));
  return areas.map(a => ({...a, tasks: a.tasks ? expand(a.tasks) : join(TASKS, a.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'))})).map(a => ({
    ...a,
    todo: a.todo && expand(a.todo),
    folders: [...a.folders.map(expand), a.tasks].flatMap(f => namesOf(f)),
    demos: a.demos ? expand(a.demos) : join(expand(a.folders[0] ?? a.tasks), 'demos'),
    repos: a.repos.map(expand),
    extraRepos: (a.extraRepos ?? []).map(expand),
    ships: {repos: (a.ships?.repos ?? []).map(expand), hosts: a.ships?.hosts ?? []},
    liveUnknown: (a.liveUnknown ?? []).map(expand),
    guide: a.guide && expand(a.guide),
    branches: a.branches?.map(b => ({...b, repo: expand(b.repo)})),
    workers: a.workers?.map(w => ({...w, repo: expand(w.repo)})),
    tidy: a.tidy && {...a.tidy, testRuns: a.tidy.testRuns?.map(expand)},
  }));
};

/** The lists of todos: those of the projects, and the one for this tool itself, when `ownList` in the settings says where it is. */
export const withOwnList = (areas, own = SETTINGS.ownList) => [
  ...areas,
  ...(own && !areas.some(a => a.name === STORED) ? [{name: STORED, about: 'This tool itself.', addTo: 'TODO', ...own, todo: expand(own.todo), tasks: join(TASKS, 'huskyline'), folders: [], repos: [ROOT], extraRepos: []}] : []),
].filter(a => a.todo);
/** The list of that name, or what there is instead. */
export const listNamed = (name, lists) => {
  const found = lists.find(a => a.name === name);
  if (!found) throw new Error(`There is no todo list for "${name}". There ${lists.length ? `are lists for: ${lists.map(a => a.name).join(', ')}` : 'is none yet'}`);
  return found;
};

let beside = null;
/** From here on programs are started by the one beside this (see starter.mjs). */
export const startBeside = ask => (beside = ask);
const start = (command, args, {env, first, ...options}, ended) => {
  const here = () => execFile(command, args, {...options, env: {...process.env, ...env}}, ended);
  // The one beside this starts one after another, and dozens of git at a time: whoever a person waits for does not stand behind those.
  if (!beside || first) return here();
  // Never done twice: only what did not get there is started here.
  beside({command, args, options: {env, ...options}}).then(({error, out, err}) => ended(error, out, err), error => (error.started === false ? here() : ended(error, '', ''))).catch(error => ended(error, '', ''));
};

/** `first`: a person has just tapped and waits for it. */
export const run = (command, args, {allowFailure = false, timeout = 60_000, cwd, env, first} = {}) =>
  new Promise((done, fail) => {
    start(command, args, {cwd, env, first, timeout, maxBuffer: 64 * 1024 * 1024}, (error, stdout, stderr) => {
      // Ended by the limit above, which says nothing of itself.
      if (error?.killed && error.code === null && !allowFailure) return fail(new Error(`${basename(command)} took longer than ${timeout / 1000} seconds`));
      if (error?.code === 'ENOENT' && !allowFailure) return fail(new Error(`${command.split('/').at(-1)} is not installed, or its folder is gone`));
      if (error && !allowFailure) return fail(new Error(stderr.trim() || error.message));
      done(stdout);
    });
  });

/**
 * For a listing that is only good when whole: some tools answer 1 over a single thing they may not see, or find nothing. Gives `code`, `out`
 * and `err`, and throws when the program was ended, took too long or could not start.
 */
export const runWhole = (command, args, {timeout = 60_000} = {}) =>
  new Promise((done, fail) => {
    start(command, args, {timeout, maxBuffer: 512 * 1024 * 1024}, (error, out, err) =>
      (error && typeof error.code !== 'number') || error?.code > 128 ? fail(new Error(`${basename(command)} was cut short`)) : done({code: error?.code ?? 0, out, err}));
  });

/**
 * Every word to Tern goes through here. A copy with a made-up home folder, or with its data in a temporary folder, is a test or a
 * trial: it never reaches the Tern the owner works in. Once a test opened over a dozen tabs there. `HUSKYLINE_TERN` names the
 * program such a copy may use instead.
 */
const isTrial = HOME !== userInfo().homedir || [tmpdir(), '/tmp', '/private/tmp', '/private/var/folders', '/var/folders'].some(f => DATA_DIR.startsWith(`${f}/`));
export const ternPath = () => {
  if (isTrial && !process.env.HUSKYLINE_TERN) throw new Error('A copy that only tries something out does not reach the owner\'s Tern');
  return TERN;
};
export const askTern = async (args, options) => run(ternPath(), args, options);
/** How a chat is started, for the end of a Tern command. omp installs itself where a new Mac's shell does not look yet; what the owner's own settings find goes first. */
export const inShell = command => ['--', '/bin/zsh', '-lic', `export PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin"; ${command}`];
/** A new tab with a chat in it. With no window open Tern has nowhere to put a tab, so it gets a session of its own, which the next window shows. */
export const openTab = async (folder, command) => {
  const launch = ['--cwd', folder, '--keep-open', ...inShell(command)];
  try {
    await askTern(['new', 'tab', ...launch]);
  } catch (error) {
    if (/no Tern is running|no session daemon/i.test(error.message)) throw new Error('Tern is not running. Open it, then do this again.');
    if (!/there is no session/.test(error.message)) throw error;
    await askTern(['new', 'session', 'huskyline', ...launch]);
  }
};

// Reading must not take git's lock: an agent may be committing in the same folder.
export const git = (cwd, args, options) => run('git', ['-C', cwd, ...args], {...options, env: {GIT_OPTIONAL_LOCKS: '0'}});

export const inBatches = async (values, size, work) => {
  const results = new Array(values.length);
  let next = 0;
  const worker = async () => {
    while (next < values.length) {
      const i = next++;
      results[i] = await work(values[i]);
    }
  };
  await Promise.all(Array.from({length: Math.min(size, values.length)}, worker));
  return results;
};

/** The time as it stands on the owner's phone: "6:32 PM", with a plain space, as Node writes a narrow one. */
export const clockAt = at => new Date(at).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'}).replace(/\u202f/g, ' ');
