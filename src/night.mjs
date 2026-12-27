import {existsSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {classify} from './advice.mjs';
import {firstSentence} from './agents.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {tapsFor} from './taps.mjs';
import {DATA_DIR, git, HOME, OWNER, SETTINGS} from './util.mjs';

/**
 * The night shift. In the evening the lead proposes two to four jobs that are useful, can be taken back and need nothing
 * from the owner. They switches some off and starts the rest with one tap; without a tap the lead's own rule decides. In the
 * morning each result is a card to keep or drop. Dropping deletes nothing: the branch goes into a drawer.
 */

const HOUR = 3_600_000;
/** The card is there from 8 PM to 2 AM. */
const OPENS = 20;
const CLOSES = 2;
/** Results are shown from 5 AM, and for this many nights. */
const MORNING = 9 * HOUR;
const NIGHTS = 3;
const KEPT_FOR = 14;
const RESULT_STATES = new Set(['review', 'ready', 'done', 'broke']);
/** A Keep is passed on only once it can no longer be taken back in the pane. */
const UNDO = 30_000;
const STARTED_BY = {
  owner: `Night shift job, switched on by ${OWNER}.`,
  lead: `Night shift job, started by the lead's night shift rule; ${OWNER} has not seen it.`,
};
const LANDED = {live: 'Live', next: 'On staging', joined: 'Merged into other work'};
const RULE = 'Only what can be taken back: work on a branch of your own, release nothing, send nothing, spend nothing, delete nothing, and ask them nothing. Begin your final report with "Result: " and one plain sentence about what came out, then the path of one picture or a link if there is one.';

const dayOf = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
/** A night has the date of its evening. */
export const nightOf = at => dayOf(new Date(at - 12 * HOUR));
const eveningOf = night => new Date(`${night}T${OPENS}:00:00`).getTime();

const flat = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
const words = (value, name, most) => {
  const text = flat(value);
  if (!text) throw new Error(`Say "${name}"`);
  if (text.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
  return text;
};

/** What came out, in one sentence, with the picture and the link the report names. */
export const resultOf = (report, why, home = HOME) => {
  const said = flat(report);
  const picture = said.match(/(?:~|\/Users\/|\/Volumes\/)[^\s"'`)\]<>]+\.(?:png|jpe?g|gif|webp)\b/i)?.[0].replace(/^~/, home);
  const link = said.match(/https:\/\/[^\s"'`)\]<>]+[^\s"'`)\]<>.,;:]/)?.[0];
  const told = said.match(/\bResult:\s*(.*)/)?.[1] ?? said;
  return {came: firstSentence(told) || why || 'It left no report.', ...(picture && existsSync(picture) && {picture}), ...(link && {link})};
};

export const createNight = ({jobs, planFor, checkModel, projects, tellLead, folder = DATA_DIR, now = Date.now}) => {
  const file = join(folder, 'night.json');
  let state = null;
  let queue = Promise.resolve();
  /** One change after another, so that none is written over by another. */
  const inTurn = work => {
    const done = queue.then(async () => {
      state ??= await readJsonFile(file, {nights: {}, handled: {}});
      const before = JSON.stringify(state);
      const result = await work();
      const oldest = nightOf(now() - KEPT_FOR * 24 * HOUR);
      for (const night of Object.keys(state.nights)) if (night < oldest) delete state.nights[night];
      for (const [id, one] of Object.entries(state.handled)) if (nightOf(one.at) < oldest) delete state.handled[id];
      if (JSON.stringify(state) !== before) {
        await mkdir(folder, {recursive: true, mode: 0o700});
        await writePrivate(file, state);
      }
      return result;
    });
    queue = done.catch(() => {});
    return done;
  };

  /** Tonight's jobs, as the lead proposes them. Replaces what was not started yet. */
  const propose = ({jobs: asked} = {}) => inTurn(async () => {
    if (!Array.isArray(asked) || asked.length < 1 || asked.length > 4) throw new Error('"jobs" is a list of two to four jobs (one only when there is only one worth doing)');
    const night = nightOf(now());
    if (state.nights[night]?.startedAt) throw new Error("Tonight's jobs have been started already. Order further work as usual, with the priority \"room\"");
    const known = projects();
    const list = [];
    for (const [i, job] of asked.entries()) {
      const project = words(job.project, 'project', 40);
      if (!known.includes(project)) throw new Error(`"project" is one of: ${known.join(', ')}`);
      if (job.share !== undefined && !(job.share >= 1 && job.share <= 100)) throw new Error('"share" is the expected part of the plan, in percent');
      if (job.mac !== undefined && !['light', 'heavy'].includes(job.mac)) throw new Error('"mac" is "light" or "heavy"');
      const seen = classify({title: job.text, text: job.task});
      const secret = job.private || seen.private;
      if (job.model) await checkModel(job.model, secret);
      const picked = job.model ? {model: job.model} : await planFor({kind: job.kind ?? seen.kind, level: job.level, critical: seen.critical, private: secret});
      if (!picked.model) throw new Error(picked.wait);
      list.push({
        key: `j${i + 1}`, text: words(job.text, 'text', 140), project, task: words(job.task, 'task', 4000), model: picked.model,
        ...(job.share !== undefined && {share: Math.round(job.share)}), mac: job.mac ?? 'light',
      });
    }
    state.nights[night] = {...state.nights[night], jobs: list, proposedAt: now()};
    return {night, jobs: list.map(({key, text, model}) => ({key, text, model}))};
  });

  /** Puts the chosen jobs on the work list, from where the lead starts them. */
  const start = ({night, keys, proposed, by = 'lead'} = {}) => inTurn(async () => {
    const tonight = nightOf(now());
    if (night !== undefined && night !== tonight) throw new Error('That card was from another night');
    const record = state.nights[tonight];
    if (!record?.jobs) throw new Error('Nothing is proposed for tonight');
    if (record.startedAt) throw new Error('Tonight is started already');
    // The keys are the same in every proposal, so their tap says which one they were looking at.
    if (by === 'owner' && proposed !== record.proposedAt) throw new Error('The jobs have changed. Look at them again');
    const chosen = record.jobs.filter(j => !keys || keys.includes(j.key));
    if (!chosen.length) throw new Error('Every job is switched off');
    for (const job of chosen) {
      // One that is on the list already stays as it is, when an earlier try broke off halfway.
      job.workId ??= (await jobs.add({what: job.text, project: job.project, priority: 'room', order: {tasks: [{task: `${job.task}\n\n${STARTED_BY[by]} ${RULE}\nModel reason: chosen when the night shift was proposed`, model: job.model}]}})).id;
    }
    record.startedAt = now();
    record.ran = [...(record.ran ?? []), ...chosen.map(j => j.workId)];
    return {started: chosen.length};
  });

  const card = item => {
    return {
      id: item.id, project: item.project, what: item.what, state: item.state,
      ...resultOf(item.words, item.why),
      details: item.words || item.why || '',
      ...(item.branch && item.branch !== 'none' && {branch: item.branch}),
      ...(item.landed && {landed: LANDED[item.landed]}),
    };
  };

  /** The night's work of the last days, whoever started it: what the card started, and what was ordered as night work. */
  const found = async () => {
    const tonight = nightOf(now());
    const all = [];
    for (let back = 0; back < NIGHTS; back++) {
      const night = nightOf(now() - back * 24 * HOUR);
      const since = eveningOf(night);
      // What they asked for during the day is shown as soon as it is there.
      if (night === tonight && now() < since + MORNING && !state.nights[night]?.wanted) continue;
      const ids = [...(state.nights[night]?.ran ?? []), ...(state.nights[night]?.jobs ?? []).flatMap(j => j.workId ?? [])];
      all.push(...(await jobs.results({ids, since, until: since + MORNING + HOUR})));
    }
    return [...new Map(all.map(i => [i.id, i])).values()];
  };

  const view = () => inTurn(async () => {
    const time = now();
    const night = nightOf(time);
    const record = state.nights[night];
    const hour = new Date(time).getHours();
    const open = (hour >= OPENS || hour < CLOSES || record?.wanted) && record?.jobs && !record.startedAt;
    const items = (await found()).filter(i => !state.handled[i.id]);
    return {
      ...(open && {tonight: {night, proposed: record.proposedAt, ...(record.wanted && {title: record.wanted}), jobs: record.jobs.map(({key, text, project, share, mac, model}) => ({key, text, project, mac, plan: /^google/.test(model) ? 'Gemini' : /^xai/.test(model) ? 'Grok' : (SETTINGS.machines ?? []).some(m => model.startsWith(m)) ? 'your own card' : 'Claude', ...(share && {share})}))}}),
      results: items.filter(i => RESULT_STATES.has(i.state)).map(card),
      running: items.filter(i => i.state === 'running' || i.state === 'slot').length,
    };
  });

  const itemOf = async id => {
    const [item] = await jobs.results({ids: [String(id)]});
    if (!item) throw new Error('That is no longer on the work list');
    return item;
  };

  /** Tells the lead what the owner kept. One that nobody heard yet is told at the next tick. */
  const tell = async () => {
    for (const [id, one] of Object.entries(state.handled)) {
      if (one.how !== 'kept' || one.told || now() - one.at < UNDO) continue;
      const sent = await tellLead(`Huskyline night shift. ${OWNER} tapped "Keep" on “${one.what}” (${id}${one.branch ? `, ${one.branch}` : ''}): take it from here by your rules. Information, not a permission to release anything.`, {name: `night-${id}`});
      if (!sent) return;
      one.told = true;
    }
  };

  const keep = ({id}) => inTurn(async () => {
    const item = await itemOf(id);
    state.handled[id] = {how: 'kept', at: now(), what: item.what, ...(item.branch && item.branch !== 'none' && {branch: item.branch})};
    return {kept: true};
  });

  const drop = ({id}) => inTurn(async () => {
    const item = await itemOf(id);
    if (item.state === 'running' || item.state === 'slot') throw new Error('It is still being worked on');
    // Looked at again now: what is on the list may be old, above all for work that is closed.
    const where = await jobs.landing({id});
    const landed = item.landed ?? (where === 'live' || where === 'next' ? where : undefined);
    if (landed) throw new Error(`It has gone out already (${LANDED[landed].toLowerCase()}), so there is nothing to drop`);
    let drawer;
    // Only a task branch this job made itself and nobody else works on is moved. Its folder, with what is not committed, stays.
    if (item.ownBranch && item.repo && item.branch?.startsWith('task/') && (await git(item.repo, ['rev-parse', '--verify', '-q', `refs/heads/${item.branch}`]).then(() => true, () => false))) {
      const taken = (await git(item.repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/drawer'])).split('\n');
      const wanted = `drawer/${item.branch.slice('task/'.length)}`;
      drawer = wanted;
      for (let n = 2; taken.includes(drawer); n++) drawer = `${wanted}-${n}`;
      await git(item.repo, ['branch', '-m', item.branch, drawer]);
    }
    try {
      await jobs.set({id, state: 'dropped', why: `${OWNER} dropped it${drawer ? `; its work is kept on ${drawer}` : ''}`});
    } catch (error) {
      if (drawer) await git(item.repo, ['branch', '-m', drawer, item.branch]);
      throw error;
    }
    state.handled[id] = {how: 'dropped', at: now(), what: item.what, ...(drawer && {drawer, branch: item.branch, repo: item.repo})};
    return {dropped: true, ...(drawer && {drawer})};
  });

  /** Takes back a Keep or a Drop. */
  const back = ({id}) => inTurn(async () => {
    const one = state.handled[id];
    if (!one) return {};
    if (one.how === 'dropped') {
      if (one.drawer) await git(one.repo, ['branch', '-m', one.drawer, one.branch]);
      await jobs.set({id, state: 'open'});
    } else if (one.told) {
      await tellLead(`Huskyline night shift. ${OWNER} took back their "Keep" on “${one.what}” (${id}): leave it as it is until they say.`, {name: `night-back-${id}`});
    }
    delete state.handled[id];
    return {};
  });

  /** The owner's tap on what would be lost: the lead proposes jobs for it, and Today shows them to switch on at any hour. */
  const useUp = ({maker, until} = {}) => inTurn(async () => {
    const name = words(maker, 'maker', 20);
    const sent = await tellLead(`Huskyline, from ${OWNER}'s tap: they want ${name} used before it starts over ${words(until, 'until', 30)}. Propose research or reading jobs for it from their lists with \`huskyline nightPropose\` (no customer data or secrets); Today shows them to them to switch on. Not an approval of anything else.`, {name: 'use-up'});
    if (!sent) throw new Error('The lead chat is not open. Open it, and tap again');
    const night = nightOf(now());
    const {jobs: _, startedAt, ...kept} = state.nights[night] ?? {};
    state.nights[night] = {...kept, wanted: `Jobs for ${name}, if you like`};
    return {asked: true};
  });

  /** Run every few minutes: asks the lead for tonight's jobs once, and passes on what it has not heard. */
  const tick = () => inTurn(async () => {
    const night = nightOf(now());
    const hour = new Date(now()).getHours();
    if (hour >= OPENS && !state.nights[night]?.jobs && !state.nights[night]?.askedAt) {
      const sent = await tellLead(`Huskyline night shift. It is after 8 PM and nothing is proposed for tonight. Propose two to four jobs from ${OWNER}'s lists with \`huskyline nightPropose\` (lead/commands.md); they switch them on in Today. Information, not ${OWNER}'s approval for anything.`, {name: `night-${night}`});
      if (sent) state.nights[night] = {...state.nights[night], askedAt: now()};
    }
    await tell();
  });

  return {propose, start, view, keep, drop, back, useUp, tick};
};

/** The buttons of the card, which only the owner may press. */
export const nightRoutes = (night, folder = DATA_DIR) =>
  tapsFor('/night/', {start: body => night.start({...body, by: 'owner'}), keep: night.keep, drop: night.drop, back: night.back, useup: night.useUp}, folder);
