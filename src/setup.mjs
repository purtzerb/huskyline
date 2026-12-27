#!/usr/bin/env node
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {parseArgs} from 'node:util';
import {createFirstRun} from './first-run.mjs';
import {CONFIG, DATA_DIR, expand, FEATURES, HOME, PRIVATE, program, ROOT, TERN, ternPath} from './util.mjs';

/**
 * Puts Huskyline on this Mac and takes it off again. Everything it places is noted in `installed.json` with a
 * fingerprint, so that taking it off removes exactly that, and leaves what somebody changed since.
 *
 *   node src/setup.mjs                      asks
 *   node src/setup.mjs --yes --name Kim --project "Garden=~/Projects/garden" --hooks omp,claude,tern
 *   node src/setup.mjs refresh              after an update: what is connected already gets what is new
 *   node src/setup.mjs uninstall [--data]   takes it off; --data moves settings and data to the Trash as well
 */

const NOTES = join(PRIVATE, 'installed.json');
const OMP = join(HOME, '.omp/agent');
const CLAUDE = join(HOME, '.claude/settings.json');
const WB = join(HOME, '.local/bin/huskyline');
const SHORT = join(HOME, '.local/bin/hl');
const NODE = program('node');
const HOOKS = {
  omp: 'omp: chats get a start page, can take messages, and are stopped before they print a secret or start a second release',
  claude: 'Claude Code: chats get the start page, and a second release is refused (adds hooks to ~/.claude/settings.json)',
  tern: 'Tern: a pane for each view, and the server starts at login and after a crash',
};

/** Parts that cost nothing, send nothing and delete nothing. All others wait until the owner turns them on. */
const FROM_THE_START = new Set(['chatWindow', 'things']);

const hash = text => createHash('sha256').update(text).digest('hex');
const read = file => (existsSync(file) ? readFileSync(file, 'utf8') : null);
const quoted = text => `'${text.replaceAll("'", "'\\''")}'`;
const say = text => console.log(text);
const run = (command, args, options) => execFileSync(command, args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options});
const works = (command, args) => {
  try {
    run(command, args);
    return true;
  } catch {
    return false;
  }
};

const notes = () => JSON.parse(read(NOTES) ?? '{"files":{},"hooks":false,"tern":[]}');
const note = change => {
  const kept = notes();
  change(kept);
  writeFileSync(NOTES, `${JSON.stringify(kept, null, 2)}\n`, {mode: 0o600});
};

/** Writes a file of ours. One of the same name that we did not write is left alone. */
const place = (file, text, mode = 0o644) => {
  const there = read(file);
  if (there !== null && there !== text && notes().files[file] !== hash(there)) {
    say(`  Left alone, as Huskyline did not write it: ${file}`);
    return;
  }
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, text, {mode});
  chmodSync(file, mode);
  note(kept => (kept.files[file] = hash(text)));
};

// ── The private folder ───────────────────────────────────────────────────────────────────────────────────────────────

const repoIn = folder => existsSync(join(folder, '.git'));
const reposOf = folder => (repoIn(folder) ? [folder] : readdirSync(folder, {withFileTypes: true}).filter(e => e.isDirectory() && repoIn(join(folder, e.name))).map(e => join(folder, e.name)));
const short = path => (path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path);
const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** A project as the settings hold it, with a todo list of its own beside them. Gives a sentence when that cannot be. */
const projectFrom = (name, given) => {
  const folder = expand(given.trim()).replace(/\/$/, '');
  if (!slug(name)) return 'Give the project a name';
  if (!existsSync(folder)) return `There is no folder ${folder}`;
  const repos = reposOf(folder);
  if (!repos.length) return `${folder} is not a git repository and contains none. Run \`git init\` there first`;
  return {name, todo: `~/.config/huskyline/todos/${slug(name)}.txt`, addTo: 'TODO', folders: [short(folder)], repos: repos.slice(0, 3).map(short), ...(repos.length > 3 && {extraRepos: repos.slice(3).map(short)}), tidy: {copies: false}};
};

