import {existsSync, realpathSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {commandsInCode, LOOKS, shipsIn} from './ship-words.mjs';

/**
 * The one check in front of everything that leaves this Mac, for omp, Claude Code, Antigravity and git itself. It decides by
 * project (trust.mjs). When it cannot tell, it says no. What starts it, and what holds while it cannot run, is in guard/.
 */

/** Whether git below this chat asks as well, so that a push only the shell can read is still seen. */
const hooked = (env, hooks) => {
  if (!existsSync(join(hooks, 'pre-push'))) return false;
  const last = Number(env.GIT_CONFIG_COUNT) || 0;
  for (let i = last - 1; i >= 0; i--) {
    if (env[`GIT_CONFIG_KEY_${i}`]?.toLowerCase() !== 'core.hookspath') continue;
    // The last one counts for git. The folder may be reached through a link.
    const set = env[`GIT_CONFIG_VALUE_${i}`];
    return existsSync(set) && realpathSync(set) === realpathSync(hooks);
  }
  return false;
};

/**
 * Why this command must not run, or null. `who` is the chat it belongs to, or `file` the chat's own file in omp. `code`: a cell
 * of code, not a command.
 */
export const trustRefusal = async (command, {cwd = process.cwd(), who, file, code = false, env = process.env, trust} = {}) => {
  let found = [];
  try {
    found = (code ? commandsInCode(command) : [command]).flatMap(c => shipsIn(c, {cwd}));
    if (!found.length) return null;
    const {createTrust, ompChat, whoRuns} = await import('./trust.mjs');
    const own = trust ?? createTrust();
    const about = {who: who !== undefined ? who : file !== undefined ? ompChat(file) : whoRuns(env), command};
    const ships = own.ships();
    for (const ship of found) {
      const watched = hooked(env, own.hooks) && !ship.around && !ship.remote;
      for (const one of ship.act === 'push' ? await ships.ofPush(ship) : [await ships.ofDeploy(ship)]) {
        if (ship.act === 'push') Object.assign(one, {act: 'push', around: ship.around});
        // What only the shell knows, git tells its hook, and that one asks again.
        if (watched && ship.act === 'push' && (ship.after || one.to === 'unclear' || !one.commit)) continue;
        if (ship.act === 'push' && ship.after) Object.assign(one, {after: true, commit: undefined});
        const reason = await own.check(one, {...about, note: ship.act !== 'push' || !watched});
        if (reason) return reason;
      }
    }
    return null;
  } catch (error) {
    if (!found.length && !LOOKS.test(command)) return null;
    return `Not run: whether this may leave this Mac could not be checked (${error.message}). Tell the lead; do not try another way.`;
  }
};

/** git's `pre-push`: what is on its way, exactly. */
export const pushRefusal = async ({url, text, dir = process.cwd(), env = process.env, trust}) => {
  const {createTrust, whoRuns} = await import('./trust.mjs');
  const own = trust ?? createTrust();
  for (const ship of await own.ships().ofHook({url, dir, lines: text.split('\n')})) {
    const reason = await own.check(ship, {who: whoRuns(env)});
    if (reason) return reason;
  }
  return null;
};

/** Started by guard/guard.mjs, which reads one line of JSON and takes anything else for no answer. */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // git points these at the repo that pushes, and they would do so for every other repo that is looked at here.
  const pushing = process.env.GIT_DIR ? resolve(process.env.GIT_DIR) : process.cwd();
  for (const name of Object.keys(process.env)) if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR|OBJECT_DIRECTORY)$/.test(name)) delete process.env[name];
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  let reason;
  if (process.argv[2] === 'push') {
    reason = await pushRefusal({url: process.argv[3] ?? '', text, dir: pushing}).catch(error => `Not pushed: whether this may go out could not be checked (${error.message}). Tell the lead; do not try another way.`);
  } else {
    const {tool_input: {command = ''} = {}, cwd, session_id: id} = JSON.parse(text);
    reason = await trustRefusal(command, {cwd, ...(id && {who: {agent: 'Claude', id, main: true}})});
  }
  console.log(JSON.stringify({reason}));
}
