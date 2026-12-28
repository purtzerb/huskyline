import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';

/** One that ends before it ever answered is broken: only after this a new one is tried. */
const PAUSE = 60_000;

/** `started` false: the question never reached the program, so it can be asked again without doing anything twice. */
export class NotAnswered extends Error {
  constructor(message, started) {
    super(message);
    this.started = started;
  }
}

/**
 * A program of ours beside the server, asked one thing after another: `file` lies in this folder and answers with `answering`. It starts with the
 * first question and ends with the server; when it ended before, the next question starts a new one.
 */
export const createBeside = (file, args = []) => {
  let child = null;
  let n = 0;
  let not = 0;
  const open = new Map();
  const start = () => {
    // What was loaded before the server, such as what keeps a test from starting programs, is loaded before this too.
    const started = fork(fileURLToPath(new URL(file, import.meta.url)), args, {stdio: ['ignore', 'ignore', 'inherit', 'ipc'], execArgv: [...process.execArgv, '--no-warnings'], serialization: 'advanced'});
    let answered = false;
    const over = () => {
      if (child !== started) return;
      child = null;
      if (!answered) not = Date.now() + PAUSE;
      const lost = [...open.values()];
      open.clear();
      for (const {fail} of lost) fail(new NotAnswered(`${file} ended before it answered`, true));
    };
    started.on('exit', over).on('error', over).on('message', ({id, value, error}) => {
      answered = true;
      const {done, fail} = open.get(id) ?? {};
      open.delete(id);
      if (error === undefined) done?.(value);
      else fail?.(new Error(error));
    });
    // It ends with the server, and does not keep it.
    started.unref();
    started.channel?.unref();
    return started;
  };
  return message => new Promise((done, fail) => {
    if (!child && Date.now() < not) throw new NotAnswered(`${file} does not start`, false);
    try {
      child ??= start();
    } catch (error) {
      throw new NotAnswered(`${file} does not start: ${error.message}`, false);
    }
    const id = ++n;
    open.set(id, {done, fail});
    child.send({id, ...message}, error => error && open.delete(id) && fail(new NotAnswered(`${file} could not be asked`, false)));
  });
};

/**
 * The other side, in the program itself: `answer` gets each question. The server may end at any moment, also while an answer is on its way: that
 * is no failure here. `ending` still runs, and then this ends too.
 */
export const answering = (answer, ending = () => {}) => {
  const say = message => process.connected && process.send(message, () => {});
  process.on('disconnect', async () => {
    await ending();
    process.exit();
  });
  process.on('message', async ({id, ...asked}) => {
    try {
      say({id, value: await answer(asked)});
    } catch (error) {
      say({id, error: error.message});
    }
  });
};
