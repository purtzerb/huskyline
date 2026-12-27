import {heavyIn} from './heavy-words.mjs';
import {aloneIn, isSlot, listQueue} from './heavy.mjs';
import {SLOT} from './leftovers.mjs';
import {NAMES, releaseIn, runningReleases} from './release.mjs';
import {manyChatsIn, NONE} from './many-chats.mjs';
import {feature, WB} from './util.mjs';
import {workDiskAway} from './work-disk.mjs';

/**
 * Holds back heavy work that would run beside the queue: whole suites and builds always, and the small checks while a
 * release has the Mac to itself. It says how to get the same thing done, so nothing is lost: through the queue it waits
 * and starts by itself.
 */
export const heavyRefusal = async (command, {tickets = listQueue, releases = runningReleases, env = process.env, cwd} = {}) => {
  const away = workDiskAway(command, cwd);
  if (away) return away;
  if (!feature('queue')) return null;
  // Many alternatives without regard to case took `git grep` to 90 GB once; `rg` reads the same in a second.
  const search = command.match(/\bgit\b(?:\s+-[Cc]\s*\S+)*\s+grep\b[^\n;]*/)?.[0];
  if (search && /\s-\w*i|--ignore-case/.test(search) && search.split('|').length > 4) return 'Not started: `git grep` with this many alternatives grows to 90 GB on this Mac. Use `rg -i` with the same pattern: it leaves out ignored files as well.';
  // Releases have a guard of their own.
  if (releaseIn(command)) return null;
  const found = heavyIn(command);
  const many = await manyChatsIn(command, cwd);
  if (!found.length && !many) return null;
  const queued = await tickets();
  // What runs inside a slot has its room already.
  if (isSlot(env[SLOT], queued)) return null;
  if (many) return `Not started: this starts several chats at once, and together they can take the whole Mac. Put \`${WB} heavy '{"kind":"chats","chats":3,"what":"…"}' --\` right before that command (after any \`cd … &&\`), in the background or with no timeout on the call. \`chats\` is how many run at the same time: with up to 4 a release does not have to wait for them. If this run starts none, put \`${NONE}\` before it. Single chats and agents need no turn.`;
  const alone = aloneIn(queued);
  const running = alone ? undefined : (await releases()).find(r => r.kind !== 'deploy'); // that one takes next to nothing here
  const whole = found.find(f => f.size === 'whole');
  if (!whole && !alone && !running) return null;
  const {size, words} = whole ?? found[0];
  const kind = size === 'server' ? 'server' : /gradle|xcodebuild|build|export|prebuild|pod|docker|scripts\/sim/.test(words) ? 'build' : 'suite';
  const line = `${WB} heavy '{"kind":"${kind}","what":"…"}' --`;
  const gate = alone?.what ?? (running && NAMES[running.kind]);
  const why = gate
    ? `“${gate}” ${alone && !alone.startedAt ? 'waits for the Mac and' : ''} runs alone, as tests beside a release can make it fail, so \`${words}\` was not started.`
    : `Not started: \`${words}\` is a whole suite or a build, and those take turns.`;
  if (size === 'server') return `${why.replace('  ', ' ')} Start the server once the release has finished.`;
  return `${why.replace('  ', ' ')} Put \`${line}\` right before that command (after any \`cd … &&\`), in the background or with no timeout on the call. `
    + `It waits for its turn and starts by itself${gate ? ' once that is over. A small one goes at once if there is room beside the release. Go on meanwhile with what needs no tests' : '. While you build, run only the tests of what you changed: those need no turn'}.`;
};
