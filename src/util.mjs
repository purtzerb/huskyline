import {execFile} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const HOME = homedir();
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.HUSKYLINE_DATA ?? join(HOME, '.local/state/huskyline');
export const PORT = Number(process.env.HUSKYLINE_PORT ?? 4727);
export const BASE_URL = `http://127.0.0.1:${PORT}`;
export const TERN = process.env.HUSKYLINE_TERN ?? '/Applications/Tern.app/Contents/MacOS/tern';
/** How a chat calls Huskyline. */
export const WB = `node ${ROOT}/src/cli.mjs`;

/** The owner's own folder: settings, and `lead/` with rules, project map and notes. Beside the code when it has them there. */
export const PRIVATE = process.env.HUSKYLINE_HOME ?? (existsSync(join(ROOT, 'config.json')) ? ROOT : join(HOME, '.config/huskyline'));
export const CONFIG = process.env.HUSKYLINE_CONFIG ?? join(PRIVATE, 'config.json');
const TASKS = process.env.HUSKYLINE_TASKS ?? join(HOME, '.cache/huskyline-tasks');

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
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const OWNER_WORDS = escaped(OWNER);
/** Whether a name is the owner's: "Kim" and "Kim Lee", not "Kimberly". */
export const OWNS = new RegExp(`^${OWNER_WORDS}\\b`, 'i');
/** Where new projects are made. */
export const CODE_FOLDER = SETTINGS.codeFolder ?? '~/Projects';

/** Parts that cost money, need another program, or tidy up by themselves. Each is off until the settings turn it on. */
export const FEATURES = {
  map: 'checks the project map every night with a small Claude model (at most $0.60 a night)',
  cleanup: 'removes merged, idle code copies and archives chats of deleted folders once a day',
  watchman: 'drops the folders Watchman no longer needs to follow, and restarts it when it grows',
  daemons: 'ends idle Gradle and Kotlin daemons and test databases that agents left behind',
  queue: 'refuses whole test suites and builds that an agent starts outside the queue, and says how to put them in',
  fsevents: 'restarts macOS\' fseventsd when it holds more than 8 GB and nothing heavy runs (needs a sudo rule, and can unmount disk images for minutes)',
  simulators: 'shows booted iOS simulators on the Machine page (needs Xcode)',
  gemini: 'hands reviews and builds to Google\'s `agy`',
  printer: 'prepares and watches prints on a Bambu Lab H2D',
  memory: 'keeps what it reads in mail, Slack, calendars, meeting notes and your chats as facts on this Mac, sorted by a small Claude model (at most $0.30 after each sync)',
  data: 'plans, applies and undoes changes to a MongoDB database',
};
export const feature = name => SETTINGS.features?.[name] === true;
export const needsFeature = name => {
  if (!feature(name)) throw new Error(`This part is off. It ${FEATURES[name]}. To turn it on, set "features": {"${name}": true} in ${CONFIG} and run \`restart\``);
};

const BIN = [join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', join(HOME, '.bun/bin')];
/** A program by its full path. One started at login has a short PATH, so the usual folders are looked in first. */
export const program = name => BIN.map(folder => join(folder, name)).find(existsSync) ?? (name === 'node' ? process.execPath : name);

/** Only name, folders and repos are needed. `extraRepos` are copied for a batch only when picked; `demos` is where videos go; `liveUnknown` names repos whose copies are never removed unasked; `switches` is the file of one repo that says what each feature switch is for. */
export const loadConfig = (file = CONFIG) => {
  if (!existsSync(file)) throw new Error(`Huskyline is not set up yet: there is no ${file}. Run: ${ROOT}/install.sh`);
  const {areas = []} = JSON.parse(readFileSync(file, 'utf8'));
  return areas.map(a => ({...a, tasks: a.tasks ? expand(a.tasks) : join(TASKS, a.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'))})).map(a => ({
    ...a,
    todo: a.todo && expand(a.todo),
    folders: [...a.folders.map(expand), a.tasks],
    demos: a.demos ? expand(a.demos) : join(expand(a.folders[0] ?? a.tasks), 'demos'),
    repos: a.repos.map(expand),
    extraRepos: (a.extraRepos ?? []).map(expand),
    liveUnknown: (a.liveUnknown ?? []).map(expand),
    guide: a.guide && expand(a.guide),
    branches: a.branches?.map(b => ({...b, repo: expand(b.repo)})),
    tidy: a.tidy && {...a.tidy, testRuns: a.tidy.testRuns?.map(expand)},
  }));
};

export const run = (command, args, {allowFailure = false, timeout = 60_000, cwd, env} = {}) =>
  new Promise((done, fail) => {
    execFile(command, args, {cwd, env: {...process.env, ...env}, timeout, maxBuffer: 64 * 1024 * 1024}, (error, stdout, stderr) => {
      if (error?.code === 'ENOENT' && !allowFailure) return fail(new Error(`${command.split('/').at(-1)} is not installed, or its folder is gone`));
      if (error && !allowFailure) return fail(new Error(stderr.trim() || error.message));
      done(stdout);
    });
  });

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
