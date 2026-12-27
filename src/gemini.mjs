// Gives a review, build or research job to Google's own `agy` (`huskyline agy`) in one worktree and hands its answer back: to a
// Gemini model, or to one of the Claude and GPT models Antigravity offers, which have limits of their own. Each job
// leaves a small record that the Agents pane lists.
import {spawn} from 'node:child_process';
import {appendFile, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile} from 'node:fs/promises';
import {basename, join, relative, resolve, sep} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {mask} from './mask.mjs';
import {DATA_DIR, git, HOME, OWNER, program, run, WORK_MOUNT} from './util.mjs';

const GUARD = fileURLToPath(new URL('gemini-guard.mjs', import.meta.url));
export const GEMINI_DIR = join(DATA_DIR, 'gemini');
// Homebrew's link stays when node is upgraded; the folder behind it does not.
const NODE = program('node');
/** What a person sees the job as. Without a title: the order, minus the sentences that only say what not to touch. */
export const jobTitle = ({title, task}) => {
  const order = task.trim();
  return title?.trim() || order.replace(/^(?:(?:review|read)(?: only)?,? (?:and )?change nothing\.\s*)+/i, '') || order;
};

const MODEL = 'gemini-4-neon-high';
/** Below this share left of any Gemini limit no job starts, so that the owner's own use still has room. */
const LEAST_PERCENT = 20;
const MINUTES = 15;
const MOST_MINUTES = 60;
const KEEP = 2 * 24 * 3_600_000;
const DOING = {run_command: 'Running a command', read_file: 'Reading files', write_file: 'Writing a file', edit_file: 'Editing files'};
const BRIEF = {
  review: 'This is a review. Do not change any file. Read the code, run single test files that cover it if that helps (never a whole suite), and report concrete problems with file and line, most serious first. Say so if you find none.',
  research: 'This is a research job. Do not change any file. Answer the question from what is in this folder; there is no web access. Say where each finding comes from, and what you could not find out.',
  build: 'This is a build job. Change only files in this folder and run only the test files that cover your change, never a whole suite. Leave the changes uncommitted. Report what you changed and what the tests showed.',
};
const quoted = text => `'${text.replaceAll("'", "'\\''")}'`;

/** Claude and GPT models in Antigravity have limits of their own, apart from those of the Gemini models. */
export const isGemini = limit => !/claude|gpt/i.test(limit.group);

/** What is left of each limit, from whatever shape `agy usage --json` wraps its buckets in. */
export const agyLimits = report => {
  const limits = [];
  const walk = (node, group) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(n => walk(n, group));
    const own = node.display_name ?? node.group_name ?? node.name ?? group;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'buckets' && Array.isArray(value)) {
        for (const b of value) {
          if (b.disabled) continue;
          // An empty limit is left out of the JSON altogether.
          const percent = b.remaining_percentage ?? (b.remaining_fraction !== undefined ? b.remaining_fraction * 100 : b.remaining_amount !== undefined ? (Number(b.remaining_amount) > 0 ? 100 : 0) : 0);
          limits.push({group: own, window: b.window ?? b.display_name ?? b.name ?? '', percent: Number(percent), resetsAt: Date.parse(b.reset_time) || undefined});
        }
      } else walk(value, own);
    }
  };
  walk(report, '');
  return limits;
};

