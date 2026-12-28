import {NAMES, runningReleases} from './release.mjs';
import {readLimits, limitsLine} from './gemini.mjs';
import {feature, git, OWNER, program, run} from './util.mjs';

const DAY = 86_400_000;
const SHIPPED = {'api/prod': 'Website and API', 'ota/production': 'App update', 'jobs/prod': 'Background jobs', 'app/ios': 'iPhone store build', 'app/android': 'Android store build'};

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const ago = at => {
  const hours = (Date.now() - at) / 3_600_000;
  return hours < 1 ? 'less than an hour ago' : hours < 48 ? `${Math.round(hours)} h ago` : `${Math.round(hours / 24)} days ago`;
};
const cut = (text, max = 220) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** Release tags hold their own story: what went out, and whether the phone tests ran. */
export const readTag = line => {
  const [name, seconds, body, subject] = line.split('\x1f');
  const kind = Object.keys(SHIPPED).find(k => name.startsWith(`${k}/`) || name.startsWith(`${k}-`));
  if (!kind) return null;
  const message = body.match(/^message: (.*)$/m)?.[1] ?? subject;
  const skipped = body.match(/^e2e: skipped:? ?(.*)$/m)?.[1];
  return {what: SHIPPED[kind], at: Number(seconds) * 1000, text: cut(message), warning: skipped === undefined ? undefined : `Phone tests were skipped: ${cut(skipped, 160)}`};
};

const shippedFrom = async (repo, since) => {
  const out = await git(repo, ['for-each-ref', '--sort=-creatordate', '--count=60', '--format=%(refname:short)%1f%(creatordate:unix)%1f%(contents)%1f%(if)%(*subject)%(then)%(*subject)%(else)%(subject)%(end)%1e', 'refs/tags']);
  return out.split('\x1e').map(l => l.trim()).filter(Boolean).map(readTag).filter(t => t && t.at >= since);
};

/** The newest production release of each kind in one repo, by its tag. */
export const lastShipped = async repo => {
  const out = await git(repo, ['for-each-ref', '--sort=-creatordate', '--format=%(refname:short)%1f%(creatordate:unix)', ...Object.keys(SHIPPED).flatMap(k => [`refs/tags/${k}/`, `refs/tags/${k}-*`])]);
  const tags = out.split('\n').filter(Boolean).map(l => l.split('\x1f'));
  return Object.entries(SHIPPED).flatMap(([kind, what]) => {
    const newest = tags.find(([name]) => name.startsWith(`${kind}/`) || name.startsWith(`${kind}-`));
    return newest ? [{what, tag: newest[0], at: Number(newest[1]) * 1000}] : [];
  });
};

/** Whether a release of this kind has been tagged since then; null when the tags cannot be fetched. */
export const shippedSince = async (areas, what, since) => {
  const watched = areas.flatMap(a => a.branches ?? []);
  if (!watched.length) return null;
  const found = await Promise.all(watched.map(async b => {
    await git(b.repo, ['fetch', '--quiet', '--tags', 'origin'], {timeout: 60_000});
    return shippedFrom(b.repo, since);
  })).catch(() => null);
  return found && found.flat().some(t => t.what === what);
};

/** How the branch that work is merged into compares with what users have. */
const branches = async ({repo, live, next, name}) => {
  const [waiting, missing] = await Promise.all([
    git(repo, ['log', '--no-merges', '--format=%s%x1f%ct', `${live}..${next}`]),
    git(repo, ['log', '--no-merges', '--format=%s', `${next}..${live}`]),
  ]);
  const lines = waiting.split('\n').filter(Boolean).map(l => l.split('\x1f'));
  return {
    name,
    waiting: lines.map(([text]) => text),
    oldest: lines.length ? Number(lines.at(-1)[1]) * 1000 : null,
    missing: missing.split('\n').filter(Boolean),
  };
};

/** By commits, for which the answer never changes. */
const owned = new Map();
const OWNED = 2000;
/** The commits of a branch that neither `next` nor `live` has. */
const ownOf = async (repo, tip, [next, tree, live]) => {
  const key = `${tip} ${next} ${live}`;
  let known = owned.get(key);
  if (!known) {
    // Squashed into `next`: merging it would change nothing.
    const merged = await git(repo, ['merge-tree', '--write-tree', next, tip]).then(s => s.split('\n')[0], () => null);
    known = merged === tree ? [] : (await git(repo, ['log', '--no-merges', '--right-only', '--cherry-pick', '--format=%h%x1f%at%x1f%s', `${next}...${tip}`, `^${live}`])).split('\n').filter(Boolean);
    if (owned.size >= OWNED) owned.delete(owned.keys().next().value);
  }
  // The ones asked for lately are kept longest.
  owned.delete(key);
  owned.set(key, known);
  return known;
};

