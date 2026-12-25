import {createHash} from 'node:crypto';
import {readdir, readFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {newWords} from './sync-sources.mjs';
import {git, HOME, inBatches} from './util.mjs';

/**
 * What the first screens propose, from the sources that were switched on. Plain code only: it takes seconds, costs nothing, and
 * every proposal can say why. A proposal decides nothing. What the person does not confirm is not used.
 */

/** The same thing keeps its name when it is found again, also when others come or go. */
const idOf = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
const DAY = 86_400_000;
const short = (path, home = HOME) => (path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);
const several = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listed = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// ── Repositories ─────────────────────────────────────────────────────────

/** Host, owner and name of a remote. A key in the address, as some people have it, stays behind. */
export const readRemote = url => {
  const [, host, path] = url.trim().match(/^(?:[\w+]+:\/\/)?(?:[^@/]*@)?([\w.-]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/) ?? [];
  if (!path?.includes('/')) return null;
  return {host: host.toLowerCase(), owner: path.split('/').slice(0, -1).join('/').toLowerCase(), name: path.split('/').at(-1)};
};
const domainIn = text => (typeof text === 'string' ? text : '').match(/https?:\/\/(?:www\.)?([a-z\d-]+(?:\.[a-z\d-]+)+)/i)?.[1].toLowerCase();
const NOBODYS = /(?:^|\.)(?:github\.(?:com|io)|gitlab\.com|npmjs\.com|vercel\.app|netlify\.app|localhost|example\.(?:com|org))$/;

const quiet = (repo, args) => git(repo, ['-c', 'core.fsmonitor=false', ...args]).then(t => t.trim(), () => '');
const text = path => readFile(path, 'utf8').catch(() => '');
/** The first sentence of a read-me that says something: no title, picture or badge. */
export const firstSentence = readme => {
  const line = readme.replace(/<!--[\s\S]*?-->|```[\s\S]*?```/g, '').split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).find(p => /^[A-Za-zÀ-ž*_"“]/.test(p) && p.length > 20 && !/!\[|^\w+:\s|<\w/.test(p));
  const plain = line?.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '') ?? '';
  const sentence = plain.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? plain;
  return sentence.length <= 100 ? sentence : `${sentence.slice(0, 97).replace(/\s+\S*$/, '')}…`;
};

const readRepo = async (path, now) => {
  const [remote, log, me, head, branches, readme, pack] = await Promise.all([
    quiet(path, ['remote', 'get-url', 'origin']), quiet(path, ['log', '-300', `--since=${new Date(now - 180 * DAY).toISOString()}`, '--no-merges', '--format=%ae%x09%an%x09%at']), quiet(path, ['config', 'user.email']),
    quiet(path, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']), quiet(path, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin']),
    text(join(path, 'README.md')), text(join(path, 'package.json')).then(t => JSON.parse(t) ?? {}).catch(() => ({})),
  ]);
  const commits = log.split('\n').filter(Boolean).map(l => l.split('\t')).map(([email, name, at]) => ({email: email.toLowerCase(), name, at: at * 1000}));
  const domain = [domainIn(pack.homepage), domainIn(await text(join(path, 'CNAME')).then(t => t && `https://${t.trim()}`))].find(d => d && !NOBODYS.test(d));
  const find = pattern => branches.split('\n').find(n => pattern.test(n)) ?? null;
  const next = find(/^origin\/(?:staging|stage|develop|dev|next)$/);
  // Where people work into is often not what is live, so a branch for trying out never counts as that.
  const live = head && head !== next ? head : find(/^origin\/(?:production|main|master)$/);
  return {
    path, name: basename(path), remote: readRemote(remote), commits, me: me.toLowerCase(), domain, live, next,
    about: firstSentence(typeof pack.description === 'string' && pack.description.length > 20 ? pack.description : readme),
  };
};

/** Words at the end that only say which part of a product a repository is. */
const PART = /[-_. ](?:api|app|web|site|website|server|backend|frontend|front|back|client|admin|mobile|ios|android|docs|infra|worker|workers|jobs|core|ui|www|landing|dashboard|shared|common)$/i;
const stemOf = name => {
  let stem = name.toLowerCase().replace(/\.(?:com|io|app|dev|org|net)$/, '');
  while (PART.test(stem)) stem = stem.replace(PART, '');
  return stem;
};
const nice = stem => stem.replace(/[-_.]+/g, ' ').replace(/^\w/, c => c.toUpperCase());

/**
 * Which repositories are one project, each with the reason. The same owner at GitHub is no reason: an agency has all its
 * clients there. `work` are the folders the person named, so lying in one of them says nothing either.
 */
export const groupRepos = (repos, work = []) => {
  const groups = [];
  const join2 = (a, b, why) => {
    if (a === b) return;
    a.repos.push(...b.repos);
    a.why.push(why, ...b.why);
    groups.splice(groups.indexOf(b), 1);
  };
  const of = repo => groups.find(g => g.repos.includes(repo));
  for (const repo of repos) groups.push({repos: [repo], why: []});
  const by = (key, why) => {
    for (const [value, list] of Map.groupBy(repos.filter(key), key)) for (const other of list.slice(1)) join2(of(list[0]), of(other), why(value, list));
  };
  by(r => r.domain, (domain, list) => `${listed(list.map(r => r.name))} share the domain ${domain}`);
  by(r => (work.includes(dirname(r.path)) ? null : dirname(r.path)), (folder, list) => `${listed(list.map(r => r.name))} are together in ${basename(folder)}`);
  by(r => (stemOf(r.name).length > 2 ? `${r.remote?.owner ?? ''}|${stemOf(r.name)}` : null), (key, list) => `${listed(list.map(r => r.name))} begin with the same name`);
  return groups.map(({repos: own, why}) => {
    const folder = dirname(own[0].path);
    const together = own.length > 1 && !work.includes(folder) && own.every(r => dirname(r.path) === folder);
    const stems = [...new Set(own.map(r => stemOf(r.name)))];
    const shared = own.length > 1 && own.every(r => r.domain && r.domain === own[0].domain) && own[0].domain.split('.').at(-2);
    return {name: nice(together && stems.length > 1 ? basename(folder) : stems.length > 1 && shared ? shared : stems[0]), repos: own, why: [...new Set(why)]};
  });
};

// ── People and hours ───────────────────────────────────────────────────────

/** "Vale, Dana" is how some offices write a name. */
const turned = name => name?.trim().replace(/^([^,]+), (.+)$/, '$2 $1');
const ROBOT = /no-?reply|\bbot\b|\[bot\]|notif|automat|support@|info@|newsletter|calendar\.google|resource\./i;

/** The longest stretch of the day in which next to nothing was sent, committed or met. Null when there is too little to tell. */
export const quietHours = hours => {
  if (hours.length < 30) return null;
  const count = Array.from({length: 24}, (_, h) => hours.filter(x => x === h).length);
  let best = {length: 0};
  for (let from = 0; from < 24; from++) {
    let sum = 0;
    let length = 0;
    while (length < 24 && sum + count[(from + length) % 24] <= hours.length * 0.03) sum += count[(from + length++) % 24];
    if (length > best.length) best = {from, length};
  }
  if (best.length < 5) return null;
  const clock = h => `${String(h % 24).padStart(2, '0')}:00`;
  // More than eleven hours of quiet is how somebody works, and still too long to hold back what they asked for.
  const length = Math.min(best.length, 11);
  return {from: clock(best.from), to: clock(best.from + length)};
};

/** Whom the person deals with, and how one can tell: only somebody they write to, meet or work with, never a mere sender. */
export const peopleIn = ({repos = [], talks = [], events = [], mine = []}) => {
  const people = new Map();
  const note = (address, name, what) => {
    const key = address?.toLowerCase();
    if (!key?.includes('@') || mine.includes(key) || ROBOT.test(`${key} ${name ?? ''}`)) return;
    const one = people.get(key) ?? {address: key, name: null, wrote: 0, got: 0, met: 0, built: 0, where: new Set()};
    if (name && !name.includes('@')) one.name ??= name;
    one[what.kind]++;
    if (what.where) one.where.add(what.where);
    people.set(key, one);
  };
  for (const r of repos) for (const c of r.commits) if (c.email !== r.me) note(c.email, c.name, {kind: 'built', where: r.name});
  for (const m of talks.flatMap(t => t.messages)) {
    if (m.own) for (const to of m.to) note(to.address, to.name, {kind: 'got'});
    else note(m.address, m.from, {kind: 'wrote'});
  }
  for (const e of events) if ((e.attendees?.length ?? 0) < 9) for (const a of e.attendees ?? []) if (!a.self) note(a.email, a.displayName, {kind: 'met'});
  return [...people.values()].map(p => ({...p, weight: Math.min(p.wrote, p.got) * 3 + p.met * 2 + Math.min(p.built, 20) / 2})).filter(p => p.weight >= 2).sort((a, b) => b.weight - a.weight).map(p => ({
    id: idOf('person', p.address), name: p.name ?? p.address, address: p.address,
    why: [p.got && p.wrote && `${several(p.got + p.wrote, 'email')} both ways`, p.met && several(p.met, 'meeting'), p.built && `works on ${listed([...p.where].slice(0, 3))}`].filter(Boolean).join(', '),
  }));
};

// ── First todos ────────────────────────────────────────────────────────────

const LISTS = /^(?:todo|todos|tasks|backlog)(?:\.(?:md|txt))?$/i;
/** Open entries of the lists people keep in their folders. */
export const openIn = content => content.split('\n').flatMap(line => {
  const entry = line.match(/^\s*(?:[-*]|\d+[.)])?\s*(?:-?\[( |x|X|)\])\s+(.{3,200})$/);
  return entry && !/x/i.test(entry[1]) ? [entry[2].trim()] : [];
});
const listsIn = async repo => (await inBatches((await readdir(repo.path).catch(() => [])).filter(n => LISTS.test(n)), 4, async n => ({file: join(repo.path, n), open: openIn(await text(join(repo.path, n)))}))).filter(l => l.open.length);