// Nothing of this shell's environment goes along: keys live there, and a Gemini API key would be billed.
const env = () => Object.fromEntries(['HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'TERM'].flatMap(k => (process.env[k] ? [[k, process.env[k]]] : [])));
const AGY = program('agy');

/** The account's limits right now. Asking costs no tokens. */
export const readLimits = async (agy = AGY) => {
  const out = await run(agy, ['usage', '--json'], {timeout: 60_000, env: env()}).catch(error => {
    throw new Error(/sign(?:ed)? ?in/i.test(error.message) ? `agy is not signed in. ${OWNER} runs \`agy\` in Terminal once.` : `agy usage failed: ${mask(error.message).slice(0, 300)}`);
  });
  let limits = [];
  try {
    limits = agyLimits(JSON.parse(out));
  } catch {
    // Said below.
  }
  if (!limits.some(isGemini)) throw new Error('No Gemini limit could be read from `agy usage --json`');
  return limits;
};

/** The account as one line, such as "Gemini 0% of the week used, 1% of 5h · Claude and GPT 0% …". */
export const limitsLine = limits => Object.entries(Object.groupBy(limits, l => l.group)).map(([group, own]) =>
  `${group.replace(/ models$/i, '')} ${own.map(l => `${Math.round(100 - l.percent)}% of ${l.window === 'weekly' ? 'the week' : l.window} used`).join(', ')}`).join(' · ');

/** How many points of each Gemini limit went between two readings. A limit that started over in between tells nothing. */
const spent = (before, after) => Object.fromEntries(before.flatMap(b => {
  const a = after.find(l => l.group === b.group && l.window === b.window);
  return a && a.percent <= b.percent ? [[b.window, Math.round((b.percent - a.percent) * 100) / 100]] : [];
}));

/** `agy` links files as `file://` addresses; reports here name them `path:line`. */
export const plainLinks = (text, root) => {
  const place = (path, from, to) => {
    let file = path;
    try {
      file = decodeURI(path);
    } catch {
      // A `%` that is part of the name.
    }
    return `${file.startsWith(root + sep) ? relative(root, file) : file}${from ? `:${from}${to && to !== from ? `-${to}` : ''}` : ''}`;
  };
  const link = String.raw`file://([^)\s#\]>\x60]+)(?:#L(\d+)(?:-L?(\d+))?)?`;
  return text
    .replace(new RegExp(String.raw`\[([^\]\n]*)\]\(${link}\)`, 'g'), (_, label, path, from, to) => {
      const at = place(path, from, to);
      const name = label.replaceAll('`', '').replace(/(?::|#L)\d[-\dL]*$/, '');
      // A label that only repeats the file's name adds nothing to its path.
      return !name || place(path).endsWith(name) ? at : `${label} (${at})`;
    })
    .replace(new RegExp(link, 'g'), (_, path, from, to) => place(path, from, to));
};

/**
 * A worktree keeps its history in the main repository, outside the folder. The sandbox may read that and, having no
 * write rule for it, not change it.
 */
const gitData = async root => {
  const dir = await realpath(resolve(root, (await git(root, ['rev-parse', '--git-common-dir'])).trim()));
  // A job can read this file, and an address or header in it can carry a saved login.
  if (/https?:\/\/[^/\s"']*@|extraheader/i.test(await readFile(join(dir, 'config'), 'utf8'))) throw new Error('The git config of this repository holds a saved login, so no job is started here');
  return dir === root || dir.startsWith(root + sep) ? null : dir;
};

/** A worktree may borrow another copy's `node_modules` through a link: tests read it there. */
const borrowed = async root => {
  const to = await realpath(join(root, 'node_modules')).catch(() => null);
  return to && basename(to) === 'node_modules' && to !== join(root, 'node_modules') ? to : null;
};

/** Where tools write while tests run. A review may write there and nowhere else in the folder. */
const scratch = async root => {
  const modules = join(root, 'node_modules');
  // A linked `node_modules` belongs to another folder.
  const own = await realpath(modules).then(path => path === modules, () => false);
  const folders = [...(own ? ['.vite-temp', '.vite', '.cache', '.vitest'].map(f => join(modules, f)) : []), ...['tmp', '.cache', 'coverage'].map(f => join(root, f))];
  // The sandbox can only open what exists.
  const made = await Promise.all(folders.map(async f => ((await mkdir(f, {recursive: true})) ? f : null)));
  return {folders, made: made.filter(Boolean)};
};

/** Tool caches that tests may need. Whatever else lies in `~/.cache` is somebody's work or data. */
const TOOL_CACHES = new Set(['mongodb-binaries', 'node', 'prisma', 'puppeteer', 'uv', 'pkg', 'fontconfig']);

/**
 * The sandbox lets every command read and write all of `~/.cache` and `/tmp`, where other copies of the code lie. So
 * what is there when a job starts is closed by name, except the way to the job's own folders. A deny rule outranks any
 * allow rule, so the parents of those folders cannot be closed as a whole. A `read_file` deny stops writing too (tried
 * on the real sandbox). What is made while the job runs stays open.
 */
export const closedAround = async (kept, roots = [join(HOME, '.cache'), '/private/tmp', ...(WORK_MOUNT ? [WORK_MOUNT] : [])]) => {
  const inside = (path, folder) => path === folder || path.startsWith(folder + sep);
  const walk = async (folder, open) => (await Promise.all((await readdir(folder, {withFileTypes: true}).catch(() => [])).map(async entry => {
    const {name} = entry;
    const path = join(folder, name);
    // One that leads to another place in here is closed there. Closing the link as well could take the job's own folder away.
    if (entry.isSymbolicLink() && (await realpath(path).then(real => roots.some(r => real !== r && inside(real, r)), () => false))) return [];
    if (open.has(name) || kept.some(k => inside(path, k))) return [];
    return kept.some(k => inside(k, path)) ? walk(path, new Set()) : [path];
  }))).flat();
  return (await Promise.all(roots.map((root, i) => walk(root, i ? new Set() : TOOL_CACHES)))).flat();
};

/** Every limit on the command line, so that nothing in `~/.gemini` can widen a job. */
const settingsFor = (folder, {reads, writes, readOnly, envFiles, closed}) => ({
  agentMode: '',
  toolPermission: 'proceed-in-sandbox',
  enableTerminalSandbox: true,
  allowNonWorkspaceAccess: false,
  useG1Credits: false,
  modelProvider: '',
  permissions: {
    allow: [...[folder, ...reads].map(f => `read_file(${f})`), ...writes.map(f => `write_file(${f})`)],
    deny: [
      ...['git push', 'vercel', 'eas', 'fastlane', 'npm publish', 'gh', 'sudo', 'security', 'ssh', 'scp', 'agy'].map(c => `command(${c})`),
      ...['.ssh', '.aws', '.config', '.gemini', 'Library', '.claude', '.omp', '.netrc', '.npmrc', '.git-credentials', '.cargo/credentials', '.cargo/credentials.toml'].map(f => `read_file(${join(HOME, f)})`),
      ...[...envFiles, ...closed].map(f => `read_file(${f})`),
      ...[join(folder, '.git'), ...readOnly].map(f => `write_file(${f})`),
      'mcp(*)', 'read_url(*)', 'execute_url(*)',
    ],
  },
});

/** Puts the guard among Antigravity's hooks and keeps every other hook that is there. */
const installGuard = async file => {
  const text = await readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}';
    throw error;
  });
  const hooks = JSON.parse(text || '{}');
  const ours = {PreToolUse: [{matcher: '*', hooks: [{type: 'command', command: `${quoted(NODE)} ${quoted(GUARD)}`, timeout: 30}]}]};
  if (JSON.stringify(hooks['huskyline-guard']) === JSON.stringify(ours)) return;
  await mkdir(join(file, '..'), {recursive: true});
  // Swapped in whole: two jobs may start at once, and the owner's other hooks are in it.
  await writeFile(`${file}.${process.pid}.tmp`, `${JSON.stringify({...hooks, 'huskyline-guard': ours}, null, 2)}\n`);
  await rename(`${file}.${process.pid}.tmp`, file);
};

export const createGemini = ({
  agy = AGY,
  records = GEMINI_DIR,
  hooks = join(HOME, '.gemini/config/hooks.json'),
  own = join(HOME, '.gemini/antigravity-cli/settings.json'),
  now = Date.now,
  minute = 60_000,
} = {}) => {
  /** The limits of the group a model belongs to, when enough is left of each. */
  const enoughLeft = async (least, gemini) => {
    const limits = (await readLimits(agy)).filter(l => isGemini(l) === gemini);
    const name = gemini ? 'Gemini' : 'Claude and GPT';
    if (!limits.length) throw new Error(`No ${name} limit could be read from \`agy usage --json\``);
    const low = limits.find(l => !(l.percent >= least));
    if (low) throw new Error(`${name} has ${Math.floor(low.percent) || 0}% left (${low.group}, ${low.window}); a job needs ${least}%`);
    return limits;
  };

  /** Telemetry would send what a job read to Google's makers of the tool. Looked at before every run. */
  const telemetryOff = async () => {
    const set = await readFile(own, 'utf8').then(JSON.parse, error => {
      if (error.code === 'ENOENT') return {};
      throw error;
    });
    if (set.enableTelemetry === true) throw new Error('Telemetry is switched on in agy (`/config`), so no job is started');
  };

  const write = async record => {
    const file = join(records, `${record.id}.json`);
    await writeFile(`${file}.tmp`, JSON.stringify(record), {mode: 0o600});
    await rename(`${file}.tmp`, file);
  };

  /** A `huskyline gemini` that was killed could not end its `agy`, which would go on using the limit. */
  const endLeftover = async file => {
    const r = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
    if (r?.state !== 'working' || !r.agyPid || now() > r.deadline || alive(r.pid)) return;
    try {
      process.kill(-r.agyPid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  };

  const prune = async () => {
    // `used.jsonl`, what each job cost, stays.
    for (const name of (await readdir(records)).filter(n => !n.endsWith('.jsonl'))) {
      const file = join(records, name);
      const info = await stat(file).catch(() => null);
      if (info && now() - info.mtimeMs > KEEP) await rm(file, {force: true});
      else if (name.endsWith('.json')) await endLeftover(file);
    }
  };

  return async ({kind, folder, task, title, minutes = MINUTES, model = MODEL, min = LEAST_PERCENT} = {}) => {
    if (!Object.hasOwn(BRIEF, kind)) throw new Error('`kind` is "review", "build" or "research"');
    if (!task?.trim()) throw new Error('Say in `task` what to do');
    if (!/^(?:gemini|claude|gpt)-[\w.-]+$/.test(model)) throw new Error('`model` is one that `agy models` lists');
    const gemini = model.startsWith('gemini-');
    if (!(minutes > 0 && minutes <= MOST_MINUTES)) throw new Error(`\`minutes\` is at most ${MOST_MINUTES}`);
    if (!folder) throw new Error('Give the worktree in `folder`');
    const root = await realpath(folder);
    const top = (await git(root, ['rev-parse', '--show-toplevel'], {allowFailure: true})).trim();
    if (top !== root || root === HOME) throw new Error(`${folder} is not the top folder of a git worktree`);
    await telemetryOff();
    const before = await enoughLeft(min, gemini);
    const history = await gitData(root);
    const temporary = kind === 'build' ? null : await scratch(root);
    const writes = temporary?.folders ?? [root];
    await installGuard(hooks);
    await mkdir(records, {recursive: true, mode: 0o700});
    await prune();

    const startedAt = now();
    const id = `gemini-${startedAt.toString(36)}-${process.pid}`;
    const seen = join(records, `${id}.seen`);
    const record = {id, kind, folder: root, goal: mask(jobTitle({title, task})).slice(0, 300), model, state: 'working', doing: 'Getting started', startedAt, lastAt: startedAt, deadline: startedAt + (minutes + 1) * minute, pid: process.pid};
    await write(record);
    // Tracked, untracked and ignored alike, at any depth.
    const envFiles = (await git(root, ['ls-files', '-z', '-co', '--', ':(glob)**/.env*', ':(glob,exclude)**/node_modules/**']))
      .split('\0').filter(f => f && !/\.(?:example|sample|template)$/.test(f)).map(f => join(root, f));
    const modules = await borrowed(root);
    const reads = [history, modules].filter(Boolean);
    const settings = settingsFor(root, {reads, writes, readOnly: modules ? [modules] : [], envFiles, closed: await closedAround([root, ...reads])});
    const args = ['--no-server', '--sandbox', '--model', model, '--settings', JSON.stringify(settings), '--disable-slash-commands',
      ...(kind === 'build' ? ['--mode', 'accept-edits'] : []), '--print-timeout', `${minutes}m`, '--output-format', 'stream-json', '-p', `${BRIEF[kind]}\n\n${task.trim()}`];

    let result;
    let tools = 0;
    let stderr = '';
    let timedOut = false;
    let interrupted = false;
    let saving = Promise.resolve();
    try {
      await new Promise((done, fail) => {
        // Its own process group, so that the time limit also ends what it started.
        const child = spawn(agy, args, {cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: {...env(), WB_GEMINI_FOLDER: root, WB_GEMINI_KIND: kind, WB_GEMINI_SEEN: seen}});
        const stop = () => {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            // Already gone.
          }
        };
        const interrupt = () => {
          interrupted = true;
          stop();
        };
        const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
        for (const signal of signals) process.once(signal, interrupt);
        record.agyPid = child.pid;
        saving = write({...record});
        const timer = setTimeout(() => {
          timedOut = true;
          stop();
        }, (minutes + 0.5) * minute);
        createInterface({input: child.stdout}).on('line', line => {
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            return;
          }
          if (event.event === 'result') result = event.result;
          const step = event.step_update;
          if (step?.step_type === 'tool' && step.state === 'DONE') tools++;
          if (step?.step_type !== 'tool' || step.state !== 'ACTIVE') return;
          Object.assign(record, {doing: DOING[step.tool_name] ?? 'Working', lastAt: now()});
          const snapshot = {...record};
          saving = saving.then(() => write(snapshot));
        });
        child.stderr.on('data', chunk => (stderr = (stderr + chunk).slice(-4000)));
        const over = () => {
          clearTimeout(timer);
          for (const signal of signals) process.off(signal, interrupt);
        };
        child.on('error', error => {
          over();
          fail(new Error(`agy could not be started: ${error.message}`));
        });
        child.on('close', () => {
          over();
          stop();
          done();
        });
      });
      await saving;

      const guarded = await stat(seen).then(() => true, () => false);
      const answer = plainLinks(mask(String(result?.response ?? '')), root).trim();
      // The price of the job. Whatever else used the account meanwhile is in it too.
      const used = await readLimits(agy).then(after => spent(before, after.filter(l => isGemini(l) === gemini)), () => ({}));
      const price = Object.entries(used).map(([window, points]) => `${points}% of ${window === 'weekly' ? 'the week' : window}`).join(', ');
      const problem = interrupted ? 'It was stopped before it answered' : timedOut || /TIMEOUT/i.test(`${result?.status} ${result?.error}`) ? `It was stopped after ${minutes} min`
        : result?.status !== 'SUCCESS' || !answer ? mask(String(result?.error || stderr.trim() || 'It gave no answer')).slice(0, 600)
          : tools && !guarded ? 'The secret guard did not run for its tool calls. Check `/hooks` in agy before trusting this run.' : '';
      const usage = result?.usage;
      Object.assign(record, {
        state: problem ? 'failed' : 'finished',
        doing: problem || answer.slice(0, 600),
        lastAt: now(),
        workedMs: now() - startedAt,
        ...(usage?.total_tokens > 0 && {tokens: usage.total_tokens}),
        ...(price && {used}),
        // Nobody got the answer of a job that was interrupted.
        ...(interrupted && {unheard: true}),
      });
      await write(record);
      await appendFile(join(records, 'used.jsonl'), `${JSON.stringify({at: now(), id, kind, model, ms: record.workedMs, tokens: record.tokens, used})}\n`, {mode: 0o600});
      // Refused tool calls are only told on stderr; a report that could not run its tests should say so.
      const notes = mask(stderr).split('\n').filter(l => /denied|permission/i.test(l)).slice(-5);
      return {ok: !problem, report: [`Antigravity (${model}) ${kind} of ${basename(root)}${problem ? ` failed: ${problem}` : ''}`, answer, notes.length && `Refused:\n${notes.join('\n')}`, price && `Used ${price} (with anything else run meanwhile).`].filter(Boolean).join('\n\n')};
    } catch (error) {
      Object.assign(record, {state: 'failed', doing: error.message, lastAt: now()});
      await write(record);
      throw error;
    } finally {
      await rm(seen, {force: true});
      // Empty ones only: `rmdir` leaves what a test wrote.
      for (const folder of temporary?.made ?? []) await rmdir(folder).catch(() => {});
    }
  };
};

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/** The job records, for the Agents pane. One whose program is gone did not finish. */
export const readGemini = async (records, now) => {
  const names = (await readdir(records).catch(() => [])).filter(n => n.endsWith('.json'));
  const found = await Promise.all(names.map(n => readFile(join(records, n), 'utf8').then(JSON.parse).catch(() => null)));
  return found.filter(Boolean).map(r => (r.state === 'working' && (now > r.deadline || !alive(r.pid)) ? {...r, state: 'failed', unheard: true, doing: 'It stopped before answering', lastAt: now > r.deadline ? r.deadline : r.lastAt} : r));
};
