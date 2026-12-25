import {createHash} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {Stale} from './needs.mjs';
import {DATA_DIR, expand} from './util.mjs';

/**
 * The first hour of somebody new: look around, switch on, confirm, and tabs that fill themselves. What was found, switched on
 * and answered is kept in one private file, so that it can go on tomorrow, in the pane or in a talk with the lead: both answer
 * the same questions here, and none is asked twice. The setup makes that file. Without it somebody was set up long ago, and
 * nothing opens by itself; looking around starts it on purpose.
 *
 * `read` gives the contents of what is switched on, `save` puts an answer where it belongs. Only what the person confirmed ever
 * reaches `save`, and with it what an earlier answer had saved, so that a changed mind changes that and nothing else.
 */
export const FILE = 'first-run.json';
/** What was proposed and what is coming up, apart from the rest: it is in no daily copy, and can be made again. */
export const FOUND = 'first-run-found.json';
const QUESTIONS = ['projects', 'trust', 'people', 'quiet', 'todos'];
const START = {work: [], offers: null, on: {}, screens: null, answers: {}, trouble: {}, coming: []};
const versionOf = shown => createHash('sha256').update(JSON.stringify(shown)).digest('hex').slice(0, 12);
const withVersion = shown => ({...shown, version: versionOf(shown)});

