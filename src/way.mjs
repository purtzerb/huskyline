import {basename} from 'node:path';
import {ACTIVE_DAYS, switchesIn, within} from './evidence.mjs';
import {holds} from './held-in.mjs';
import {createGraphs} from './repo-graph.mjs';
import {tagsOf} from './release-log.mjs';
import {INNER, KINDS, runtimeIn} from './release-words.mjs';
import {newer} from './timeline.mjs';
import {clockAt, git as run, inBatches} from './util.mjs';

/**
 * How far something really is on its way to people, place by place: server, app update, stores, switches. Read from git and from what
 * `evidence.mjs` holds, never from what somebody wrote. Whatever could not be read is said, and never stands as live.
 */

/** One word for each state, on every page. What each means stands in `tern/about.json`, for everybody. */
export const WAYS = {built: 'Built, not out yet', off: 'Out, switched off', out: 'Out, nobody seen with it yet', some: 'Live for some', everyone: 'Live for everyone', unknown: 'Not checked', none: 'No releases are known here'};
/** The furthest behind counts for things that belong together. */
export const LEAST = ['unknown', 'none', 'built', 'off', 'out', 'some', 'everyone'];
/** From this share on it is everyone, on each kind of phone by itself: a few are never updated. */
const EVERYONE = 0.9;
const PHONES = {ios: 'iPhone', android: 'Android'};
const STORES = {ios: ['App Store', 'apple'], android: ['Google Play', 'play']};
export const PLACES = ['server', 'iphone', 'android', 'jobs'];
const FRESH = 60_000;
/** So many programs at once. Starting one holds up this whole server for a moment, on a busy Mac for a long one. */
const AT_ONCE = 3;
let going = 0;
const line = [];
/** One after the other, so that whoever asks this server something in between is answered. */
const inLine = async work => {
  if (going >= AT_ONCE) await new Promise(go => line.push(go));
  else going++;
  try {
    return await work();
  } finally {
    const next = line.shift();
    if (next) next();
    else going--;
  }
};
const git = (...args) => inLine(() => run(...args));

export const clock = (at, now = Date.now()) => {
  const time = clockAt(at);
  return new Date(at).toDateString() === new Date(now).toDateString() ? time : `${new Date(at).toLocaleDateString('en-US', {month: 'short', day: 'numeric'})}, ${time}`;
};
const dayOf = at => new Date(at).toLocaleDateString('en-US', {month: 'short', day: 'numeric'});
const list = parts => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
const plainKey = key => key.replace(/^v\d+_/, '').replaceAll('_', ' ');
const versionOf = tag => tag.name.match(/-(\d[\d.]*)-/)?.[1];
const sum = counts => Object.values(counts ?? {}).reduce((a, b) => a + b, 0);
const sorted = versions => [...new Set(versions)].sort((a, b) => (newer(a, b) ? 1 : -1));
const unchecked = (found, now) => (found.at ? `not checked since ${clock(found.at, now)}` : 'not checked yet');
const upper = text => text.charAt(0).toUpperCase() + text.slice(1);

