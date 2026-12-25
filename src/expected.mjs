import {USUAL} from './heavy-needs.mjs';
import {limitOf} from './heavy.mjs';

/**
 * Work that holds a slot of the heavy queue and takes what it took before is expected: a full processor and a large test
 * run are then no problem, only one line on the Machine page. What goes beyond its own measure is told to the lead.
 */

const MINUTE = 60_000;
/** Two runs are never the same, so it is beyond its measure only by this much, and by at least so many GB or minutes. */
const MORE = 1.25;
const MORE_GB = 4;
const LONGER = 1.5;
/** One that has not run before goes by the start value of its kind: what small jobs took here lately says nothing about it. */
const UNMEASURED = 2;
/** Beside other heavy work it gets less of the Mac, and up to this many times the usual is only that. */
const SLOWED = 4;
const LONGER_BY = 15 * MINUTE;
/** What a job is at, by what most of its processor time goes into. */
const STAGES = {build: 'building', test: 'tests', simulator: 'on the phones', emulator: 'on the phones'};

const minutes = ms => Math.max(1, Math.round(ms / MINUTE));
const usualMs = t => (t.need?.measured && t.need.seconds ? t.need.seconds * 1000 : null);

/** How a started job is beyond what it took before: a finding, or null. */
const beyond = (t, at, beside) => {
  const add = (what, text) => ({key: `machine:job:${what}:${t.name}`, urgent: false, text, action: 'Ask whoever runs it whether something is wrong with it'});
  const usual = usualMs(t);
  if (!usual) return t.now?.memory > Math.max(t.need?.memory ?? 0, USUAL[t.kind].memory) * UNMEASURED ? add('memory', `“${t.what}” holds ${t.now.memory} GB, and has not run here before`) : null;
  const running = at - t.startedAt;
  if (t.now && t.now.memory > Math.max(t.need.memory * MORE, t.need.memory + MORE_GB)) return add('memory', `“${t.what}” holds ${t.now.memory} GB; before, it needed ${t.need.memory} GB at most`);
  if (running > (beside ? usual * SLOWED : Math.max(usual * LONGER, usual + LONGER_BY))) return add('time', `“${t.what}” has run for ${minutes(running)} min; before, it took ${minutes(usual)} min at most`);
  return null;
};

/**
 * `within` are the names of the jobs that run as expected, `lines` says so of each, `findings` are those beyond their
 * measure. Servers stay up, so they have no end to measure by and are looked at like any other.
 */
export const expectedWork = (tickets, groups, at) => {
  const running = tickets.filter(t => t.startedAt && t.kind !== 'server');
  const findings = running.flatMap(t => beyond(t, at, running.length > 1) ?? []);
  const fine = running.filter(t => at - t.startedAt <= limitOf(t.kind) && !findings.some(f => f.key.endsWith(`:${t.name}`)));
  const lines = fine.map(t => {
    const busiest = groups.filter(g => g.queued === t.name && STAGES[g.kind]).toSorted((a, b) => b.cpu - a.cpu)[0];
    const stage = t.kind === 'release' && busiest ? `: ${STAGES[busiest.kind]}` : '';
    const usual = usualMs(t);
    const slowed = usual && running.length > 1 && at - t.startedAt > usual * MORE;
    return `${t.what}${stage}, ${minutes(at - t.startedAt)} ${usual ? `of about ${minutes(usual)} min` : 'min so far, its first run here'}, ${slowed ? `slower because ${running.length - 1} other heavy ${running.length === 2 ? 'job runs' : 'jobs run'} beside it` : 'normal'}`;
  });
  return {within: new Set(fine.map(t => t.name)), lines, findings, release: fine.some(t => t.kind === 'release')};
};
