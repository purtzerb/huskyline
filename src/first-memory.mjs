import {rm} from 'node:fs/promises';
import {join} from 'node:path';
import {appleMailboxes, clearMailCopy, withMail} from './apple-mail.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {PROGRESS} from './memory-progress.mjs';
import {chatTalks, createReader, releasedWork} from './memory-read.mjs';
import {DATA_DIR} from './util.mjs';

/**
 * The memory of somebody new. It begins only on a yes, after a count that asks no model, with the last 30 days, the newest
 * first, and ends by itself at a limit. What it has understood is there at once; a run that was ended goes on from there.
 * Each source can be stopped, and forgotten with everything that came from it.
 */

const DAY = 86_400_000;
const FILE = 'first-memory.json';
/** The most a run may take. The dollars are what it would cost whoever pays for each use; a plan counts it as use. */
export const FIRST = {days: 30, minutes: 20, dollars: 1};
/** Later looks at what is new since. */
const LATER = {minutes: 10, dollars: 0.3};
const LOOK_EVERY = 6 * 3_600_000;
/** What each source gives, by how the notes name where they are from. */
const FROM = {mail: ['mail:', 'drive:'], calendar: ['calendar:'], chats: ['chat:'], code: ['commit:']};
const NAMES = {mail: 'mail', calendar: 'calendar', chats: 'chats with omp and Claude', code: 'the history of your code'};
/** What went wrong, for somebody who never heard of a program behind this. */
const plainly = text => {
  if (/not logged in|could not be started/i.test(text)) return 'The notes are written with Claude Code, and that is not signed in on this Mac. Open it once and sign in, then continue here';
  if (/macOS does not|has no sign-in|no connector|no mailbox/.test(text)) return 'It cannot be opened anymore. Look at it on the Connections page';
  // What a service or a file says of itself could hold words out of it.
  console.error(`First memory: ${text}`);
  return 'It did not work this time. Try it once more, or tell the lead';
};
/** The parts of a run that are no source, in words that say something. */
const PARTS = {'What newer facts change': 'Comparing it with what is known', 'Topics in their groups': 'Sorting it', 'Switches in production': 'Finishing', 'Marks of what is over': 'Finishing', 'Reports and decisions': 'Finishing'};
const doing = source => (!source ? 'Beginning' : PARTS[source] ?? (source.startsWith('Words for') ? 'Writing it down for you' : `Reading ${source.replace(/^Your/, 'your').replace(/^Meeting notes.*/, 'your mail').replace(/^Chats$/, 'your chats').replace(/^Releases$/, 'the history of your code')}`));
/** Which sources a yes was for: another one, or another way to it, needs a new one. */
const pick = on => Object.fromEntries(Object.keys(FROM).filter(id => on[id]).map(id => [id, {way: on[id].way ?? null, address: on[id].address ?? null}]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keyOf = s => `${s.type}:${s.address ?? 'here'}`;

/**
 * `allowed` gives what is switched on, as {mail: {way, address}}. `turnOn` switches the memory on in the settings. `plan` says
 * whether the person has a plan (true) or pays for each use.
 */
export const createFirstMemory = ({
  memory, allowed, about = () => '', turnOn = async () => {}, plan = async () => true, folder = DATA_DIR, now = Date.now, limits = FIRST, make = createReader, boxes = appleMailboxes, inMail = withMail, clear = clearMailCopy,
}) => {
  const file = join(folder, FILE);
  const load = () => readJsonFile(file, {step: 'off'});
  const save = async change => {
    const state = {...await load(), ...change};
    await writePrivate(file, state);
    return state;
  };
  let running = null;
  let stopping = false;

  const sourcesOf = async (on, mailFolder) => {
    const sources = [];
    const add = (type, {way, address}, more = {}) => {
      const source = {type, address, ...(way === 'claude' ? {viaClaude: true} : way === 'apple' ? {via: 'apple', ...more} : {})};
      sources.push({...source, key: keyOf(source), label: type === 'mail' ? 'Your mail' : 'Your calendar'});
    };
    if (on.mail?.way === 'apple') for (const box of (await boxes(now() - FIRST.days * DAY, {folder: mailFolder})).filter(b => b.address && b.recent)) add('mail', {way: 'apple', address: box.address}, {folder: mailFolder});
    else if (on.mail) add('mail', on.mail);
    if (on.calendar) add('calendar', on.calendar);
    return sources;
  };
  const read = async (on, given) => {
    if (!Object.keys(FROM).some(id => on[id])) throw new Error('Nothing it could read is switched on. Choose something first.');
    const work = async mailFolder => {
      const sources = await sourcesOf(on, mailFolder);
      const none = async () => [];
      const reader = make({
        memory, folder, now, settings: () => ({model: 'haiku', integrations: [], me: {about: about(), addresses: sources.filter(s => s.type === 'mail').map(s => s.address)}, sources}),
        // Notes of calls lie in Drive, and nobody was asked about that.
        papers: none, switches: async () => null, drive: none, chats: on.chats ? chatTalks : none, released: on.code ? releasedWork : none,
      });
      return reader.read({...given, stop: () => stopping});
    };
    return on.mail?.way === 'apple' ? inMail(work) : work();
  };

  const count = async () => {
    if (running) return;
    const on = pick(await allowed());
    const {sources} = await read(on, {dryRun: true, days: limits.days});
    const talks = sources.reduce((n, s) => n + (s.talks ?? 0), 0);
    const events = sources.reduce((n, s) => n + (s.events ?? 0), 0);
    const trouble = sources.filter(s => s.notRead).map(s => ({source: s.source, what: plainly(s.notRead)}));
    await save({step: 'counted', of: on, at: now(), talks, events, hasPlan: await plan(), ...(trouble.length ? {trouble} : {trouble: undefined})});
  };
  /** Goes on behind whatever the person does next. */
  const start = (on, given = {}) => {
    running ??= (async () => {
      stopping = false;
      await turnOn();
      await save({step: 'reading', startedAt: now(), agreed: on});
      const {sources, usage, facts} = await read(on, {days: limits.days, minutes: limits.minutes, dollars: limits.dollars, ...given});
      const open = sources.filter(s => s.notRead || s.leftForNextRun);
      await save({step: stopping ? 'stopped' : 'done', at: now(), facts, spent: usage.dollars, more: open.length > 0, trouble: open.filter(s => s.notRead && !/spending limit|time of this run|Stopped/.test(s.notRead)).map(s => ({source: s.source, what: plainly(s.notRead)}))});
    })().catch(async error => {
      await save({step: 'stopped', at: now(), trouble: [{source: 'The memory', what: plainly(error.message)}]});
    }).finally(() => (running = null));
    return running;
  };
  const stop = async () => {
    stopping = true;
    // The part that is being understood is finished first, so that nothing is paid for and thrown away.
    await running;
    return save({step: 'stopped', stoppedAt: now()});
  };

  const view = async () => {
    // Asked before the step is read: one that ends in between was not broken off.
    const busy = running;
    const [{of: counted, agreed, ...state}, on] = await Promise.all([load(), allowed()]);
    // Something was switched on or off since: it is counted again before anything is read.
    if (!busy && state.step !== 'off' && !same(counted, pick(on))) Object.assign(state, {step: 'off', more: false});
    const names = Object.keys(FROM).filter(id => on[id]).map(id => NAMES[id]);
    const at = busy ? await readJsonFile(join(folder, PROGRESS), null) : null;
    return {
      ...state, viaClaude: ['mail', 'calendar'].some(id => on[id]?.way === 'claude'), on: Object.keys(on), sources: names, limits,
      // Broken off with the server: what was understood is there, and it can go on.
      ...(state.step === 'reading' && !busy && {step: 'stopped', more: true}),
      ...(busy && {step: 'reading', progress: {text: doing(at?.source), done: at?.part ?? 0, of: at?.of ?? 0}}),
    };
  };
  const DO = {
    count: () => count().then(view),
    read: async () => {
      const [{of: counted}, on] = await Promise.all([load(), allowed()]);
      if (!same(counted, pick(on))) throw new Error('Count first: what may be read has changed since, or was never counted');
      start(counted);
      return view();
    },
    stop: () => stop().then(view),
    /** Everything that came from one source goes, and it is read no more. */
    forget: async ({source}) => {
      if (!Object.hasOwn(FROM, source ?? '')) throw new Error(`"source" must be one of ${Object.keys(FROM).join(', ')}`);
      if (running) await stop();
      const gone = await memory.forgetSource(FROM[source]);
      if (source === 'chats') for (const end of ['', '-wal', '-shm']) await rm(join(folder, `memory/said.db${end}`), {force: true});
      return {...await view(), forgotten: gone.facts};
    },
  };
  return {
    view,
    /** A source was switched off: whatever is being read of it ends with the part that is under way. */
    halt: async id => {
      if (running && (await load()).agreed?.[id]) stopping = true;
    },
    /** Whether this memory began here, and so reads only what the yes was for. */
    isOwn: async () => Boolean((await load()).agreed),
    stoppedAt: async () => (await load()).stoppedAt ?? 0,
    act: async ({do: what = 'view', ...given} = {}) => {
      if (typeof what !== 'string') throw new Error('"do" must be one word');
      if (what === 'view') return view();
      if (!Object.hasOwn(DO, what)) throw new Error(`"do" must be one of ${Object.keys(DO).join(', ')}`);
      return DO[what](given);
    },
    /** What is new since, in small parts, for as long as it is not stopped. */
    tick: async () => {
      if (running) return;
      // Left by a server that was ended while it read.
      await clear();
      const {step, at, agreed} = await load();
      // Only what the yes was for, and only as long as it is switched on that way.
      const on = pick(await allowed());
      const still = Object.fromEntries(Object.entries(agreed ?? {}).filter(([id, how]) => same(on[id], how)));
      if (step === 'done' && Object.keys(still).length && now() - at > LOOK_EVERY) await start(still, LATER);
    },
  };
};
