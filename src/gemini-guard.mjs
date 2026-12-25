// Antigravity runs this before every tool call of `agy`. It stops what would print a password or key, and in a
// `huskyline gemini` job also what leaves the job's folder or the terminal sandbox. Antigravity ignores a hook that fails,
// so anything unexpected answers "deny" and exits 0.
import {appendFile, lstat, readlink, realpath} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const READS = new Set(['read_file']);
const WRITES = new Set(['write_file', 'edit_file']);

/**
 * Where the system really ends up with an absolute path: links are followed one part at a time, also one that points
 * nowhere yet, and `..` means the parent of where a link led.
 */
const real = async path => {
  const parts = path.split(sep);
  let at = sep;
  for (let links = 0; parts.length; ) {
    const part = parts.shift();
    if (!part || part === '.') continue;
    if (part === '..') {
      at = dirname(at);
      continue;
    }
    const next = join(at, part);
    const info = await lstat(next).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info?.isSymbolicLink()) {
      at = next;
      continue;
    }
    if (++links > 40) throw new Error(`Too many links in ${path}`);
    const to = await readlink(next);
    if (isAbsolute(to)) at = sep;
    parts.unshift(...to.split(sep));
  }
  return at;
};

/** Why this call must not run, or null. `job` is the folder and kind of a `huskyline gemini` job, when this is one. */
export const geminiRefusal = async ({toolCall: {name, args = {}}, cwd}, job) => {
  const {secretToolCall} = await import('./secret-guard.mjs');
  const at = cwd || job?.folder || process.cwd();
  // In a job only what is known to stay inside runs. `manage_task` looks after a command that takes long.
  if (job && !READS.has(name) && !WRITES.has(name) && name !== 'run_command' && !(name === 'manage_task' && ['list', 'status', 'kill'].includes(args.Action))) return `${name} is not available in this job. Use read_file and run_command.`;
  if (job && name === 'run_command' && !(typeof args.CommandLine === 'string' && args.CommandLine)) return 'This command cannot be checked: `CommandLine` is missing.';
  if (job && (READS.has(name) || WRITES.has(name)) && !(typeof args.Path === 'string' && args.Path)) return 'This call cannot be checked: `Path` is missing.';
  if (name === 'run_command') {
    if (job && (args.BypassSandbox === true || args.BypassSandbox === 'true')) return 'Commands stay in the terminal sandbox in this job.';
    if (job && (args.IsDaemon === true || args.IsDaemon === 'true')) return 'Nothing may keep running after this job.';
    const command = String(args.CommandLine ?? '');
    const {trustRefusal} = await import('./trust-guard.mjs');
    return (await trustRefusal(command, {cwd: at, who: null})) ?? secretToolCall('bash', {command}, {cwd: at});
  }
  if (!READS.has(name) && !WRITES.has(name)) return null;
  const given = String(args.Path ?? '');
  // Whether the tool expands these is unknown, so here they are not names inside the folder.
  if (job && /^(?:~|[a-z][\w+.-]*:)/i.test(given)) return 'Give a plain path, without `~` or an address such as `file:`.';
  // A tool may tidy `..` away as text or leave it to the system, so both places have to be fine.
  const targets = [...new Set(await Promise.all([isAbsolute(given) ? given : `${at}${sep}${given}`, resolve(at, given)].map(real)))];
  if (job) {
    const root = await realpath(job.folder);
    for (const target of targets) {
      if (target !== root && !target.startsWith(root + sep)) return `Only files inside ${job.folder} are part of this job.`;
      if (WRITES.has(name) && job.kind !== 'build') return 'This is a review: report what should change instead of changing it.';
      // What lies in `.git` can later run outside the sandbox, when somebody commits.
      if (WRITES.has(name) && target.slice(root.length).toLowerCase().split(sep).includes('.git')) return 'Nothing in `.git` is changed in a job.';
      if (/^\.env(?!.*\.(?:example|sample|template)$)/i.test(basename(target))) return `${basename(target)} holds passwords or keys and is not read in this job.`;
    }
  }
  // An edit shows the lines around it, so it is a read too.
  if (!READS.has(name) && name !== 'edit_file') return null;
  for (const path of new Set([resolve(at, given), ...targets])) {
    const reason = await secretToolCall('read', {path}, {cwd: at});
    if (reason) return reason;
  }
  return null;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let answer;
  try {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    const {WB_GEMINI_FOLDER: folder, WB_GEMINI_KIND: kind, WB_GEMINI_SEEN: seen} = process.env;
    // Says to `huskyline gemini` that the guard really ran with its job.
    if (seen) await appendFile(seen, '.');
    const reason = await geminiRefusal(JSON.parse(input), folder ? {folder, kind} : null);
    answer = reason ? {decision: 'deny', reason} : {};
  } catch (error) {
    answer = {decision: 'deny', reason: `The guard failed: ${error.message}`};
  }
  console.log(JSON.stringify(answer));
}