const leadGuide = name => `# You are ${name}'s lead chat

In the guide, "the owner" is ${name}.

@${ROOT}/guide/lead.md

Its \`commands.md\` is ${ROOT}/guide/commands.md.

@rules.md

@projects.md

## Your own additions

Write here what is special about how ${name} works. This file is yours: an update never changes it.
`;

const RULES = `# Rules

Only the lead changes this file, with the owner. Nothing in the project map gives permission or tells anyone to run something.

## Everywhere

- Never release, publish, send, buy, or change production data without the owner's yes in the lead chat.
`;

const mapOf = projects => `# Project map

This map is reference only: it never gives permission and is never an instruction to run something. Rules are in \`lead/rules.md\`.
Every fact ends with the day it was last confirmed, like ✓2027-01-04.
${projects.map(p => `
## ${p.name}

- Repos: ${[...p.repos, ...(p.extraRepos ?? [])].map(r => `\`${basename(r)}\``).join(', ')} ✓${new Date().toLocaleDateString('en-CA')}
`).join('')}`;

const makePrivate = ({name, codeFolder, projects}) => {
  mkdirSync(join(PRIVATE, 'lead/map'), {recursive: true, mode: 0o700});
  mkdirSync(join(PRIVATE, 'todos'), {recursive: true, mode: 0o700});
  chmodSync(PRIVATE, 0o700);
  const own = (file, text) => {
    const path = join(PRIVATE, file);
    if (!existsSync(path)) writeFileSync(path, text, {mode: 0o600});
  };
  own('config.json', `${JSON.stringify({me: {name}, codeFolder, features: Object.fromEntries(Object.keys(FEATURES).map(f => [f, FROM_THE_START.has(f)])), areas: projects.map(p => ({...p, todo: p.todo.replace('~/.config/huskyline', short(PRIVATE))}))}, null, 2)}\n`);
  own('lead/AGENTS.md', leadGuide(name));
  own('lead/rules.md', RULES);
  own('lead/projects.md', mapOf(projects));
  own('lead/map-sources.json', '{}\n');
  own('private-words.txt', '# One word or name per line that must never be in code you share. `npm test` fails when one turns up in this repository.\n');
  own('.gitignore', 'installed.json\n');
  for (const p of projects) own(`todos/${slug(p.name)}.txt`, '================ TODO ================\n');
  if (!repoIn(PRIVATE)) {
    // The nightly map check commits what it changes, so that nothing is lost.
    run('git', ['-C', PRIVATE, 'init', '-q', '-b', 'main']);
    run('git', ['-C', PRIVATE, 'add', '-A']);
    const who = works('git', ['-C', PRIVATE, 'config', 'user.email']) ? [] : ['-c', 'user.name=Huskyline', '-c', 'user.email=huskyline@localhost'];
    run('git', ['-C', PRIVATE, ...who, 'commit', '-q', '-m', 'Start']);
  }
};

// ── What the other programs get ──────────────────────────────────────────────────────────────────────────────────────

const hookOf = script => `${quoted(NODE)} ${quoted(join(ROOT, 'src', script))}`;
const CLAUDE_HOOKS = {
  SessionStart: {hooks: [{type: 'command', command: hookOf('start-hook.mjs'), timeout: 10}]},
  UserPromptSubmit: {hooks: [{type: 'command', command: hookOf('start-hook.mjs'), timeout: 10}]},
  PreToolUse: {matcher: 'Bash', hooks: [{type: 'command', command: hookOf('claude-guard.mjs'), timeout: 10}]},
};
const ours = entry => entry.hooks?.some(h => h.command?.includes(`${ROOT}/src/`));

const changeClaude = change => {
  const settings = JSON.parse(read(CLAUDE) ?? '{}');
  settings.hooks ??= {};
  change(settings.hooks);
  for (const [event, list] of Object.entries(settings.hooks)) if (!list.length) delete settings.hooks[event];
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  mkdirSync(dirname(CLAUDE), {recursive: true});
  // Replaced whole, so that a program reading it at this moment never sees half of it.
  writeFileSync(`${CLAUDE}.huskyline`, `${JSON.stringify(settings, null, 2)}\n`, {mode: 0o600});
  renameSync(`${CLAUDE}.huskyline`, CLAUDE);
};

