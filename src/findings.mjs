/**
 * What is wrong, as `health`, the routines, the messages to the lead and the pane tell it: one finding for one cause, however
 * many routines run into it. A finding is {key, text, who, does, fix, urgent, why, since, unchecked, ofSync}. `who` acts on it: the lead, "self"
 * when it stops by itself, or "you", which is the owner. `does` says what is to be done or what happens. `fix` is their button,
 * {what, label}, where `what` is one of FIXES. What nobody can act on is no finding.
 */

const list = words => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words.join(''));

/** The one way a cause that keeps something from being checked is named, so that whoever meets it says the same. */
export const uncheckedKey = why => `unchecked:${why.replace(/\d+/g, '#')}`;

/** One for each reason, from [{check, why}]: "error 500" and "error 503" are the same one, as in its key. */
export const byCause = failures => Object.values(Object.groupBy(failures, f => uncheckedKey(f.why)))
  .map(same => ({why: same[0].why, checks: list([...new Set(same.map(f => f.check))]), same}));

/** Without what the last sync could not read for a reason that is a finding of its own, so that it is said once. */
export const oneEach = findings => findings.filter(f => !f.ofSync || !findings.some(other => !other.unchecked && other.why === f.why));

/**
 * What the owner sees: what only they can do, and one calm line for the rest. What stands on their needs list already is not asked
 * twice; `about` is the word to know it by there. `messages` is what became of things from their mail and Slack without them.
 */
export const sharedOut = (findings, openNeeds = [], {settled = [], later = [], withLead = 0} = {}) => {
  const asked = f => Boolean(f.about) && openNeeds.some(n => n.question.includes(f.about));
  const his = f => f.who === 'you' && !asked(f);
  return {
    forYou: findings.filter(his).map(({key, text, does, fix}) => ({key, text, does, ...(fix && {fix})})),
    handled: [...findings.filter(f => !his(f)).map(f => ({text: f.text, who: asked(f) ? 'It is on your Needs list' : f.who === 'self' ? f.does : f.unchecked ? 'The lead hears of it if it lasts an hour' : `The lead fixes it${f.does ? `. ${f.does}` : ''}`})),
      ...(withLead ? [{text: `${withLead} from your messages: is it settled already?`, who: 'The lead looks first, so you are not asked for nothing'}] : []),
      ...later.map(l => ({text: l.what, who: l.why})),
      ...settled.map(s => ({text: s.what, who: `Closed by itself. ${s.proof}`})),
    ],
  };
};

/** What their buttons do. `address` is the account to sign in. */
export const createFixes = ({openLead, signIn, open}) => {
  const FIXES = {
    lead: openLead,
    google: address => signIn({type: 'google', address}),
    'time-machine': () => open('x-apple.systempreferences:com.apple.Time-Machine-Settings.extension'),
  };
  return async ({what} = {}) => {
    const [, name, address] = /^([\w-]+)(?::(\S+@\S+))?$/.exec(what ?? '') ?? [];
    if (!Object.hasOwn(FIXES, name ?? '')) throw new Error('There is nothing here that does this');
    const result = await FIXES[name](address);
    return {done: result?.next ?? result?.opened ?? 'It is open on the Mac'};
  };
};
