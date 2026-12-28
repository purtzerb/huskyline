import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {notOnStaging} from './brief.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {runningReleases} from './release.mjs';
import {changes, commitOf, contains, log, movesOf, startOf, tagsOf} from './release-log.mjs';
import {createPlans} from './release-plans.mjs';
import {createSentences} from './release-sentences.mjs';
import {flat, gist, numbersIn, runtimeIn, sorted, unnumbered} from './release-words.mjs';
import {postHogVerdict, sentryVerdict, WATCHED} from './release-watch.mjs';
import {releaseTarget} from './sentry-watch.mjs';
import {appStore, playStore} from './stores.mjs';
import {createTimeline, newer} from './timeline.mjs';
import {DATA_DIR, inBatches, loadConfig, ROOT, run, clockAt} from './util.mjs';
import {clean, listDeploys} from './watch.mjs';

/**
 * The way of every change to the people: built, on staging, live. Read from git, the stores and what the release scripts
 * run; no model is asked, and nothing here can start or stop a release.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FILE = 'train.json';
const FRESH = MINUTE;
/** Older than this, the page waits for a new reading. */
const OLD = 5 * MINUTE;
const ASK_AGAIN = {sentry: 2 * MINUTE, posthog: 5 * MINUTE};
/** Once the hour is over, it is only told on. */
const ASK_LATER = 15 * MINUTE;
const STORES_FRESH = 10 * MINUTE;
const KEPT = 12;
/** What a release script is at, by the programs below it. The first that fits counts. */
const STEPS = [
  [/scripts\/maestro\/run\.sh/, 'Trying it on an iPhone and an Android phone'],
  [/play_upload\.py/, 'Sending it to Google Play'],
  [/\beas(?:-cli\S*)?\s.*\bbuild\b.*--platform|\beas\b.*\bbuild\s+--platform/, 'Building the app'],
  [/\beas(?:-cli\S*)?\s.*\bupdate\s+--channel/, 'Sending the update to the phones'],
  [/sourcemaps|hog error-tracking upload/, 'Finishing: error reports get the new code'],
  [/smoke:routes|smokeRoutes\.ts/, 'Asking every address of the server'],
  [/npm run (?:-s )?(?:journey|seed:world)\b/, 'Walking through staging like a user'],
  [/exam:assistant/, 'Asking the assistant its exam questions'],
  [/\brsync\b.*jobs-worker/, 'Putting it on the server'],
  [/npm run gate\b|scripts\/gate\.sh/, 'Running all tests'],
  [/npm ci\b/, 'Getting its packages'],
];
export const stepOf = (ps, pid, kind) => {
  const rows = [...ps.matchAll(/^\s*(\d+)\s+(\d+)\s+\S+\s+(.*)$/gm)].map(([, id, above, command]) => ({pid: Number(id), ppid: Number(above), command}));
  const its = new Set([pid]);
  for (let before = 0; before !== its.size;) {
    before = its.size;
    for (const r of rows) if (its.has(r.ppid)) its.add(r.pid);
  }
  // Its own words hold what it ships, which may name anything.
  const below = rows.filter(r => r.pid !== pid && its.has(r.pid) && !/scripts\/release\/\w+\.sh/.test(r.command));
  return STEPS.find(([test]) => below.some(r => test.test(r.command)))?.[1] ?? (['deploy', 'promote'].includes(kind) ? 'Waiting for Vercel to build it' : 'Getting ready');
};

const WHAT = {ota: 'App', deploy: 'Website', promote: 'Website', jobs: 'Background jobs', android: 'Android app'};
/** Tried out from end to end, and sent to nobody. */
const REHEARSAL = /\bdry[- ]?run\b|\bpublishes nothing\b|\brehears/i;
/** A production release hands over to the script that checks a deploy, and is still the same one. */
const sameKind = (kind, env) => (kind === 'deploy' && env === 'production' ? 'promote' : kind);
const TAGS = {ota: 'ota', deploy: 'api', promote: 'api', jobs: 'jobs'};
const tagPrefix = (kind, env) => (kind === 'android' ? 'app/android-' : `${TAGS[kind]}/${kind === 'ota' ? env : env === 'production' ? 'prod' : 'staging'}/`);