/**
 * The commits on the task branches of one repo that are not in `next`, leaving out work still under way: a branch of an
 * unfinished batch, or one with uncommitted changes. Each is named by when it was written and its subject, which a
 * rebase or cherry-pick keeps, so the same change on several branches counts once.
 */
const unmerged = async ({repo, live, next}, underWay) => {
  const [list, ends] = await Promise.all([
    git(repo, ['for-each-ref', `--no-merged=${next}`, '--format=%(refname:short)%1f%(worktreepath)%1f%(objectname)', 'refs/heads/task']),
    git(repo, ['rev-parse', `${next}^{commit}`, `${next}^{tree}`, `${live}^{commit}`]).then(text => text.trim().split('\n')),
  ]);
  const tips = list.split('\n').filter(Boolean).map(l => l.split('\x1f'));
  const found = new Map();
  for (const [branch, folder, tip] of tips) {
    if (underWay.has(branch)) continue;
    if (folder && (await git(folder, ['status', '--porcelain']).then(s => s.trim(), () => ''))) continue;
    for (const own of await ownOf(repo, tip, ends)) {
      const cut = own.indexOf('\x1f');
      const line = own.slice(cut + 1);
      if (!found.has(line)) found.set(line, {id: own.slice(0, cut), branch});
    }
  }
  if (!found.size) return [];
  const oldest = Math.min(...[...found.keys()].map(line => Number(line.split('\x1f')[0])));
  // Taken over with a conflict solved, the patch differs but the name stays.
  for (const line of (await git(repo, ['log', '--no-merges', `--since=@${oldest}`, '--format=%at%x1f%s', next, live])).split('\n')) found.delete(line);
  return [...found].map(([line, {id, branch}]) => ({id, at: Number(line.split('\x1f')[0]) * 1000, subject: line.slice(line.indexOf('\x1f') + 1), branch}));
};

const side = (times, now) => ({changes: times.length, days: times.length ? Math.floor((now - times.reduce((a, b) => Math.min(a, b))) / DAY) : 0});
const late = (times, now) => times.length > 40 || times.some(at => now - at > 7 * DAY);

/** Task branches in progress are left out of what is finished. */
const branchesUnderWay = tasks => new Set(tasks.filter(t => (t.stage && t.stage !== 'done') || t.items.some(i => !i.done)).map(t => `task/${t.name}`));

