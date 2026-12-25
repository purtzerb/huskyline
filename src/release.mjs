import {existsSync} from 'node:fs';
import {run, WB} from './util.mjs';

// The release scripts expect a current bash; the one macOS ships is from 2007.
const BASH = ['/opt/homebrew/bin/bash', '/usr/local/bin/bash', '/bin/bash'].find(existsSync);

const SCRIPT = /(?:^|[\s/])scripts\/release\/(ota|deploy|promote|jobs|android)\.sh\b(.*)$/;
const NPM = {'release:ota': 'ota', 'release:staging': 'deploy', 'release:prod': 'promote', 'release:jobs': 'jobs'};
const HARMLESS = /(?:^|\s)(--dry-run|--help|-h)(?=\s|$)/;
const LAUNCHER = /^(?:(?:env|exec|nohup|time|command|sudo|then|do|else|elif|if|while|until|!|\{|eval(?=\s+[^\s'"])|caffeinate(?:\s+-[a-z]+(?:\s+\d+)?)*|nice(?:\s+-n\s*-?\d+|\s+-\d+)?|g?timeout(?:\s+-[\w-]+(?:=\S+)?(?:\s+[A-Z]+(?=\s+\d))?)*\s+\d+(?:\.\d+)?[smhd]?|[A-Za-z_]\w*=\S*)\s+)*/;
/** Text handed to another shell, which runs it. */
const HANDED = /^(?:eval|(?:\/\S*\/)?(?:ba|z)?sh\s+(?:-\w+\s+)*?-\w*c)\s+(['"])([\s\S]*)\1/;
/** `bash -n` only reads a script for mistakes. */
const SYNTAX_CHECK = /^(?:\/\S*\/)?(?:ba|z)?sh\s+(?:-\w+\s+)*-\w*n\w*\s/;
const HEREDOC = /(^|\n)([^\n]*?)(?<!<)<<(?!<)-?[ \t]*(['"]?)([A-Za-z_]\w*)\3([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\4(?=\n|$)/g;
const READS_IT = /(?:^|[;&|]\s*)(?:(?:\/\S*\/)?(?:ba|z)?sh|ssh)\b[^;&|]*$|\|\s*(?:ba|z)?sh\b/;
/** Text being written somewhere is not a command; what a shell reads is. */
const withoutNotes = command => command.replace(HEREDOC, (all, start, before, quote, word, after) => (READS_IT.test(before) || READS_IT.test(after) ? all : `${start}${before}${after}`));
/** A command handed to `huskyline heavy`, which is still the command itself. */
const QUEUE = /^(?:(?:\S*\/)?(?:huskyline|hl)|(?:\S*\/)?node\s+\S*cli\.mjs["']?)\s+heavy\s+(?:'[^']*'|"(?:\\.|[^"\\])*")\s+--\s+/;

/** Splits a command line where the shell would start another command. Quoted text stays whole: it is only words. */
const parts = command => {
  const found = [''];
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === '\\' && quote !== "'") {
      found[found.length - 1] += c + (command[++i] ?? '');
      continue;
    }
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (/[;&|\n()]/.test(c)) {
      found.push('');
      continue;
    }
    found[found.length - 1] += c;
  }
  return found.map(p => p.trim()).filter(Boolean);
};

const releaseKind = bare => {
  if (HARMLESS.test(bare) || SYNTAX_CHECK.test(bare)) return null;
  const npm = bare.match(/^(?:npm|pnpm|yarn)\s.*?\b(release:(?:ota|staging|prod|jobs))(?=\s|$)/)?.[1];
  if (npm) return NPM[npm];
  return bare.match(/^(?:(?:\/\S*\/)?(?:ba|z)?sh\s+(?:-\w+\s+)*)?["']?(?:\S*\/)?scripts\/release\/(ota|deploy|promote|jobs|android)\.sh\b/)?.[1] ?? null;
};

/** The releases a command would start, each with whether it goes through `huskyline heavy`. */
const releases = (command, queued = false) =>
  parts(withoutNotes(command)).flatMap(part => {
    const bare = part.replace(LAUNCHER, '');
    const inner = bare.replace(QUEUE, '');
    const run = inner.replace(LAUNCHER, '');
    const through = queued || inner !== bare;
    const handed = run.match(HANDED)?.[2];
    if (handed) return releases(handed, through);
    const kind = releaseKind(run);
    return kind ? [{kind, queued: through}] : [];
  });

/** The release a command would start, or null. Reading, searching for or mentioning a release script is not one. */
export const releaseIn = command => releases(command)[0]?.kind ?? null;

/** omp runs `bash some.sh` inside itself, where no other session can see it. Named by its full path it gets a process. */
export const visibleForm = command =>
  // Under `huskyline heavy` it is already a program of its own.
  releases(command).every(r => r.queued) && releaseIn(command) ? command : command.replace(/(^|[\s;&|(])(?:ba|z)?sh(?=\s+(?:-\w+\s+)*["']?(?:\S*\/)?scripts\/release\/(?:ota|deploy|promote|jobs|android)\.sh\b)/g, `$1${BASH}`);

const minutes = etime => {
  const [seconds, mins = 0, hours = 0, days = 0] = etime.split(/[-:]/).reverse().map(Number);
  return Math.round(seconds / 60 + mins + hours * 60 + days * 1440);
};

/** Releases really running now, from the process list, so nothing can be left behind to block the next one. */
/** `notAbove` leaves out the releases that process is part of. */
export const parseReleases = (ps, {notAbove} = {}) => {
  const parents = new Map();
  if (notAbove) for (const [, pid, ppid] of ps.matchAll(/^\s*(\d+)\s+(\d+)\s/gm)) parents.set(Number(pid), Number(ppid));
  const mine = new Set();
  for (let pid = notAbove; pid > 1 && !mine.has(pid); pid = parents.get(pid)) mine.add(pid);
  const rows = ps.split('\n').flatMap(line => {
    const [, pid, ppid, etime, command] = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/) ?? [];
    const script = command && /^(?:\S*\/)?(?:ba|z)?sh\s/.test(command) && !/^\S+\s+-\w*c\b/.test(command) && command.match(SCRIPT);
    return script && !HARMLESS.test(script[2]) ? [{pid: Number(pid), ppid: Number(ppid), kind: script[1], what: script[2].trim(), minutes: minutes(etime)}] : [];
  });
  // Scripts call each other and fork copies of themselves; only the outermost one is a release.
  return rows.filter(r => !mine.has(r.pid) && !rows.some(other => other.pid === r.ppid));
};

/** With `strict`, a process list that cannot be read is an error rather than "no release is running". */
export const runningReleases = async ({strict = false, notAbove} = {}) => parseReleases(await run('ps', ['-Aww', '-o', 'pid=,ppid=,etime=,command='], {allowFailure: !strict}), {notAbove});

export const NAMES = {ota: 'app update', deploy: 'website and API deploy', promote: 'production API release', jobs: 'jobs worker release', android: 'Android store build'};

/** Why this command must wait, or null when it may go ahead. */
export const refusal = async (command, running = runningReleases) => {
  const wanted = releases(command);
  if (!wanted.length) return null;
  const [busy] = await running();
  const loose = wanted.find(r => !r.queued);
  if (!busy) {
    return loose
      ? `A release runs alone on this Mac, so the ${NAMES[loose.kind]} was not started. Run it through the queue, which waits for other heavy work: put ` +
          `\`${WB} heavy '{"kind":"release","what":"${NAMES[loose.kind]}"}' --\` right before the release command (after any \`cd … &&\`), with no timeout on the call.`
      : null;
  }
  return (
    `Another release is already running, so this ${NAMES[wanted[0].kind]} was not started. ` +
    `Running for ${busy.minutes} min: ${NAMES[busy.kind]} (${`${busy.kind}.sh ${busy.what}`.slice(0, 200)}), process ${busy.pid}. ` +
    'It belongs to another session: do not stop it and do not work around this. Check that your change still sits on top of what it ships, then try again once it has finished.'
  );
};