export const createFirstRun = ({folder = DATA_DIR, look, propose, read, save, now = Date.now} = {}) => {
  const file = join(folder, FILE);
  const found = join(folder, FOUND);
  const load = async () => {
    const [kept, {values = {}, ...rest}] = await Promise.all([readJsonFile(file, null), readJsonFile(found, {})]);
    return kept ? {...START, ...kept, ...rest, answers: Object.fromEntries(Object.entries(kept.answers ?? {}).map(([id, a]) => [id, {...a, ...(id in values && {value: values[id]})}]))} : null;
  };
  let queue = Promise.resolve();
  const change = work => (queue = queue.catch(() => {}).then(async () => {
    const state = (await load()) ?? {...START};
    await work(state);
    await mkdir(folder, {recursive: true, mode: 0o700});
    const {screens, coming, answers, ...rest} = state;
    const bare = Object.fromEntries(Object.entries(answers).map(([id, {value: _, ...a}]) => [id, a]));
    await writePrivate(found, {screens, coming, values: Object.fromEntries(Object.entries(answers).flatMap(([id, a]) => (a.value === undefined ? [] : [[id, a.value]])))});
    await writePrivate(file, {...rest, answers: bare});
  }));
  let busy = null;
  let making = null;

  const view = async () => {
    const state = await load();
    if (!state) return {step: 'done', before: true, busy, work: [], offers: [], screens: [], coming: []};
    const {work, offers, on, screens, answers, trouble, doneAt, coming} = state;
    return {
      work, busy, coming, step: doneAt ? 'done' : !offers ? 'look' : !screens ? 'choose' : 'questions',
      offers: (offers ?? []).map(o => ({...withVersion(o), on: Boolean(on[o.id]), ...(on[o.id]?.way && {way: on[o.id].way}), ...(trouble[o.id] && {trouble: trouble[o.id]})})),
      screens: (screens ?? []).map(s => ({...withVersion(s), ...(answers[s.id] && {answer: answers[s.id].skipped ? {skipped: true} : {value: answers[s.id].value}})})),
    };
  };
  /** A tap says yes to what was read, not to what took its place since. */
  const checkSeen = (shown, version) => {
    if (version !== undefined && version !== versionOf(shown)) throw new Stale('This changed after you saw it. Read it again.');
  };

  return {
    view,
    /** What is switched on, as {mail: {way, address}}. */
    allowed: async () => (await load())?.on ?? {},
    /** When something was last switched off. */
    offAt: async () => (await load())?.offAt ?? 0,
    /** For the setup: from now on the first view opens until it is done or left. */
    begin: () => change(() => {}),
    /** `programs: false` looks at nothing but the folders that were named. Can be done again at any time; what was switched on or answered stays. */
    look: async ({work = [], programs = true} = {}) => {
      if (!Array.isArray(work) || work.some(w => typeof w !== 'string' || !w.trim())) throw new Error('"work" is a list of folders');
      const folders = work.map(w => expand(w.trim()).replace(/(.)\/+$/, '$1'));
      const found = await look({work: folders, programs});
      await change(state => {
        Object.assign(state, {work: folders, offers: found.offers, models: found.models});
      });
      return view();
    },
    /** Switching off also takes back what was proposed from it. What was confirmed is the person's own by then. */
    allow: async ({id, on, way, address, version}) => {
      await change(state => {
        const offer = state.offers?.find(o => o.id === id);
        if (!offer) throw new Error(`Nothing called "${id}" was found`);
        if (typeof on !== 'boolean') throw new Error('Say "on": true or false');
        if (on) {
          if (offer.forAgents || offer.connect) throw new Error(`${offer.name} cannot be switched on here${offer.connect ? ': it has to be connected first' : ', as none of it is read'}`);
          checkSeen(offer, version);
          if (offer.ways && !offer.ways.some(w => w.id === way)) throw new Error(`Choose one way: ${offer.ways.map(w => `"${w.id}" (${w.name})`).join(', ')}`);
          state.on[id] = {at: now(), ...(way && {way}), ...(address && {address: String(address).trim().toLowerCase()})};
        } else {
          delete state.on[id];
          // A yes from before this moment opens nothing any more.
          state.offAt = now();
        }
        delete state.trouble[id];
        Object.assign(state, {screens: null, coming: []});
        for (const answer of Object.values(state.answers)) delete answer.value;
      });
      return view();
    },
    /** Reads what is switched on and makes the screens. One source that fails is named and holds up none of the others. */
    prepare: async () => {
      making ??= (async () => {
        const {on, work} = (await load()) ?? START;
        const tell = said => (busy = said);
        tell({text: 'Reading what you switched on'});
        const got = {};
        const trouble = {};
        await Promise.all(Object.entries(read).filter(([id]) => on[id]).map(async ([id, get]) => {
          try {
            for (const [what, list] of Object.entries(await get({work, ...on[id], tell}))) got[what] = [...(got[what] ?? []), ...list];
          } catch (error) {
            trouble[id] = {what: error.message, ...(error.steps && {steps: error.steps})};
          }
        }));
        const {screens, coming = [], skipped = []} = await propose({...got, work, tell});
        if (skipped.length) trouble.code ??= {what: `Left out because unreadable: ${skipped.join(', ')}`};
        await change(state => {
          // Switched off while it was being read
          if (Object.keys(on).some(id => !state.on[id])) return;
          Object.assign(state, {screens, trouble, coming});
        });
      })().finally(() => (making = busy = null));
      await making;
      return view();
    },
    /** `value` is what the person made of the proposal, `how` whether it was a tap in the pane. `skip` leaves things as they are. Either can be answered again. */
    answer: async ({id, value, skip = false, version}, how = {}) => {
      if (!QUESTIONS.includes(id)) throw new Error(`"id" is one of ${QUESTIONS.join(', ')}`);
      await change(async state => {
        const screen = state.screens?.find(s => s.id === id);
        if (!screen && value === undefined && !skip) throw new Error('There is nothing proposed for this yet');
        if (screen) checkSeen(screen, version);
        else if (version !== undefined) throw new Stale('This is no longer being asked. Look at the page again.');
        const before = state.answers[id];
        const chosen = skip ? null : value ?? screen.value;
        const saved = skip ? before?.saved : await save[id](chosen, before?.saved, {...how, screen});
        state.answers[id] = {...(skip ? {skipped: true} : {value: chosen}), at: now(), ...(saved && {saved})};
        if (state.screens?.length && state.screens.every(s => state.answers[s.id])) state.doneAt ??= now();
      });
      return view();
    },
    /** For whoever would rather begin at once. Everything keeps its careful setting. */
    leave: async () => {
      await change(state => {
        state.doneAt ??= now();
      });
      return view();
    },
  };
};

