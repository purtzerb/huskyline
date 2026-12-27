import {covers, isMain, leadAt, outside} from './lead.mjs';
import {isPersonsHealth} from './private.mjs';
import {ALL} from './records.mjs';
import {pickChat} from './talk.mjs';
import {loadConfig, OWNER} from './util.mjs';

/**
 * What a lead for some projects may ask Huskyline for. It acts only within its projects, may read what is said of the other
 * projects that hold code, and never sees what is the owner's own. A command that is not named here is the main lead's, so that a
 * new one is closed to it until somebody has thought about it.
 */

/** Open as they are: they tell nothing of the owner, or look themselves at who asks and for what. */
const OPEN = new Set(['show', 
  'version', 'room', 'projects', 'tasks', 'mistake', 'mapNote', 'remindMe', 'tell', 'need', 'needAnswer', 'needSet', 'needClose', 'decide', 'agentHandled',
  'workPage', 'workOne', 'workAdd', 'workSet', 'workMay', 'request', 'requestSet', 'requestsForgotten', 'requests', 'idea', 'ideas', 'ideaSay', 'thingSay', 'ideaMove', 'planFor', 'advise', 'workDue', 'workSent', 'nudgeDue', 'nudgeSent', 'taskStart', 'slackRecent', 'slackRead', 'slackSearch', 'slackImage', 'mailSearch', 'mailRead', 'driveSearch', 'driveRead',
  'leadSet', 'leadHand', 'leadOpen',
]);
/** Those that change a list of one project, and where they name it. */
const OF_PROJECT = {todoAdd: 'area', todoDone: 'area', todoDetails: 'area', todoOpen: 'area'};

/** On the command line only, as they run without the server. */
export const OPEN_HERE = new Set(['serviceStatus', 'startPage', 'dataPlan', 'dataApply', 'dataUndo', 'dataLog', 'memory', 'backups', 'offers', 'lesson', 'lessons', 'lessonsWeek', 'prefer', 'preferences', 'undo', 'trust', 'approve']);

/**
 * What another lead is given to read, without the owner's own reasons. It knows only talk of health, so it is a net and no
 * promise: that nothing private gets into an order is up to the main lead, whose guide says so.
 */
export const cleanFor = (lead, value) => {
  const words = text => text.split(/(?<=[.!?])\s+|\n/).map(s => (isPersonsHealth(s) ? `(left out: ${OWNER}'s own)` : s)).join(' ');
  const clean = v => (typeof v === 'string' ? words(v) : Array.isArray(v) ? v.map(clean) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, part]) => [k, clean(part)])) : v);
  return !lead || isMain(lead) ? value : clean(value);
};

export const mainsOnly = (lead, method) => `\`${method}\` is the main lead's, not the ${lead.name} lead chat's. Ask it for what your work needs: \`huskyline tell '{"to":"lead","text":"…"}'\`, and tell ${OWNER} so in one sentence.`;

const FORMER = new Set(['version', 'leads', 'tell']);
export const noLeadNow = 'This chat is no lead chat any more, or the list of leads cannot be read. Its work is the main lead\'s: `huskyline tell \'{"to":"lead","text":"…"}\'`';

const seenBy = (lead, project, areas) => covers(lead, project) || project === 'Huskyline' || areas.some(a => a.name.toLowerCase() === String(project).toLowerCase() && a.repos.length > 0);
/** The start page a lead may ask for: its own, or by name that of a project with code. */
export const readsOf = async (lead, {project}) => {
  if (project === undefined) return {cwd: lead.folder};
  if (!seenBy(lead, project, loadConfig())) throw new Error(outside(lead, `"${project}"`));
  return {project};
};