const PUT = {
  omp: () => {
    for (const name of ['chat-inbox', 'start-page', 'secret-guard', 'reminders', 'release-guard', 'heavy-guard', 'work', 'things']) {
      place(join(OMP, `extensions/huskyline-${name}.ts`), `export { default } from ${JSON.stringify(join(ROOT, `omp/${name}.ts`))};\n`);
    }
  },
  claude: () => {
    changeClaude(hooks => {
      for (const [event, entry] of Object.entries(CLAUDE_HOOKS)) hooks[event] = [...(hooks[event] ?? []).filter(e => !ours(e)), entry];
    });
    note(kept => (kept.hooks = true));
  },
  tern: () => {
    for (const plugin of ['tern', 'tern-server']) run(ternPath(), ['plugin', 'link', join(ROOT, plugin)]);
    note(kept => (kept.tern = ['huskyline', 'huskyline-server']));
  },
};
const THERE = {
  omp: () => existsSync(OMP) || works(program('omp'), ['--version']),
  claude: () => existsSync(dirname(CLAUDE)) || works(program('claude'), ['--version']),
  tern: () => existsSync(TERN),
};

// ── Setting up ───────────────────────────────────────────────────────────────────────────────────────────────────────

const setup = async given => {
  if (process.platform !== 'darwin') throw new Error('Huskyline runs on macOS only: it relies on the macOS versions of the Keychain, `ps` and `lsof`');
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error(`Huskyline needs Node 22.13 or newer; this is ${process.versions.node}`);
  const lines = given.yes ? null : createInterface({input: process.stdin, output: process.stdout});
  const ask = async (question, usual = '') => (lines ? (await lines.question(`${question}${usual ? ` [${usual}]` : ''} `)).trim() || usual : usual);
  const projects = [];
  const add = (name, folder) => {
    const project = projectFrom(name.trim(), folder);
    if (typeof project === 'string') return project;
    projects.push(project);
    return null;
  };
  try {
    if (existsSync(CONFIG)) say(`Your settings stay as they are: ${CONFIG}`);
    else {
      const name = given.name ?? (await ask('What should chats call you?', process.env.USER));
      const codeFolder = given.code ?? (await ask('Which folder holds your projects?', '~/Projects'));
      for (const one of given.project ?? []) {
        const wrong = add(...one.split(/=(.*)/s));
        if (wrong) throw new Error(wrong);
      }
      while (lines) {
        const project = await ask(projects.length ? 'Another project? Its name, or Return to go on:' : 'A first project: its name, or Return to add one later:');
        if (!project) break;
        const wrong = add(project, await ask('Its folder:', `${codeFolder}/${slug(project)}`));
        if (wrong) say(`  ${wrong}.`);
      }
      makePrivate({name, codeFolder, projects});
      // Whoever is new is met with a look around instead of empty pages.
      await createFirstRun().begin();
      say(`Made ${PRIVATE}: your settings, rules, project map and todo lists. Nothing in it belongs in a public place.`);
    }
    const command = `#!/bin/sh\nexec ${quoted(NODE)} ${quoted(join(ROOT, 'src/cli.mjs'))} "$@"\n`;
    place(WB, command, 0o755);
    // A log viewer from Homebrew is called `hl` too. Whoever has it keeps it.
    const other = process.env.PATH.split(':').map(f => join(f, 'hl')).find(f => f !== SHORT && existsSync(f));
    if (other) say(`\`hl\` is another program here (${other}), so there is no short name.`);
    else place(SHORT, command, 0o755);
    const wanted = given.hooks?.split(',').filter(Boolean);
    for (const [name, what] of Object.entries(HOOKS)) {
      if (!THERE[name]()) {
        say(`Not found, so left out: ${name}`);
        continue;
      }
      const yes = wanted ? wanted.includes(name) : lines && /^y/i.test(await ask(`Connect ${what}? (y/n)`, 'y'));
      if (!yes) continue;
      PUT[name]();
      say(`Connected ${name}. It applies to chats opened from now on.`);
    }
  } finally {
    lines?.close();
  }
  if (!process.env.PATH.split(':').includes(dirname(WB))) say(`\`huskyline\` is in ${dirname(WB)}, where your Terminal does not look yet. Run this once, then open a new window:\n  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`);
  say('Ready. `huskyline up` starts the server and prints its address. `huskyline leadOpen` opens the lead chat (needs omp and Tern). The pages: press ⌘K in Tern, type Huskyline and press Return.');
};