/** Releases that ended, as one each: a script that hands over to another goes on under the same process. */
export const joined = ended => ended.toSorted((a, b) => a.since - b.since).reduce((all, e) => {
  const pid = e.key.split(':')[1];
  const last = all.at(-1);
  if (last?.pid === pid && e.since - last.at < 2 * MINUTE) last.at = e.at;
  else all.push({pid, kind: e.kind, what: e.what, since: e.since, at: e.at});
  return all;
}, []);

const PHONE = {ios: ['iPhone', 'the App Store', 'ios'], android: ['Android phone', 'Google Play', 'android']};
/**
 * Whether what went out is on the owner's own phone, or what they do to have it. `mine` is the version their phone last reported, which names no
 * update that came over the air: so of such a one it is never said that it is there, only that the phone takes it.
 */
export const yoursOf = (events, area, mine) => {
  const app = area?.stores ? area.branches?.[0] : null;
  const phone = PHONE[mine?.platform];
  const version = phone && mine.version;
  const air = events.findLast(e => app && e.part === app && e.state === 'live');
  if (air) {
    const needs = runtimeIn(air.body);
    if (version && needs && newer(needs, version)) return `Your ${phone[0]} still has version ${version}. Update ${area.name} in ${phone[1]} first.`;
    return `${version ? `Your ${phone[0]} has version ${version}, so it loads this by itself.` : `It loads by itself${needs ? ` on version ${needs}` : ''}.`} To see it now, close ${area.name} fully and open it again, once more if you do not see it yet.`;
  }
  const shops = events.filter(e => e.part.store);
  if (shops.length) {
    const its = shops.find(e => e.part.store === phone?.[2]);
    if (!its) return shops.some(e => e.state === 'live') ? 'Update it in the App Store or in Google Play.' : 'It is not in the stores yet.';
    if (version && !newer(its.version, version)) return `It is on your ${phone[0]} already.`;
    return its.state === 'live' ? `Your ${phone[0]} ${version ? `has version ${version}` : 'may not have it yet'}: update it in ${phone[1]}.` : `Not in ${phone[1]} yet, so not on your ${phone[0]}.`;
  }
  return events.every(e => e.state === 'live') ? 'It is there already. Nothing to do.' : null;
};

const middle = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

/**
 * `ended` gives the releases the routines saw end, `queue` the heavy work that waits, and `tasks` the batches under way.
 */