/** Talks in which somebody asked something at least two days ago and nobody answered. */
const unanswered = (talks, now) => talks.flatMap(({title, messages}) => {
  const last = messages.at(-1);
  if (!last || last.own || ROBOT.test(`${last.address} ${last.from}`) || now - last.at < 2 * DAY || !messages.some(m => m.own) || !/\?/.test(last.text)) return [];
  return [{text: `Answer ${last.from}: ${title.replace(/^(?:(?:re|fwd?|aw|wg):\s*)+/i, '')}`.slice(0, 120), why: `They asked ${several(Math.round((now - last.at) / DAY), 'day')} ago`, url: last.url, from: 'mail', who: last.from, at: last.at}];
});

// ── What is coming up ────────────────────────────────────────────────────────

/** The next two weeks in the words and the time of this Mac, so that nobody has to work out a zone. No question, just of use at once. */
export const comingUp = (events, now) => events.flatMap(e => {
  const at = e.start?.dateTime ? Date.parse(e.start.dateTime) : Date.parse(`${e.start?.date}T12:00:00`);
  if (!(at >= now) || e.status === 'cancelled') return [];
  const day = new Date(at).toLocaleDateString('en-US', {weekday: 'long', month: 'long', day: 'numeric'});
  const time = e.start.dateTime && new Date(at).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'});
  const others = (e.attendees ?? []).filter(a => !a.self).map(a => a.displayName ?? a.email).filter(Boolean);
  return [{at, what: e.summary ?? 'Busy', when: time ? `${day}, ${time}` : day, ...(e.location && {where: e.location.slice(0, 120)}), ...(others.length && {who: others.slice(0, 5)})}];
}).sort((a, b) => a.at - b.at).slice(0, 10);

