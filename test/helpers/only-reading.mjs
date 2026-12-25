// Loaded before the server when a picture shows Kim's real things: the server gets a copy of its data, and this keeps it
// from changing anything outside that copy. It writes nowhere else, starts only programs that read, and asks the net only
// for things it can read.
import child from 'node:child_process';
import fs from 'node:fs';
import {createRequire, syncBuiltinESMExports} from 'node:module';
import {basename, resolve} from 'node:path';

const COPY = resolve(process.env.HUSKYLINE_DATA);
const promises = createRequire(import.meta.url)('node:fs/promises');
const inside = path => {
  const full = resolve(String(path));
  if (full !== COPY && !full.startsWith(`${COPY}/`)) throw Object.assign(new Error(`Not written for a picture: ${full}`), {code: 'EROFS'});
};
/** Which of a function's arguments are paths it changes. */
const CHANGES = {
  writeFile: [0], appendFile: [0], rm: [0], unlink: [0], rmdir: [0], mkdir: [0], mkdtemp: [0], chmod: [0], utimes: [0], truncate: [0], rename: [0, 1], link: [1], symlink: [1], copyFile: [1], cp: [1],
};
for (const [name, at] of Object.entries(CHANGES)) {
  const asked = promises[name];
  promises[name] = async (...args) => {
    at.forEach(i => inside(args[i]));
    return asked(...args);
  };
  for (const [of, wrap] of [[name, f => f], [`${name}Sync`, f => f]]) {
    const plain = fs[of];
    if (plain) fs[of] = wrap((...args) => {
      at.forEach(i => inside(args[i]));
      return plain(...args);
    });
  }
}
const opened = flags => flags !== undefined && flags !== 'r' && flags !== fs.constants.O_RDONLY;
const {open} = promises;
promises.open = async (path, flags, ...rest) => {
  if (opened(flags)) inside(path);
  return open(path, flags, ...rest);
};
const {createWriteStream, openSync} = fs;
fs.createWriteStream = (path, ...rest) => (inside(path), createWriteStream(path, ...rest));
fs.openSync = (path, flags, ...rest) => {
  if (opened(flags)) inside(path);
  return openSync(path, flags, ...rest);
};

const GIT = new Set(['cat-file', 'check-ignore', 'cherry', 'for-each-ref', 'log', 'ls-files', 'ls-tree', 'merge-base', 'rev-list', 'rev-parse', 'show', 'status']);
/** These also change things, so only the words they are read with. */
const GIT_READS = [['remote'], ['remote', '-v'], ['worktree', 'list'], ['stash', 'list']];
const gitReads = args => {
  const [command, ...rest] = args[0] === '-C' ? args.slice(2) : args;
  return GIT.has(command) || GIT_READS.some(([name, ...words]) => name === command && (words.length ? words.every((w, i) => rest[i] === w) : !rest.length)) || (command === 'branch' && rest.includes('--format'));
};
const READS = {
  git: gitReads,
  // Only the list of Claude's chats is read that way.
  python3: args => args[0] === '-c',
  tern: args => args[0] === 'ls',
  omp: args => args[0] === 'usage' || args.join(' ').startsWith('session lease --json'), ps: () => true, df: () => true, sysctl: args => !args.some(a => /=|^-w/.test(a)), vm_stat: () => true, uptime: () => true, lsof: () => true, rg: () => true,
  find: args => !args.some(a => /^-(?:delete|exec|ok|fprint|fls)/.test(a)),
};
const reads = (program, args = []) => READS[basename(program)]?.(args) === true;
const {spawn, execFile} = child;
child.spawn = (program, args, ...rest) => (reads(program, args) ? spawn(program, args, ...rest) : spawn('/usr/bin/false', [], ...rest));
child.execFile = (program, args, ...rest) => (reads(program, args) ? execFile(program, args, ...rest) : execFile('/usr/bin/false', [], ...rest));
for (const name of ['exec', 'execSync', 'execFileSync', 'spawnSync', 'fork']) child[name] = () => {
  throw new Error('Not started for a picture');
};
const asks = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  if ((options.method ?? 'GET') !== 'GET') throw new Error('Not asked for a picture');
  return asks(url, options);
};
syncBuiltinESMExports();
