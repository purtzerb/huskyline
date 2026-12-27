import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR} from './util.mjs';

/**
 * An agent that stands still is told to go on by the program of its lead's chat, without waking the lead: nearly always that
 * one sentence is all it takes. The lead hears of it only when it did not help, or when nobody could say it.
 */

const MINUTE = 60_000;
const STILL = 4 * MINUTE;
/** After the word, it has this long to get going before the lead is woken. */
const HELPS_WITHIN = 5 * MINUTE;
/** A chat opened before this was added never asks. This long after it was due, the lead is woken as before. */
const NOBODY_ASKED = 3 * MINUTE;
/** Handed out and never confirmed, as when the chat closed at that moment. */
const SENDING = MINUTE;
/** Standing still again within this time is the same trouble, and one word is all it gets. */
const SAME = 60 * MINUTE;

const flat = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 120);

/** `agents` gives the list of agents; `waits` says whether one waits for the lead, the owner or its turn, and so is right to stand still. */
export const createNudges = ({folder = DATA_DIR, agents, waits = () => false, now = Date.now}) => {
  const file = join(folder, 'nudges.json');
  let told = null;
  const load = async () => (told ??= await readJsonFile(file, {}).catch(() => ({})));
  const save = async () => {
    for (const [id, t] of Object.entries(told)) if (now() - t.at > SAME) delete told[id];
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writePrivate(file, told);
  };
  /** Only one that says it is at work: whoever asked something waits for the answer. */
  const still = a => a.kind === 'agent' && a.stuck && a.state === 'working' && !a.question;
  const before = a => (told[a.id] && now() - told[a.id].at <= SAME ? told[a.id] : null);

  return {
    /** What the program of this chat is to say now, each once. */
    due: async chat => {
      await load();
      const list = (await agents()).filter(a => a.chat === chat && still(a) && now() - a.lastAt >= STILL && !waits(a) && !before(a));
      for (const a of list) told[a.id] = {at: now()};
      if (list.length) await save();
      return list.map(a => ({id: a.id, to: a.ref, text: `You stand still, check your files and go on.${flat(a.doing) ? ` You were at: “${flat(a.doing)}”.` : ''}`}));
    },
    sent: async ({id, ok}) => {
      await load();
      if (told[id]) Object.assign(told[id], ok ? {sentAt: now()} : {failed: true});
      await save();
      return {};
    },
    /** Whether the lead need not hear that this one stands still, or not yet. */
    handled: async a => {
      await load();
      if (!still(a)) return false;
      if (waits(a)) return true;
      const t = before(a);
      // One whose wait was over long after its last word is due from then on.
      if (!t) return a.dueAt ? now() - a.dueAt < NOBODY_ASKED : now() - a.lastAt < STILL + NOBODY_ASKED;
      if (t.failed) return false;
      return t.sentAt ? now() - t.sentAt < HELPS_WITHIN : now() - t.at < SENDING;
    },
  };
};
