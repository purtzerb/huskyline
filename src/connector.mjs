import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {DATA_DIR, HOME, ROOT} from './util.mjs';

/**
 * One question to a connector omp is signed in to: a short omp of its own is started for it, so it does not matter whether the lead chat
 * is open. No model is asked, and only what reads is asked for (omp/connector.ts).
 */
const OMP = join(HOME, '.local/bin/omp');

/** Gives the answer as text. `server` is its name in omp, `called` in a sentence. `query` for PostHog, else `tool` and `input`. */
export const askConnector = ({server, called = server, ...question}) => new Promise((done, fail) => {
  const child = spawn(OMP, ['--mode', 'rpc', '--no-ui', '--no-session', '--no-extensions', '--no-skills', '--no-rules', '--no-context-files', '--no-lsp', '--no-title', '--only-mcp', server, '-e', join(ROOT, 'omp/connector.ts')], {
    cwd: DATA_DIR, env: {...process.env, HUSKYLINE_CONNECTOR: JSON.stringify({server, ...question})}, stdio: ['ignore', 'ignore', 'ignore', 'pipe'], timeout: 90_000,
  });
  const parts = [];
  child.stdio[3].on('data', part => parts.push(part));
  child.on('error', error => fail(new Error(error.code === 'ENOENT' ? 'omp is not installed' : `omp did not start: ${error.code}`)));
  child.on('close', () => {
    let answer;
    try {
      answer = JSON.parse(Buffer.concat(parts));
    } catch {
      return fail(new Error(`omp gave no answer from ${called}`));
    }
    if (answer.error) fail(new Error(answer.error));
    else done(answer.text);
  });
});
