import {spawn} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createAiPlans, loadModels} from './ai-plans.mjs';
import {askModel, withoutPaths, yields} from './claude.mjs';
import {linesIn} from './files.mjs';
import {createTurns} from './model-turn.mjs';
import {program} from './util.mjs';

/**
 * Work that can wait, like the memory's exams, takes what a plan would lose anyway: when a Claude account's week is nearly over
 * with much of it unused, its questions go there, through omp, which holds every account. Else they go where they always
 * did, under their fixed limits. Only ever to that account: omp is held to it before anything is sent, and should another one
 * answer all the same, nothing more is asked.
 */

/** Only this model answers, whatever the owner's own settings fall back to: private notes are in the questions. */
const ONLY = JSON.stringify({dev: {autoqa: false}, retry: {modelFallback: false, usageAwareFallback: false, fallbackChains: {}}});
const HOLD = fileURLToPath(new URL('only-account.mjs', import.meta.url));
const ALONE = ['-p', '--mode', 'json', '--no-session', '--only-mcp', 'none', '--no-extensions', '--no-rules', '--no-skills', '--no-context-files', '--no-title', '--no-lsp', '--offline', '--thinking', 'medium'];
/** A trusted one: when it cannot be loaded omp ends, where any other extension is only left out and the question goes on with tools. */
const held = file => `--trusted-extension=${file}`;
/** Nothing else of the environment: a key in it could pay for the question. */
const KEPT = ['HOME', 'PATH', 'USER', 'TMPDIR', 'LANG', 'LC_ALL'];
/** The question went where it should not. Nothing more is asked after that. */
export class WrongAccount extends Error {}
const REST = 60 * 60_000;

/** One question through omp to a model without tools, answered by this account or not at all. */
export const askOn = async (account, {system, prompt, model, timeout}, {omp = program('omp'), hold = HOLD} = {}) => {
  const folder = await mkdtemp(join(tmpdir(), 'huskyline-empty-'));
  try {
    await writeFile(join(folder, 'settings.yml'), ONLY, {mode: 0o600});
    const child = spawn(omp, [...ALONE, held(hold), `--config=${join(folder, 'settings.yml')}`, '--model', model, '--system-prompt', system], {
      cwd: folder, timeout, stdio: ['pipe', 'pipe', 'ignore'], env: {...Object.fromEntries(KEPT.flatMap(k => (process.env[k] ? [[k, process.env[k]]] : []))), HUSKYLINE_ONLY_ACCOUNT: account.key},
    });
    const ended = new Promise((done, fail) => child.on('error', () => fail(new Error('omp could not be started'))).on('close', (code, signal) => (signal ? fail(new Error('Claude took too long')) : done())));
    // It may fail while its output is still being read. An error nobody waits for yet would end this whole program.
    ended.catch(() => {});
    yields(child);
    child.stdin.on('error', () => {});
    child.stdin.end(withoutPaths(prompt));
    const answers = [];
    for await (const line of linesIn(child.stdout)) {
      if (!line.startsWith('{"type":"message_end"')) continue;
      try {
        const {message} = JSON.parse(line);
        if (message.role === 'assistant') answers.push(message);
      } catch {
        // Cut off in the middle: how it ended says why.
      }
    }
    await ended;
    const last = answers.at(-1);
    const usage = {
      runs: 1,
      input: answers.reduce((n, a) => n + a.usage.input + a.usage.cacheRead + a.usage.cacheWrite, 0),
      output: answers.reduce((n, a) => n + a.usage.output, 0),
      dollars: answers.reduce((n, a) => n + a.usage.cost.total, 0),
    };
    // One that failed before any account took it, as when Claude is overloaded, is an ordinary error.
    const nobody = a => a.credentialId === undefined && ['error', 'aborted'].includes(a.stopReason) && !(a.usage.input + a.usage.output + a.usage.cacheRead + a.usage.cacheWrite);
    if (answers.some(a => a.credentialId !== account.id && !nobody(a))) throw Object.assign(new WrongAccount('Claude: another account answered, so nothing more is asked'), {usage});
    const wrong = !last ? 'no answer'
      : answers.some(a => a.requestControls?.tools?.declared?.length) ? 'the model was given tools, so its answer is not used'
        : last.stopReason !== 'stop' ? last.errorMessage ?? last.stopReason : null;
    if (wrong) throw Object.assign(new Error(`Claude: ${String(wrong).slice(0, 200)}`), {usage});
    return {text: last.content.filter(c => c.type === 'text').map(c => c.text).join(''), usage};
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
};

/** Asks like `askModel`, on what would be lost where there is any. `ask.room()` says how much that is, or null, and `ask.noRoom()` why. `background`: work nobody waits for, which stays away while a release runs; `ask.ready()` waits for that. A question may bring `may`, which is asked right before it goes out and throws when it may not any more. */
export const createSpareModel = ({plans = createAiPlans({antigravity: async () => []}), models = loadModels, otherwise = askModel, on = askOn, turns = createTurns(), background = false} = {}) => {
  let wrong = 0;
  const room = async () => (Date.now() - wrong < REST ? null : plans.room('claude'));
  const ask = async ({may = () => {}, ...question}) => {
    if (Date.now() - wrong < REST) throw new WrongAccount('Claude: another account answered before, so nothing is asked for an hour');
    const account = question.pictures ? null : await room();
    const full = account && (await models()).approved?.find(m => m.startsWith(`anthropic/claude-${question.model}-`));
    if (!full) return turns.inTurn(() => (may(), otherwise({...question, low: true})), {background});
    try {
      return await turns.inTurn(() => (may(), on(account, {...question, model: full})), {background});
    } catch (error) {
      if (error instanceof WrongAccount) wrong = Date.now();
      throw error;
    }
  };
  return Object.assign(ask, {ready: () => turns.ready(background), room, noRoom: () => plans.noRoom?.() ?? ''});
};
