import {follow} from './follow.mjs';

/**
 * Which servers on this Mac the owner was given a link to, by port: they may open it hours later, on the phone too. It counts for a week,
 * in what the lead said in its chat or on a thing, and as long as an idea, a need or a request that holds it is open, or a subject that is
 * awake has it on its page.
 */
export const WEEK = 7 * 86_400_000;

/** By any name this Mac has for a browser here or on a phone beside it. */
const ADDRESS = /(?:\blocalhost|\b127\.0\.0\.1|\b0\.0\.0\.0|\[::1\]|\b[\w-]+\.local|\b(?:192\.168|10\.\d+)\.\d+\.\d+):(\d{2,5})\b/gi;
const portsIn = text => [...text.matchAll(ADDRESS)].map(([, port]) => Number(port));
/** All that stands in a thing now: not what was said on it, which has dates, and not how it was before. */
const wordsOf = ({talk, versions, ...now}) => JSON.stringify(now);

const readSaid = () => {
  const ports = new Map();
  return {ports, add: line => {
    if (!portsIn(line).length) return;
    const {message, timestamp} = JSON.parse(line);
    if (message?.role !== 'assistant') return;
    // What it does is no word to the owner: many a command holds the address too.
    const said = typeof message.content === 'string' ? message.content : message.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    for (const port of portsIn(said)) ports.set(port, Date.parse(timestamp));
  }};
};

/**
 * What a look goes through. `open` is what still waits or goes on: a question they put off, or that is only being looked at, is still theirs.
 * Null when nobody can say: a damaged talk (`said` is null), or no chat of a lead at all.
 */
export const linkSources = ({needs, requests, ideas, subjects = [], said, leads}) => {
  if (!said || !leads.length) return null;
  const open = [...needs.open, ...needs.snoozed, ...needs.checking, ...needs.ready, ...requests.open, ...ideas.filter(i => !['no', 'live'].includes(i.stage) && !i.into), ...subjects.filter(s => !s.sleeps)];
  return {open, said: [...said, ...ideas.flatMap(i => i.talk ?? [])], leads};
};

/**
 * Gives a look: the set of ports, or null when nobody can say. `sources` gives what `linkSources` does:
 * `open` things, `said`, the messages on all things with their dates, and `leads`, the files of the lead chats of the last week, closed ones too.
 */
export const createToldLinks = ({sources, now = Date.now}) => {
  const readers = new Map();
  return async () => {
    const from = await sources();
    if (!from) return null;
    const since = now() - WEEK;
    const told = new Set([...from.open.map(wordsOf), ...from.said.filter(m => new Date(m.at) >= since).map(m => m.text)].flatMap(portsIn));
    for (const file of from.leads) {
      if (!readers.has(file)) readers.set(file, follow(file, readSaid, line => line));
      await readers.get(file).update();
      for (const [port, at] of readers.get(file).state.ports) if (at >= since) told.add(port);
    }
    return told;
  };
};
