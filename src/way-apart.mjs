import {createBeside, NotAnswered} from './beside.mjs';
import {KINDS_READ} from './evidence.mjs';

/** Above this load the look waits. */
const BUSY = 40;

/** What was asked while the program ended is asked once more of a new one: it only reads. */
const helper = role => {
  const ask = createBeside('./way-helper.mjs', [role]);
  return message => ask(message).catch(error => {
    if (!(error instanceof NotAnswered)) throw error;
    return ask(message);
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