export const createTrain = ({
  folder = DATA_DIR, areas = loadConfig, tasks = async () => [], ended = async () => [], queue = async () => [], postHogWatch, asks = async () => false, needs = async () => [], approvals = async () => [], requested = async () => [], naming = async () => [], sentences = createSentences({folder}), kamal = async () => [], deployments = listDeploys, ownRepo = ROOT, runningCommit = async () => null,
  phoneOf = () => null,
  processes = () => run('ps', ['-Aww', '-o', 'pid=,ppid=,etime=,command=']), releases = runningReleases, stores = {apple: appStore, play: playStore}, ways, sentry = sentryVerdict, postHog = postHogVerdict, now = Date.now,
} = {}) => {
  const file = join(folder, FILE);
  const planned = createPlans({folder, projects: () => [...areas().map(a => a.name), 'Huskyline'], now,
    projectOf: async release => (await ready(false)).entries.find(e => e.events?.some(v => v.id === release || v.to === release || (/^[0-9a-f]{7,40}$/.test(release) && v.to.startsWith(release))))?.project ?? null,
  });
  const verdicts = new Map();
  const asked = new Map();

  /** The last release and the one before it: {ref, at, heard, before: {ref, at}, message}. Without tags, when the live branch last moved. */
  const lastLive = async (part, area = areas().find(a => a.branches?.includes(part))) => {
    if (part.deploys === 'vercel') {
      // The branch also moves for a deploy that fails.
      const [last, ...older] = (await vercel(area)).filter(d => d.state === 'READY' && d.meta?.githubCommitSha).sort((a, b) => b.createdAt - a.createdAt).map(d => ({ref: d.meta.githubCommitSha, at: d.ready ?? d.createdAt}));
      const before = last && older.find(d => d.ref !== last.ref);
      if (last) return {...last, heard: last.at, ...(before && {before})};
    }
    if (part.tags) {
      const [last, before] = await tagsOf(part.repo, part.tags);
      return last ? {ref: last.name, at: startOf(last), heard: last.at, message: last.message, version: runtimeIn(last.body), ...(before && {before: {ref: before.name, at: before.at}})} : null;
    }
    const [last] = await movesOf(part.repo, part.live, 2);
    if (last) return last;
    const [tip] = await log(part.repo, ['-1', part.live]);
    return tip ? {ref: part.live, at: tip.at, heard: tip.at} : null;
  };

  /** Who uses it, so that the sentences are about what those people notice. */
  const usersOf = repo => areas().find(a => [...(a.branches ?? []), ...(a.workers ?? [])].some(b => b.repo === repo))?.usedBy ?? (repo === ownRepo ? 'the owner of this Mac: it is their own huskyline, with their lists, their AI agents and a pane that shows them' : '');
  const worded = (repo, commits) => sentences.worded(repo, commits, usersOf(repo));

  const kept = (key, fresh, read) => {
    const known = asked.get(key);
    if (known && now() - known.at < fresh) return known.value;
    const value = read();
    asked.set(key, {at: now(), value});
    return value;
  };

  const vercel = area => kept(`${area.name}:vercel`, FRESH, () => deployments(area.watch.vercel));

  /** How it went after the release. Asked again while it is watched, then never. */
  const watched = async (area, part, live) => {
    if (!live || now() - live.heard > DAY) return null;
    if (!part.errors) return {state: 'unseen', text: 'Nobody watches its errors after a release.'};
    const key = `${part.repo}:${live.ref}`;
    const known = verdicts.get(key);
    const later = now() - live.heard > WATCHED + 5 * MINUTE;
    if (known && now() - known.at < (known.later ? ASK_LATER : ASK_AGAIN[part.errors === 'posthog' ? 'posthog' : 'sentry'])) return known.verdict;
    try {
      const given = {at: live.at, heard: live.heard, version: live.version, part: part.errors};
      const verdict = part.errors === 'posthog'
        ? await postHog({...given, settings: {...area.watch.posthog, ignore: area.watch.ignore}}, {began: postHogWatch.began, now: now()})
        : await sentry({...given, settings: area.sentry}, {now: now(), fixing: async id => (await naming(id)).some(w => !w.review && w.state !== 'done')});
      verdicts.set(key, {verdict, at: now(), later});
      return verdict;
    } catch (error) {
      console.error(`Releases: ${part.name} could not be watched: ${clean(error.message)}`);
      if (known?.verdict.state === 'bad') return known.verdict;
      return {state: 'unknown', text: `${known ? `Not checked since ${clockAt(known.at)}; until then there were no new errors.` : 'Not checked yet.'}`};
    }
  };

  const partOf = async (area, part, underWay) => {
    const live = await lastLive(part, area);
    const next = part.worker ? (await tagsOf(part.repo, part.next))[0]?.name : part.next;
    const [brought, staged, built, verdict] = await Promise.all([
      live ? changes(part.repo, live.before?.ref ?? null, live.ref, part.paths).then(list => worded(part.repo, list)) : [],
      next ? log(part.repo, [`${part.worker ? live?.ref ?? next : part.live}..${next}`], part.paths).then(list => worded(part.repo, list)) : [],
      part.worker ? (next ? log(part.repo, [`${next}..${part.source}`], part.paths).then(async list => ({changes: await worded(part.repo, list)})) : {changes: []}) : notOnStaging(part, underWay).then(async found => ({changes: await worded(part.repo, found.changes)})),
      watched(area, part, live),
    ]);
    return {
      name: part.say ?? part.name, liveRef: live?.ref, piles: {staged, built: built.changes},
      live: live && {at: live.at, ...gist(brought), ...(live.message ? {text: flat(live.message)} : {})},
      staging: gist(staged), built: gist(built.changes),
      ...(staged.length && {oldest: staged.at(-1).at}),
      ...(verdict && {watch: verdict}),
      ...(part.back && {back: `${part.back}${live?.before ? ` That was the one from ${new Date(live.before.at).toLocaleDateString('en-US', {month: 'short', day: 'numeric'})}, ${clockAt(live.before.at)}.` : ''}`}),
    };
  };

  const storeOf = async (area, app, name, kind, read) => {
    const [found, tags] = await Promise.all([kept(`${area.name}:${kind}`, STORES_FRESH, read), tagsOf(app.repo, `app/${kind}-`)]);
    const versionOf = t => t.name.match(/-(\d[\d.]*)-/)?.[1];
    const brings = async version => {
      const at = tags.findIndex(t => versionOf(t) === version);
      const before = tags.slice(at + 1).find(t => versionOf(t) !== version);
      return at < 0 || !before ? null : {at: tags[at].at, ...(list => ({...gist(list), groups: sorted(list)}))(await worded(app.repo, await changes(app.repo, before.name, tags[at].name)))};
    };
    const [newest] = tags;
    // Google says on its page only what is live, so what was sent there and is not live yet comes from our own tag.
    const next = found.next ?? (kind === 'android' && newest && newer(versionOf(newest), found.live) ? {version: versionOf(newest), says: 'was sent to Google and is not live yet'} : null);
    return {name, kind, version: found.live, ...(found.since && {since: found.since}), live: found.live && (await brings(found.live)), ...(next && {next: {...next, ...(await brings(next.version))}}), back: 'A version in a store cannot be taken back. A fix goes out as an app update within hours, or as a new version.'};
  };

  /** A part that cannot be read is named, and hides none of the others. */
  const orProblem = (name, work) => work.catch(error => ({name, problem: flat(clean(error.message), 160)}));

  const orStore = (name, kind, work) => orProblem(name, work).then(s => ({kind, ...s}));

  const projects = async () => {
    const underWay = await tasks();
    return Promise.all(areas().filter(a => a.branches?.length).map(async area => {
      const all = [...area.branches, ...(area.workers ?? []).map(w => ({...w, worker: true}))];
      const app = area.branches[0];
      const [parts, shops, path] = await Promise.all([
        inBatches(all, 3, part => orProblem(part.say ?? part.name, partOf(area, part, underWay))),
        Promise.all([
          ...(area.stores?.apple ? [orStore('App Store', 'ios', storeOf(area, app, 'App Store', 'ios', () => stores.apple(area.stores.apple)))] : []),
          ...(area.stores?.play ? [orStore('Google Play', 'android', storeOf(area, app, 'Google Play', 'android', () => stores.play(area.stores.play)))] : []),
        ]),
        ways?.releases(area).catch(error => (console.error(`Releases: ${area.name}: ${clean(error.message)}`), null)),
      ]);
      return {name: area.name, ask: (await asks(area.name)) ? 'It needs your yes first.' : null, parts, stores: shops, ...(path && {path})};
    }));
  };

  const book = () => readJsonFile(file, {runs: []});
  let keeping = Promise.resolve();
  /** Keeps how long each release took, as the routines forget it after a day. Only those that went out: their tag says so. */
  const keep = () => (keeping = keeping.catch(() => {}).then(async () => {
    const data = await book();
    const before = data.runs.length;
    // Slack's word on each deploy is forgotten there after two days.
    const word = JSON.stringify(data.deploys);
    const told = new Map([...(data.deploys ?? []), ...(await kamal())].filter(d => now() - d.at < 36 * DAY).map(d => [d.id, {id: d.id, what: d.what, at: d.at, finished: Boolean(d.finished)}]));
    if (told.size) data.deploys = [...told.values()];
    // One release, one row; rows written twice before go with the next writing.
    data.runs = [...new Map(data.runs.map(r => [`${r.kind}:${r.since}`, r])).values()];
    const all = joined(await ended());
    const apart = areas().flatMap(a => [...(a.branches ?? []), ...(a.workers ?? [])]);
    data.failed = (data.failed ?? []).filter(f => now() - f.at < 8 * DAY);
    const kept = JSON.stringify(data.failed);
    for (const r of all) {
      const env = releaseTarget(r)?.env ?? (r.kind === 'android' ? 'testers' : null);
      // A production deploy is kept as the promotion it is part of, so it is looked for by that name.
      if (!env || data.runs.some(k => k.since === r.since && k.kind === sameKind(r.kind, env))) continue;
      const found = (await Promise.all(apart.map(b => tagsOf(b.repo, tagPrefix(r.kind, env)).then(tags => ({repo: b.repo, tags}), () => ({tags: []})))))
        .find(b => b.tags.some(t => t.at >= r.since && t.at <= r.at + 5 * MINUTE));
      if (found) data.runs.push({kind: sameKind(r.kind, env), env, since: r.since, minutes: Math.round((r.at - r.since) / MINUTE), repo: found.repo});
      else if (env === 'production' && !data.failed.some(f => f.since === r.since)) {
        // Whether it went out after all is seen by its commit, whenever somebody looks.
        const part = apart.find(b => b.tags === tagPrefix(r.kind, env)) ?? (r.kind === 'android' ? apart[0] : null);
        const named = r.what.match(/^([0-9a-f]{7,40})\b/)?.[1] ?? r.what.match(/--(?:sha|ref) (\S+)/)?.[1];
        const commit = part && named && (await commitOf(part.repo, named));
        if (commit) data.failed.push({kind: r.kind, since: r.since, at: r.at, repo: part.repo, commit});
      }
    }
    if (data.runs.length === before && JSON.stringify(data.failed) === kept && JSON.stringify(data.deploys) === word) return data;
    data.runs = Object.values(Object.groupBy(data.runs, r => `${r.kind}:${r.env}`)).flatMap(list => list.toSorted((a, b) => a.since - b.since).slice(-KEPT));
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writePrivate(file, data);
    return data;
  }));

  const named = a => [...(a.branches ?? []), ...(a.workers ?? [])].map(b => ({...b, project: a.name}));
  const going = async () => {
    const list = await releases();
    const waiting = (await queue()).filter(t => t.kind === 'release' && !t.startedAt && !REHEARSAL.test(t.what)).map(t => ({what: flat(t.what, 120), at: t.at, project: projectOf(t.cwd ?? '', t.what)}));
    for (const w of waiting) w.title = (await sentences.statement(w.what, w.project, areas().find(a => a.name === w.project)?.usedBy)) ?? w.what;
    if (!list.length) return {running: [], waiting};
    const [ps, {runs}] = await Promise.all([processes(), keep()]);
    return {waiting, running: await Promise.all(list.map(async r => {
      const env = releaseTarget(r)?.env ?? null;
      const took = runs.filter(k => k.kind === sameKind(r.kind, env) && k.env === env).map(k => k.minutes);
      const sha = r.what.match(/^([0-9a-f]{7,40})\b/)?.[1] ?? r.what.match(/--(?:sha|ref) (\S+)/)?.[1];
      const from = areas().flatMap(named).find(b => b.tags === tagPrefix(r.kind, 'production')) ?? (r.kind === 'android' ? areas().flatMap(named)[0] : undefined);
      const message = r.what.match(/--message (.*?)(?= --[a-z]|$)/)?.[1];
      const brings = message ?? (from && env === 'production' ? await lastLive(from).then(last => log(from.repo, [`${last.ref}..${sha ?? from.live ?? from.source}`], from.paths)).then(list => gist(list).text, () => '') : '');
      return {project: from?.project ?? null, what: WHAT[r.kind], where: env ?? 'testers', step: stepOf(ps, r.pid, r.kind), minutes: r.minutes, ...(took.length && {usual: middle(took)}), ...(brings && {brings: flat(brings)})};
    }))};
  };

  /** What of a waiting release is known: whose it is, by its folder or its words. */
  const projectOf = (cwd, text) => areas().find(a => [...(a.folders ?? []), ...(a.repos ?? [])].some(f => cwd === f || cwd.startsWith(`${f}/`)))?.name ?? areas().find(a => new RegExp(`\\b${a.name}\\b`, 'i').test(text))?.name ?? null;

  const timeline = createTimeline({worded, deployments: vercel, kamal: async () => (await book()).deploys ?? [], now});
  const dayName = day => new Date(`${day}T12:00:00`).toLocaleDateString('en-US', {weekday: 'short', month: 'short', day: 'numeric'});
  const today = () => new Date(now()).toLocaleDateString('en-CA');
  /** The day of a plan, in words. Only what somebody planned: nothing is guessed. */
  const whenOf = ({day, time, earliest}) => {
    if (!day) return null;
    const name = day === today() ? (time >= '18:00' ? 'tonight' : 'today') : dayName(day);
    return `${name}${time ? `, about ${time}` : ''}${earliest ? ' at the earliest' : ''}`;
  };
  /** The repo of a project that has this commit or branch, and what it brings beyond what is live. */
  const insideOf = async (area, ref) => {
    for (const part of area?.branches ?? []) {
      const commit = await commitOf(part.repo, ref);
      // What cannot be read now is not known to be live, and hides nothing.
      const out = commit && (await lastLive(part, area).catch(() => null))?.ref;
      if (commit) return {part, commit, live: Boolean(out) && (await contains(part.repo, out, commit)), list: await changes(part.repo, await commitOf(part.repo, out ?? part.live), commit).then(l => worded(part.repo, l)).catch(() => [])};
    }
    return null;
  };

  /** What goes out next, the first one first: what a lead planned, what waits for a yes or for a store, and the next version. */
  const comingUp = async (list, plans, open) => {
    const out = [];
    const gone = [];
    const tips = new Map();
    const usedNeeds = new Set();
    const holdsOf = (project, more = []) => [...more, ...(project?.ask ? [project.ask] : [])];
    for (const p of plans) {
      const area = areas().find(a => a.name === p.project);
      const project = list.find(l => l.name === p.project);
      const ref = p.commit ?? p.branch;
      const inside = ref ? (await insideOf(area, ref)) ?? (p.tip ? await insideOf(area, p.tip) : null) : null;
      // A branch that never had anything of its own is not started yet.
      if (inside?.live && (p.commit || p.tip)) {
        gone.push(p.id);
        continue;
      }
      if (inside && !inside.live && inside.commit !== p.tip) tips.set(p.id, inside.commit);
      const need = p.need && open.find(n => n.id === p.need);
      if (p.need) usedNeeds.add(p.need);
      const piles = p.next && project ? project.parts.flatMap(x => [...(x.piles?.staged ?? []), ...(x.piles?.built ?? [])]) : null;
      out.push({
        id: p.id, project: p.project, title: p.title, when: whenOf(p), late: Boolean(p.day && p.day < today()), waits: need ? 'waits for your yes' : p.waits ?? null, ...(need && {need: need.id}), next: p.next,
        order: `${p.day ?? '9998'}${p.time ?? '~'}`, inside: sorted(inside?.list ?? piles ?? []), holds: holdsOf(need ? null : project, p.holds),
      });
    }
    for (const n of open.filter(n => n.kind === 'approval' && n.covers?.commit && !usedNeeds.has(n.id))) {
      const area = areas().find(a => a.name === n.project);
      if (!area?.branches) continue;
      const commit = n.covers.commit.match(/\b[0-9a-f]{7,40}\b/)?.[0];
      const inside = commit ? await insideOf(area, commit) : null;
      if (inside?.live) continue;
      const list = sorted(inside?.list ?? []);
      out.push({id: n.id, project: n.project, title: (await sentences.statement(`${n.question} ${n.covers.changes}`, n.project, area.usedBy)) ?? flat(n.question, 160), waits: 'waits for your yes', need: n.id, order: n.due ?? '0', inside: list.length ? list : [{title: 'What it changes', list: [n.covers.changes], more: 0}], tested: unnumbered(n.covers.tested), refs: numbersIn(`${n.covers.commit} ${n.covers.tested}`), holds: [`Risk: ${n.covers.risk}`]});
    }
    for (const project of list) {
      const stores = project.stores.filter(s => s.next);
      for (const s of stores) {
        out.push({
          id: `${project.name}:${s.kind}:${s.next.version}`, project: project.name, title: `Version ${s.next.version} for ${s.kind === 'ios' ? 'iPhone' : 'Android'}${s.next.text ? `: ${s.next.text}` : ''}`, waits: s.next.says, ...(s.next.bad && {bad: true}), order: '1',
          inside: s.next.groups ?? [], holds: [],
        });
      }
      const [staged, built] = ['staged', 'built'].map(k => project.parts.flatMap(x => x.piles?.[k] ?? []));
      const known = gist([...staged, ...built]);
      if (known.list.length && !out.some(o => o.next && o.project === project.name)) {
        const groups = [...sorted(staged).map(g => ({...g, title: `${g.title}, on the test server`})), ...sorted(built).map(g => ({...g, title: `${g.title}, built and not tested there yet`}))];
        out.push({id: `${project.name}:next`, project: project.name, title: `${project.name}'s next version: ${known.text}`, waits: gist(staged).list.length ? 'on the test server, no day is set' : 'built, no day is set', order: '9999', inside: groups, holds: holdsOf(project), next: true});
      }
    }
    await planned.seen(tips);
    if (gone.length) await planned.drop(gone);
    return out.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0)).map(({order, next, ...o}) => o);
  };

  /** Whether a release needs older versions shut out: only the lead can say so, and what it would do to people is counted. */
  const minimumOf = (entry, minimums, path) => {
    const js = e => Number(e?.body?.match(/^js-version: (\d+)$/m)?.[1]) || null;
    const said = entry.events.flatMap(e => [minimums[e.to], minimums[e.id]]).find(Boolean);
    const its = Math.max(...entry.events.map(e => js(e) ?? 0));
    const now_ = (path?.minimum ?? []).map(m => `${m.phone}: ${m.is === 'not known' ? 'the oldest version let in is not known' : `${m.is} is the oldest version let in`}. ${m.says}`);
    if (said === 'none') return ['Older versions may stay: nothing has to be raised for it.'];
    return [said ? `It needs the oldest version let in raised to ${said}.` : `Nobody has said yet whether older versions may stay${its ? ` (its number for the server is ${its})` : ''}.`, ...now_];
  };

  const own = {name: 'Huskyline', repo: ownRepo};
  const starting = runningCommit().catch(() => null);
  let known = null;
  let reading = null;
  const read = async () => {
    const [list, book, {plans, titles, minimums, notes}, open] = await Promise.all([projects(), keep(), planned.read(), needs()]);
    const areaOf = name => areas().find(a => a.name === name);
    const found = await Promise.all(list.map(p => timeline.ofArea(areaOf(p.name), {runs: book.runs, failed: book.failed ?? [], stores: p.stores, titles, notes})));
    const lost = [];
    const mine = await timeline.ofOwn({...own, running: await starting}, titles, notes).catch(error => (lost.push({name: own.name, why: flat(clean(error.message), 160)}), []));
    const entries = [...found.flatMap(f => f.entries), ...mine].sort((a, b) => b.at - a.at);
    // How the newest of each part did stands with the release it went out in.
    for (const p of list) {
      for (const part of p.parts.filter(x => x.watch)) {
        const entry = entries.find(e => e.project === p.name && e.events?.some(v => (v.part.say ?? v.part.name) === part.name && v.to === part.liveRef));
        const worse = ['bad', 'unknown', 'watching', 'unseen', 'fine'];
        if (entry && (!entry.watch || worse.indexOf(part.watch.state) < worse.indexOf(entry.watch.state))) entry.watch = {...part.watch, part: part.name};
      }
    }
    // Of what a newer one has replaced on the phone nothing is left to do.
    const told = new Set();
    for (const e of entries.filter(e => e.events && e.project !== own.name)) {
      const parts = e.events.map(v => v.part.store ?? v.part.name);
      if (parts.every(p => told.has(`${e.project} ${p}`))) continue;
      parts.forEach(p => told.add(`${e.project} ${p}`));
      const yours = yoursOf(e.events, areaOf(e.project), phoneOf(areaOf(e.project)));
      if (yours) e.yours = yours;
    }
    // What went wrong, or could not be looked at, is not among what nobody notices.
    for (const e of entries) if (['bad', 'unknown'].includes(e.watch?.state)) delete e.quiet;
    return {at: now(), projects: list, entries, minimums, coming: await comingUp(list, plans, open), missing: [...found.flatMap(f => f.missing), ...lost]};
  };
  const refresh = () => (reading ??= read().then(all => (known = all), error => {
    if (!known) throw error;
    console.error(`Releases: ${error.message}`);
  }).finally(() => (reading = null)));
  const ready = async fresh => {
    if (!known || fresh || now() - known.at > OLD) await refresh();
    else if (now() - known.at > FRESH) refresh();
    return known;
  };

  return {
    keep,
    /** Has the sentences written that are still missing, once all has been read. */
    say: async () => {
      await ready(false);
      const written = await sentences.write();
      if (written) await refresh();
      return written;
    },
    plan: async (request, lead) => {
      const done = await planned.set(request, lead);
      // The words stand in what was read, so it is read anew for whoever looks next, also after a reading under way.
      await reading;
      if (known) known.at = 0;
      return done;
    },
    looked: ({at}) => planned.looked(at),
    /** How many went out since the owner last looked, of what was read last. Nothing is read for it. */
    news: async () => {
      if (!known) return 0;
      const {seenAt} = await planned.read();
      return seenAt ? known.entries.filter(e => !e.test && !e.quiet && e.at > seenAt).length : 0;
    },
    /** What is running is asked each time; the rest is given as last read, and read again behind that. */
    view: async ({fresh = false} = {}) => {
      const all = await ready(fresh);
      const [{running, waiting}, {notes, seenAt}] = await Promise.all([going(), planned.read()]);
      const days = Object.fromEntries(Object.entries(notes).flatMap(([id, {at, ...note}]) => (id.startsWith(`${own.name}:`) ? [[id.slice(own.name.length + 1), note]] : [])));
      return {
        days, seenAt,
        running, projects: all.projects, readAt: all.at, names: [...all.projects.map(p => p.name), own.name], own: own.name,
        coming: [...waiting.map(w => ({id: `queue:${w.at}`, project: w.project, title: w.title, waits: `${/app update/i.test(w.what) ? 'app update, ' : ''}waits for its turn`, inside: [], holds: running.length ? [`One release at a time: ${running[0].what} goes first.`] : []})), ...all.coming].map(({inside, holds, tested, refs, ...c}) => c),
        entries: all.entries.map(({events, ...e}) => e),
        missing: [...all.missing, ...all.projects.flatMap(p => p.stores.filter(s => s.problem).map(s => ({name: s.name, why: s.problem})))],
      };
    },
    /** All there is to know of one entry. */
    one: async ({id}) => {
      const all = await ready(false);
      const soon = all.coming.find(c => c.id === id);
      if (soon) return {id, inside: soon.inside, holds: soon.holds, tested: soon.tested, refs: soon.refs ?? []};
      if (String(id).startsWith('queue:')) return {id, inside: [], holds: []};
      const entry = all.entries.find(e => e.id === id);
      if (!entry?.events) throw new Error('That release is no longer on the list');
      const area = areas().find(a => a.name === entry.project);
      const project = all.projects.find(p => p.name === entry.project);
      const liveRefs = new Set(project?.parts.map(p => p.liveRef));
      const apps = area?.stores ?? {};
      return {
        id, watch: entry.watch, ...(entry.events.some(e => e.part.tags && e.part === area?.branches?.[0] && area?.stores) && {minimum: minimumOf(entry, all.minimums, project?.path)}),
        ...(await timeline.detail(entry, {
          area, newest: e => liveRefs.has(e.to), ask: project?.ask, asked: (await requested()).filter(r => r.project === entry.project || r.project === 'Misc'), approvals: (await approvals()).filter(n => n.project === entry.project),
          stores: {...(apps.apple && {ios: `https://apps.apple.com/app/id${apps.apple}`}), ...(apps.play && {android: `https://play.google.com/store/apps/details?id=${apps.play}`})},
        })),
      };
    },
  };
};