/** The finished changes of one repo that are not on staging, and the task branches that hold them. */
export const notOnStaging = async (branch, tasks) => {
  const found = await unmerged(branch, branchesUnderWay(tasks));
  return {changes: found, branches: [...new Set(found.map(f => f.branch.replace(/^task\//, '')))]};
};

/** How much finished work of each project waits for staging and for production, from what was last fetched. */
export const shipping = async (areas, tasks, now = Date.now()) => {
  const underWay = branchesUnderWay(tasks);
  return Promise.all(areas.filter(a => a.branches?.length).map(async a => {
    const found = await Promise.all(a.branches.map(async b => {
      try {
        const [staging, live] = await Promise.all([unmerged(b, underWay), git(b.repo, ['log', '--no-merges', '--format=%ct', `${b.live}..${b.next}`])]);
        return {staging: staging.map(s => s.at), production: live.split('\n').filter(Boolean).map(at => Number(at) * 1000)};
      } catch (error) {
        return {staging: [], production: [], problem: `${b.name}: ${cut(error.message, 100)}`};
      }
    }));
    const staging = found.flatMap(f => f.staging);
    const production = found.flatMap(f => f.production);
    const problems = found.flatMap(f => f.problem ?? []);
    return {project: a.name, staging: side(staging, now), production: side(production, now), ...((late(staging, now) || late(production, now)) && {warn: true}), ...(problems.length && {notChecked: problems})};
  }));
};

const waitingText = ({project, staging, production}) =>
  `${project}: ${[['staging', staging], ['production', production]].map(([where, s]) => `${s.changes ? `${count(s.changes, 'change')} (oldest ${count(s.days, 'day')})` : 'nothing'} waiting for ${where}`).join(', ')}`;

/** One line for the Antigravity account that `huskyline gemini` runs on. */
const antigravity = () => readLimits().then(limits => {
  const week = limits.filter(l => l.window === 'weekly' && l.resetsAt);
  const hours = week.length ? Math.max(0, Math.round((week[0].resetsAt - Date.now()) / 3_600_000)) : null;
  return {text: `Antigravity: ${limitsLine(limits)}`, ...(hours !== null && {meta: `Week starts over in ${hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`}`}), tone: limits.some(l => l.percent < 15) ? 'warn' : undefined};
}, error => ({text: 'Antigravity: could not be read', meta: cut(error.message, 160), tone: 'warn'}));

const usage = async () => {
  const {reports = []} = JSON.parse(await run(program('omp'), ['usage', '--json'], {timeout: 30_000}));
  return reports.filter(r => r.provider === 'anthropic').flatMap(r => {
    const week = r.limits.find(l => l.id === 'anthropic:7d');
    if (!week) return [];
    const who = r.metadata?.email ?? r.email ?? r.account?.email ?? 'Claude';
    const hours = Math.max(0, Math.round((week.window.resetsAt - Date.now()) / 3_600_000));
    return [{text: `${who}: ${week.amount.used}% of the week used`, meta: `Starts over in ${hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`}`, tone: week.amount.used > 85 ? 'warn' : undefined}];
  });
};

const failed = error => [{text: 'Could not be read', meta: cut(error.message, 160), tone: 'warn'}];

/** Everything worth knowing before the first prompt of the day. It only reads, and asks no AI. `problems` gives the rows about production; without `fetch` the repos stay as they were last fetched. */
/** What the disk holds, in one line: free, what agents take, and what went in the last day. */
export const diskLine = (limits, round) => {
  const builds = (round?.lately ?? []).reduce((n, r) => n + r.builds, 0);
  return {
    text: `Disk: ${limits.free === null ? '' : `${Math.round(limits.free)} GB free; `}agents take up to ${Math.round(limits.agents)} GB, their test phones ${Math.round(limits.phones)}, caches ${Math.round(limits.caches)}`,
    meta: builds ? `Packages and builds of finished agents went in ${count(builds, 'folder')} in the last day` : 'Nothing of finished agents had to go in the last day',
    tone: limits.short ? 'warn' : undefined,
  };
};

export const makeBrief = async ({areas, work, todos, tidied, shares, round, problems, hours = 24, fetch = true}) => {
  const since = Date.now() - hours * 3_600_000;
  const watched = areas.flatMap(a => (a.branches ?? []).map(b => ({...b, area: a.name})));
  // What could not be read is named, so that a caller never takes its absence for nothing.
  const notChecked = [];
  const unfetched = [];
  if (fetch) await Promise.all(watched.map(b => git(b.repo, ['fetch', '--quiet', '--tags', 'origin'], {timeout: 60_000}).catch(() => unfetched.push(b.name))));
  if (unfetched.length) notChecked.push({what: 'releases', why: `could not fetch ${unfetched.join(', ')}`});
  const [busy, waiting, shipped, compared, issues, limits, gemini] = await Promise.all([
    runningReleases(),
    shipping(areas, work.tasks),
    Promise.all(watched.map(b => shippedFrom(b.repo, since))).then(l => l.flat().sort((a, b) => b.at - a.at)),
    Promise.all(watched.map(branches)),
    problems(),
    usage().then(
      found => {
        if (!found.length) notChecked.push({what: 'limits', why: 'omp gave no Claude usage'});
        return found;
      },
      error => {
        notChecked.push({what: 'limits', why: cut(error.message, 100)});
        return failed(error);
      },
    ),
    feature('gemini') ? antigravity() : null,
  ]);

  const unsaved = work.copies.filter(c => c.dirty && (c.verdict === 'unsaved' || Date.now() - c.at > 2 * DAY));
  const quiet = work.chats.filter(c => c.live && c.live !== 'busy' && Date.now() - c.at > DAY);
  const removable = work.copies.filter(c => c.verdict === 'done');
  const forgotten = work.copies.filter(c => c.verdict === 'unfinished');

  const needs = [
    ...busy.map(r => ({text: `A release is running now: ${NAMES[r.kind]}`, meta: `For ${r.minutes} min · ${cut(r.what, 120)}`, tone: 'warn'})),
    ...Object.entries(Object.groupBy(unsaved, c => c.area)).map(([area, copies]) => {
      const list = copies.toSorted((a, b) => b.dirty - a.dirty);
      return {
        text: `${area}: work never committed in ${list.length === 1 ? 'a code copy' : `${list.length} code copies`}`,
        meta: `${list.slice(0, 5).map(c => `${c.name} (${count(c.dirty, 'file')}, ${ago(c.at)})`).join(' · ')}${list.length > 5 ? ` · and ${list.length - 5} more` : ''}`,
        tone: 'bad',
        tab: 'copies',
      };
    }),
    ...work.tasks.filter(t => t.stage === `waiting on ${OWNER}`).map(t => ({text: `${t.area}: ${t.name} is waiting on you`, meta: cut(t.question || 'Ask it what it needs'), tone: 'warn', tab: 'todos'})),
    ...compared.filter(b => b.missing.length).map(b => ({text: `${b.name}: ${count(b.missing.length, 'live change')} missing from staging`, meta: `New work started from staging would not have: ${cut(b.missing.join(' · '), 200)}`, tone: 'warn'})),
    ...waiting.filter(w => w.warn).map(w => ({text: waitingText(w), meta: 'Over 40 commits or 7 days: ship this before building more', tone: 'warn'})),
  ];
  const underWay = [
    ...work.tasks.map(t => {
      const done = t.items.filter(i => i.done).length;
      return {
        text: `${done} of ${count(t.items.length, 'task')} done${t.stage ? `, ${t.stage}` : ''}: ${t.name}`,
        meta: cut(t.items.map(i => `${i.done ? '✓' : '○'} ${i.number ? `${i.number}. ` : ''}${i.text}`).join(' · '), 400),
        tone: t.stage === `waiting on ${OWNER}` ? 'warn' : done === t.items.length ? 'good' : undefined,
      };
    }),
    ...work.chats.filter(c => c.live && Date.now() - c.at < DAY).map(c => ({
      text: c.title,
      meta: [c.live === 'busy' ? 'Working' : 'Open', c.area, c.agent, ago(c.at), c.last && `You: ${cut(c.last, 120)}`].filter(Boolean).join(' · '),
      tab: 'chats',
    })),
  ];
  const mine = todos.flatMap(l => l.items.filter(i => !i.done && !i.forLead && i.section.startsWith(l.addTo)).map(i => ({text: `${i.number ? `${i.number}. ` : ''}${i.text}`, meta: l.area})));

  return {
    madeAt: Date.now(),
    notChecked,
    sections: [
      {title: 'Needs you', items: needs, empty: 'Nothing is stuck.'},
      {title: 'Under way', items: underWay, empty: 'No task or chat was active in the last day.'},
      {title: 'Production problems', items: issues, empty: 'No area is watched.'},
      {title: 'Waiting to ship', items: waiting.map(w => ({text: waitingText(w), meta: w.notChecked && `Not checked: ${w.notChecked.join(' · ')}`, tone: w.warn || w.notChecked ? 'warn' : undefined})), empty: 'No project has a branch to compare.'},
      {title: `Shipped in the last ${hours} hours`, items: shipped.map(s => ({text: s.text, meta: `${s.what} · ${ago(s.at)}${s.warning ? ` · ${s.warning}` : ''}`, tone: s.warning && 'warn'})), empty: 'Nothing went out.'},
      {title: 'Merged, not live yet', items: compared.filter(b => b.waiting.length).map(b => ({text: `${b.name}: ${count(b.waiting.length, 'change')}`, meta: cut(b.waiting.join(' · '), 300)})), empty: 'Everything merged is live.'},
      {title: 'Your list', items: mine, empty: 'Your list is empty.'},
      {
        title: 'Tidy up when you have a minute',
        items: [
          ...(shares ? [diskLine(shares, round)] : []),
          ...(tidied ? [{
            text: `Cleanup ran ${ago(tidied.at)}`,
            meta: [`Removed ${tidied.copies.length} merged code ${tidied.copies.length === 1 ? 'copy' : 'copies'} and ${count(tidied.testRuns, 'old test run')}, archived ${count(tidied.chats.length, 'chat')}`, ...tidied.problems.map(p => cut(p, 120))].join(' · '),
            tone: tidied.problems.length ? 'warn' : undefined,
          }] : []),
          ...(quiet.length ? [{text: `${count(quiet.length, 'open chat')} quiet for over a day`, meta: cut(quiet.map(c => c.title).join(' · ')), tab: 'chats'}] : []),
          ...(forgotten.length ? [{text: `${count(forgotten.length, 'code copy').replace('copys', 'copies')} with work that never went live`, meta: cut(forgotten.map(c => c.name).join(' · ')), tab: 'copies'}] : []),
          ...(removable.length ? [{text: `${count(removable.length, 'code copy').replace('copys', 'copies')} safe to remove`, meta: cut(removable.map(c => c.name).join(' · ')), tab: 'copies'}] : []),
        ],
        empty: 'All tidy.',
      },
      {title: 'Model limits', items: [...limits, gemini].filter(Boolean), empty: 'Unknown.'},
    ],
  };
};