// ── All of it ─────────────────────────────────────────────────────────────

/** A talk as the ways to a mailbox give it, with nothing but what is needed here. */
export const asTalk = (messages, mine) => {
  const who = value => ({address: value?.match(/[\w.+-]+@[\w.-]+/)?.[0].toLowerCase(), name: turned(value?.match(/^\s*"?([^"<]+?)"?\s*</)?.[1])});
  return {
    title: messages[0]?.subject ?? '', messages: messages.map(m => {
      const {address, name} = who(m.sender);
      return {address, from: name ?? address, own: mine.includes(address), to: [...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])].map(who), at: Number(m.internalDate), text: newWords(m.plaintextBody ?? ''), url: m.viewUrl};
    }),
  };
};

/**
 * One entry for each screen: `{id, ask, value, why}`. `repositories`, `talks` and `events` hold only what was switched on; what is
 * empty makes no screen. Everything about going live starts with "ask".
 */
export const propose = async ({repositories = [], work = [], talks = [], events = [], mine = [], home = HOME, now = Date.now(), tell = () => {}}) => {
  // What nobody touched for half a year is named as left out, not proposed.
  let done = 0;
  const all = await inBatches(repositories, 8, async r => {
    // One odd folder must not cost all the others.
    const repo = await readRepo(r.path, now).catch(() => ({path: r.path, name: basename(r.path), commits: [], failed: true}));
    tell({text: 'Looking at your folders', done: ++done, of: repositories.length});
    return repo;
  });
  const used = all.filter(r => r.commits.length);
  const known = [...new Set([...mine, ...used.map(r => r.me).filter(Boolean)])];
  const lists = (await inBatches(used, 8, async r => (await listsIn(r)).map(l => ({...l, repo: r})))).flat();
  const groups = groupRepos(used, work).map(g => ({...g, weight: g.repos.reduce((n, r) => n + r.commits.filter(c => c.email === r.me).length, 0)})).sort((a, b) => b.weight - a.weight);
  const projects = groups.map(g => {
    const live = g.repos.filter(r => r.live).map(r => ({name: r.name, repo: short(r.path, home), live: r.live, ...(r.next && {next: r.next})}));
    const own = lists.find(l => g.repos.includes(l.repo));
    return {
      id: idOf('project', g.repos.map(r => r.path).sort()[0]), name: g.name, about: g.repos.map(r => r.about).find(Boolean) ?? '',
      details: {folders: g.repos.map(r => short(r.path, home)), domain: g.repos.map(r => r.domain).find(Boolean) ?? null, branches: live, ...(own && {list: short(own.file, home)})},
      why: g.why.length ? g.why : [`You worked on it ${several(g.weight, 'time')} in the last six months`],
    };
  });
  const people = peopleIn({repos: used, talks, events, mine: known});
  const hours = [
    ...used.flatMap(r => r.commits.filter(c => c.email === r.me).map(c => new Date(c.at).getHours())), ...talks.flatMap(t => t.messages).filter(m => m.own).map(m => new Date(m.at).getHours()),
  ];
  const rest = quietHours(hours);
  const todos = [
    ...unanswered(talks, now), ...lists.flatMap(l => l.open.slice(0, 5).map(t => ({text: t, why: `Listed in ${basename(l.file)} in ${l.repo.name}`, project: groups.find(g => g.repos.includes(l.repo)).name}))),
  ];
  const screens = [
    projects.length && {id: 'projects', ask: `Are these your projects?`, value: projects, why: `From ${several(used.length, 'folder')} you worked in during the last six months${all.length > used.length ? `; left out ${all.length - used.length} without recent work` : ''}`},
    projects.length && {id: 'trust', ask: 'What may go live without asking you?', value: Object.fromEntries(projects.map(p => [p.name, 'ask'])), why: 'For each project, I ask every time until you say otherwise'},
    people.length && {id: 'people', ask: 'Who matters most to you?', value: people.slice(0, 8), why: 'People you write to, meet or build with'},
    {id: 'quiet', ask: 'When should I be quiet?', value: rest ?? {from: '22:00', to: '08:00'}, why: rest ? `You hardly ever work or write between ${rest.from} and ${rest.to}` : 'A typical night, since there is too little to go on'},
    todos.length && {id: 'todos', ask: 'Should these go on your list?', value: todos.slice(0, 12).map(t => ({id: idOf('todo', t.project ?? null, t.text), ...t})), why: `Found in ${[talks.length && 'your mail', lists.length && 'your folders'].filter(Boolean).join(' and ')}. Nothing starts by itself`},
  ].filter(Boolean);
  return {screens, coming: comingUp(events, now), skipped: all.filter(r => r.failed).map(r => r.name)};
};
