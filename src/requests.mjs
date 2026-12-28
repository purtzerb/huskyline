import {randomUUID} from 'node:crypto';
import {covers, isMain, MAIN, outside} from './lead.mjs';
import {maskOnce} from './mask.mjs';
import {isKey} from './private.mjs';
import {dayBack} from './put-off.mjs';
import {withoutFiles} from './sent-along.mjs';
import {inBatches, OWNER} from './util.mjs';
import {COUNTS_FOR, within} from './evidence.mjs';
import {clock, PLACES, WAYS} from './way.mjs';

/**
 * What the owner asked for, in their words, and how far each is. They are the top of the work list, and are kept beside it because
 * nothing could bring them back. They hold only what cannot be seen elsewhere: which of their messages belong together, what they moved, and what they said to a result. How far one
 * is comes from the work tied to it, each time anew, so no agent can call it finished.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const RESTS = 3 * DAY;
/** How pressing work is whose requests they all put off: nothing starts for it. */
export const PUT_OFF = 9;
/** What fits no project. Nothing is guessed to avoid it. */
export const MISC = 'Misc';
/** The lead has this long to write down or answer a message before it is reminded. */
const HEARD_WITHIN = 15 * MINUTE;
/** A turn that takes longer than this was cut off, and its message counts as not answered. */
const LONGEST_TURN = 2 * 60 * MINUTE;
const REMIND_EVERY = 2 * 60 * MINUTE;
const SHORT = 160;
/** Words that ask for something, and words for what is not as it should be. */
const WISH = /\b(?:please|(?:can|could|would|will) (?:you|we|it|i)|i(?: just| really| also)* (?:want|need|wish)|i(?: would|'d) (?:like|love)|we(?: just| really| also)* (?:want|need|should|have to)|should|todo|add|build|make|fix|change|remove|delete|show|create|write|send|print|find|check|move|open|invite|connect|remind|update|speed up|look (?:at|into|for))\b/i;
const FAULT = /\b(?:bug|broken?|wrong|missing|slow|crash\w*|errors?|overflow\w*|confusing|useless|can'?t|cannot|not able|doesn'?t|does not|isn'?t|is not|won'?t|still|keeps? (?:chang|clos|crash|fail|jump|com|los|ask|disappear)\w*|taking forever)\b/i;
/** Agreement and thanks. A message that is nothing else asks for nothing, though it may say "check" or "make it so". */
const AGREES = /\b(?:oh|ah|haha|lol|and|so|ok|okay|yes|yeah|yep|yup|no|nope|sure|fine|right|exactly|agreed|perfect|great|nice|cool|awesome|good job|good|love it|thank you|thanks|thx|that'?s|sounds|go ahead|i (?:like|love|agree with) (?:that|it|this)|done)\b/gi;
/** Whether a message asks for something. It only decides what the lead is reminded of. */
export const looksLikeWish = text => {
  const plain = String(text).replaceAll('’', "'");
  return /\w/.test(plain.replace(AGREES, '')) && (WISH.test(plain) || FAULT.test(plain));
};
/** Several taps in a row are one message to the lead. */
const SETTLES = 10_000;
const DONE_SHOWN = 60;
const OPEN_STATES = new Set(['waiting', 'built', 'checked', 'needs']);
export const STATES = {waiting: 'Waiting', built: 'Being built', checked: 'Being checked', needs: 'Needs you', look: 'Ready to look at', done: 'Finished', not: 'Not doing'};

export const flat = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
/** Words as they are compared: how quotes and apostrophes were typed makes no difference. */
export const bare = text => flat(text).toLowerCase().replace(/[“”"'’‘]/g, '');
export const cut = (text, most) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);
export const sentence = text => (!text || /[.!?…]$/.test(text) ? text : `${text}.`);
export const LEFT_OUT = '(left out: it holds a password or a code)';
/** A code stands alone, or beside the word for it. */
const CODE = /\b(?:codes?|pins?|passcodes?|otp|2fa|combination|combo|password|login|routing|account|iban|ssn)\b/i;
/** What they wrote as it may be shown and told: no password, and no code, whoever wrote it down. */
export const safe = text => {
  const shown = maskOnce(String(text ?? '')).trim();
  if (/^\W*\d[\d\s-]{2,18}\W*$/.test(shown)) return LEFT_OUT;
  const masked = CODE.test(shown) ? shown.replace(/(?<![\w#$€£.,-])\d(?:[ -]?\d){2,18}(?![\w%])/g, '••••') : shown;
  return isKey(masked.replaceAll('••••', '')) ? LEFT_OUT : masked;
};
const newId = () => `r-${randomUUID().replaceAll('-', '').slice(0, 6)}`;
/** The line of an order that belongs to nothing he asked for, and why. */
const NO_REQUEST = /^\W*no request\W*:\W*\w{2,}/im;
export const requestsIn = text => [...new Set((text.match(/\br-[0-9a-f]{6}\b/g) ?? []))];

/** How a batch of todos stands, in the same words. */
const ofBatch = batch => ({
  building: {state: 'built'}, reviewing: {state: 'checked', line: 'Built; a second look is running'}, demo: {state: 'look', line: 'It is running, to be tried out'},
  [`waiting on ${OWNER}`]: {state: 'needs', line: 'It waits for your answer'}, done: {state: 'checked', line: 'Built and checked; it goes live with the next release'},
})[batch.stage] ?? {state: 'built'};

/** What a piece of work waits for, in words that say something to the owner. What only an agent understands is left out. */
const waitsFor = ({why = '', wait}) => {
  if (why.startsWith(`${OWNER} has answered`)) return 'You have answered; the lead goes on from there';
  if (/^Waits until .* is through/.test(why)) return 'It goes on when the release that runs is through';
  if (/ is used up/.test(why)) return `It goes on when there is room in the AI plan again${why.match(/ until \d+:\d\d [AP]M/)?.[0].replace(' until', ', at') ?? ''}`;
  if (/^Memory or disk/.test(why)) return 'It starts when the Mac has room again';
  if (/^(?:It comes after|Comes after|It was to come after)/.test(why)) return 'It comes after something else that is being built first';
  // The lead's own sentence for it.
  return wait?.why && wait.why !== 'Nobody is on it yet' ? wait.why : undefined;
};
const NEXT = {next: 'Built and checked; it goes live with the next release', checked: 'Built and checked; it goes in next', unchecked: 'Built; a second look comes next', shown: 'Finished; the lead shows you next what came of it'};

/** What people can use already is that, also while more is added to it. */
const usable = way => ['some', 'everyone'].includes(way?.key);

/**
 * Where a request stands: {state, line, need}. `work` is all that was ordered for it, `needs` its open questions and `batch`
 * the batch that does it. What was over before they sent it back says nothing any more. `line` says what comes next or what it
 * waits for: the lead's own sentence, else one of ours, and nothing when there is none. `way` is what was found about how far its code
 * really is (way.mjs): nothing is finished that is not out, or that is out and switched off. Only from `way` may anything be called live.
 */
export const standing = (r, given = {}) => {
  const {way, work = []} = given;
  let found = facts(r, given);
  if (way && ['done', 'look'].includes(found.state) && (way.key === 'built' || way.partly)) found = {state: 'checked'};
  if (usable(way) && ['built', 'checked'].includes(found.state) && (way.more || work.some(i => i.state === 'running'))) {
    const adds = work.some(i => i.state === 'running') ? 'An improvement is being built' : 'An improvement is built, and not out yet';
    return {...found, line: [adds, r.now].filter(Boolean).join('. ')};
  }
  return r.now && ['waiting', 'built', 'checked'].includes(found.state) ? {...found, line: r.now} : {...found, ...(r.byHand && !found.line && {line: r.now})};
};
/** How far it is in a few words, the same on every page. */
export const labelOf = (state, way, {seen = false, now = Date.now()} = {}) => {
  if (state === 'built' && usable(way)) return WAYS[way.key];
  if (!['checked', 'done'].includes(state) && !(state === 'look' && seen)) return STATES[state];
  if (!way) return state === 'checked' ? STATES.checked : STATES.done;
  return way.key === 'unknown' ? `Not checked ${way.since ? `since ${clock(way.since, now)}` : 'yet'}` : WAYS[way.key];
};
/** The code a piece of work brought, or nothing. */
const codeOf = i => (i.state !== 'dropped' && i.kind !== 'release' && i.reached !== 'gone' && i.branch !== 'none' && (i.commit || i.branch) ? {repo: i.repo, commit: i.commit, branch: i.branch} : null);
const facts = (r, {work = [], needs = [], batch, batchLive, way} = {}) => {
  if (r.closed) return {state: r.closed.state, line: r.closed.why};
  const asks = needs.find(n => !n.snoozed);
  if (asks) return {state: 'needs', line: asks.question, need: asks.id};
  if (needs.length) return {state: 'waiting', line: `You put its question off until ${dayBack(needs[0].snoozedUntil, Date.now())}`};
  const over = i => ['done', 'ready', 'review'].includes(i.state) && (i.ended?.at ?? i.stateAt ?? i.at) < r.backAt;
  const tied = work.filter(i => i.state !== 'dropped' && !(r.backAt && over(i)));
  const asked = tied.find(i => i.state === 'owner');
  if (asked) return {state: 'needs', line: asked.why.replace(/^Waits for your answer: /, ''), need: asked.wait?.for.find(f => f.startsWith('need-'))};
  const of = (...states) => tied.find(i => states.includes(i.state));
  const running = tied.filter(i => i.state === 'running');
  if (running.length) return running.some(i => !i.reviewer) ? {state: 'built'} : {state: 'checked', line: 'Built; a second look is running'};
  const slot = of('slot');
  if (slot) return {state: slot.reviewer ? 'checked' : 'built', line: 'Its test waits for its turn on the Mac'};
  if (of('broke')) return {state: 'built', line: 'It broke off, and has to be taken up again'};
  const waits = of('waiting');
  if (waits) return {state: tied.some(i => i.state !== 'waiting') ? 'built' : 'waiting', line: waitsFor(waits)};
  if (r.waits) return {state: 'waiting', line: r.waits.text};
  if (batch && !(batch.stage === 'done' && batchLive)) return ofBatch(batch);
  const open = of('ready') ?? of('review');
  // How far the code is, also of what was joined into another branch. What the lead closed by hand proves nothing.
  // A release that ran to its end took something out, a rehearsal did not.
  const released = tied.some(i => i.kind === 'release' && i.state === 'done' && !/\bdry run\b|\bpublishes nothing\b|\bstaging\b|\btest server\b/i.test(i.what));
  const code = tied.filter(i => i.kind !== 'release' && i.reached !== 'gone' && (i.reached || i.landed || (i.branch && i.branch !== 'none')));
  const reached = i => i.reached ?? (i.landed === 'joined' ? 'open' : i.landed);
  const allLive = (code.length > 0 || released) && code.every(i => reached(i) === 'live');
  const pending = i => (i.branch && i.branch !== 'none' && i.reached !== 'gone' ? reached(i) !== 'live' : !i.unused);
  // What people have is said by where the code is, and not by the branches it came from.
  const settled = usable(way) && !way.more;
  const notLive = settled ? null : (open && pending(open) ? open : null) ?? code.find(i => !i.closed && reached(i) !== 'live');
  const next = notLive && (reached(notLive) === 'next' ? NEXT.next : notLive.state === 'ready' || notLive.state === 'done' ? NEXT.checked : NEXT.unchecked);
  if (r.result) {
    const shows = Boolean(r.result.picture || r.result.link);
    if (notLive) return shows && !(r.seenAt >= r.result.at) ? {state: 'look', line: `${sentence(r.result.text)} Not live yet`} : {state: 'checked', line: next};
    return {state: shows ? 'look' : 'done', line: r.result.text};
  }
  if (notLive) return {state: 'checked', line: next};
  if (open) return {state: 'checked', line: NEXT.shown};
  if (!tied.length && !batch) return {state: 'waiting', line: r.later ? 'Put off for later' : 'It gets its turn after those above it'};
  if (batchLive || allLive || settled) return {state: 'done'};
  return {state: 'checked', line: NEXT.shown};
};

/** Urgent ones first, across all; what they put off last; between them as they moved them, else as they asked. */
export const inHisOrder = (a, b) => Number(Boolean(b.urgent)) - Number(Boolean(a.urgent)) || Number(Boolean(a.later)) - Number(Boolean(b.later)) || (a.rank ?? a.at) - (b.rank ?? b.at) || a.at - b.at;

/**
 * `state` gives what is stored of the requests, `items` the work list. `asks` are the owner's messages in the lead chats, `projects` the names there are, `send`
 * tells one lead something and gives null when no chat of it is open. `ways` finds how far the code of a request is.
 */
export const createRequests = ({state, items, asks, projects, leadFor, send, batches = async () => [], ways, branchLive = async () => false, plain = text => text, now = Date.now}) => {
  const all = () => (state().requests ??= {});
  const heard = () => (state().heard ??= {});
  const get = id => {
    const r = all()[id];
    if (!r) throw new Error(`There is no request ${id}`);
    return r;
  };
  const allowed = (asker, r) => {
    if (!covers(asker, r.project)) throw new Error(outside(asker, `${r.id} (${r.project})`));
    return r;
  };
  const projectNamed = name => {
    const names = [...projects(), MISC];
    if (name === undefined || name === null || name === '') return MISC;
    const found = names.find(n => n.toLowerCase() === flat(name).toLowerCase());
    if (!found) throw new Error(`The project is one of: ${names.join(', ')}. What fits none is ${MISC}`);
    return found;
  };
  const titleOf = value => {
    const title = flat(value);
    if (!title) throw new Error('Say in "title" what they asked for, in a few plain words');
    if (title.length > 90) throw new Error('Keep "title" under 90 characters');
    if (safe(title) !== title) throw new Error('Leave codes and passwords out of the title');
    return title;
  };
  /** The work of a request stands with the request, so that it is found again when the work list had to be made anew. */
  const tiedTo = id => (all()[id].work ?? []).flatMap(w => items()[w] ?? []);
  const tieTo = (item, id) => {
    const r = all()[id];
    r.work = [...new Set([...(r.work ?? []), item.id])];
    if (r.off) r.off = r.off.filter(w => w !== item.id);
    item.requests = [...new Set([...(item.requests ?? []), id])];
  };

  let known = {needs: [], batches: [], live: new Set()};
  /** The code of a request, by the piece of work that brought it. That of work the list has forgotten stays with the request. */
  const codeIn = r => Object.fromEntries([...(r.work ?? []).flatMap(w => {
    const item = items()[w];
    if (!item) return r.code?.[w] ? [[w, r.code[w]]] : [];
    const its = !(r.backAt && ['done', 'ready', 'review'].includes(item.state) && (item.ended?.at ?? item.stateAt ?? item.at) < r.backAt) && codeOf(item);
    return its ? [[w, its]] : [];
  }), ...(r.batch ? [['batch', {branch: `task/${r.batch}`}]] : [])]);
  /** What was found of its way, as long as it counts. Before anything was found that is said as well: code alone is never finished. After that it is only known when it was last looked at. */
  const wayOf = r => (!ways || !Object.keys(codeIn(r)).length ? undefined : !r.way ? {key: 'unknown', line: '', steps: []} : within(r.way.at, COUNTS_FOR + (rests(r) ? DAY : 0), now()) ? r.way : {key: 'unknown', since: r.way.at, line: 'How far it is could not be looked at since then', steps: []});
  /** Finished some days ago, everybody has it, and no switch can take it back: looked at once a day. */
  const rests = r => Boolean(r.final) && !OPEN_STATES.has(r.final.state) && r.way?.key === 'everyone' && !r.way.keys?.length && now() - Math.max(r.at, r.backAt ?? 0, r.finishedAt ?? now()) > RESTS;
  let measuring = null;
  /** Looks how far the code of each request is. Its commits stay with the request, as the work list forgets them. */
  const measure = () => (measuring ??= inBatches(Object.values(all()).filter(r => !r.closed), 2, async r => {
    const code = codeIn(r);
    // What was found of a piece of code the last time stays with it, as long as it is the same one.
    const told = c => c && `${c.repo ?? ''} ${c.commit ?? ''} ${c.branch ?? ''}`;
    const same = Object.keys(code).length === Object.keys(r.code ?? {}).length && Object.entries(code).every(([w, c]) => told(c) === told(r.code[w]));
    for (const [w, c] of Object.entries(code)) if (told(c) === told(r.code?.[w]) || (!c.commit && c.branch === r.code?.[w]?.branch)) code[w] = {...c, ...(r.code[w].known && {known: r.code[w].known})};
    r.code = code;
    if (!Object.keys(code).length) return void delete r.way;
    // A minute old is new enough, unless there is other code.
    if (same && r.way && within(r.way.lookedAt, rests(r) ? DAY : MINUTE, now())) return;
    try {
      const way = await ways.of({code: Object.values(code), switches: r.switches, places: r.places});
      // What was not finished is not so because a switch could not be read.
      if (way) {
        const {found, ...rest} = way;
        Object.keys(code).forEach((w, i) => found?.[i] && (code[w].known = found[i]));
        // `at` is that of the oldest thing it rests on, and never when it was put together.
        r.way = {...rest, ...(way.key === 'unknown' && r.way?.partly && {partly: true}), lookedAt: now()};
      } else delete r.way;
    } catch (error) {
      // What was found before stays, with its time, and stops counting after a while.
      console.error(`States: how far ${r.id} is could not be looked at: ${error.message}`);
    }
  }).finally(() => (measuring = null)));
  const stands = r => {
    const batch = r.batch && known.batches.find(b => b.name === r.batch);
    const found = standing(r, {work: tiedTo(r.id), needs: known.needs.filter(n => r.needs?.includes(n.id)), batch, batchLive: known.live.has(r.batch), way: wayOf(r)});
    // The work of a finished one is forgotten after a while, and what it came to is not.
    if (r.final && !OPEN_STATES.has(r.final.state) && !tiedTo(r.id).length && !r.closed && !batch && !wayOf(r)?.partly) return r.final;
    return found;
  };
  const inLine = project => Object.values(all()).filter(r => r.project === project && OPEN_STATES.has(stands(r).state)).sort(inHisOrder);

  /** To the lead with the next look: `kind` is what happened. Moves wait until they have stopped tapping. */
  const news = (r, kind, more = {}) => {
    const list = (state().requestNews ??= []);
    if (kind === 'moved') list.splice(0, list.length, ...list.filter(n => !(n.id === r.id && n.kind === 'moved')));
    list.push({id: r.id, kind, at: now(), ...more});
  };
  const toTop = r => {
    const first = inLine(r.project).filter(o => o !== r && Boolean(o.urgent) === Boolean(r.urgent) && !o.later)[0];
    delete r.later;
    if (first) r.rank = Math.min(first.rank ?? first.at, r.rank ?? r.at) - 1;
  };
  const again = r => {
    delete r.closed;
    delete r.waits;
    delete r.now;
    delete r.result;
    delete r.final;
    delete r.seenAt;
    delete r.finishedAt;
    r.backAt = now();
    toTop(r);
  };

  /** What they can expect of a move, honestly. */
  const expect = r => {
    const {state: at, line} = stands(r);
    if (at === 'waiting') return tiedTo(r.id).length ? `It goes first once it can.${line ? ` Now: ${sentence(plain(line))}` : ''}` : 'The lead gives it out next.';
    if (at === 'built') return 'It is being worked on already. It goes first wherever it has to wait, but nothing that runs is stopped, and the building itself takes its time.';
    if (at === 'checked') return 'It is nearly there and goes first from here. The test takes its time.';
    return 'It goes first from here.';
  };
  const keep = ({rank, later, urgent, movedAt}) => ({rank, later, urgent, movedAt});
  const moved = (r, {sooner = true, before} = {}) => {
    if (sooner) r.movedAt = now();
    else delete r.movedAt;
    news(r, 'moved');
    return {id: r.id, note: expect(r), ...(before && {before})};
  };

  /** The owner's message: the one named, or their last one in the chat that asks. */
  const messageOf = (ref, session, asker) => {
    const found = ref === undefined ? asks().findLast(a => a.chat === session) : asks().find(a => a.id === ref && (isMain(asker) || a.lead.id === asker.id));
    if (!found) throw new Error(ref === undefined ? `There is no message of ${OWNER} in this chat yet` : `No message of ${OWNER} is called ${ref}`);
    return found;
  };
  const quoted = (given, session, asker) => {
    const {id, words} = given && typeof given === 'object' ? given : {id: given};
    const message = messageOf(id, session, asker);
    if (words !== undefined && (!flat(words) || !bare(message.text).includes(bare(words)))) throw new Error('"words" have to stand in that message as it was written. Leave them out for all of it');
    return {message: message.id, chat: message.chat, at: message.at, text: safe(flat(words ?? message.text)).slice(0, 2000)};
  };

  const link = (r, {work, needs, batch, ...other}) => {
    // A word that means nothing here must not be dropped in silence: what comes next, said as "text", was lost that way.
    const [unknown] = Object.keys(other);
    if (unknown) throw new Error(`There is no "${unknown}" here. What comes next goes into "now", what came of it into "result":{"text"}`);
    for (const id of [work ?? []].flat()) {
      const item = items()[id];
      if (!item) throw new Error(`Nothing on the work list is called ${id}`);
      tieTo(item, r.id);
    }
    if (needs !== undefined) r.needs = [...new Set([...(r.needs ?? []), ...[needs].flat().map(String)])];
    if (batch !== undefined) r.batch = flat(batch);
  };

  /** The lead writes down what they asked for, joins a further word to it, or says that a message asks for nothing. */
  const noHidden = given => {
    if (given.hidden !== undefined) throw new Error('"hidden" is gone: Huskyline reads the switches itself. Name them with "switches":["…"] when it finds the wrong ones, and say what it waits for in "now"');
  };
  const record = ({message, messages, title, project, words, joins, none, result, waits, switches, places, now: line, state: to, why, seen, untie, ...ties}, asker, session) => {
    noHidden(ties);
    if (none !== undefined) {
      const why = flat(none);
      if (!why) throw new Error('Say in "none" what the message was: answered at once, an answer to a question, or talk');
      const ids = messages ? messages.map(m => messageOf(m, session, asker).id) : [messageOf(message, session, asker).id];
      for (const id of ids) heard()[id] = {why: cut(why, 120), at: now()};
      return {noted: ids.length};
    }
    const said = (messages ?? [words === undefined ? message : {id: message, words}]).map(m => quoted(m, session, asker)).sort((a, b) => a.at - b.at);
    state().requestsSince ??= now();
    if (joins !== undefined) {
      const r = allowed(asker, get(joins));
      const more = said.filter(s => !r.words.some(w => w.message === s.message && w.text === s.text));
      r.words.push(...more);
      link(r, ties);
      if (more.length) {
        if (OPEN_STATES.has(stands(r).state)) toTop(r);
        else again(r);
      }
      return {id: r.id, title: r.title, joined: more.length, state: STATES[stands(r).state]};
    }
    const named = titleOf(title);
    const where = projectNamed(project);
    if (!covers(asker, where)) throw new Error(outside(asker, `"${where}"`));
    const same = Object.values(all()).find(r => r.title.toLowerCase() === named.toLowerCase() && r.project === where && r.words.some(w => said.some(s => s.message === w.message)));
    if (same) return {id: same.id, title: same.title, already: true};
    const r = {id: newId(), title: named, project: where, words: said, at: said[0].at};
    all()[r.id] = r;
    link(r, ties);
    if ([result, waits, switches, places, line, to, seen, untie].some(v => v !== undefined)) return change({id: r.id, result, waits, switches, places, now: line, state: to, why, seen, untie}, asker);
    return {id: r.id, title: r.title, project: r.project, next: `Write (${r.id}) into every order for it, so that its state follows by itself`};
  };

  const change = ({id, title, project, state: to, why, result, waits, switches, places, now: line, untie, seen, ...ties}, asker) => {
    noHidden(ties);
    const r = allowed(asker, get(id));
    const before = r.result;
    if (title !== undefined) r.title = titleOf(title);
    if (project !== undefined) {
      const where = projectNamed(project);
      if (!covers(asker, where)) throw new Error(outside(asker, `"${where}"`));
      r.project = where;
    }
    link(r, ties);
    for (const w of [untie ?? []].flat()) {
      r.work = (r.work ?? []).filter(x => x !== w);
      // Its number may stand in the order still.
      r.off = [...new Set([...(r.off ?? []), w])];
      if (items()[w]) items()[w].requests = (items()[w].requests ?? []).filter(x => x !== id);
    }
    // For what somebody else has to do, as when the makers of a program have to mend it. "" when that is over.
    if (waits === '') delete r.waits;
    else if (waits !== undefined) {
      const text = flat(waits?.text);
      if (!text) throw new Error('Say in "waits" for whom or what: {"text":"One plain sentence", "link"}');
      if (waits.link !== undefined && !/^https:\/\/\S+$/.test(waits.link)) throw new Error('A "link" begins with https://');
      r.waits = {text: cut(maskOnce(text), 300), ...(waits.link && {link: waits.link})};
    }
    // Named by the lead where what the code tells is not right: [] for none, null to go by the code again.
    if (switches !== undefined) {
      if (switches !== null && !(Array.isArray(switches) && switches.every(s => /^[\w.-]{1,80}$/.test(s)))) throw new Error('"switches" is a list of the switches it stands behind, as they are called in the code. [] for none, null to find them in its code');
      if (switches) r.switches = [...new Set(switches)];
      else delete r.switches;
      delete r.way;
    }
    if (places !== undefined) {
      if (places !== null && !(Array.isArray(places) && places.length && places.every(p => PLACES.includes(p)))) throw new Error(`"places" is a list of where it has to be for people to have it: ${PLACES.join(', ')}. null for all its code goes to`);
      if (places) r.places = [...new Set(places)];
      else delete r.places;
      delete r.way;
    }
    // What comes next, in the lead's words. No stage of an agent takes its place; "" when it no longer holds.
    if (line !== undefined) {
      delete r.byHand;
      if (flat(line).length > 160) throw new Error('Keep "now" under 160 characters: what comes next, and what it waits for');
      r.now = flat(maskOnce(line)) || undefined;
    }
    if (result !== undefined) {
      delete r.waits;
      if (line === undefined && !r.byHand) delete r.now;
      const text = flat(result?.text);
      if (!text) throw new Error('Say in "result" what came of it: {"text":"One plain sentence", "link" or "picture" when there is something to see}');
      if (result.link !== undefined && !/^https:\/\/\S+$/.test(result.link)) throw new Error('A "link" begins with https://');
      if (result.picture !== undefined && !/^\/.+\.(?:png|jpe?g|gif|webp)$/i.test(result.picture)) throw new Error('A "picture" is the full path of a png, jpg, gif or webp');
      r.result = {text: cut(maskOnce(text), 300), ...(result.link && {link: result.link}), ...(result.picture && {picture: result.picture}), at: now()};
      delete r.seenAt;
    }
    if (to !== undefined) {
      if (to === 'open') delete r.closed;
      else if (to === 'not') {
        if (!flat(why)) throw new Error(`Say "why" it is not done, in a sentence ${OWNER} can read`);
        r.closed = {state: 'not', why: cut(flat(why), 300), at: now()};
      } else throw new Error('Only "not" (not doing, with "why") or "open" can be set. The rest follows from the work, and what came of it goes into "result"');
    }
    // Only their own words show that they have looked, so the message that says so is named.
    if (seen !== undefined) {
      const said = messageOf(seen, undefined, asker);
      const ended = Math.max(...r.words.map(w => w.at), ...tiedTo(id).filter(i => i.state !== 'dropped').map(i => i.ended?.at ?? 0), before?.at ?? 0);
      if (said.at <= ended) throw new Error('That message is older than what they should have seen. It is marked by opening it');
      r.finishedAt ??= now();
      r.seenAt = now();
    }
    return {id, title: r.title, project: r.project, state: STATES[stands(r).state], line: plain(stands(r).line ?? ''), ...(wayOf(r) && {way: labelOf('checked', wayOf(r), {now: now()})})};
  };

  /** Ties what the leads ordered to what they asked: by the number in the order, by the message it followed, or by the work before it. */
  const tie = () => {
    for (const r of Object.values(all())) for (const w of r.work ?? []) if (items()[w] && !items()[w].requests?.includes(r.id)) tieTo(items()[w], r.id);
    const byMessage = new Map();
    for (const r of Object.values(all())) for (const w of r.words) if (w.message) byMessage.set(w.message, [...new Set([...(byMessage.get(w.message) ?? []), r])]);
    for (const item of Object.values(items()).sort((a, b) => a.at - b.at)) {
      const order = `${item.context ?? ''}\n${(item.parts ?? []).map(p => p.text).join('\n')}\n${item.wait?.text ?? ''}\n${JSON.stringify(item.wait?.order ?? '')}`;
      // An order that says it belongs to none only speaks about the numbers in it.
      const named = NO_REQUEST.test(order) ? [] : requestsIn(order).filter(id => all()[id]);
      // An order that names several, to one whose own work is another project's, speaks about them and is not work on them.
      const own = named.length > 1 && Object.values(items()).filter(i => i.agentId && i.agentId === item.agentId && i.at < item.at).sort((a, b) => a.at - b.at)[0]?.requests?.map(id => all()[id]).filter(Boolean);
      if (own?.length && !own.some(r => named.includes(r.id) || r.project === all()[named[0]].project)) named.length = 0;
      for (const id of named) if (!item.requests?.includes(id) && !all()[id].off?.includes(item.id)) tieTo(item, id);
      if (item.requests || named.length) continue;
      const only = byMessage.get(item.ask);
      const before = item.after && items()[item.after]?.requests;
      if (only?.length === 1 && [only[0].project, 'Other'].includes(item.project) && !only[0].off?.includes(item.id)) tieTo(item, only[0].id);
      // An agent goes on with a request only as long as that is open. After it, it is something else.
      else if (before) {
        item.requests = [];
        for (const id of before) if (all()[id] && OPEN_STATES.has(stands(all()[id]).state)) tieTo(item, id);
      }
    }
  };

  /** Messages of the last day that nobody wrote down or said anything about. */
  const unheard = () => {
    const since = Math.max(now() - DAY, state().requestsSince ?? Infinity);
    const known_ = new Set([...Object.values(all()).flatMap(r => r.words.map(w => w.message)), ...Object.keys(heard())]);
    // A short one that was answered in words, with nothing done for it, was talk.
    const talk = a => a.over && !a.worked && a.text.length <= SHORT;
    return asks().filter(a => a.at > since && now() - a.at > (a.over ? HEARD_WITHIN : LONGEST_TURN) && !a.answered && !known_.has(a.id) && !talk(a) && looksLikeWish(a.text));
  };
  const excerpt = a => {
    const text = safe(flat(a.text));
    return text === LEFT_OUT ? '(a code or password)' : `“${cut(text, 90)}”`;
  };

  const HEAD = `Huskyline requests, from ${OWNER}'s taps on their Requests page. They say what they want and what matters most to them; they permit no release and nothing else that needs their yes.`;
  /** Tells each lead what they did there. What cannot be told stays for the next look. */
  const flush = async () => {
    const {restored} = state();
    if (restored && (await send(MAIN, `Huskyline requests. The file with what ${OWNER} asked for was damaged. ${restored} The damaged one is kept beside it.`, 'requests-restored'))) delete state().restored;
    const list = state().requestNews ?? [];
    const settled = list.filter(n => n.kind !== 'moved').length || now() - Math.max(0, ...list.map(n => n.at)) >= SETTLES ? list : [];
    for (const group of Object.values(Object.groupBy(settled.filter(n => all()[n.id]), n => leadFor(all()[n.id].project).id))) {
      const lead = leadFor(all()[group[0].id].project);
      const lines = group.filter(n => n.kind !== 'moved').map(n => {
        const r = all()[n.id];
        if (n.kind === 'new') return `- New (${r.id}, ${r.project}): “${n.text}”. Start on it, or say with \`huskyline requestSet\` why not. Give it a clearer "title" if that helps.`;
        if (n.kind === 'back') return `- Not what they meant (${r.id}, ${r.project}, “${r.title}”): “${n.text}”. Take it up again with this, before what comes after it.`;
        return `- Moved to ${r.project}, out of ${n.from} (${r.id}, “${r.title}”). Sort such requests there from now on; if it holds in general, keep it with \`huskyline lesson\`.`;
      });
      const told = (state().toldOrder ??= {});
      const orders = [...new Set(group.filter(n => n.kind === 'moved').map(n => all()[n.id].project))].map(p => [p, inLine(p).slice(0, 8).map((r, i) => `${i + 1}. ${r.title} (${r.id}${r.urgent ? ', URGENT' : r.later ? ', later' : ''})`).join(' ')]).filter(([p, order]) => told[p] !== order);
      if (orders.length) {
        lines.push('- They changed the order.', ...orders.map(([p, order]) => `  ${p} now: ${order}`),
          '  Hand out work, merge and put together releases in this order, and ask the agents of the first ones first. Stop nothing that runs without need. Waiting work and the queue follow by themselves.');
      }
      // Moved, and moved back: there is nothing to tell.
      if (lines.length && !(await send(lead, `${HEAD}\n\n${lines.join('\n')}`, 'requests'))) continue;
      for (const [p, order] of orders) told[p] = order;
      state().requestNews = state().requestNews.filter(n => !group.includes(n));
    }
  };

  /** What this lead forgot to write down, for its next turn, which begins anyway: never a wake of its own, and not often. */
  const forgotten = lead => {
    const at = (state().remindedAt ??= {});
    const reminded = (state().remindedOf ??= {});
    if (now() - (at[lead.id] ?? 0) < REMIND_EVERY) return '';
    const list = unheard().filter(a => a.lead.id === lead.id && !reminded[a.id]);
    if (!list.length) return '';
    at[lead.id] = now();
    for (const a of list) reminded[a.id] = now();
    return `Huskyline requests, beside what this turn is about; no word of it to ${OWNER}. ${list.length === 1 ? `A message of ${OWNER} looks` : `${list.length} messages of ${OWNER} look`} like a wish, and ${list.length === 1 ? 'is' : 'are'} not written down:\n${list.map(a => `- ${a.id}, ${new Date(a.at).toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'})}: ${excerpt(a)}`).join('\n')}\n\nFor each: \`huskyline request '{"message":"…","title":"…","project":"…"}'\` (or "joins":"r-…"), or \`huskyline request '{"message":"…","none":"answered at once"}'\`.`;
  };

  /** Brings everything up to date. `needs` are the open questions. */
  const look = async ({needs}) => {
    tie();
    const wanted = new Set(Object.values(all()).filter(r => r.batch).map(r => r.batch));
    const started = wanted.size ? (await batches()).filter(b => wanted.has(b.name)) : [];
    const live = new Set();
    // One that is over and whose folder is gone keeps what it came to.
    for (const name of wanted) if (await branchLive(`task/${name}`).catch(() => false)) live.add(name);
    known = {needs, batches: started, live};
    for (const r of Object.values(all())) {
      // Written by hand before the switches were read. No word of it goes.
      if (r.hidden) r.byHand = true;
      if (r.hidden && !r.now?.includes(r.hidden)) r.now = r.now && !r.hidden.includes(r.now) ? `${sentence(r.now)} ${r.hidden}` : r.hidden;
      delete r.hidden;
    }
    settle();
    const old = now() - 3 * DAY;
    for (const [id, h] of Object.entries(heard())) if (h.at < old) delete heard()[id];
    for (const [id, at] of Object.entries(state().remindedOf ?? {})) if (at < old) delete state().remindedOf[id];
    await flush();
  };
  /** Notes what is over, and since when. Whether something with code is over is not known before that was looked at. */
  const settle = () => {
    for (const r of Object.values(all())) {
      if (ways && !r.way && Object.keys(codeIn(r)).length) continue;
      const {state: at, line} = stands(r);
      if (OPEN_STATES.has(at)) {
        delete r.final;
        delete r.finishedAt;
      } else if (r.final?.state !== at || r.final.line !== line) {
        r.final = {state: at, line};
        r.finishedAt ??= now();
      }
    }
  };

  /** For the owner, in plain words: every request with its place, those that are over last. */
  const view = asker => {
    const mine = Object.values(all()).filter(r => !asker || covers(asker, r.project)).sort(inHisOrder);
    const now_ = new Map(mine.map(r => [r, stands(r)]));
    const places = new Map(Object.values(Object.groupBy(mine.filter(r => OPEN_STATES.has(now_.get(r).state) && !r.later), r => r.project)).flatMap(line => line.map((r, i) => [r, i + 1])));
    const row = r => {
      const {state: at, line = '', need} = now_.get(r);
      const way = wayOf(r);
      const over = !OPEN_STATES.has(at);
      const place = places.get(r);
      return {
        id: r.id, title: r.title, project: r.project, state: at, ...(r.idea && {idea: r.idea}), ...(r.show && {show: r.show}), label: labelOf(at, way, {seen: r.seenAt >= (r.finishedAt ?? 0), now: now()}), line: sentence(cut(plain(line), 220)), ...(need && {need}), ...(way && {way: {key: way.key, label: labelOf('checked', way, {now: now()}), line: sentence(way.line), steps: way.steps.map(({place, state, text}) => ({place, state, text}))}}), ...(usable(way) && {live: true}), ...(place && {place}), at: r.at, since: r.finishedAt ?? r.at,
        urgent: Boolean(r.urgent), later: Boolean(r.later), unseen: over && !(r.seenAt >= (r.finishedAt ?? 0)), over,
        words: r.words.map(w => ({at: w.at, text: w.text})), ...((r.result ?? r.waits) && {result: r.result ?? r.waits}),
        agents: tiedTo(r.id).filter(i => i.state === 'running' && i.kind === 'agent').length,
        steps: tiedTo(r.id).filter(i => i.state !== 'dropped').sort((a, b) => a.at - b.at).slice(-12).map(i => ({text: sentence(cut(plain(i.what), 160)), state: i.state === 'done' ? 'done' : sentence(cut(plain(i.why), 120)), at: i.stateAt ?? i.at, work: i.id})),
      };
    };
    const rows = mine.map(row);
    const done = rows.filter(r => r.over && !r.unseen).sort((a, b) => b.since - a.since);
    const open = rows.filter(r => !r.over || r.unseen);
    const names = [...projects(), MISC];
    return {projects: names.map(name => ({name, open: open.filter(r => r.project === name).length})), open, done: done.slice(0, DONE_SHOWN), more: Math.max(0, done.length - DONE_SHOWN)};
  };

  /** Why orders may not go out: one names nothing he asked for, and so its request would stand as waiting while somebody works on it. Or nothing. */
  const unnamed = (texts, asker) => {
    const order = texts.find(t => t.trim() && !NO_REQUEST.test(t) && !requestsIn(t).some(id => all()[id]));
    if (!order) return null;
    const told = new Set(order.toLowerCase().match(/[\p{L}\d]{4,}/gu));
    const likely = view(asker).open.filter(r => !r.over)
      .map(r => ({r, hits: new Set((r.title.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? []).filter(w => told.has(w))).size}))
      .filter(l => l.hits).sort((a, b) => b.hits - a.hits).slice(0, 3);
    return `This order names nothing ${OWNER} asked for, so it would show nowhere what the work is for. Nothing was started. Write the request into the task (“Request: r-…”), or, when it belongs to none, a line “No request: ” with the reason, and order it again.${likely.length ? ` Perhaps it is ${likely.map(({r}) => `${r.id} “${r.title}”`).join(', or ')}.` : ' `huskyline requests` lists them.'}`;
  };

  /** What the lead reads of it, in their order. */
  const lines = asker => {
    const {open} = view(asker);
    const missed = unheard().filter(a => !asker || isMain(asker) || a.lead.id === asker.id);
    return [
      ...(open.length ? ['', `## What ${OWNER} asked for, in their order`, ...open.slice(0, 40).map(r => `- ${r.id} ${r.project}: ${sentence(r.title)}${r.urgent ? ' URGENT.' : ''}${r.later ? ' Later.' : ''} ${r.label}${r.unseen ? ', they have not looked yet' : ''}. ${r.way?.line ?? ''} ${r.line}`.trim()), ...(open.length > 40 ? [`- and ${open.length - 40} more`] : [])] : []),
      ...(missed.length ? ['', `## Messages of ${OWNER} without a request or an answer`, ...missed.map(a => `- ${a.id}: ${excerpt(a)}`)] : []),
    ];
  };

  /**
   * Where what is written does not agree with what was found, for the lead: [{id, project, title, why}]. `stores` says what each project's stores give, as
   * [{project, name, live, next}], and `notes` are other texts that speak of releases, as [{project, title, text}].
   */
  const disagreements = ({stores = [], notes = []} = {}) => {
    const out = /\b(?:is|are|now|it's) (?:now )?(?:live|out|available|switched on)\b|\blive (?:on|in|since|for)\b/i;
    const waits = /\bwait(?:s|ing)? (?:only )?for (?:apple|google)\b|\b(?:in|with) (?:apple|google)(?:'s)?(?: \w+)? review\b|\bstill in (?:apple|google)\b/i;
    const stale = (project, text) => waits.test(text) && stores.some(s => s.project === project) && !stores.some(s => s.project === project && s.next);
    const found = [];
    for (const r of Object.values(all()).filter(x => !x.closed)) {
      const way = wayOf(r);
      const at = stands(r);
      const add = why => found.push({id: r.id, project: r.project, title: r.title, why});
      const said = [r.now, r.result?.text, r.waits?.text].filter(Boolean).join(' ');
      if (stale(r.project, `${said} ${tiedTo(r.id).filter(i => i.state === 'waiting').map(i => i.why).join(' ')}`)) add('it speaks of waiting for a store, and no version waits there');
      if (way?.key === 'unknown') add(`it is not known how far it is: ${way.line}`);
      else if (out.test(said) && !/\bswitched off\b|\bnobody\b|\bfor (?:app )?version\b/i.test(said) && ['built', 'off'].includes(way?.key)) add(`its text says it is out, but: ${WAYS[way.key]}. ${way.line}`);
      else if (r.result && out.test(r.result.text) && !way && ways) add('its text says it is live, and no code is tied to it that could show it');
      if (at.state === 'waiting' && ['some', 'everyone', 'off'].includes(way?.key) && !r.waits) add(`it stands as waiting, but its code is out: ${way.line}`);
      if (r.switches && way?.steps.some(s => s.text === 'No such switch on live')) add('one of the switches you named is not on live');
    }
    for (const n of notes) if (stale(n.project, n.text)) found.push({id: n.title, project: n.project, title: n.title, why: 'it speaks of waiting for a store, and no version waits there'});
    return found;
  };

  const typed = (text, most = 2000) => {
    const words = String(text ?? '').trim();
    if (!words) throw new Error('Write what you want first');
    if (words.length > most) throw new Error(`Keep it under ${most} characters`);
    return safe(words);
  };
  /** What they stopped at its idea. What was done stays; the names of what still runs go back, for the lead to end. */
  const stop = ids => ids.map(id => all()[id]).filter(r => r && OPEN_STATES.has(stands(r).state)).map(r => {
    const running = tiedTo(r.id).filter(i => !['done', 'dropped'].includes(i.state)).map(i => ({id: i.id, what: cut(plain(i.what), 90)}));
    r.closed = {state: 'not', why: `${OWNER} stopped it`, stopped: true, at: now()};
    // They did it themselves, so there is nothing left to look at.
    r.finishedAt = r.seenAt = now();
    return {id: r.id, project: r.project, running};
  });
  const add = ({text, project, batch, idea, title, at = now()}) => {
    // An idea makes one request in each project, however often it is asked for.
    const there = idea && Object.values(all()).find(r => r.idea === idea && r.ideaFor === projectNamed(project));
    if (there?.closed?.stopped) {
      // They stopped it and say go again.
      again(there);
      there.words.push({at, text: typed(text)});
    }
    if (there) return there;
    const words = typed(text);
    const first = flat(withoutFiles(words)).split(/(?<=[.!?])\s/)[0];
    const r = {id: newId(), title: title ?? cut(first, 90), project: projectNamed(project), words: [{at, text: words}], at: now(), ...(batch && {batch}), ...(idea && {idea, ideaFor: projectNamed(project)})};
    all()[r.id] = r;
    state().requestsSince ??= now();
    // The lead hears of an idea with all that was said about it.
    if (!batch && !idea) news(r, 'new', {text: words});
    return r;
  };

  /** What `again` takes away, kept while a Go can still be taken back. */
  const ENDED = ['closed', 'waits', 'now', 'result', 'final', 'seenAt', 'finishedAt', 'backAt', 'rank', 'later'];
  /**
   * All they said Go to at something shown, as it is now: `lines` are {part, text, message, at}. They join the request that the thing was made for (`join`), or
   * make one of their own. What they took back goes out of it: a request that was only this is gone, or closed when somebody works on it, and one
   * that was over is over again. The same lines once more change nothing. The lead hears of it from the talk of that thing.
   */
  const fromShow = ({show, title, project, join, lines}) => {
    let r = Object.values(all()).find(x => x.show === show || x.words.some(w => w.show === show)) ?? all()[join];
    const named = projects().find(n => n.toLowerCase() === flat(project).toLowerCase()) ?? MISC;
    if (!r) {
      if (!lines.length) return null;
      r = {id: newId(), title: cut(safe(flat(title)), 90), project: named, words: [], at: now(), show};
      all()[r.id] = r;
      state().requestsSince ??= now();
    }
    const same = (w, l) => w.show === show && w.part === l.part && w.tap === l.message;
    const fresh = lines.filter(l => !r.words.some(w => same(w, l)));
    r.words = r.words.filter(w => w.show !== show || lines.some(l => same(w, l)));
    if (fresh.length) {
      if (r.words.length && !OPEN_STATES.has(stands(r).state)) {
        const was = Object.fromEntries(ENDED.filter(k => r[k] !== undefined).map(k => [k, r[k]]));
        again(r);
        r.went = {taps: fresh.map(l => l.message), was, at: r.backAt};
      } else if (r.closed) again(r);
      r.words.push(...fresh.map(l => ({at: l.at, text: safe(`Go: ${l.text}`), show, part: l.part, tap: l.message})));
    }
    if (!r.words.length && !r.work?.length) delete all()[r.id];
    else if (!r.words.length) r.closed = {state: 'not', why: `${OWNER} took it back`, at: now()};
    else if (r.went && !r.words.some(w => r.went.taps.includes(w.tap))) {
      const {was, at} = r.went;
      delete r.went;
      // Only when nothing else happened to it since.
      if (at === r.backAt && !r.result && !r.closed) {
        for (const k of ENDED) delete r[k];
        Object.assign(r, was);
      }
    }
    return r.words.some(w => w.show === show) ? {id: r.id, title: r.title} : null;
  };

  /** The owner's own taps. */
  const taps = {
    add: async request => {
      // The same tap once more, whose answer got lost.
      const words = typed(request.text);
      const twice = Object.values(all()).find(r => r.words[0]?.text === words && now() - r.at < 120_000 && r.project === projectNamed(request.project));
      const r = twice ?? add(request);
      await flush();
      return {id: r.id, told: !state().requestNews.some(n => n.id === r.id)};
    },
    top: ({id}) => {
      const r = get(id);
      const before = keep(r);
      toTop(r);
      return moved(r, {before});
    },
    up: ({id}) => shift(get(id), -1),
    down: ({id}) => shift(get(id), 1),
    later: ({id, on = true}) => {
      const r = get(id);
      const before = keep(r);
      if (on) {
        r.later = true;
        delete r.urgent;
      } else delete r.later;
      return {...moved(r, {sooner: !on, before}), ...(on && {note: tiedTo(id).some(i => i.state === 'running') ? 'Nothing more is started for it. What runs already is finished.' : 'It waits until you take it up again.'})};
    },
    urgent: ({id, on = true}) => {
      const r = get(id);
      const before = keep(r);
      if (on) {
        r.urgent = true;
        delete r.later;
      } else delete r.urgent;
      return moved(r, {sooner: Boolean(on), before});
    },
    /** Takes back a tap: it stands where it stood. */
    restore: ({id, before = {}}) => {
      const r = get(id);
      const {rank, later, urgent, movedAt} = before;
      Object.assign(r, {rank: Number.isFinite(rank) ? rank : undefined, later: later === true || undefined, urgent: urgent === true || undefined, movedAt: Number.isFinite(movedAt) ? movedAt : undefined});
      news(r, 'moved');
      return {id};
    },
    project: ({id, project}) => {
      const r = get(id);
      const from = r.project;
      const to = projectNamed(project);
      if (from === to) return {id};
      r.project = to;
      delete r.rank;
      news(r, 'project', {from});
      return {id, project: to};
    },
    /** The owner has looked at one, or at several at once. */
    seen: ({id}) => {
      const looked = [id].flat().map(get).filter(r => !OPEN_STATES.has(stands(r).state));
      for (const r of looked) r.seenAt = Math.max(now(), r.finishedAt ?? 0);
      return {seen: looked.map(r => r.id)};
    },
    unseen: ({id}) => {
      for (const r of [id].flat().map(get)) delete r.seenAt;
      return {id};
    },
    /** "Not what I meant", with their remark. */
    back: async ({id, text}) => {
      const r = get(id);
      const words = typed(text);
      r.words.push({at: now(), text: words});
      again(r);
      news(r, 'back', {text: words});
      await flush();
      return {id, note: 'The lead takes it up again with this.'};
    },
  };
  const shift = (r, by) => {
    const line = inLine(r.project).filter(o => Boolean(o.urgent) === Boolean(r.urgent) && Boolean(o.later) === Boolean(r.later));
    const other = line[line.indexOf(r) + by];
    if (!other) return {id: r.id};
    const [mine, theirs] = [r.rank ?? r.at, other.rank ?? other.at];
    // Two asked for in one message have the same time.
    r.rank = mine === theirs ? theirs + by : theirs;
    other.rank = mine;
    return moved(r, {sooner: by < 0});
  };

  /** How much sooner a piece of work comes: 0 for urgent, 1 for what they moved up, null when they said nothing, PUT_OFF for later. */
  const pressing = item => {
    const wants = (item.requests ?? []).map(id => all()[id]).filter(r => r && OPEN_STATES.has(stands(r).state));
    if (!wants.length) return null;
    if (wants.some(r => r.urgent)) return 0;
    if (wants.every(r => r.later)) return PUT_OFF;
    return wants.some(r => r.movedAt && !r.later) ? 1 : null;
  };
  const placeOf = item => Math.min(...(item.requests ?? []).map(id => all()[id]).filter(Boolean).map(r => r.rank ?? r.at), Infinity);

  /** How those that came from an idea stand. */
  const ofIdeas = () => (Object.values(all()).some(r => r.idea) ? (({open, done}) => [...open, ...done].filter(r => r.idea))(view()) : []);

  const requested = () => Object.values(all()).flatMap(r => tiedTo(r.id).filter(i => i.state !== 'dropped' && i.repo && i.commit).map(i => ({id: r.id, title: r.title, project: r.project, repo: i.repo, commit: i.commit})));

  return {disagreements, measure, settle, measures: Boolean(ways), unnamed, record, change, tie, look, forgotten, view, quoted, ofIdeas, requested, lines, taps, add, fromShow, stop, pressing, placeOf};
};