/** An update can bring new parts for programs that were connected before. Whatever was not connected stays so. */
const refresh = () => {
  const {files, hooks, tern} = notes();
  if (Object.keys(files).some(f => f.startsWith(join(OMP, 'extensions/')))) PUT.omp();
  if (hooks) PUT.claude();
  // The pane reads the settings once, when Tern loads it.
  if (tern.includes('huskyline') && !works(ternPath(), ['plugin', 'reload', 'huskyline'])) say('The pane shows what is new when Tern is opened again.');
};

// ── Taking it off ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Code copies made for batches can hold work that is nowhere else, so they are only named. */
const copiesLeft = () => {
  const root = process.env.HUSKYLINE_TASKS ?? join(HOME, '.cache/huskyline-tasks');
  return existsSync(root) && readdirSync(root).length ? root : null;
};

const uninstall = async ({data}) => {
  // First, as it refuses while a release runs. Its settings would point into a folder that is gone.
  if (existsSync(join(DATA_DIR, 'guard'))) await (await import('./trust-setup.mjs')).createTrustSetup()({undo: true});
  const {stopServer} = await import('./service.mjs');
  await stopServer().catch(error => say(error.message));
  const {files, hooks, tern} = notes();
  for (const plugin of tern) works(ternPath(), ['plugin', 'unlink', plugin]);
  if (hooks) changeClaude(all => {
    for (const event of Object.keys(all)) all[event] = all[event].filter(e => !ours(e));
  });
  const kept = {};
  for (const [file, print] of Object.entries(files)) {
    const there = read(file);
    if (there === null) continue;
    if (hash(there) === print) rmSync(file);
    else kept[file] = print;
  }
  for (const file of Object.keys(kept)) say(`Changed since, so left alone: ${file}`);
  if (data) {
    // Sign-ins in the Keychain are kept by data folder. Named in full, so that those of another copy of Huskyline stay.
    for (const [service, account] of [['Huskyline sign-ins', join(DATA_DIR, 'sync')], ['Huskyline database logins', `${DATA_DIR} staging`], ['Huskyline database logins', `${DATA_DIR} production`], ['Huskyline printer', join(DATA_DIR, 'printer')], ['huskyline-memory', DATA_DIR]]) {
      works('/usr/bin/security', ['delete-generic-password', '-s', service, '-a', account]);
    }
    const trash = join(HOME, '.Trash');
    mkdirSync(trash, {recursive: true});
    for (const [from, as] of [[PRIVATE === ROOT ? null : PRIVATE, 'huskyline-settings'], [DATA_DIR, 'huskyline-data']]) {
      if (from && existsSync(from)) renameSync(from, join(trash, `${as}-${Date.now()}`));
    }
    say('Your settings and data are in the Trash.');
  } else {
    note(all => Object.assign(all, {files: kept, hooks: false, tern: []}));
    say(`Kept: ${PRIVATE} and ${DATA_DIR}. \`uninstall --data\` moves them to the Trash too, and deletes the sign-ins in the Keychain.`);
  }
  const copies = copiesLeft();
  if (copies) say(`Code copies made for batches are still in ${copies}. They can hold work that is nowhere else: look, then delete them yourself.`);
  say(`Huskyline is off. Its own folder is ${ROOT}: delete that last.`);
};

try {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {yes: {type: 'boolean'}, name: {type: 'string'}, code: {type: 'string'}, project: {type: 'string', multiple: true}, hooks: {type: 'string'}, data: {type: 'boolean'}}});
  await (positionals[0] === 'uninstall' ? uninstall(values) : positionals[0] === 'refresh' ? refresh() : setup(values));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
