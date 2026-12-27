import {createHash, randomUUID} from 'node:crypto';
import {readdirSync, readFileSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {writePrivate} from './files.mjs';
import {allLeads, covers, isMain, leadForProject, outside} from './lead.mjs';
import {cut, flat, safe} from './requests.mjs';
import {keyIn} from './things.mjs';
import {APP_NAME, DATA_DIR, OWNER, WB} from './util.mjs';

/**
 * The talk of each thing: a request, a question, a todo, a release, a picture, a subject. What the owner writes there and what the lead
 * answers stays there, word for word and in order. The lead gets it as a message it does not show, and answers with one command for
 * all kinds. An idea has had such a talk of its own from the start (ideas.mjs), so its words are only passed on.
 *
 * Nothing said here permits a release, a payment, deleting or a message to people. Decisions go into the record all chats share
 * (things.mjs).
 */

const MINUTE = 60_000;
/** Two messages written one after the other reach the lead as one. */
const SETTLES = 3000;
/** A tap can be taken back for ten seconds in the pane. The lead hears of it after that. */
const HOLDS = 15_000;
const GOOD = 'Looks good';
/** Words nobody answered are brought up once more. */
const ANSWER_WITHIN = 30 * MINUTE;
const MAX_TEXT = 4000;
const TOLD_BEFORE = 8;
/** So many of a talk are drawn at first, and so many more with each tap. */
const PAGE = 40;
const DAMAGED = 'What was said here cannot be read. The lead has to look at it first';
const ID = /^[0-9a-f]{12}$/;
const CALLED = {idea: 'the idea', request: 'the request', need: 'the question on Needs', todo: 'the todo', release: 'the release', show: 'what you showed them, called', subject: 'the subject'};
const kindOf = key => key.slice(0, key.indexOf(':'));
const idOf = key => key.slice(key.indexOf(':') + 1);

const words = text => {
  const typed = String(text ?? '').trim();
  if (!typed) throw new Error('Write something first');
  if (typed.length > MAX_TEXT) throw new Error(`Keep it under ${MAX_TEXT} characters`);
  return safe(typed);
};
/** The seat of a talk in the shared record: to the main chat it is another chat, so that chat hears of what is decided here. */
const seat = (key, title) => ({chat: `talk:${key}`, main: false, about: {key, title}});

/**
 * `named(key)` gives {title, project, line, more} of a thing as its own list has it, and throws when there is none. `lead` takes messages:
 * {send, check}, as in talk.mjs. `ideas` is what createIdeas gives.
 */
export const createTalks = ({folder = DATA_DIR, named, things, lead, ideas, leads = allLeads, now = Date.now}) => {
  const root = join(folder, 'talks');
  const fileOf = key => join(root, `${kindOf(key)}-${createHash('sha256').update(key).digest('hex').slice(0, 16)}.json`);
  let known;
  /** Only this program writes them, so they are read once. One that is damaged stops only its own talk. */
  const all = () => {
    if (known) return known;
    known = new Map();
    let names = [];
    try {
      names = readdirSync(root).filter(n => n.endsWith('.json'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    for (const name of names) {
      try {
        const talk = JSON.parse(readFileSync(join(root, name), 'utf8'));
        known.set(talk.key, talk);
      } catch (error) {
        console.error(`The talk in ${join(root, name)} could not be read: ${error.message}`);
        known.damaged = (known.damaged ?? new Set()).add(join(root, name));
      }
    }
    return known;
  };
  let last = Promise.resolve();
  /** One change after another, on the disk before it counts. `work` changes the talk it is given. */
  const change = (key, work) => {
    const done = last.then(async () => {
      if (all().damaged?.has(fileOf(key))) throw new Error(DAMAGED);
      const talk = structuredClone(all().get(key) ?? {key, title: '', talk: [], seenAt: 0});
      const result = await work(talk);
      await mkdir(root, {recursive: true, mode: 0o700});
      await writePrivate(fileOf(key), talk);
      all().set(key, talk);
      return result;
    });
    last = done.catch(() => {});
    return done;
  };
  const open = talk => talk.talk.filter(m => m.by === 'owner' && !m.over);
  /** What waits for an answer. A tap on “Looks good” needs none. */
  const owed = talk => open(talk).filter(m => !m.judged);
  const unread = talk => talk.talk.filter(m => m.by === 'lead' && m.at > talk.seenAt).length;

  const order = (talk, fresh, {again, line, more = []}) => {
    const {key, title} = talk;
    const [kind, record] = [kindOf(key), things.one(key)];
    const before = talk.talk.slice(0, talk.talk.indexOf(fresh[0])).slice(-TOLD_BEFORE);
    return [
      `Huskyline talks. ${again ? `${OWNER} has waited ${Math.round((now() - fresh[0].at) / MINUTE)} minutes for an answer` : `${OWNER} wrote`} in the talk of ${CALLED[kind]} “${title}” (${key}), in their pane. Treat it as if they had said it to you, about this thing. It permits no release or publishing, production data, message to people, spending, credentials or deleting of unsaved work: those still need their yes in this chat or their tap on Needs.${kind === 'need' ? ' It is no answer to the question itself either.' : ''}`,
      '',
      ...fresh.map(m => `- ${m.id}: “${m.text}”${m.judged ? ' (a tap)' : ''}`),
      ...(fresh.some(m => m.judged) ? [`“${GOOD}” was one tap under what you showed them (${key}). It is what they think of it and never a yes: not to a release, money, a message to people or deleting anything. It is written down as decided and off their Look already${fresh.every(m => m.judged) ? ', and needs no answer there' : ''}.`] : []),
      '',
      ...(line ? [`How it stands on its page: ${line}`] : []),
      ...(record.stands ? [`How it stands in your record: ${record.stands}`] : []),
      ...(record.decided ?? []).map(d => `Decided (${d.id}): ${d.text} “${d.words}”`),
      ...(record.open ?? []).map(o => `Open: ${o}`),
      ...more,
      ...(before.length ? ['The talk before that:', ...before.map(m => `- ${m.by === 'owner' ? OWNER : 'You'}: ${cut(flat(m.text), 400)}`)] : []),
      '',
      `Answer there within minutes, short and in plain words: \`${WB} thingSay '{"id":${JSON.stringify(key)},"text":"…"}'\`. Did they decide something? In the same command "decided":[{"text":"Blue, two coats","words":"their exact words"}], and "stands" (one line) and "open" (a list) when they changed. Needs no answer? "done":true in place of "text". It takes longer? Say so there first. [[kind:id]] in your text shows another thing as a small card. A wish of theirs is a request as ever, with "message" as above. Leave private facts out: it is a plain file.`,
      `They do not see this message in this chat, and the answer does not belong here. Write here one sentence at most, and only when something was decided, needs them, is finished to look at, was missed, or changes something else.`,
    ].join('\n');
  };

  /** What became of the messages that were sent: taken by the chat, or lost with it, and then sent again. */
  const settle = async key => {
    const talk = all().get(key);
    const became = new Map();
    for (const m of talk?.talk.filter(m => m.sent && !m.taken) ?? []) if (!became.has(m.sent.file)) became.set(m.sent.file, await lead.check(m.sent));
    if (![...became.values()].some(s => s !== 'waiting')) return;
    await change(key, fresh => {
      for (const m of fresh.talk) {
        const state = m.sent && !m.taken && became.get(m.sent.file);
        if (state === 'taken') [m.taken, m.sent, m.over] = [true, undefined, m.over || m.judged];
        else if (state === 'lost') delete m.sent;
      }
    });
  };
  const deliverOne = async key => {
    await settle(key);
    const talk = all().get(key);
    const waiting = open(talk).filter(m => !m.taken && !m.sent && !(m.after > now()));
    for (const m of waiting) if (m.judged) judgedIn(talk, m);
    const late = !waiting.length && !talk.reminded && owed(talk).every(m => m.taken) && owed(talk)[0] && now() - owed(talk)[0].at > ANSWER_WITHIN;
    if (!late && (!waiting.length || now() - waiting.at(-1).at < SETTLES)) return;
    const fresh = late ? owed(talk) : waiting;
    const {line, more} = await named(key).catch(() => ({}));
    const sent = await lead.send(order(talk, fresh, {again: late, line, more}), {lead: leadForProject(talk.project, leads()), quiet: true});
    if (!sent) return;
    await change(key, now_ => {
      if (late) now_.reminded = now();
      else for (const m of now_.talk) if (fresh.some(f => f.id === m.id)) m.sent = sent;
    });
  };
  let delivering = null;
  const tick = () => (delivering ??= (async () => {
    for (const talk of [...all().values()]) if (open(talk).length) await deliverOne(talk.key).catch(error => console.error(`Talks: ${talk.key}: ${error.message}`));
  })().finally(() => (delivering = null)));
  const soon = (after = SETTLES) => setTimeout(() => tick().catch(error => console.error(`Talks: ${error.message}`)), after + 200).unref?.();

  const decisions = key => {
    const {stands, decided = [], open: points = []} = things.one(key);
    return {stands: stands ?? '', decided: decided.map(({id, text, words: his, at}) => ({id, text, words: his, at})), open: points};
  };

  /** What only the owner's own pane may ask for. */
  const taps = {
    /** Every talk with something in it: what is new in each, for the pages that show or name it. */
    'talk-list': async () => ({talks: [...all().values()].filter(t => t.talk.length).map(t => {
      const m = t.talk.at(-1);
      return {id: t.key, title: t.title, unread: unread(t), waits: owed(t).length > 0, last: {by: m.by, text: cut(flat(m.text), 200), at: m.at}};
    }).sort((a, b) => b.last.at - a.last.at)}),
    /** One of them, its last messages. `most` more of them when they go back. */
    talk: async ({id, most = PAGE}) => {
      const key = keyIn(id);
      if (kindOf(key) === 'idea') {
        const idea = await ideas.one({id: idOf(key)});
        const mine = idea.talk.slice(-most);
        return {id: key, title: idea.title, line: idea.line, talk: mine.map(({id: n, by, text, at}) => ({id: n, by, text, at})), earlier: idea.talk.length - mine.length, waits: Boolean(idea.waits), seenAt: idea.seenAt, ...decisions(key)};
      }
      if (all().damaged?.has(fileOf(key))) throw new Error(DAMAGED);
      const talk = all().get(key);
      // What is gone from its own list keeps its talk.
      const thing = await named(key).catch(error => {
        if (!talk) throw error;
        return {title: talk.title};
      });
      const mine = (talk?.talk ?? []).slice(-most);
      return {
        id: key, title: thing.title, line: thing.line ?? '', talk: mine.map(({id: n, by, text, at}) => ({id: n, by, text, at})), earlier: (talk?.talk.length ?? 0) - mine.length,
        waits: talk ? owed(talk).length > 0 : false, held: talk ? open(talk).some(m => !m.sent && !m.taken && now() - m.at > MINUTE) : false, seenAt: talk?.seenAt ?? 0, ...decisions(key),
      };
    },
    /** `message` is a number the pane makes, so that the same words sent twice are one message. */
    'talk-say': async ({id, message, text}) => {
      const key = keyIn(id);
      if (!ID.test(message ?? '')) throw new Error('That is no id');
      const typed = words(text);
      if (kindOf(key) === 'idea') {
        await ideas.taps.say({id: idOf(key), text: typed});
        return {id: key};
      }
      const {title, project} = await named(key);
      await change(key, talk => {
        if (talk.talk.some(m => m.id === message)) return;
        Object.assign(talk, {title: cut(flat(title), 120), project});
        talk.talk.push({id: message, by: 'owner', text: typed, at: now()});
        talk.seenAt = now();
        delete talk.reminded;
      });
      heard(key, title, typed);
      soon();
      return {id: key};
    },
    /** `at` is the newest that was on their screen: what came after it they have not seen. */
    'talk-seen': async ({id, at}) => {
      const key = keyIn(id);
      if (kindOf(key) === 'idea') return ideas.taps.seen({id: idOf(key)});
      if (all().has(key)) await change(key, talk => void (talk.seenAt = Math.max(talk.seenAt, Math.min(Number(at) || 0, now()))));
      return {id: key};
    },
  };

  /** Their words, kept in the record as well. It must not cost them the message when that file is in the way. */
  const heard = (key, title, text) => {
    try {
      things.heard({...seat(key, title), text});
    } catch (error) {
      console.error(`What was said about ${key} could not be kept in the record: ${error.message}`);
    }
  };
  const noted = (key, title, given, turns) => things.note({id: key, title: cut(flat(title), 120), ...given}, {...seat(key, title), turns});

  /** Their tap, written down as decided in those words. Once, also when the lead chat was closed and it is tried again. */
  const judgedIn = ({key, title}, m) => {
    try {
      if ((things.one(key).decided ?? []).some(d => d.text === GOOD && d.at >= m.at)) return;
      heard(key, title, m.text);
      noted(key, title, {decided: [{text: GOOD, words: GOOD}]}, [{text: m.text, at: m.at}]);
    } catch (error) {
      console.error(`That ${key} looks good could not be kept in the record: ${error.message}`);
    }
  };

  return {
    taps, tick, heard,
    /** “Looks good”, tapped at something shown. `message` is the pane's number for the tap, by which it is taken back. */
    judge: async (key, message) => {
      if (!ID.test(message ?? '')) throw new Error('That is no id');
      const {title, project} = await named(key);
      await change(key, talk => {
        if (talk.talk.some(m => m.id === message)) return;
        Object.assign(talk, {title: cut(flat(title), 120), project});
        talk.talk.push({id: message, by: 'owner', text: GOOD, at: now(), judged: true, after: now() + HOLDS});
        talk.seenAt = now();
      });
      soon(HOLDS);
    },
    unjudge: (key, message) => change(key, talk => {
      const m = talk.talk.find(one => one.id === message && one.judged);
      if (m && (m.sent || m.taken || m.after <= now())) throw new Error('The lead has it already. Say in its talk what should change');
      talk.talk = talk.talk.filter(one => one !== m);
    }),
    /** One command for every kind. */
    methods: {
      thingSay: async ({from, id, text, stands, decided, open: points, drop, done, ...more}, asker) => {
        const key = keyIn(id);
        const record = Object.fromEntries(Object.entries({stands, decided, open: points, drop}).filter(([, v]) => v !== undefined));
        if (text === undefined && !done && !Object.keys(record).length) throw new Error('Write the "text", or "done":true when it needs no answer');
        if (kindOf(key) === 'idea') {
          const idea = await ideas.one({id: idOf(key)}, asker);
          const turns = idea.talk.filter(t => t.by === 'owner').map(({text: said, at}) => ({text: said, at}));
          // First the record, as it refuses words that are not theirs.
          if (Object.keys(record).length) noted(key, idea.title, record, turns);
          return text === undefined && !Object.keys(more).length ? {id: key, written: true} : ideas.methods.ideaSay({from, id: idOf(key), text, ...more, ...(decided && {decided})}, asker);
        }
        if (Object.keys(more).length) throw new Error(`Not known here: ${Object.keys(more).map(k => `"${k}"`).join(', ')}. There are "text", "stands", "decided", "open", "drop" and "done"`);
        const answer = text === undefined ? undefined : words(text);
        const before = all().get(key);
        const {title, project} = await named(key).catch(error => {
          if (!before) throw error;
          return before;
        });
        if (!isMain(asker) && !covers(asker, project)) throw new Error(outside(asker, `“${title}”`));
        if (Object.keys(record).length) noted(key, title, record, (before?.talk ?? []).filter(m => m.by === 'owner'));
        // What they wrote meanwhile, and the lead has not read, still waits for an answer.
        await settle(key);
        if (answer !== undefined || done) await change(key, talk => {
          Object.assign(talk, {title: cut(flat(title), 120), project});
          for (const m of talk.talk) if (m.taken) m.over = true;
          delete talk.reminded;
          if (answer !== undefined && talk.talk.at(-1)?.text !== answer) talk.talk.push({id: randomUUID().replaceAll('-', '').slice(0, 12), by: 'lead', text: answer, at: now()});
        });
        return {id: key, ...(answer !== undefined && {shown: `It stands in its talk in ${APP_NAME}`})};
      },
    },
    /** When something was last said there. */
    lastAt: key => all().get(key)?.talk.at(-1)?.at ?? 0,
    /** Their messages as something a request can be made of. */
    asks: () => [...all().values()].flatMap(t => t.talk.filter(m => m.by === 'owner').map(m => ({id: m.id, at: m.at, text: m.text, ...((m.over || m.judged) && {answer: 'in its talk'})}))),
    /** For `huskyline now`: where the lead still owes an answer. */
    waiting: asker => [...all().values()].filter(t => owed(t).length && (!asker || isMain(asker) || covers(asker, t.project))).map(t => ({id: t.key, title: t.title, waitsSince: new Date(owed(t)[0].at).toISOString()})),
  };
};
