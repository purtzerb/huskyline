/** The views of the owner's pane (see views.mjs): how fresh each is kept, and what of an answer the pane draws. */

const SECOND = 1000;
const MINUTE = 60 * SECOND;

const cut = (text, most) => (text?.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);
const pick = (from, keys) => Object.fromEntries(keys.filter(k => from[k] !== undefined && from[k] !== null).map(k => [k, from[k]]));

const slimWork = ({chats, copies, tasks}) => ({
  chats: chats.map(c => ({...pick(c, ['id', 'title', 'agent', 'folder', 'at', 'live', 'where', 'block', 'area']), ...(c.folderGone && {folderGone: true}), ...(c.last && {last: cut(c.last, 300)})})),
  // The pane only says which copy a chat works in.
  copies: copies.filter(c => c.chats.length).map(c => pick(c, ['name', 'chats'])),
  tasks,
});

/** Of what is over, the pane says who asked what and how it ended. */
const slimNeeds = all => ({...all, history: all.history.map(i => ({...pick(i, ['id', 'question', 'project', 'askedBy', 'answer', 'closed', 'updatedAt', 'version']), earlier: i.earlier ?? []}))});

const DRAWN = /^(?:Needs you|Production problems)/;
const slimBrief = ({madeAt, sections}) => ({madeAt, sections: sections.filter(s => DRAWN.test(s.title)).map(({title, items}) => ({title, items}))});

const slimAgents = ({now, agents}) => ({now, agents: agents.map(a => ({
  ...pick(a, ['id', 'kind', 'ref', 'name', 'project', 'state', 'stuck', 'plain', 'question', 'model', 'workedMs', 'lastAt']), goal: cut(a.goal, 400), doing: cut(a.doing, 400),
}))});

const slimMachine = ({at, title, forYou, handled, now, uses, limits, fsevents, history, lately}) => ({
  at, title, forYou, handled, now, uses, limits, fsevents: fsevents.slice(-1), lately: lately.map(l => pick(l, ['at', 'text'])), history: history.map(s => pick(s, ['at', 'cpuIdle', 'available', 'swapUsed'])),
});

/** Of what is live now the pane says only which part, since when, and what could not be read. */
const slimTrain = all => ({...all, projects: all.projects.map(p => ({
  name: p.name, parts: p.parts.map(({name, live, problem}) => ({name, ...(live && {live: {at: live.at}}), ...(problem && {problem})})), stores: p.stores.map(({name, version, problem}) => ({name, version, problem})), ...(p.path && {path: p.path}),
}))});

/** `sources` has how each is read; what is not named here is read anew each time somebody looks, as it only takes a file. */
const VIEWS = {
  needs: {idle: 0, slim: slimNeeds},
  todos: {idle: 0},
  tasks: {idle: 0, disk: false},
  workView: {fresh: 8 * SECOND},
  requests: {fresh: 8 * SECOND},
  ideas: {fresh: 3 * SECOND},
  agents: {fresh: 3 * SECOND, slim: slimAgents},
  nightView: {fresh: 8 * SECOND},
  /** What is open between them and people is encrypted in the memory, so no plain copy of it is written. */
  ready: {fresh: 8 * SECOND, disk: false},
  routines: {fresh: 8 * SECOND},
  mapStatus: {fresh: 30 * SECOND},
  machine: {fresh: 20 * SECOND, slim: slimMachine},
  room: {fresh: 5 * SECOND},
  projects: {idle: 0},
  trustView: {idle: 0},
  leads: {fresh: 15 * SECOND},
  plansView: {fresh: MINUTE, idle: 30 * MINUTE},
  // It says itself since when it could not be read.
  train: {shape: 2, fresh: 8 * SECOND, idle: 30 * MINUTE, old: Infinity, slim: slimTrain},
  work: {fresh: 5 * MINUTE, idle: 30 * MINUTE, old: 45 * MINUTE, slim: slimWork},
  brief: {fresh: 15 * MINUTE, idle: 45 * MINUTE, old: 60 * MINUTE, slim: slimBrief},
};

export const paneViews = sources => Object.fromEntries(Object.entries(VIEWS).map(([name, view]) => {
  if (!sources[name]) throw new Error(`Nothing says how the view ${name} is read`);
  return [name, {...view, run: sources[name]}];
}));

/** What the owner sees change after each command. Those that take long to read are put right by hand: see `patches`. */
const AFTER = [
  [/^todo(?:Done|Details|Add)$/, ['todos', 'needs']],
  [/^(?:need(?:Answer|Snooze|Set|Close)?|user(?:Draft|Done)|inboxAsk|needs\/(?:answer|batch|undo|snooze|put-off))$/, ['needs', 'workView', 'ready', 'requests']],
  [/^sync$/, ['todos']],
  [/^lead(?:New|Set|Remove|Hand|Open)$/, ['leads']],
  [/^owner\/seen$/, ['workView']],
  [/^(?:owner\/show-(?:un)?answer|showAnswer)$/, ['requests']],
  [/^(?:idea(?:Say|Move|sFill|sLearned)?|ideas\/\w+|subject)$/, ['ideas']],
  [/^(?:request(?:Set)?|requests\/\w+|workAdd|workSet)$/, ['requests', 'ideas']],
  [/^(?:workAdd|workSet|leadHand)$/, ['workView', 'nightView']],
  [/^(?:night(?:Propose|Start)|night\/\w+)$/, ['nightView', 'workView']],
  [/^(?:routine\w+|remind\w+|routines\/\w+)$/, ['routines']],
  [/^map(?:Note|Sync|Allow|Settled)$/, ['mapStatus']],
  [/^agentHandled$/, ['agents']],
  [/^releasePlan$/, ['train']],
  [/^machine\/stop$/, ['machine']],
  [/^trust\/[\w-]+$/, ['trustView']],
  [/^todos\/add$/, ['todos']],
  [/^(?:projectAdd|taskStart)$/, ['todos', 'tasks', 'projects', 'requests']],
];
export const changedBy = command => [...new Set(AFTER.flatMap(([test, views]) => (test.test(command) ? views : [])))];

/** The chats and copies as they are after one of them went or came back, without reading them all again. */
export const createPatches = () => {
  const away = new Map();
  return {
    chatArchive: ({id}, work) => {
      const chat = work.chats.find(c => c.id === id);
      if (chat) away.set(id, chat);
      return {...work, chats: work.chats.filter(c => c.id !== id)};
    },
    chatRestore: ({id}, work) => (!away.has(id) || work.chats.some(c => c.id === id) ? work : {...work, chats: [...work.chats, away.get(id)].sort((a, b) => b.at - a.at)}),
    copyRemove: ({path}, work) => ({...work, copies: work.copies.filter(c => c.path !== path)}),
    // The new batch comes with the next reading.
    taskStart: (_, work) => work,
  };
};
