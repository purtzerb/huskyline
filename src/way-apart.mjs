import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {KINDS_READ} from './evidence.mjs';

/** Above this load the look waits. */
const BUSY = 40;
/** One that ends before it ever answered is broken: only after this a new one is tried. */
const PAUSE = 60_000;
const ENDED = 'The program that looks at the code ended';

/** One program beside the server. What was asked while it ended is asked once more of a new one. */
const helper = role => {
  let child = null;
  let n = 0;
  let not = 0;
  const open = new Map();
  const start = () => {
    const started = fork(fileURLToPath(new URL('./way-helper.mjs', import.meta.url)), [role], {stdio: ['ignore', 'ignore', 'inherit', 'ipc'], execArgv: ['--no-warnings']});
    let answered = false;
    const over = () => {
      if (child !== started) return;
      child = null;
      if (!answered) not = Date.now() + PAUSE;
      const lost = [...open.values()];
      open.clear();
      for (const {fail} of lost) fail(new Error(ENDED));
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
    started.channel.unref();
    return started;
  };
  const once = message => new Promise((done, fail) => {
    if (!child && Date.now() < not) throw new Error('The program that looks at the code does not start');
    const id = ++n;
    open.set(id, {done, fail});
    (child ??= start()).send({id, ...message}, error => error && open.delete(id) && fail(new Error(ENDED)));
  });
  return message => once(message).catch(error => {
    if (error.message !== ENDED) throw error;
    return once(message);
  });
};

/**
 * The same as `createWays`, and the git of the work list, in small programs of their own: each start of a program holds up the one that starts it, and
 * these start hundreds.
 */
export const createWaysApart = ({areas, evidence, own, running, busy = BUSY}) => {
  const [slow, quick] = [helper('slow'), helper('quick')];
  const whole = async (what, given) => slow({
    what, given, busy, from: {own, running: await running(), evidence: Object.fromEntries(areas().flatMap(area => KINDS_READ.map(kind => [`${area.name}:${kind}`, evidence.get(area, kind)])))},
  });
  const bare = {what: 'git', from: {own, evidence: {}}};
  return {
    of: given => whole('of', given), releases: area => whole('releases', area),
    git: (repo, args) => quick({...bare, given: [repo, args]}), holds: (repo, tip, id) => quick({...bare, what: 'holds', given: [repo, tip, id]}),
  };
};