const things = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** How the memory of somebody new stands: nothing chosen, not counted, counted, being read, ended early, or done. */
const memoryStart = ({step, sources, limits, talks, events, viaClaude, hasPlan, progress, facts, more, trouble}) => {
  const failed = trouble?.length ? ` ${trouble[0].source} could not be read: ${trouble[0].what}.` : '';
  if (progress) return {found: progress.of ? `${progress.text}, part ${progress.done} of ${progress.of}.` : `${progress.text}.`, why: 'You can already use what has been read. The newest comes first.', button: 'Stop', does: 'memoryStop', ...(progress.of && {progress: {done: progress.done, of: progress.of}})};
  if (step === 'done' && !more) return null;
  if (!sources.length) return {found: 'Nothing to read from yet.', why: 'It learns from your mail, calendar or talks, once you allow one.', button: 'Choose what it may read', does: 'offers'};
  if (step === 'done' || step === 'stopped') return {found: facts ? `${things(facts, 'note')} so far.` : 'It has stopped.', why: `There is more from the last ${limits.days} days.${failed}`, button: 'Go on', does: 'memoryRead', cost: `at most ${limits.minutes} minutes`};
  if (step !== 'counted') return {found: `Read the last ${limits.days} days of your ${sources.join(' and ')}?`, why: 'I count first. Then you see what it takes, and nothing starts before you say so.', button: 'Count', does: 'memoryCount', cost: viaClaude ? 'a few minutes of your Claude plan' : 'a minute, no AI'};
  if (!talks && !events) return {found: `Nothing from the last ${limits.days} days was found.`, why: `Choose another source, or come back later.${failed}`, button: 'Choose what it may read', does: 'offers'};
  return {
    found: `${[talks && things(talks, 'talk'), events && things(events, 'meeting')].filter(Boolean).join(' and ')} from the last ${limits.days} days.`,
    why: `What is in them goes to the company behind the AI you use, and the notes stay on this Mac.${failed}`, button: 'Read them', does: 'memoryRead',
    cost: hasPlan ? `at most ${limits.minutes} minutes, from your plan, nothing extra to pay` : `at most $${limits.dollars}`,
  };
};

/**
 * What an empty tab says and offers, for the pane to draw: `{found, why, button, does, arg?, cost?, progress?}`, or null when the
 * tab has content or there is nothing to offer. What a tab is for stands in `tern/about.json`. `facts` are counts, never contents.
 */
export const tabStarts = ({todos, needs, releases, memory, chats, agents}) => ({
  todos: todos.count ? null
    : todos.lists ? {found: `Found ${todos.lists === 1 ? 'a list' : `${todos.lists} lists`} in your folders, ${todos.open} open.`, why: 'Files like TODO.md. They stay as they are.', button: 'Use them', does: 'todos', cost: 'a moment'}
      : {found: 'Nothing on a list yet.', why: 'Name one thing you want off your desk.', button: 'Add the first', does: 'todo'},
  needs: needs.count || needs.seen ? null : {found: 'Nothing needs you.', why: 'This is what it looks like when something does. Answering is just for practice.', button: 'Show me one', does: 'sample'},
  releases: releases.count ? null
    : releases.projects ? {found: `${releases.projects === 1 ? 'Your project has' : `${releases.projects} projects have`} a main branch.`, why: 'If what is there is live, I can say what is on its way.', button: 'Yes, that is live', does: 'branches', cost: 'a moment'} : null,
  memory: memory.count ? null : memoryStart(memory),
  chats: chats.count ? null : {found: 'No talks yet.', why: 'Your first one is with the lead.', button: 'Talk to the lead', does: 'lead'},
  agents: agents.count ? null : {found: 'Nobody is working.', why: 'An agent starts when you start a todo.', button: 'Go to Todos', does: 'go', arg: 'todos'},
  requests: null,
});
