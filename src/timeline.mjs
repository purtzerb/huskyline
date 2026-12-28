import {basename} from 'node:path';
import {changes, commitOf, compareLink, contains, movesOf, startOf, tagsOf} from './release-log.mjs';
import {flat, gist, isRollback, numbersIn, unnumbered, runtimeIn, sorted, testsIn} from './release-words.mjs';
import {git} from './util.mjs';

/**
 * Releases as the owner sees them: one entry for each, whatever parts of a project went out with it. An entry is made anew each time
 * from what holds the fact: tags, the stores, Vercel, how a live branch moved, and what Kamal says in Slack.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const BACK = 35 * DAY;
const TESTS_BACK = 7 * DAY;
/** Parts that went out so shortly after each other are one release. */
const TOGETHER = 15 * MINUTE;
/** One that began as soon as the one before had ended belongs to it as well. */
const RIGHT_AFTER = 5 * MINUTE;
/** Huskyline is changed all the time, so its changes are put together by time alone. */
const OWN_GAP = 45 * MINUTE;
const OWN_LONGEST = 3 * HOUR;
/** The Rails deploys take 6 minutes at most. */
const KAMAL_LIMIT = 15 * MINUTE;

const partsOf = version => version.split('.').map(Number);
export const newer = (a, b) => {
  const [x, y] = [partsOf(a), partsOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};
const versionOf = tag => tag.name.match(/-(\d[\d.]*)-/)?.[1];
const nameOf = part => part.say ?? part.name;

/**
 * Puts what went out one after the other into releases. `events` are sorted by time; each has `at`, `since` when its release
 * began, and `version` for one that went to a store.
 */
export const bundled = events => events.reduce((all, e) => {
  const last = all.findLast(b => b.some(o => o.version && o.version === e.version && e.at - o.at < DAY)) ?? all.at(-1);
  const end = last && Math.max(...last.map(o => o.at));
  const fits = last && (last.some(o => o.version && o.version === e.version) || e.at - end <= TOGETHER || (e.since < e.at && Math.abs(e.since - end) <= RIGHT_AFTER));
  if (fits) last.push(e);
  else all.push([e]);
  return all;
}, []);

/**
 * `runs` are the releases whose length is known: [{kind, env, since, minutes}], `failed` those that ended without a tag:
 * [{kind, since, at, repo, commit}]. `deployments(area)` lists those of Vercel, `kamal()` those Slack was told of.
 */
export const createTimeline = ({worded = async (repo, commits) => commits, deployments = async () => [], kamal = async () => [], now = Date.now}) => {
  const fromTags = async (part, runs) => {
    const tags = await tagsOf(part.repo, part.tags);
    return tags.map((t, i) => {
      const run = runs.find(r => r.repo === part.repo && Math.abs(r.since + r.minutes * MINUTE - t.at) < 10 * MINUTE);
      return {part, id: t.name, at: startOf(t), heard: t.at, since: run?.since ?? startOf(t), to: t.name, from: tags[i + 1]?.name ?? null, message: t.message, body: t.body, state: 'live', ...(i && isRollback(tags[i - 1].body) && {state: 'back'})};
    }).filter(e => now() - e.at < BACK);
  };
  /**
   * `list` is what became live one after the other, the newest first. One that is inside the one before it took that back: it
   * brings nothing itself, and all it does not hold was pulled back.
   */
  const withdrawn = async (repo, list) => {
    const out = [...list];
    for (const [i, e] of list.entries()) {
      if (!e.from || e.state !== 'live' || !(await contains(repo, e.from, e.to))) continue;
      out[i] = null;
      for (let j = i + 1; j < list.length && !(await contains(repo, e.to, list[j].to)); j++) if (out[j]?.state === 'live') out[j] = {...out[j], state: 'back'};
    }
    return out.filter(Boolean);
  };
  const fromMoves = async part => {
    const [moves, told] = await Promise.all([movesOf(part.repo, part.live), part.deploys === 'kamal' ? kamal() : []]);
    const list = moves.filter(m => now() - m.at < BACK && m.before && m.before.ref !== m.ref).map(m => {
      const deploy = told.find(d => d.what === basename(part.repo) && d.id.endsWith(m.before.ref));
      // A branch that moved does not say that the server has it: only the word of the deploy does.
      const state = part.deploys !== 'kamal' || deploy?.finished ? 'live' : !deploy ? 'unknown' : now() - deploy.at > KAMAL_LIMIT ? 'failed' : 'going';
      return {part, id: m.ref.slice(0, 12), at: m.at, heard: m.heard, since: m.at, to: m.ref, from: m.before.ref, state};
    });
    // A later deploy that worked brought it along.
    const sure = await Promise.all(list.map(async (e, i) => {
      if (e.state === 'live') return e;
      for (const later of list.slice(0, i)) if (later.state === 'live' && (await contains(part.repo, later.to, e.to))) return {...e, state: 'live'};
      return e;
    }));
    return withdrawn(part.repo, sure);
  };
  const fromVercel = async (area, part) => {
    const all = (await deployments(area)).filter(d => d.meta?.githubCommitSha).sort((a, b) => b.createdAt - a.createdAt);
    if (!all.length) return fromMoves(part);
    const list = await Promise.all(all.map(async (d, i) => {
      const to = d.meta.githubCommitSha;
      const before = all.slice(i + 1).find(o => o.state === 'READY');
      if (d.state === 'READY') return before && {part, id: to.slice(0, 12), at: d.ready ?? d.createdAt, heard: d.ready ?? d.createdAt, since: d.createdAt, to, from: before.meta.githubCommitSha, state: 'live'};
      if (['BUILDING', 'QUEUED', 'INITIALIZING'].includes(d.state)) return {part, id: to.slice(0, 12), at: d.createdAt, heard: d.createdAt, since: d.createdAt, to, from: before?.meta.githubCommitSha ?? null, state: 'going'};
      if (d.state !== 'ERROR') return null;
      // Tried again and gone out since, it is no news.
      const live = all.slice(0, i).find(o => o.state === 'READY');
      return live && (await contains(part.repo, live.meta.githubCommitSha, to)) ? null : {part, id: to.slice(0, 12), at: d.createdAt, heard: d.createdAt, since: d.createdAt, to, from: before?.meta.githubCommitSha ?? null, state: 'failed'};
    }));
    // The same version built twice is one release.
    return (await withdrawn(part.repo, list.filter(e => e && e.from !== e.to))).filter(e => now() - e.at < BACK);
  };
  const fromStore = async (area, kind, store) => {
    const repo = area.branches[0].repo;
    const part = {name: store.name, say: kind === 'ios' ? 'iPhone app' : 'Android app', repo, store: kind, back: store.back};
    const tags = await tagsOf(repo, `app/${kind}-`);
    // Of several builds of one version only the last went to the store.
    const last = tags.filter((t, i) => tags.findIndex(o => versionOf(o) === versionOf(t)) === i);
    return last.map((t, i) => {
      const version = versionOf(t);
      const waits = !store.version ? null : newer(version, store.version);
      return {part, id: t.name, at: t.at, heard: t.at, since: t.at, to: t.name, from: last[i + 1]?.name ?? null, version, ...(version === store.version && store.since > t.at && {out: store.since}), body: t.body, state: waits === null ? 'unknown' : waits ? (store.next?.bad ? 'refused' : 'store') : 'live'};
    }).filter(e => e.from && now() - e.at < BACK);
  };
  const testsOf = async part => {
    const list = part.tests ? (await tagsOf(part.repo, part.tests)).map(t => ({id: t.name, at: startOf(t)})) : part.worker ? [] : (await movesOf(part.repo, part.next, 60)).map(m => ({id: m.ref.slice(0, 12), at: m.at}));
    return list.filter(e => now() - e.at < TESTS_BACK).map(e => ({...e, part, test: true}));
  };

  const commitsOf = events => Promise.all(events.map(e => changes(e.part.repo, e.from, e.to, e.part.paths).then(list => worded(e.part.repo, list)))).then(l => l.flat());

  const stateOf = events => {
    const states = [...new Set(events.map(e => e.state))];
    return ['refused', 'failed', 'going', 'store', 'back', 'unknown', 'merged', 'live'].find(s => states.includes(s));
  };
  /** Each part once, as it stands after the last time it went out in this release. */
  const partList = events => [...new Map(events.toSorted((a, b) => a.at - b.at).map(e => [nameOf(e.part), {name: nameOf(e.part), at: e.at, state: e.state, ...(e.version && {version: e.version})}])).values()];

  const entryOf = async (project, events, titles, notes = {}) => {
    const brought = gist(await commitsOf(events));
    const given = events.map(e => titles[e.id] ?? titles[e.to]).find(Boolean);
    const {at: _, ...note} = events.map(e => notes[e.id] ?? notes[e.to]).find(Boolean) ?? {};
    const message = events.findLast(e => e.message)?.message;
    const version = events.find(e => e.version)?.version;
    // A message may list everything; the first is the title.
    const words = given ?? (message ? flat(message.split(/;\s+/)[0], 140) : flat(brought.text, 140));
    const nothing = !given && !message && !note.notice && !brought.list.length;
    return {
      id: `${project}:${events[0].id}`, project, at: Math.max(Math.min(...events.map(e => e.at)), ...events.map(e => e.out ?? 0)), title: version && !given ? `Version ${version}${words ? `: ${words}` : ''}` : words || `Only smaller things in ${[...new Set(events.map(e => nameOf(e.part)))].join(' and ')}`, more: brought.more, inner: brought.inner, parts: partList(events), state: stateOf(events),
      ...((nothing || (!note.notice && events.every(e => e.part.worker))) && stateOf(events) === 'live' && {quiet: true}), ...note, events,
    };
  };

  /** All of one project, the newest first. */
  const ofArea = async (area, {runs, failed, stores, titles, notes}) => {
    const parts = [...area.branches, ...(area.workers ?? []).map(w => ({...w, worker: true}))];
    const missing = [];
    const orNone = (name, work) => work.catch(error => (missing.push({name, why: flat(error.message, 160)}), []));
    const went = (await Promise.all([
      ...parts.map(p => orNone(nameOf(p), p.tags ? fromTags(p, runs) : p.deploys === 'vercel' ? fromVercel(area, p) : fromMoves(p))),
      ...stores.map(s => (s.problem ? [] : orNone(s.name, fromStore(area, s.kind, s)))),
    ])).flat();
    // A release that ended without its tag is held against what is live now.
    for (const f of failed) {
      const part = parts.find(p => p.repo === f.repo && !p.worker);
      const [newest] = part ? went.filter(e => e.part === part) : [];
      if (!part || (newest && (await contains(part.repo, newest.to, f.commit)))) continue;
      went.push({part, id: `${f.commit.slice(0, 12)}-${f.since}`, at: f.at, heard: f.at, since: f.since, to: f.commit, from: newest?.to ?? null, state: 'failed'});
    }
    const tests = (await Promise.all(parts.map(p => orNone(nameOf(p), testsOf(p))))).flat();
    const byTime = (a, b) => a.at - b.at;
    const entries = await Promise.all(bundled(went.sort(byTime)).map(events => entryOf(area.name, events, titles, notes)));
    const trials = bundled(tests.sort(byTime).map(e => ({...e, since: e.at}))).map(events => ({id: `${area.name}:test:${events[0].id}`, project: area.name, at: events.at(-1).at, test: true, parts: [...new Set(events.map(e => nameOf(e.part)))].map(name => ({name}))}));
    return {entries: [...entries, ...trials], missing};
  };

  /** Huskyline itself: what was merged into the branch it runs from. `running` is the commit its server was started with. */
  const ofOwn = async ({name, repo, running}, titles, notes) => {
    const branch = 'master';
    const merged = (await git(repo, ['log', '--first-parent', '--since=21 days ago', '--format=%H%x1f%ct%x1f%P', branch])).split('\n').filter(Boolean).map(l => l.split('\x1f')).map(([id, at, above]) => ({id, at: Number(at) * 1000, before: above.split(' ')[0]})).filter(m => m.before).reverse();
    const groups = merged.reduce((all, m) => {
      const last = all.at(-1);
      if (last && m.at - last.at(-1).at <= OWN_GAP && m.at - last[0].at <= OWN_LONGEST) last.push(m);
      else all.push([m]);
      return all;
    }, []);
    const part = {name, repo};
    return Promise.all(groups.map(async g => entryOf(name, [{part, id: g[0].id.slice(0, 12), at: g.at(-1).at, heard: g.at(-1).at, since: g[0].at, to: g.at(-1).id, from: g[0].before, state: !running || (await contains(repo, running, g.at(-1).id)) ? 'live' : 'merged'}], titles, notes)));
  };

  /** All there is to know of one entry, without how it did since. `newest(part)` says whether nothing newer of it is live. */
  const detail = async (entry, {area, newest = () => true, asked = [], approvals = [], ask, stores = {}}) => {
    const {events} = entry;
    const commits = await commitsOf(events);
    const live = events.filter(e => e.state !== 'failed');
    const said = events.flatMap(e => e.message?.split(/;\s+/) ?? []);
    // Its request, by the work that was done for it.
    const requests = new Map();
    for (const r of asked) {
      if (requests.has(r.id)) continue;
      for (const e of live) {
        if (e.part.repo !== r.repo || !(await contains(r.repo, e.to, r.commit))) continue;
        if (!(e.from && (await contains(r.repo, e.from, r.commit)))) requests.set(r.id, {id: r.id, title: r.title});
        break;
      }
    }
    const yes = approvals.filter(n => n.answer?.choice === 'Yes' && n.covers?.commit && events.some(e => [e.to, ...commits.map(c => c.id)].some(id => id.length > 7 && n.covers.commit.includes(id.slice(0, 7)))));
    const runtime = events.map(e => runtimeIn(e.body)).find(Boolean);
    const links = [
      ...events.filter(e => e.part.store && stores[e.part.store]).map(e => ({text: e.part.store === 'ios' ? 'App Store' : 'Google Play', url: stores[e.part.store]})),
      ...(area?.sentry && events.some(e => e.part.errors || e.part.store) ? [{text: 'Its errors', url: `https://${area.sentry.org}.sentry.io/issues/`}] : []),
      ...(await Promise.all(events.map(async e => ({text: events.length > 1 ? `Code, ${nameOf(e.part)}` : 'Code', url: await compareLink(e.part.repo, e.from, e.to)})))).filter(l => l.url),
    ];
    return {
      changed: sorted(commits).some(g => !g.inner) || !said.length ? sorted(commits) : [ {title: 'Changed', list: said.map(s => flat(s)), more: 0}, ...sorted(commits)],
      parts: entry.parts,
      tests: [...events.flatMap(e => testsIn(e.body).map(t => ({...t, text: unnumbered(t.text), ...(events.length > 1 && {part: nameOf(e.part)})}))), ...yes.filter(n => n.covers.tested).map(n => ({text: unnumbered(n.covers.tested)}))],
      requests: [...requests.values()],
      ...(runtime && {old: `It reaches phones with version ${runtime} or newer from the store. Older ones stay as they are until they are updated there.`}),
      back: live.flatMap(e => (!e.part.back ? [] : [{part: nameOf(e.part), text: e.part.store ? e.part.back : newest(e) ? e.part.back : 'Something newer has gone out since, so the newest would be taken back first.'}])),
      ...(ask && {ask}),
      links, refs: [...new Set([...events.map(e => (e.part.tags || e.part.store ? e.to : `${basename(e.part.repo)} ${e.to.slice(0, 8)}`)), ...events.flatMap(e => testsIn(e.body).flatMap(t => numbersIn(t.text))), ...yes.flatMap(n => numbersIn(n.covers.tested))])],
    };
  };

  return {ofArea, ofOwn, detail, commitOf};
};