/** `own` is {name, repo} of this program itself, and `running` gives the commit it was started at. */
export const createWays = ({areas, evidence, own = {}, running = async () => null, now = Date.now, kept: onDisk = new Map()}) => {
  // What git says of a commit never changes, except in which tags it is.
  const kept = new Map();
  const once = (key, read, fresh = Infinity) => {
    const before = kept.get(key);
    if (before && (fresh === Infinity || within(before.at, fresh, now()))) return before.value;
    const value = read();
    kept.set(key, {at: now(), value});
    value.catch(() => kept.delete(key));
    if (kept.size > 5000) kept.delete(kept.keys().next().value);
    return value;
  };
  /** The same for what never changes any more: it is kept for the next start as well. */
  const forGood = async (key, read) => {
    if (onDisk.has(key)) return onDisk.get(key);
    const value = await once(key, read);
    if (value !== null) onDisk.set(key, value);
    return value;
  };
  const tags = (repo, prefix) => once(`tags ${repo} ${prefix}`, () => tagsOf(repo, prefix), FRESH);
  const graph = createGraphs({git, now, fresh: FRESH});
  const list_ = async (repo, args) => (await git(repo, ['log', ...args])).split('\x1e').map(l => l.trim()).filter(Boolean).map(l => l.split('\x1f'));
  /** Whether a later commit took these back, and none brought them again. */
  const undone = async (repo, code, id) => {
    const g = await graph(repo);
    if (!g.reverts.length) return false;
    const which = code.made?.length ? code.made : [code.commit];
    const own_ = which.every(c => g.commits.has(c)) ? which.map(c => g.commits.get(c)) : await once(`subjects ${repo} ${which}`, () => list_(repo, ['--no-walk', '--format=%H%x1f%s%x1e', ...which]).then(l => l.map(([id_, subject]) => ({id: id_, subject}))));
    const takes = (list, c) => list.find(b => b.words.includes(`This reverts commit ${c.id}`) || b.subject === `Revert "${c.subject}"`);
    if (!own_.some(c => takes(g.reverts, c))) return false;
    // Somewhere it was: whether here as well says the way from it to this release.
    const [there, before] = await Promise.all([g.up(id), g.up(code.commit)]);
    const here = g.reverts.filter(b => there.has(b.id) && !before.has(b.id));
    return own_.some(c => {
      const back = takes(here, c);
      return back && !takes(here, back);
    });
  };
  /** Whether a release holds a piece of work: itself, or the same changes under other numbers, and not taken back since. */
  const has = async (repo, tag, code) => {
    // Nothing is in a release that is older than it.
    if (tag.at < code.wrote) return false;
    const g = await graph(repo);
    const there = await g.up(tag.id);
    const alone = () => {
      const its = g.commits.get(code.commit);
      return Boolean(its) && [...there].some(id => {
        const c = g.commits.get(id);
        return c && c.at === its.at && c.subject === its.subject && c.parents.length < 2;
      });
    };
    return (there.has(code.commit) || (code.only ? alone() : await inLine(() => holds(repo, code.commit, tag.id, {inside: false})))) && !(await undone(repo, code, tag.id));
  };
  /**
   * Whether the newest of these releases has it, and since when without a break: {at} or {was}, which says that an older one had it. `releases` come
   * the newest first.
   */
  const runOf = async (repo, releases, code) => {
    if (!releases.length) return {};
    if (!(await has(repo, releases[0], code))) {
      for (const t of releases.slice(1, 12)) if (await has(repo, t, code)) return {was: true};
      return {};
    }
    let [low, high] = [0, releases.length - 1];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (await has(repo, releases[middle], code)) low = middle;
      else high = middle - 1;
    }
    return {at: releases[low].at, first: releases[low].id};
  };
  /** Whether a branch has it, also as one commit or under other numbers. */
  const joined = async (repo, ref, code) => {
    const g = await graph(repo);
    const id = g.refs.get(`refs/heads/${ref}`) ?? g.refs.get(`refs/remotes/${ref}`) ?? g.full(ref) ?? (await git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])).trim();
    return (await inside(repo, code.commit, id)) && !(await undone(repo, code, id));
  };
  /** Whether everything of a commit is in another one, however it got there. */
  const inside = async (repo, tip, id) => (await (await graph(repo)).up(id)).has(tip) || inLine(() => holds(repo, tip, id, {inside: false}));

  /** The same for the work list, which may name a branch that is not there. */
  const isIn = async ([repo, tip, ref]) => {
    const g = await graph(repo);
    const id = g.refs.get(`refs/heads/${ref}`) ?? g.refs.get(`refs/remotes/${ref}`) ?? g.full(ref);
    return id ? inside(repo, tip, id) : inLine(() => holds(repo, tip, ref));
  };

  /** The commits made on a branch, and not merely joined into it: its own history knows, as long as the branch is there. */
  const madeOn = async (repo, branch, commit) => once(`made ${repo} ${branch} ${commit}`, async () => {
    const past = branch ? await git(repo, ['reflog', 'show', '--format=%H %gs', `refs/heads/${branch}`]).catch(() => '') : '';
    return [...new Set(past.split('\n').filter(l => /^\w+ commit(?! \(merge\))/.test(l)).map(l => l.split(' ')[0]))].slice(0, 200);
  });

  const partsOf = area => [...(area.branches ?? []).map((b, i) => ({...b, app: i === 0 && Boolean(area.stores)})), ...(area.workers ?? []).map(w => ({...w, worker: true}))];

  /**
   * What a piece of work changed itself, as {files, keys, at, made}: `keys` are the switches it brings or asks for, `at` when it began. A switch its branch is named
   * after counts before those it only mentions. Which commits were made on its branch, and
   * not merely joined into it, is in the branch's own history. Once that is gone: all on its line since the release before it went out, which may be
   * more than its own, and never less.
   */
  const touched = async (area, part, {commit, branch, known, only}) => {
    const there = (await graph(part.repo)).commits.has(commit) || (await once(`object ${part.repo} ${commit}`, () => git(part.repo, ['cat-file', '-e', `${commit}^{commit}`]).then(() => true, () => false)));
    return there ? forGood(`touched ${part.repo} ${commit} ${only ? 'alone' : branch}`, () => changed(area, part, {commit, branch, only})) : {files: [], keys: known?.keys ?? [], at: known?.at ?? 0, made: []};
  };
  const changed = async (area, part, {commit, branch, only}) => {
    const made = only ? [commit] : await madeOn(part.repo, branch, commit);
    let which = ['--no-walk', ...made];
    if (!made.length) {
      const all = part.tags ? await tags(part.repo, part.tags) : [];
      const g = await graph(part.repo);
      const holders = await Promise.all(all.map(async t => (await g.up(t.id)).has(commit)));
      const from = all[holders.lastIndexOf(true) + 1]?.name;
      which = ['--first-parent', '--no-merges', '-200', ...(from ? [`${from}..${commit}`] : ['-1', commit])];
    }
    const files = (await git(part.repo, ['log', '--format=', '--name-only', ...which])).split('\n').filter(Boolean);
    const {file, repo} = area.switches ?? {};
    const names = file ? [...switchesIn(await git(part.repo, ['show', `${commit}:${file}`]).catch(() => '')).keys()] : [];
    const at = Number((await git(part.repo, ['log', '--format=%ct', ...which])).trim().split('\n').at(-1)) * 1000;
    if (!names.length) return {files, keys: [], at, made};
    // Only one repo says what switches there are. In the others that file is a copy, which brings everybody's.
    const aside = ['**/*test*', '**/*test*/**', '**/*.md', 'scripts/**', ...(basename(part.repo) === repo ? [] : [file])].map(f => `:(exclude,glob)${f}`);
    const diff = await git(part.repo, ['log', '--format=', '-p', '--unified=0', '-G', `(${names.join('|')})`, ...which, '--', '.', ...aside]);
    const word = new RegExp(`(?:^\\s*|["'\`.])(${names.join('|')})\\b`, 'g');
    const more = new Map();
    for (const line of diff.split('\n')) {
      if (!/^[+-](?![+-])\s*(?!\/\/|\*|\/\*)/.test(line)) continue;
      for (const [, key] of line.slice(1).matchAll(word)) more.set(key, (more.get(key) ?? 0) + (line[0] === '+' ? 1 : -1));
    }
    const keys = [...more].filter(([, n]) => n > 0).map(([key]) => key);
    const its = keys.filter(k => plainKey(k).split(' ').every(w => (branch ?? '').split(/[/_-]/).includes(w)));
    return {files, keys: its.length ? its : keys, at, made};
  };

  /**
   * The commit of a piece of work, also when only the name of its branch is known and that was joined and removed. `known` is what was found the last
   * time: the commit, and `as`, the release it first went out in, which stands for it once git has thrown it away.
   */
  const commitOf = async ({commit, branch, repo, known}) => {
    const repos = repo ? [repo] : [...areas().flatMap(a => [...partsOf(a).map(p => p.repo), ...(a.repos ?? [])]), ...(own.repo ? [own.repo] : [])];
    const there = async (r, ref) => {
      if (!ref) return '';
      const g = await graph(r).catch(() => null);
      if (!g) return '';
      if (ref.startsWith('refs/')) return g.refs.get(ref) ?? '';
      return g.full(ref) ?? once(`there ${r} ${ref}`, () => git(r, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).then(t => t.trim(), () => ''), FRESH * 30);
    };
    for (const r of new Set(repos)) {
      const merged = async () => (await graph(r).catch(() => null))?.merges.find(m => m.words.includes(branch))?.parents[1] ?? '';
      const found = commit ? await there(r, commit) : branch && ((await there(r, `refs/heads/${branch}`)) || (await merged()));
      const id = found || (known?.repo === r && ((await there(r, known.commit)) || (await there(r, known.as))));
      if (id) return {repo: r, commit: id, branch, known, wrote: ((await graph(r)).commits.get(id)?.at ?? Number(await once(`wrote ${r} ${id}`, () => git(r, ['log', '-1', '--format=%at', id])))) * 1000};
    }
    return null;
  };

  /** The store builds of each app version, and which updates it takes: only those made for it. */
  const buildsOf = (area, repo, platform) => once(`builds ${repo} ${platform} ${area.name}`, async () => {
    const all = await inBatches(await tags(repo, `app/${platform}-`), 4, async t => {
      const its = await forGood(`runtime ${repo} ${t.id}`, () => git(repo, ['show', `${t.name}:app.json`]).then(j => JSON.parse(j).expo?.runtimeVersion, () => null));
      return {...t, version: versionOf(t), runtime: typeof its === 'string' ? its : versionOf(t)};
    });
    return Map.groupBy(all, t => t.version);
  }, FRESH);

  /**
   * Which app versions of one phone have all of these commits, and since when. What a phone runs is the newest update made for its version, or the
   * store build itself when that is newer.
   */
  const inApp = async (area, part, platform, codes) => {
    const [builds, updates] = await Promise.all([buildsOf(area, part.repo, platform), tags(part.repo, part.tags)]);
    const mine = updates.filter(t => !/^update: \w+/m.test(t.body) || new RegExp(`^update: ${platform}\\b`, 'm').test(t.body)).map(t => ({...t, runtime: runtimeIn(t.body) ?? ''}));
    const people = Object.keys(evidence.get(area, 'people')?.value?.[platform] ?? {});
    const live = evidence.get(area, STORES[platform][1])?.value?.live;
    const known = [...new Set([...builds.keys(), ...mine.map(t => t.runtime), ...people, live])].filter(Boolean);
    const found = await inBatches(known, 4, async version => {
      const [build] = builds.get(version) ?? [];
      const its = mine.filter(t => t.runtime === (build?.runtime ?? version) || !t.runtime);
      const air = its.length > 0 && (!build || its[0].at > build.at);
      if (!air && !build) return null;
      const runs = await Promise.all(codes.map(c => runOf(part.repo, air ? its.filter(t => !build || t.at > build.at) : [build], c)));
      return {version, air, runs, in: runs.every(x => x.at), was: runs.some(x => x.was)};
    });
    const with_ = found.filter(f => f?.in);
    const airs = with_.filter(f => f.air).flatMap(f => f.runs.map(x => x.at));
    return {
      versions: sorted(with_.map(f => f.version)), has: version => with_.some(f => f.version === version), at: airs.length ? Math.max(...airs) : null, none: !known.some(v => builds.has(v)) && !mine.length,
      part: found.some(f => f?.runs.some(x => x.at)), was: found.some(f => f?.was), first: with_.flatMap(f => f.runs)[0]?.first,
    };
  };

  /** How many of the active people have one of these versions. */
  const reach = (area, by) => {
    const found = evidence.get(area, 'people');
    if (!found?.counts) return found ? {counts: false, text: `How many people have it was ${unchecked(found, now())}`} : null;
    const per = Object.entries(by).map(([platform, has]) => {
      const its = found.value[platform] ?? {};
      return {platform, have: sum(Object.fromEntries(Object.entries(its).filter(([v]) => v && has(v)))), all: sum(its)};
    });
    return {counts: true, per, have: per.reduce((n, p) => n + p.have, 0), all: per.reduce((n, p) => n + p.all, 0)};
  };
  const versionsText = (area, platform, versions) => {
    const live = evidence.get(area, STORES[platform][1])?.value?.live;
    const last = versions.at(-1);
    return versions.length === 1 ? `version ${last}${live && newer(last, live) ? ', which is not in the store yet' : ''}` : `versions ${list(versions)}`;
  };

  /** Where a version stands in a store, step by step, for the version this needs. */
  const storeStep = (area, platform, needs) => {
    const [name, kind] = STORES[platform];
    const found = evidence.get(area, kind);
    if (!found) return null;
    if (!found.counts) return {place: name, state: 'unknown', text: upper(unchecked(found, now()))};
    const {live, since, phased, next, everyone} = found.value;
    const ways = [];
    if (live) ways.push(`${live} is out${since ? ` since ${kind === 'play' ? dayOf(since) : clock(since, now())}` : ''}${phased ? `, for a part of the people so far (${phased})` : everyone ? ', for everybody' : '. Whether for everybody is not known'}`);
    if (next) ways.push(`${next.version} ${next.says}${next.uploaded ? `; uploaded ${clock(next.uploaded, now())}` : ''}${next.submitted ? `; sent in ${clock(next.submitted, now())}` : ''}`);
    const out = !needs || (live && !newer(needs, live));
    return {place: name, state: next?.bad && !out ? 'bad' : out ? 'done' : 'wait', text: ways.join('. ') || 'Nothing yet'};
  };

  const minimumStep = area => {
    const found = evidence.get(area, 'minimum');
    if (!found) return null;
    if (!found.counts) return {place: 'Oldest version let in', state: 'unknown', text: found.at ? upper(unchecked(found, now())) : 'Not known: the live server was not asked yet'};
    const {ios, android} = found.value;
    return {place: 'Oldest version let in', state: 'done', text: ios === android ? `${ios} on both phones` : `iPhone ${ios}, Android ${android}`};
  };

  const NONE = 'No releases are known here';
  /** Where pieces of work stand in one part that is no app: {out, step}, or `none` when nothing says what goes out there. */
  const inPart = async (part, commits) => {
    const name = part.say ?? part.name;
    if (!part.tags) {
      const out = (await Promise.all(commits.map(c => joined(part.repo, part.live, c)))).every(Boolean);
      const next = !out && part.next && (await Promise.all(commits.map(c => joined(part.repo, part.next, c)))).every(Boolean);
      return {out, step: {place: name, state: out ? 'done' : 'wait', text: out ? 'On the live branch' : next ? 'On the test server' : 'Built, not on the test server yet'}};
    }
    const all = await tags(part.repo, part.tags);
    if (!all.length) return {out: false, none: true, step: {place: name, state: 'unknown', text: NONE}};
    const each = await Promise.all(commits.map(c => runOf(part.repo, all, c)));
    if (each.every(x => x.at)) {
      const at = Math.max(...each.map(x => x.at));
      return {out: true, at, first: each[0].first, step: {place: name, state: 'done', at, text: `Out since ${clock(at, now())}`}};
    }
    if (each.some(x => x.was)) return {out: false, step: {place: name, state: 'bad', text: 'It was out, and was taken back'}};
    const tests = part.tests ? await tags(part.repo, part.tests) : [];
    const staged = await Promise.all(commits.map(c => runOf(part.repo, tests, c)));
    const on = staged.every(x => x.at) ? Math.max(...staged.map(x => x.at)) : null;
    return {out: false, step: {place: name, state: 'wait', text: upper(`${each.some(x => x.at) ? 'A part of it is out. The rest is ' : ''}${on ? `on the test server since ${clock(on, now())}` : 'built, not on the test server yet'}`)}};
  };

  const ofOwn = async code => {
    const at = await running();
    const branch = await once(`main ${own.repo}`, () => git(own.repo, ['rev-parse', '--verify', '-q', 'refs/heads/master']).then(() => 'master', () => 'main'));
    const [there, runs] = await Promise.all([Promise.all(code.map(c => joined(own.repo, branch, c))), at ? Promise.all(code.map(c => joined(own.repo, at, c))) : []]);
    const out = there.every(Boolean);
    const place = 'On this Mac';
    if (out && runs.length && runs.every(Boolean)) return {key: 'everyone', line: 'It is in the version that runs now', steps: [{place, state: 'done', text: 'In the version that runs now'}]};
    if (out && !at) return {key: 'unknown', line: 'Which version runs was not checked', steps: [{place, state: 'unknown', text: 'Which version runs was not checked'}]};
    return {key: 'built', line: out ? 'It comes with the next restart' : 'It is not joined in yet', partly: true, steps: [{place, state: 'wait', text: out ? 'Joined in; it comes with the next restart' : 'Built, not joined in yet'}]};
  };

  /** One kind of phone: {state, why}. `have`: people run it. `out`: they could, and nobody was seen with it. `wait`: they cannot get it. */
  const onPhone = (area, p) => {
    const name = PHONES[p.platform];
    if (!p.versions.length) return {state: 'wait', why: p.was ? 'it was out, and was taken back' : p.part ? 'in no update as a whole yet' : 'built, in no update yet'};
    const [shop, kind] = STORES[p.platform];
    const store = evidence.get(area, kind);
    if (!store.counts) return {state: 'unknown', lookedAt: store.at, why: `${shop} was ${unchecked(store, now())}`};
    const {live, next} = store.value;
    if (!live || p.versions.every(v => newer(v, live))) return {state: 'wait', why: next && p.versions.includes(next.version) ? `version ${next.version} ${next.says}` : `version ${p.versions[0]} is not in the store yet`};
    const people = evidence.get(area, 'people');
    if (!people) return {state: 'out', why: 'nobody counts there who has it'};
    if (!people.counts) return {state: 'unknown', lookedAt: people.at, why: `how many have it was ${unchecked(people, now())}`};
    const its = people.value[p.platform] ?? {};
    const have = sum(Object.fromEntries(Object.entries(its).filter(([v]) => v && p.has(v))));
    return {state: have ? 'have' : 'out', have, all: sum(its), why: `0 of ${sum(its)} active people on ${name} have it`};
  };

  /**
   * How far the code of one thing is. `code` is [{repo, commit, branch, known}]; `switches` and `places` are what the lead named, which count instead of
   * what was found. Gives {key, line, steps, keys, partly, at, found}, or null when there is no code to look at. `partly`: something of it still has to go out
   * or be switched on. `at` is when the oldest thing this rests on was read. `found` is what to remember of each piece of code.
   */
  /**
   * What people can use decides. Pieces of which nothing is out yet are left aside where the thing itself is out already, and said as what is being added;
   * thrown away ones and mere tests count for nothing. Without that all of it counts.
   */
  const deciding = async known => {
    const all = areas().flatMap(area => partsOf(area).filter(p => !p.worker).map(part => ({area, part})));
    const main = [];
    const more = [];
    const aside = new Set();
    for (const c of known) {
      const {area, part} = all.find(x => x.part.repo === c.repo) ?? {};
      if (!part || c.repo === own.repo) {
        main.push(c);
        continue;
      }
      const {made, at} = await touched(area, part, c);
      const piece = {...c, part, app: Boolean(part.app), at, made};
      const {release, was} = await since(area, part, piece);
      if (release || was) {
        main.push(Object.assign(c, {release, app: piece.app}));
        continue;
      }
      const g = await graph(c.repo);
      if (!g.held().has(c.commit)) {
        aside.add(c);
        continue;
      }
      const real = made.filter(id => !INNER.test(g.commits.get(id)?.subject.match(KINDS)?.[1] ?? ''));
      if (made.length && !real.length) {
        aside.add(c);
        continue;
      }
      // A part of a branch can go out by itself: then that part is the thing, and the rest is added to it.
      const its = [];
      if (made.length > 1) for (const id of real) {
        const wrote = (g.commits.get(id)?.at ?? 0) * 1000;
        const one = {...c, commit: id, wrote, only: true, made: [id]};
        const out = await since(area, part, one);
        if (out.release) its.push(Object.assign(one, {release: out.release, app: piece.app}));
      }
      main.push(...its);
      if (its.length < real.length || !real.length) more.push(piece);
    }
    const app = Math.min(...main.filter(c => c.app && c.release).map(c => c.release));
    // Where nothing of it is out in a place yet, it may be the half without which the thing does not work, unless it was begun after people had the app.
    const added = c => main.some(m => m.release && m.repo === c.repo) || c.at > app;
    if (main.length && more.every(added)) return {main, more};
    const counts = known.filter(c => !aside.has(c));
    return {main: counts.length ? counts : known, more: []};
  };
  /** Since when people can have the code there, and whether it was taken back. An app version that is in no store yet is not out. */
  const since = async (area, part, code) => {
    if (!part.app) {
      if (!part.tags) return {release: (await joined(part.repo, part.live, code)) && code.wrote};
      const {at, was} = await runOf(part.repo, await tags(part.repo, part.tags), code);
      return {release: at, was};
    }
    if (!part.tags) return {};
    const found = await Promise.all(Object.keys(PHONES).filter(p => area.stores[STORES[p][1]]).map(async platform => {
      const store = evidence.get(area, STORES[platform][1]);
      const live = store?.counts && store.value.live;
      const its = await inApp(area, part, platform, [code]);
      return {...its, there: its.versions.some(v => !live || !newer(v, live))};
    }));
    const there = found.filter(f => f.there);
    return {release: there.length ? Math.min(...there.map(f => f.at ?? now())) : null, was: !there.length && found.some(f => f.was)};
  };
  const of = async ({code, switches, places}) => {
    const resolved = await inBatches(code, 4, commitOf);
    const known = resolved.filter(Boolean);
    const {main, more} = await deciding(known);
    const way = await judged({resolved: main, code, switches, places});
    if (!way) return way;
    const {notes, ...rest} = way;
    const found = [];
    for (const c of resolved) {
      if (!c) {
        found.push(null);
        continue;
      }
      const note = notes.get(c) ?? (await noteOf(c));
      found.push({repo: c.repo, commit: c.commit, ...note});
    }
    return {...rest, ...(more.length && {more: more.length}), found};
  };
  /** What is kept of a piece that did not decide. */
  const noteOf = async c => {
    for (const area of areas()) for (const part of partsOf(area)) if (part.repo === c.repo && c.repo !== own.repo) {
      const {keys, at} = await touched(area, part, c);
      return {keys, at};
    }
    return {};
  };
  const judged = async ({resolved, code, switches, places}) => {
    const began = now();
    const notes = new Map();
    const done_ = way => ({keys: [], ...way, at: Math.min(began, ...read), notes});
    const read = [];
    const known = resolved.filter(Boolean);
    if (!known.length) return code.length ? done_({key: 'unknown', line: 'Its code was not found', steps: [{place: 'Code', state: 'unknown', text: 'Its commits were not found'}]}) : null;
    const steps = [];
    /** What each part says: {name, out, none, why}. */
    const parts = [];
    const met = new Set();
    const keys = new Set();
    let app = null;
    let at = 0;
    const mine = known.filter(c => c.repo === own.repo);
    if (mine.length) {
      for (const c of mine) c.made = await madeOn(own.repo, c.branch, c.commit);
      const own_ = await ofOwn(mine);
      if (known.length === mine.length) return done_(own_);
      parts.push({name: 'On this Mac', out: own_.key === 'everyone', unknown: own_.key === 'unknown', why: own_.line});
      steps.push(...own_.steps);
    }
    const all = areas();
    for (const repo of new Set(known.filter(c => c.repo !== own.repo && !all.some(a => partsOf(a).some(p => p.repo === c.repo))).map(c => c.repo))) {
      parts.push({name: basename(repo), none: true, why: NONE});
      steps.push({place: basename(repo), state: 'unknown', text: NONE});
    }
    for (const area of all) {
      const found = new Map();
      for (const part of partsOf(area)) {
        const here = known.filter(c => c.repo === part.repo && c.repo !== own.repo);
        const facts = await Promise.all(here.map(c => touched(area, part, c)));
        here.forEach((c, i) => {
          c.made = facts[i].made;
          notes.set(c, {...notes.get(c), keys: facts[i].keys, at: facts[i].at});
          for (const k of facts[i].keys) found.set(k, Math.min(found.get(k) ?? Infinity, facts[i].at));
        });
        const its = here.filter((_, i) => !part.worker || facts[i].files.some(f => part.paths?.some(p => f.startsWith(`${p}/`) || f === p)));
        const phones = part.app ? Object.keys(PHONES).filter(p => area.stores[STORES[p][1]]) : [];
        const its_ = part.app ? phones.map(p => PHONES[p].toLowerCase()) : [part.worker ? 'jobs' : 'server'];
        const wanted = its_.filter(p => !places?.length || places.includes(p));
        if (!its.length || !wanted.length) continue;
        for (const p of wanted) met.add(p);
        const name = part.say ?? part.name;
        if (!part.app) {
          const {out, none, step, at: when, first} = await inPart(part, its);
          parts.push({name, out, none, why: step.text});
          steps.push(step);
          at = Math.max(at, when ?? 0);
          if (first) for (const c of its) notes.set(c, {...notes.get(c), as: first});
          continue;
        }
        const looked = part.tags ? await Promise.all(phones.filter(p => wanted.includes(PHONES[p].toLowerCase())).map(async platform => ({platform, ...(await inApp(area, part, platform, its))}))) : [];
        if (!looked.length || looked.every(p => p.none)) {
          parts.push({name, none: true, why: NONE});
          steps.push({place: name, state: 'unknown', text: NONE});
          continue;
        }
        app = {area, phones: looked.map(p => ({...p, ...onPhone(area, p)}))};
        for (const kind of ['apple', 'play', 'people']) if (evidence.get(area, kind)?.counts) read.push(evidence.get(area, kind).at);
        const first = looked.find(p => p.first)?.first;
        if (first) for (const c of its) notes.set(c, {...notes.get(c), as: first});
        const waits = app.phones.filter(p => p.state === 'wait');
        parts.push({name: 'App', out: waits.length < app.phones.length, why: list([...Map.groupBy(waits, p => p.why)].map(([why, same]) => `${list(same.map(p => PHONES[p.platform]))}: ${why}`))});
        for (const [, same] of Map.groupBy(app.phones.filter(p => p.versions.length && p.at), p => `${p.versions} ${p.at}`)) {
          at = Math.max(at, same[0].at);
          steps.push({place: 'App, over the air', state: 'done', at: same[0].at, text: `${list(same.map(p => PHONES[p.platform]))} since ${clock(same[0].at, now())}, only for ${versionsText(area, same[0].platform, same[0].versions)}`});
        }
        for (const [why, same] of Map.groupBy(app.phones.filter(p => !p.versions.length), p => p.why)) steps.push({place: 'App', state: 'wait', text: `${list(same.map(p => PHONES[p.platform]))}: ${why}`});
        for (const p of app.phones) steps.push(storeStep(area, p.platform, p.versions[0]));
        const counted = app.phones.filter(p => p.all !== undefined);
        if (counted.length) steps.push({place: 'People who have it', state: counted.some(p => p.have) ? 'done' : 'wait', text: `${counted.reduce((n, p) => n + p.have, 0)} of the ${counted.reduce((n, p) => n + p.all, 0)} active in the last ${ACTIVE_DAYS} days: ${list(counted.map(p => `${PHONES[p.platform]} ${p.have} of ${p.all}`))}`});
        else if (evidence.get(area, 'people')?.counts === false) steps.push({place: 'People who have it', state: 'unknown', text: upper(unchecked(evidence.get(area, 'people'), now()))});
      }
      const source = evidence.get(area, 'switches');
      // One that was on before the work began is only built upon.
      const old = k => source?.value?.[k]?.on && source.value[k].at < found.get(k);
      const here = known.some(c => partsOf(area).some(p => p.repo === c.repo));
      const named = here ? switches ?? [...found.keys()].filter(k => !old(k)) : [];
      if (named.length && source?.counts) read.push(source.at);
      for (const k of named) {
        keys.add(k);
        const s = source?.value?.[k];
        steps.push({place: `Switch: ${plainKey(k)}`, key: k, ...(!source?.counts ? {state: 'unknown', since: source?.at, text: source ? upper(unchecked(source, now())) : 'Nothing says how it stands'}
          : !s ? {state: 'unknown', text: 'No such switch on live'}
          : s.was ? {state: 'done', text: 'It was on for everybody, and is a fixed part now', at: s.at}
          : s.on ? {state: 'done', text: `On${s.at ? ` since ${clock(s.at, now())}` : ''}`, at: s.at} : s.only || s.team ? {state: 'some', text: s.team ? 'On for the team only' : `On for ${s.only} chosen ${s.only === 1 ? 'account' : 'accounts'} only`} : {state: 'off', text: s.row && s.at ? `Off for everybody since ${clock(s.at, now())}` : 'Off for everybody'})});
      }
    }
    if (app) steps.push(minimumStep(app.area));
    const lost = (places ?? []).filter(p => !met.has(p));
    for (const p of lost) steps.push({place: `Named: ${p}`, state: 'unknown', text: 'None of its code goes there'});
    const end = way => done_({steps: steps.filter(Boolean), keys: [...keys], ...way});
    if (lost.length) return end({key: 'unknown', line: `${list(lost)} ${lost.length === 1 ? 'was' : 'were'} named, and none of its code goes there`});
    const waiting = parts.filter(p => !p.out && !p.none && !p.unknown);
    const said = list_ => list_.map(p => `${p.name}: ${p.why.charAt(0).toLowerCase()}${p.why.slice(1)}`).join('. ');
    if (waiting.length) return end({key: 'built', partly: true, line: [...(parts.some(p => p.out) ? [`${list(parts.filter(p => p.out).map(p => p.name))}: out`] : []), said(waiting)].join('. ')});
    if (parts.some(p => p.none)) return end({key: 'none', line: said(parts.filter(p => p.none))});
    if (parts.some(p => p.unknown)) return end({key: 'unknown', line: said(parts.filter(p => p.unknown))});
    const flips = steps.filter(s => s?.key);
    const names = state => list(flips.filter(s => s.state === state).map(s => plainKey(s.key)));
    const since = at ? `since ${clock(at, now())}` : '';
    const dark = flips.find(s => s.state === 'unknown');
    if (dark) return end({key: 'unknown', since: dark.since ?? null, line: `It is out${since && ` ${since}`}, but whether it is switched on ${dark.since === undefined ? 'is not known' : 'was not checked'}`});
    const off = flips.filter(s => s.state === 'off').length;
    if (off && off === flips.length) return end({key: 'off', partly: true, line: `Out ${since || 'already'}, but nobody can use it yet`});

    const phones = app?.phones ?? [];
    const having = phones.filter(p => p.state === 'have');
    const rest = phones.filter(p => p.state !== 'have').map(p => (/ on (?:iPhone|Android) /.test(p.why) ? upper(p.why) : `${PHONES[p.platform]}: ${p.why}`));
    const waits = phones.some(p => p.state === 'wait');
    if (app && !having.length) {
      const blind = phones.find(p => p.state === 'unknown');
      if (blind) return end({key: 'unknown', since: blind.lookedAt, ...(waits && {partly: true}), line: `It is out${since && ` ${since}`}. ${rest.join('. ')}`});
      return end({key: 'out', ...((off || waits) && {partly: true}), line: rest.join('. ')});
    }
    const versions = [...new Set(having.map(p => p.versions[0]))].join(' or ');
    const counted = phones.filter(p => p.all !== undefined);
    const share = app && `${counted.reduce((n, p) => n + p.have, 0)} of ${counted.reduce((n, p) => n + p.all, 0)} active people${counted.length < phones.length || phones.length === 1 ? ` on ${list(counted.map(p => PHONES[p.platform]))}` : ''}`;
    const others = rest.length ? `. ${rest.join('. ')}` : '';
    if (off || flips.some(s => s.state === 'some')) {
      const stand = [names('done') && `On: ${names('done')}`, names('some') && `for chosen accounts: ${names('some')}`, names('off') && `still off: ${names('off')}`].filter(Boolean).join('; ');
      return end({key: 'some', partly: true, line: `${upper(stand)}${app ? `. ${share} have app version ${versions}${others}` : ''}`});
    }
    if (!app) return end({key: 'everyone', line: since && upper(since)});
    if (phones.every(p => p.state === 'have' && p.have / p.all >= EVERYONE)) return end({key: 'everyone', line: `${share} have it`});
    return end({key: 'some', ...(waits && {partly: true}), line: `${share} have it: they need app version ${versions}${others}`});
  };

  /** For Releases: the oldest version the server lets in, what it could be, and what raising it would cost. Nothing here raises it. */
  const minimum = area => {
    if (!area.stores) return null;
    const found = evidence.get(area, 'minimum');
    const people = evidence.get(area, 'people');
    return Object.keys(PHONES).filter(p => area.stores[STORES[p][1]]).map(platform => {
      const store = evidence.get(area, STORES[platform][1]);
      const is = found?.counts ? found.value[platform] : null;
      const could = store?.counts ? store.value.live : null;
      const its = people?.counts ? people.value[platform] ?? {} : null;
      const all = its && sum(its);
      const older = its && could ? sum(Object.fromEntries(Object.entries(its).filter(([v]) => v && newer(could, v)))) : null;
      const unnamed = its?.[''] ?? 0;
      const sees = older ? `${older} of ${all} active people run something older and would see only the update screen` : null;
      const says = !could ? `Do not raise: ${STORES[platform][0]} was ${store ? unchecked(store, now()) : 'not checked'}`
        : is && !newer(could, is) ? 'Nothing to raise: it is the version in the store'
        : store.value.phased ? `Do not raise: ${could} is out for only a part of the people so far (${store.value.phased})`
        : !store.value.everyone ? `Do not raise yet: ${could} is in the store, whether for everybody is not known${platform === 'android' ? '. Look in Play first' : ''}`
        : older === null || !all ? 'Do not raise: how many people run something older was not checked'
        : older + unnamed > all * (1 - EVERYONE) ? `Better wait: ${sees ?? 'too many do not say their version'}`
        : `Safe to raise to ${could}: it is in the store, and ${older ? sees : 'nobody active runs something older'}`;
      return {phone: PHONES[platform], is: is ?? 'not known', could, older, says: `${says}${older !== null && unnamed ? `. ${unnamed} more ${unnamed === 1 ? 'does' : 'do'} not say their version` : ''}${/^Do not raise yet/.test(says) && sees ? `. ${sees}` : ''}`};
    });
  };

  /** For Releases: who an app update reaches, by its own version, and where each store stands. */
  const releases = async area => {
    const app = partsOf(area).find(p => p.app);
    if (!app?.tags) return null;
    const [newest] = await tags(app.repo, app.tags);
    const commit = newest?.id;
    const code = commit && {commit, made: [], wrote: 0};
    const phones = commit ? await Promise.all(Object.keys(PHONES).filter(p => area.stores[STORES[p][1]]).map(async platform => ({platform, ...(await inApp(area, app, platform, [code]))}))) : [];
    const have = phones.length && reach(area, Object.fromEntries(phones.map(p => [p.platform, p.has])));
    return {
      ...(have && {reach: `${newest.message ? 'The newest app update' : newest.name} reaches ${phones.map(p => `${PHONES[p.platform]} ${p.versions.length ? versionsText(area, p.platform, p.versions) : 'nobody'}`).join(', ')}. ${have.counts ? `${have.have} of ${have.all} active people have such a version (${have.per.map(p => `${PHONES[p.platform]} ${p.have} of ${p.all}`).join(', ')})` : have.text}`}),
      stores: Object.keys(PHONES).map(p => storeStep(area, p)).filter(Boolean), minimum: minimum(area),
    };
  };

  return {of, releases, holds: isIn, git: ([repo, args]) => run(repo, args)};
};
