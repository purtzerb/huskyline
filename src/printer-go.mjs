import {randomInt} from 'node:crypto';
import {fileOf, tail} from './talk.mjs';

/**
 * The owner's go for one print. They type "print 4821" in the lead chat, and this reads it there itself: omp marks what was typed
 * into the chat apart from what programs and other chats put in, so no agent can pass its own words off as their by mistake.
 * An agent that forged omp's files on purpose is not stopped by this. Nothing on this Mac could: it has the same rights.
 */

/** How long their word counts. Long enough to look at the plate and send a file. */
export const GO_LASTS = 5 * 60_000;

export const newCode = () => String(randomInt(1000, 10_000));

/** What the owner typed in an omp chat since then, newest first: [{at, text}]. */
export const typedByOwner = (lines, since) => lines.flatMap(line => {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return [];
  }
  const {type, message} = entry;
  if (type !== 'message' || message?.role !== 'user' || message.attribution !== 'user') return [];
  const at = Date.parse(entry.timestamp);
  const text = typeof message.content === 'string' ? message.content : (message.content ?? []).filter(b => b.type === 'text').map(b => b.text).join(' ');
  return at >= since ? [{at, text: text.trim()}] : [];
}).reverse();

export const readTyped = async (chat, since) => typedByOwner(await tail(await fileOf({agent: 'omp', id: chat})), since);

const EMPTY = String.raw`(?:the )?plate(?:'s| is)? (?:empty|clear)`;

const BACK = /^\W*(?:no|nope)\b|\b(?:stop|cancel|abort|halt|wait|hold (?:on|off|it)|don.?t|do not|not (?:yet|now)|never ?mind)\b/i;

/**
 * The go for one code among their words, or null. The whole message has to be the go, so "don't print 4821" or a question
 * about it is none. Anything later that sounds like "stop" or "no" takes it back, as asking again costs them little. `sawEmpty` is true when they say that they looked at the plate.
 */
export const findGo = (typed, verb, code, now) => {
  for (const {at, text} of typed) {
    if (now - at > GO_LASTS || at > now + 5000) continue;
    if (BACK.test(text)) return null;
    const said = text.match(new RegExp(String.raw`^\W*(?:(?:yes|ok|okay|go)\W+)?${verb}\s+${code}(?:\W+(?:and )?(${EMPTY}))?\W*$`, 'i'));
    if (said) return {at, words: text, sawEmpty: Boolean(said[1]), until: at + GO_LASTS};
  }
  return null;
};

/** Whether they took a go back after they gave it. This holds however long ago the go was. */
export const tookBack = (typed, go) => typed.some(({at, text}) => at > go.at && BACK.test(text));

/** Whether they just said that the plate is empty, for a picture to compare with later. */
export const saidEmpty = (typed, now) => typed.some(({at, text}) => now - at <= GO_LASTS && new RegExp(String.raw`^\W*(?:(?:yes|ok|okay)\W+)?${EMPTY}\W*$`, 'i').test(text));
