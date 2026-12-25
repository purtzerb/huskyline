import {readFile, stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, resolve} from 'node:path';
import {commandsIn} from './heavy-words.mjs';

/**
 * Whether a command starts several chats at once, by itself or through the script it runs. One chat waits for its model
 * most of the time; a dozen started together kept all 18 cores busy for hours on Dec 25, unseen by the queue. Only the
 * text is read, so a script that starts them through another script is not seen; the monitor names that one later.
 */

/** A chat with its prompt in the command, as a shell line or as a list of words: `omp -p …`, `["claude", "--print", …`. */
const CHAT = /(?:^|[\s"'`/(])(?:omp|claude)["'`]?\s*,?\s*["'`]?(?:-p|--print)(?![\w-])/gm;
const POOL = /(?:Thread|Process)PoolExecutor|multiprocessing|asyncio\.(?:gather|create_task|TaskGroup)|Promise\.all|xargs\s[^\n|;]*-P|\bparallel\s/;
const BACKGROUND = /(?<![&>|<])&(?![&>\d])/;
const LOOP = /\b(?:for|while|until)\b/;
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\b/g;
const RUNNER = /^(?:python[\d.]*|node|bun|deno|(?:ba|z)?sh|uv)$/;
const LARGEST = 512 * 1024;
/** Said by whoever knows that this run of a script starts none, as when a bench only shows its results. */
export const NONE = 'HUSKYLINE_CHATS=0';

export const startsMany = text => {
  const chats = text.match(CHAT)?.length ?? 0;
  return chats > 0 && (POOL.test(text) || (BACKGROUND.test(text) && (chats > 1 || LOOP.test(text))));
};

const scriptOf = ([program = '', ...args]) => {
  if (args.includes('--test')) return null; // A test only writes about them
  if (RUNNER.test(basename(program))) return args.find(w => !w.startsWith('-') && w !== 'run') ?? null;
  return program.includes('/') ? program : null;
};

export const manyChatsIn = async (command, cwd = process.cwd()) => {
  if (command.includes(NONE)) return false;
  if (startsMany(command.replace(HEREDOC, ''))) return true;
  let folder = cwd;
  for (const words of commandsIn(command)) {
    if (words[0] === 'cd') {
      folder = resolve(folder, (words[1] ?? '~').replace(/^~(?=\/|$)/, homedir()));
      continue;
    }
    const script = scriptOf(words);
    if (!script) continue;
    const file = resolve(folder, script.replace(/^~(?=\/)/, homedir()));
    const text = await stat(file).then(s => (s.isFile() && s.size <= LARGEST ? readFile(file, 'utf8') : ''), () => '');
    if (startsMany(text)) return true;
  }
  return false;
};