export const createFocus = ({areas, needs, chats, ideas = async () => [], talks = () => []}) => {
  /** What it may read about: its own, and every project that holds code. Lists without code are the owner's private ones. */
  const sees = (lead, project) => seenBy(lead, project, areas());

  const READ = {
    /** Only its own, as those are what it brings to the owner; another project's when it is named. */
    needs: async (lead, run, {project, ...given}) => {
      if (project !== undefined && !sees(lead, project)) throw new Error(outside(lead, `"${project}"`));
      // Whose questions were settled already is counted over all projects, for the main lead.
      const {reachedHimSettled, ...all} = await run(given);
      const wanted = i => (project === undefined ? covers(lead, i.project) : i.project === project);
      const shown = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, Array.isArray(v) ? v.filter(wanted) : v]));
      return {...shown, count: shown.open.length};
    },
    needSnooze: async (lead, run, given) => {
      const {open, snoozed, ready} = await needs();
      if (!covers(lead, given.project ?? [...open, ...snoozed, ...ready].find(i => i.id === given.id)?.project)) throw new Error(outside(lead, given.project ?? given.id));
      return run(given);
    },
    now: async (lead, run, given) => {
      // What is wrong with the Mac and Huskyline names chats and files of every kind, and is the main lead's to mend.
      const {map, needsOwner, contradictions, machine, problems, ideasWaitForYourAnswer, talksWaitForYourAnswer, ...all} = await run(given);
      const [{open, putOff}, asked] = await Promise.all([needs(), ideas(lead)]);
      const mine = open.filter(i => covers(lead, i.project));
      const away = putOff.filter(p => covers(lead, p.project)).map(p => p.note);
      return {
        ...all, ...(asked.length && {ideasWaitForYourAnswer: asked}), ...(talks(lead).length && {talksWaitForYourAnswer: talks(lead)}), needsOwner: {open: mine.length, items: mine.slice(0, 5).map(i => i.question), ...(away.length && {putOff: away})},
        waiting: all.waiting.filter(w => !w.project || sees(lead, w.project)), tasks: all.tasks.filter(t => sees(lead, t.area)), starting: all.starting.filter(t => sees(lead, t.area)),
        chats: all.chats.filter(c => sees(lead, c.area) || leadAt(c.folder)?.id === lead.id),
      };
    },
    leads: async (lead, run, given) => ({leads: (await run(given)).leads.map(({notes, ...l}) => (l.id === lead.id ? {...l, notes} : l))}),
    todos: async (lead, run, given) => (await run(given)).filter(l => sees(lead, l.area)),
    decisions: async (lead, run, given) => {
      const open = d => d.project === ALL || sees(lead, d.project);
      const found = await run(given);
      if (found.decisions) return {...found, decisions: found.decisions.filter(open)};
      if (!open(found)) throw new Error(outside(lead, given.id));
      return found;
    },
    agents: async (lead, run, given) => {
      const found = await run(given);
      return {...found, agents: cleanFor(lead, found.agents.filter(a => sees(lead, a.project) || a.lead === lead.id))};
    },
    handover: (lead, run, given) => {
      if (given.project !== undefined && !(given.text === undefined ? sees : covers)(lead, given.project)) throw new Error(outside(lead, `"${given.project}"`));
      return run(given);
    },
    read: async (lead, run, given) => {
      const chat = pickChat(await chats(), given.chat);
      const itsLead = leadAt(chat.folder);
      // Another lead's chat holds everything the owner says there.
      if (itsLead ? itsLead.id !== lead.id : !sees(lead, chat.area)) throw new Error('That chat is not for this lead to read. Ask the main lead for what your work needs.');
      return run({...given, chat: chat.id});
    },
  };

  return {
    sees,
    /** `run` does the command itself. `signed` commands want to know who asks. */
    call: async (lead, method, run, {from, ...given}) => {
      if (lead.former && !FORMER.has(method)) throw new Error(noLeadNow);
      if (OPEN.has(method)) return run({...given, from});
      if (Object.hasOwn(READ, method)) return READ[method](lead, request => run({...request, ...(method === 'handover' && {from})}), given);
      if (Object.hasOwn(OF_PROJECT, method)) {
        if (!covers(lead, given[OF_PROJECT[method]])) throw new Error(outside(lead, `The list "${given[OF_PROJECT[method]]}"`));
        return run(given);
      }
      throw new Error(mainsOnly(lead, method));
    },
  };
};
