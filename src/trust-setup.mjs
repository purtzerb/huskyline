import {existsSync} from 'node:fs';
import {chmod, copyFile, cp, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readJsonFile, writePrivate} from './files.mjs';
import {listQueue} from './heavy.mjs';
import {runningReleases} from './release.mjs';
import {createTrust} from './trust.mjs';
import {DATA_DIR, HOME, ROOT} from './util.mjs';

/**
 * Turns the check of what leaves this Mac on and off: a folder of its own beside Huskyline's data, one extension of omp, and a
 * hook and three settings of Claude Code. Only what it added itself is ever taken away again.
 */

const FROM = fileURLToPath(new URL('guard', import.meta.url));
export const guardFolder = (folder = DATA_DIR) => join(folder, 'guard');

/** Puts the newest version of the guard in place; `levels.json` is written by trust.mjs with every change. */
export const placeGuard = async ({folder = DATA_DIR, root = ROOT} = {}) => {
  const to = guardFolder(folder);
  await mkdir(to, {recursive: true, mode: 0o700});
  await cp(FROM, to, {recursive: true, force: true, verbatimSymlinks: true});
  await writePrivate(join(to, 'setup.json'), {root});
};

export const createTrustSetup = ({folder = DATA_DIR, home = HOME, root = ROOT, trust = createTrust({folder}), busy = async () => {
  const [releases, queue] = await Promise.all([runningReleases(), listQueue()]);
  return releases.length > 0 || queue.some(t => t.kind === 'release' || (t.startedAt && t.kind === 'suite'));
}, now = Date.now} = {}) => {
  const guard = guardFolder(folder);
  const extension = join(home, '.omp/agent/extensions/trust-guard.ts');
  const extensionText = `export { omp as default } from ${JSON.stringify(join(guard, 'guard.mjs'))};\n`;
  const settingsFile = join(home, '.claude/settings.json');
  const hookCommand = `node ${JSON.stringify(join(guard, 'guard.mjs'))} claude`;
  const isOurs = hook => hook.command === hookCommand;

  const without = settings => {
    const next = structuredClone(settings);
    if (next.hooks?.PreToolUse) {
      next.hooks.PreToolUse = next.hooks.PreToolUse.flatMap(g => {
        if (!g.hooks?.some(isOurs)) return [g];
        const hooks = g.hooks.filter(h => !isOurs(h));
        return hooks.length ? [{...g, hooks}] : [];
      });
      if (!next.hooks.PreToolUse.length) delete next.hooks.PreToolUse;
      if (!Object.keys(next.hooks).length) delete next.hooks;
    }
    const env = {...next.env};
    // Others' settings of the same kind keep their place, and the count goes with what is left.
    const kept = Array.from({length: Number(env.GIT_CONFIG_COUNT) || 0}, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]).filter(([, value]) => value !== join(guard, 'hooks'));
    for (const name of Object.keys(env)) if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(name)) delete env[name];
    if (kept.length) env.GIT_CONFIG_COUNT = String(kept.length);
    kept.forEach(([key, value], i) => Object.assign(env, {[`GIT_CONFIG_KEY_${i}`]: key, [`GIT_CONFIG_VALUE_${i}`]: value}));
    if (Object.keys(env).length) next.env = env;
    else delete next.env;
    return next;
  };
  const withIt = settings => {
    const next = without(settings);
    const count = Number(next.env?.GIT_CONFIG_COUNT) || 0;
    next.env = {...next.env, GIT_CONFIG_COUNT: String(count + 1), [`GIT_CONFIG_KEY_${count}`]: 'core.hooksPath', [`GIT_CONFIG_VALUE_${count}`]: join(guard, 'hooks')};
    next.hooks = {...next.hooks, PreToolUse: [...(next.hooks?.PreToolUse ?? []), {matcher: 'Bash', hooks: [{type: 'command', command: hookCommand, timeout: 10}]}]};
    return next;
  };

  /** {dryRun} says what would change, {undo} takes it back. */
  return async ({dryRun = false, undo = false} = {}) => {
    const settings = await readJsonFile(settingsFile, {});
    const wanted = undo ? without(settings) : withIt(settings);
    const changesSettings = JSON.stringify(wanted) !== JSON.stringify(settings);
    const has = await readFile(extension, 'utf8').catch(() => null);
    const changesExtension = undo ? has === extensionText : has !== extensionText;
    if (!undo && has !== null && has !== extensionText) throw new Error(`${extension} is there already and is not from here. Look at it first`);
    const steps = [
      ...(changesExtension ? [`${undo ? 'Remove' : 'Write'} ${extension}, which starts the check in every omp chat opened from then on`] : []),
      ...(changesSettings ? [`${undo ? 'Take out of' : 'Add to'} ${settingsFile}: a hook before each Bash command (${hookCommand}), and GIT_CONFIG_COUNT, _KEY and _VALUE under "env", so that git asks before a push. A copy of the file is kept`] : []),
      ...(undo ? (existsSync(guard) ? [`${guard} stays, as open chats still use it`] : []) : [`Put the guard and git's hooks into ${guard}`]),
    ];
    const projects = (await trust.view()).projects.map(p => p.says);
    if (dryRun) return {would: steps, projects};
    if (await busy()) throw new Error('A release or a gate is running or waits. Nothing was changed: do this when it is over');
    if (!undo) {
      await placeGuard({folder, root});
      await trust.tellGuard();
    }
    let copy;
    if (changesSettings) {
      if (existsSync(settingsFile)) {
        copy = join(guard, `claude-settings-${new Date(now()).toISOString().replace(/\W/g, '-')}.json`);
        await mkdir(guard, {recursive: true, mode: 0o700});
        await copyFile(settingsFile, copy);
        await chmod(copy, 0o600);
      }
      await mkdir(join(home, '.claude'), {recursive: true});
      await writeFile(`${settingsFile}.tmp`, `${JSON.stringify(wanted, null, 2)}\n`, {mode: 0o600});
      await rename(`${settingsFile}.tmp`, settingsFile);
    }
    if (changesExtension && undo) await rm(extension);
    else if (changesExtension) {
      await mkdir(join(home, '.omp/agent/extensions'), {recursive: true});
      await writeFile(extension, extensionText, {mode: 0o600});
    }
    return {done: steps, ...(copy && {copy}), projects, note: undo ? 'Chats that are open now keep the check until they are opened again.' : 'Chats that are open now get the check when they are opened again.'};
  };
};
