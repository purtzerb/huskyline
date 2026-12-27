import {lastShipped} from './brief.mjs';
import {NAMES} from './release.mjs';
import {plainLine} from './then.mjs';
import {git} from './util.mjs';
import {isOpen} from './todos.mjs';

/**
 * What an hourly picture is made of. Only how things stand in Huskyline's own words and lists: nothing out of mail, chats or
 * the memory, no names of chats, and of what somebody else wrote only that it is there.
 */

const HOUR = 3_600_000;
/** What ended is told in the pictures right after it, and need not be said again every hour. */
const LATELY = 2 * HOUR;
const day = at => at && new Date(at).toISOString();

export const thenParts = ({jobs, needs, todos, areas, releases, queue, machine, routines, agents, errors, now = Date.now}) => ({
  // Why something waits, and what an agent is at, can quote anybody. The result is what the lead closed it with.
  work: async () => (await jobs.items()).filter(i => !['done', 'dropped'].includes(i.state) || now() - i.since < LATELY).map(i => ({
    id: i.id, project: i.project, what: plainLine(i.what), state: i.state, ...(i.result && {result: plainLine(i.result)}), priority: i.priority, ...(i.agent && {agent: i.agent}), ...(i.branch && {branch: i.branch, commit: i.commit}),
    ...(i.waitsFor && {waitsFor: i.waitsFor}), since: day(i.since),
  })),
  needs: async () => {
    const {open, checking = [], snoozed, doing = [], doneToday = [], history, rejected} = await needs.list();
    const row = state => i => ({id: i.id, project: i.project, kind: i.kind, ...(i.fromMessage ? {fromMessage: true} : {question: plainLine(i.question)}), state, urgency: i.urgency});
    const lately = list => list.filter(i => now() - i.updatedAt < LATELY);
    return [
      ...open.map(row('open')), ...snoozed.map(row('later')), ...doing.map(i => row(i.stand.state === 'word' ? 'yes on the page' : 'with the lead')(i)), ...checking.map(row('with the lead')),
      // Only which of the offered answers they chose, never their words.
      ...lately([...doneToday, ...history, ...rejected]).map(i => ({...row(i.closed ? 'closed' : 'answered')(i), ...(!i.fromMessage && i.answer?.choice && {choice: plainLine(i.answer.choice)})})),
    ];
  },
  todos: async () => (await todos()).map(l => ({
    area: l.area, open: l.items.filter(isOpen).length, done: l.items.filter(i => i.done).length, ...(l.problem && {problem: true}),
    items: l.items.filter(isOpen).map(i => ({...(i.number && {number: i.number}), ...(i.fromMessage ? {fromMessage: true} : {text: plainLine(i.text)})})),
  })),
  live: async () => {
    const tip = (repo, ref) => git(repo, ['rev-parse', '--short', ref]).then(t => t.trim(), () => null);
    const [running, waiting, projects] = await Promise.all([releases(), queue(), Promise.all(areas().filter(a => a.branches?.length).map(async a => ({
      project: a.name,
      repos: await Promise.all(a.branches.map(async b => ({name: b.name, live: await tip(b.repo, b.live), next: await tip(b.repo, b.next)}))),
      shipped: (await Promise.all([...new Set(a.branches.map(b => b.repo))].map(r => lastShipped(r).catch(() => [])))).flat().map(s => ({what: s.what, tag: s.tag, at: day(s.at)})),
    })))]);
    return {projects, releasing: running.map(r => ({what: NAMES[r.kind], minutes: r.minutes})), waiting: waiting.filter(t => t.kind === 'release' && !t.startedAt).map(t => plainLine(t.what))};
  },
  machine: async () => {
    // The findings say so themselves when the Mac is not being measured.
    const [findings, {now: figures}, queued] = await Promise.all([machine.findings(), machine.view(), queue()]);
    return {...figures, problems: findings.length, urgent: findings.filter(f => f.urgent).length, heavy: {running: queued.filter(t => t.startedAt).length, waiting: queued.filter(t => !t.startedAt).length}};
  },
  limits: async () => (await machine.view()).limits.map(l => ({name: l.name, used: l.used, resetsAt: day(l.resetsAt)})),
  routines: async () => (await routines.view()).routines.map(r => ({
    name: plainLine(r.name), on: r.on,
    // What it found quotes chats, alerts and errors.
    ...(r.lastRun && {ran: day(r.lastRun.at), ok: r.lastRun.ok}),
  })),
  agents: async () => (await agents.list({all: true})).agents.filter(a => a.kind !== 'lead' && a.kind !== 'job' && (['working', 'asked', 'waiting', 'reviewing'].includes(a.state) || now() - a.lastAt < LATELY))
    // A batch is named after its todo, which may be somebody else's words.
    .map(a => ({...(a.kind === 'batch' ? {batch: true} : {name: a.ref ?? a.name}), project: a.project, state: a.state, ...(a.stuck && {stuck: true}), ...(a.model && {model: a.model})})),
  errors: async () => (await errors()).map(s => ({project: s.area, what: s.what, ...(s.failed ? {notChecked: true} : {count: s.items.length})})),
});
