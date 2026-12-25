import {isMain, leadIsOpen, openLead} from './lead.mjs';
import {ownerOf} from './leads.mjs';
import {maskOnce} from './mask.mjs';
import {fileOf, handedOver, listeningLead, sendToLead, tail} from './talk.mjs';

/** How a routine reaches the lead chat, and what it can tell about it from the chat's own conversation file. */

/** A turn that wrote nothing for this long is taken as over, so that one that broke off never holds messages back. */
const SILENT = 10 * 60_000;

const entries = lines => lines.flatMap(line => {
  try {
    return [JSON.parse(line)];
  } catch {
    return []; // cut off, or not written yet
  }
});

const ends = m => m.role === 'assistant' && ['stop', 'error', 'aborted'].includes(m.stopReason) && !m.content?.some(b => b.type === 'toolCall');

/** Entries that start the chat working again; others, such as receipts, are written while it rests. */
const WAKING = ['huskyline.message', 'async-result', 'irc:incoming'];

export const busyIn = (lines, now) => {
  const last = entries(lines).findLast(e => e.type === 'message' || (e.type === 'custom_message' && WAKING.includes(e.customType)));
  if (!last) return false;
  if (last.message && ends(last.message)) return false;
  return now - Date.parse(last.timestamp) < SILENT;
};

/** What followed one wake: the lead's last words, how many model calls it took and what they cost. Null if not found. */
export const turnAfter = (lines, wake) => {
  const all = entries(lines);
  const at = all.findIndex(e => (e.type === 'custom_message' || e.message?.role === 'user') && JSON.stringify(e.content ?? e.message.content).includes(`[wake ${wake}]`));
  if (at < 0) return null;
  const turn = {done: false, said: '', calls: 0, cost: 0};
  for (const {type, message} of all.slice(at + 1)) {
    // What the owner types afterwards is not part of the wake.
    if (type !== 'message') continue;
    // In the middle of the turn, the lead goes on with both, and what it says then is no longer only about the wake.
    if (message.role === 'user') return {...turn, done: true, joined: true};
    if (message.role !== 'assistant') continue;
    turn.calls++;
    turn.cost += message.usage?.cost?.total ?? 0;
    const words = (message.content ?? []).filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
    if (words) turn.said = words;
    if (ends(message)) return {...turn, done: true};
  }
  return turn;
};

const linesOf = async id => tail(await fileOf({agent: 'omp', id}));

export const leadOfChats = {
  listening: () => listeningLead(),
  /** The open chat of the lead for some projects that this is for, or null when it is the main one's. */
  owner: async item => {
    const lead = ownerOf(item);
    return isMain(lead) ? null : listeningLead({lead, only: true});
  },
  openButDeaf: () => leadIsOpen(),
  open: () => openLead(),
  send: (chat, text, wake) => sendToLead(text, {chat, name: wake}),
  check: handedOver,
  busy: async chat => busyIn(await linesOf(chat.id), Date.now()),
  turn: async (chat, wake) => {
    const turn = turnAfter(await linesOf(chat), wake);
    return turn && {...turn, said: maskOnce(turn.said)};
  },
};
