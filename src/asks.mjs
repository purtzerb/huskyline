/**
 * What something shown asks of the owner, and what they answered: one question, or a review with a line for each finding, each with its own
 * answer. Go starts work, Hold puts it away until a day, No ends it. Nothing here is a yes to a release, money, a message to a person
 * or deleting: those stand on a card of their own (needs.mjs), which nothing here can write.
 */
const DAY = 86_400_000;
/** Held without a day, it asks once more after this. */
export const ASKS_AGAIN = 30 * DAY;
const LONGEST_HOLD = 366 * DAY;
const MOST_PARTS = 12;
const HOWS = new Set(['go', 'hold', 'no']);
/** The answer to a thing without parts. */
const WHOLE = '0';
/** A text that says this asks something, whatever is said about it. */
const WAITS = /\bwait(?:s|ing)? for (?:your|their|his|her) (?:yes|decision|answer|word)\b|\bfor (?:you|them) to decide\b|\bneeds? your (?:yes|decision|answer|word)\b/i;
const HOW = 'Say what it asks. A question: "ask":"Use this film on the website?" and "go":"It goes on the first page" (what a Go starts). A review: these two and "parts":[{"title":"Show the price on the first page","line":"why, in one or two sentences"}], one for each finding. A choice made on its own page: "ask" and "choose":true. Only to look at: "nothing":"why it asks nothing"';

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const line = (value, name, most) => {
  const text = flat(value);
  if (!text) throw new Error(`Write "${name}". ${HOW}`);
  if (text.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
  return text;
};

/** What the lead or an agent says that it asks, checked. */
export const asksOf = ({ask, go, parts, choose, nothing}) => {
  if (nothing !== undefined) {
    if ([ask, go, parts, choose].some(v => v !== undefined)) throw new Error('"nothing" stands alone: it asks nothing');
    return {nothing: line(nothing, 'nothing', 140)};
  }
  if (ask === undefined) throw new Error(HOW);
  const asked = {ask: line(ask, 'ask', 90)};
  if (choose) {
    if (go !== undefined || parts !== undefined) throw new Error('With "choose" the answer is given on its page: leave out "go" and "parts"');
    return {...asked, choose: true};
  }
  asked.go = line(go, 'go', 140);
  if (parts === undefined) return asked;
  if (!Array.isArray(parts) || parts.length < 2 || parts.length > MOST_PARTS) throw new Error(`"parts" are 2 to ${MOST_PARTS} findings: [{"title","line"}]`);
  return {...asked, parts: parts.map((p, i) => ({id: String(i + 1), title: line(p?.title, `parts ${i + 1} title`, 90), line: line(p?.line, `parts ${i + 1} line`, 400)}))};
};
/** Whether a text waits for an answer though it is said to ask nothing. */
export const waitsIn = text => text.match(WAITS)?.[0];

const idsOf = show => show.parts?.map(p => p.id) ?? [WHOLE];
const heldUntil = a => a.until ?? a.at + ASKS_AGAIN;
/** What was answered to one line of it and still holds, or undefined. */
const holding = (show, id, now) => {
  const a = show.answers?.[id];
  return a && !(a.how === 'hold' && heldUntil(a) <= now) ? a : undefined;
};
/** Undefined for what asks nothing. `open` are the lines without an answer, `until` when the first held one comes back. */
export const standOf = (show, now) => {
  if (!show.ask) return undefined;
  if (show.settled) return {state: 'settled', open: []};
  const answers = idsOf(show).map(id => [id, holding(show, id, now)]);
  const open = answers.filter(([, a]) => !a).map(([id]) => id);
  const held = answers.flatMap(([, a]) => (a?.how === 'hold' ? [heldUntil(a)] : []));
  return {state: open.length ? 'asks' : held.length ? 'held' : 'answered', open, ...(held.length && {until: Math.min(...held)})};
};
/** When something last happened to it, from which its days are counted. */
export const touchedAt = show => Math.max(show.at, show.askedAt ?? 0, show.settled?.at ?? 0, ...Object.values(show.answers ?? {}).map(a => a.at));

/** For the pane: each line with its answer. `turn` goes back with a tap, so that one on something older is refused. */
export const drawn = ({answers, owed: _, ...show}, now) => {
  const stand = standOf({...show, answers}, now);
  if (!stand) return show;
  const of = id => {
    const a = holding({answers}, id, now);
    return {...(a && {how: a.how, ...(a.how === 'hold' && {until: heldUntil(a)})}), ...(!a && answers?.[id] && {back: true})};
  };
  return {...show, turn: show.turn ?? 0, stand, ...(show.parts ? {parts: show.parts.map(p => ({...p, ...of(p.id)}))} : of(WHOLE))};
};

/** Their names, for the lead and the talk. */
const titleIn = (show, id) => {
  const part = show.parts?.find(p => p.id === id);
  return part ? `${part.id}. ${part.title}` : show.ask.replace(/\?$/, '');
};
/** `owed` is what still has to follow from their taps, kept with the answers in one step, so that a server that ends in between goes on with it. */
const owing = (show, one) => [...(show.owed ?? []), {n: (show.turn ?? 0) + 1, ...one}];

/** The thing with their answer to one line, to several, or to all of it. `message` is the number of the tap: the same tap twice is one. */
export const answered = (show, {parts, how, until, message, turn, quiet}, now) => {
  if (!show.ask) throw new Error('This asks nothing');
  if (!HOWS.has(how)) throw new Error('That is "go", "hold" or "no"');
  if (show.choose && how === 'go') throw new Error('Open it and choose there');
  if (Object.values(show.answers ?? {}).some(a => a.message === message)) return show;
  if (show.settled || show.replacedBy) throw new Error('This waits for no answer any more');
  if (turn !== undefined && turn !== (show.turn ?? 0)) throw new Error('It was answered elsewhere meanwhile. Look again');
  const {open} = standOf(show, now);
  const ids = parts === undefined ? open : [...new Set([parts].flat().map(String))];
  if (!ids.length) throw new Error('It is answered already');
  if (ids.some(id => !idsOf(show).includes(id))) throw new Error('There is no such line in it');
  if (show.parts && parts === undefined && how !== 'hold') throw new Error('Each line has its own answer');
  if (until !== undefined && !(how === 'hold' && until > now && until < now + LONGEST_HOLD)) throw new Error('Hold it until a time that is to come, within a year');
  const answers = {...show.answers};
  const went = ids.filter(id => answers[id]?.how === 'go');
  for (const id of ids) {
    const {before: _, ...was} = answers[id] ?? {};
    answers[id] = {how, at: now, message, ...(until && {until}), ...(answers[id] && {before: was})};
  }
  return {...show, answers, turn: (show.turn ?? 0) + 1, owed: owing(show, {message, how, at: now, titles: ids.map(id => titleIn(show, id)), ...(until && {until}), ...(quiet && {quiet: true}), ...(how !== 'go' && went.length && {went: true})})};
};
/** What is held comes back now. */
export const awake = (show, now) => ({...show, turn: (show.turn ?? 0) + 1, answers: Object.fromEntries(Object.entries(show.answers ?? {}).map(([id, a]) => [id, a.how === 'hold' && heldUntil(a) > now ? {...a, until: now} : a]))});
/** As it was before that tap, also where a later one stands over it. */
export const takenBack = (show, message) => {
  const without = ({before, ...a}) => (a.message === message ? before : {...a, ...(before && before.message !== message && {before})});
  const [had, answers] = [Object.values(show.answers ?? {}).some(a => a.message === message || a.before?.message === message), Object.fromEntries(Object.entries(show.answers ?? {}).flatMap(([id, a]) => (without(a) ? [[id, without(a)]] : [])))];
  return had ? {...show, answers, turn: (show.turn ?? 0) + 1, owed: owing(show, {back: message})} : show;
};
/** What a Go was said to, for its request. */
export const goes = show => Object.entries(show.ask ? show.answers ?? {} : {}).filter(([, a]) => a.how === 'go').map(([id, a]) => ({part: id, text: titleIn(show, id), message: a.message, at: a.at}));
