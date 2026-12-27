import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {isGemini, readLimits} from './gemini.mjs';
import {PROVIDERS, usageText, USED_UP} from './plans.mjs';
import {CONFIG, expand, SETTINGS} from './util.mjs';

/**
 * Every paid plan, account by account, as the owner reads it: what is left, when it starts over, whether it lasts until then,
 * and saved resets. And which approved model takes a job (`planFor`). Spends nothing: a saved reset is only told of.
 */

const HOUR = 3_600_000;
const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
const DAY = 24 * HOUR;
const NAMES = {claude: 'Claude', gemini: 'Gemini', grok: 'Grok', openai: 'OpenAI', 'agy-gemini': 'Antigravity Gemini', 'agy-claude': 'Antigravity Claude and GPT'};
/** Antigravity's two allowances stand together, each on its own line. */
const AGY_LINES = {'agy-gemini': 'Gemini', 'agy-claude': 'Claude and GPT'};
const MAKERS = {...PROVIDERS, 'openai-codex': 'openai'};
/** Makers that are told of customer data by nobody. */
const NO_PRIVATE = new Set(['gemini', 'grok', 'agy-gemini', 'agy-claude']);
export const KINDS = ['build', 'review', 'research', 'read', 'draft', 'tests', 'mechanical'];
/** "Tonight's pace" is what was used in this long. */
const PACE_OVER = 6 * HOUR;
const FRESH = 60_000;
/** Where a comparison of models of one's own keeps its results, as the settings name it. */
const BENCH = SETTINGS.modelBench && expand(SETTINGS.modelBench);

export const loadModels = (file = CONFIG) => readFile(file, 'utf8').then(t => JSON.parse(t).models ?? {});

/** "3 PM", "tomorrow 9:30 AM", "Sat 3 PM", "Mar 9". */
export const when = (at, now) => {
  const date = new Date(at);
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY);
  const clock = date.toLocaleTimeString('en-US', {hour: 'numeric', ...(date.getMinutes() && {minute: '2-digit'})});
  if (days === 0) return clock;
  if (days === 1) return `tomorrow ${clock}`;
  return days < 7 ? `${date.toLocaleDateString('en-US', {weekday: 'short'})} ${clock}` : date.toLocaleDateString('en-US', {month: 'short', day: 'numeric'});
};

/** What the owner calls an account, by the domain of its address (`accountNames` in the settings). Never a part of the address. */
const callerOf = names => email => names[String(email ?? '').split('@')[1]] ?? 'Personal';

export const loadNames = (file = CONFIG) => readFile(file, 'utf8').then(t => JSON.parse(t).accountNames ?? {});

/** Percent used in an hour, lately: from omp's own record, or else on average since the window began. Null when not known. */
const paceOf = (limit, email, history, now) => {
  const used = limit.amount.used;
  const resetsAt = limit.window?.resetsAt;
  let points = history
    .filter(e => e.email === email && e.limitId === limit.id && e.recordedAt > now - PACE_OVER && Math.abs((e.resetsAt ?? 0) - (resetsAt ?? 0)) < HOUR)
    .map(e => ({at: e.recordedAt, used: e.usedFraction * 100}))
    .sort((a, b) => a.at - b.at);
  points.push({at: now, used});
  // A fall means the count was started anew, by a reset or a bigger plan.
  for (let i = points.length - 1; i > 0; i--) {
    if (points[i].used < points[i - 1].used - 1) {
      points = points.slice(i);
      break;
    }
  }
  const span = now - points[0].at;
  if (span >= HOUR) return Math.max(0, used - points[0].used) / (span / HOUR);
  const length = limit.window?.durationMs;
  const since = length && resetsAt ? now - (resetsAt - length) : 0;
  return since >= HOUR ? used / (since / HOUR) : null;
};

/**
 * A saved reset in the owner's words. It goes into a weekly block nobody else can take over, or before it lapses
 * when there is much to win back.
 */
const refills = (saved, account, others, now) => {
  const have = `${saved.count} spare refill${saved.count > 1 ? 's' : ''}`;
  const blocked = account.blockedUntil && account.blockedUntil - now > 2 * HOUR && account.headline.used >= USED_UP;
  if (blocked && !others.some(o => !o.blockedUntil)) return `${have}: the lead may use one now`;
  if (saved.expiresAt - now < 2 * DAY) return `${have}, gone ${when(saved.expiresAt, now)}: ${account.headline.used >= 50 ? 'worth using before' : 'not needed'}`;
  return `${have}, saved for a busy week (until ${when(saved.expiresAt, now)})`;
};

const savedResets = (report) => {
  const credits = report.resetCredits;
  const usable = (credits?.credits ?? []).filter(c => c.status === 'available' && c.expiresAt);
  const count = credits?.availableCount ?? 0;
  if (!count || !usable.length) return null;
  return {count, expiresAt: Math.min(...usable.map(c => Date.parse(c.expiresAt)))};
};

/** One account per report, with what is left of it. */
export const readAccounts = (usage, history, now, names = {}) => {
  const called = callerOf(names);
  const accounts = [];
  for (const report of usage.reports ?? []) {
    const maker = MAKERS[report.provider];
    // A part for a single product or a model nobody uses here says nothing about the rest.
    const limits = (report.limits ?? []).filter(l => l.amount?.used !== undefined && l.amount.unit === 'percent' && !/fable|:product:/.test(l.id));
    if (!maker || !limits.length) continue;
    const email = report.metadata?.email;
    const long = limits.reduce((a, b) => ((b.window?.durationMs ?? Infinity) > (a.window?.durationMs ?? Infinity) ? b : a));
    const full = limits.filter(l => l.amount.used >= USED_UP);
    const perHour = paceOf(long, email, history, now);
    const resetsAt = long.window?.resetsAt ?? null;
    const left = Math.max(0, 100 - long.amount.used);
    const runsOutAt = perHour > 0 ? now + (left / perHour) * HOUR : null;
    const short = limits.find(l => l !== long && l.amount.used >= 80);
    accounts.push({
      maker, email, who: called(email), id: report.metadata?.credentialId, key: `email:${email}|org:${report.metadata?.orgId}`,
      headline: long.amount,
      left: Math.round(left),
      resetsAt, perHour,
      ...(full.length && {blockedUntil: Math.max(...full.map(l => l.window?.resetsAt ?? 0))}),
      ...(short && {short: {left: Math.round(100 - short.amount.used), resetsAt: short.window?.resetsAt}}),
      ...(!full.length && resetsAt && runsOutAt && runsOutAt < resetsAt && {runsOutAt}),
      ...(!full.length && resetsAt && perHour !== null && {unused: Math.round(Math.max(0, left - perHour * ((resetsAt - now) / HOUR)))}),
      saved: savedResets(report),
    });
  }
  return accounts;
};

/** Of a plan's week this stays for leads and agents, beside what all use at tonight's pace until morning. */
const KEPT = 25;
const LEAST_ROOM = 5;
/**
 * The account of a maker whose week is nearly over with much of it unused, and the percent that work of no hurry may still take
 * of it: {id, key, percent}. Null in every other week. It counts what everybody used so far.
 */
export const roomOf = (accounts, maker, now) => accounts
  .filter(a => a.maker === maker && a.id && !a.blockedUntil && !a.short && a.resetsAt > now && a.resetsAt - now < 1.5 * DAY && a.perHour !== null)
  .map(a => ({id: a.id, key: a.key, percent: Math.floor(a.left - KEPT - a.perHour * Math.min(PACE_OVER, a.resetsAt - now) / HOUR)}))
  .filter(a => a.percent >= LEAST_ROOM)
  .sort((a, b) => b.percent - a.percent)[0] ?? null;

/** Antigravity's allowances, from what `agy usage` says: a week, and a stretch of five hours told of only when nearly gone. */
export const readAgy = (limits, now) => Object.entries(AGY_LINES).flatMap(([maker, who]) => {
  const own = limits.filter(l => isGemini(l) === (maker === 'agy-gemini'));
  const week = own.find(l => /week/i.test(l.window));
  if (!week) return [];
  const short = own.find(l => l !== week && l.percent <= 20);
  const full = own.filter(l => 100 - l.percent >= USED_UP);
  return [{
    maker, who, left: Math.round(week.percent),
    // One nobody has touched has no day yet: it starts over a week after its first use.
    resetsAt: week.resetsAt ?? now + 7 * DAY, unnamedDay: !week.resetsAt,
    ...(full.length && {blockedUntil: Math.max(...full.map(l => l.resetsAt ?? now + 5 * HOUR))}),
    ...(short && {short: {left: Math.round(short.percent), resetsAt: short.resetsAt}}),
  }];
});

const byMaker = accounts => Object.groupBy(accounts, a => a.maker);

/** One sentence for all of it, first whether all is well, and how it is to be taken: 'good', 'warn' or 'bad'. */
export const verdictOf = (accounts, now) => {
  if (!accounts.length) return {text: 'The plans could not be read.', tone: 'warn'};
  const groups = Object.entries(byMaker(accounts));
  if (accounts.every(a => a.blockedUntil)) return {text: `Every plan is used up until ${when(Math.min(...accounts.map(a => a.blockedUntil)), now)}.`, tone: 'bad'};
  const covered = groups.length > 1 ? ' The other plans cover it.' : '';
  for (const [maker, list] of groups) {
    if (list.every(a => a.blockedUntil)) return {text: `All fine. ${NAMES[maker]} is used up until ${when(Math.min(...list.map(a => a.blockedUntil)), now)}.${covered}`, tone: 'good'};
  }
  for (const [maker, list] of groups) {
    const open = list.filter(a => !a.blockedUntil);
    if (open.every(a => a.runsOutAt)) return {text: `All fine. ${NAMES[maker]} runs out ${when(Math.max(...open.map(a => a.runsOutAt)), now)}.${covered}`, tone: covered ? 'good' : 'warn'};
  }
  const waste = accounts.filter(a => a.unused >= 30 && a.resetsAt - now < 1.5 * DAY).sort((a, b) => a.resetsAt - b.resetsAt)[0];
  if (!waste) return {text: 'All fine. Plenty left.', tone: 'good'};
  const name = byMaker(accounts)[waste.maker].length > 1 ? `${NAMES[waste.maker]} (${waste.who})` : NAMES[waste.maker];
  return {text: `All fine. ${name} starts over ${when(waste.resetsAt, now)}, ${waste.unused}% would go unused.`, tone: 'good'};
};

/**
 * The newest bench: what each open task is ({kind, long}), and each model's average points on each. Tasks held back for a last
 * comparison, and setups of several models, say nothing about one model.
 */
export const readBench = async (folder = BENCH) => {
  const none = {tasks: {}, models: {}};
  if (!folder) return none;
  const list = path => readdir(path).catch(() => []);
  const read = path => readFile(path, 'utf8').then(JSON.parse).catch(() => null);
  const version = (await list(join(folder, 'results'))).filter(v => /^[\d.]+$/.test(v)).sort((a, b) => b.localeCompare(a, undefined, {numeric: true}))[0];
  if (!version) return none;
  const tasks = {};
  for (const id of await list(join(folder, 'tasks'))) {
    const task = await read(join(folder, 'tasks', id, 'task.json'));
    if (task) tasks[id] = {kind: task.kind, long: Boolean(task.long)};
  }
  const points = {};
  const root = join(folder, 'results', version);
  for (const label of await list(root)) {
    for (const name of (await list(join(root, label))).filter(n => n.endsWith('.json'))) {
      const result = await read(join(root, label, name));
      if (result?.score?.points === undefined || result.steps?.length !== 1 || !tasks[result.task]) continue;
      ((points[result.steps[0].model] ??= {})[result.task] ??= []).push(result.score.points);
    }
  }
  return {tasks, models: Object.fromEntries(Object.entries(points).map(([model, by]) => [model, Object.fromEntries(Object.entries(by).map(([id, all]) => [id, mean(all)]))]))};
};

/** Which tasks of the bench speak for a job. It has none for reviews, research, reading, drafts or tests, so it says nothing there. */
const speakFor = ({kind, level, critical, long}) => {
  if (critical && kind !== 'review') return t => t.kind === 'money';
  // The bench has no small ones: who fails its long tasks may still do a simple job well.
  if (kind !== 'build' || (level === 'simple' && !long)) return null;
  return t => ['bug', 'feature', 'refactor', 'speed'].includes(t.kind) && (!long || t.long);
};
/** Average points of a model on those tasks; null unless it was measured on every one. */
const pointsOn = (bench, model, speaks) => {
  const ids = speaks ? Object.keys(bench.tasks).filter(id => speaks(bench.tasks[id])) : [];
  const mine = bench.models[model] ?? {};
  return ids.length && ids.every(id => mine[id] !== undefined) ? Math.round(mean(ids.map(id => mine[id]))) : null;
};

const makerOfModel = model => (/^agy\/gemini/.test(model) ? 'agy-gemini' : /^agy\//.test(model) ? 'agy-claude' : /^google/.test(model) ? 'gemini' : /^xai/.test(model) ? 'grok' : /^openai/.test(model) ? 'openai' : /^anthropic/.test(model) ? 'claude' : null);

/** How a plan stands for one more job: what would be lost for each hour until it starts over, with Claude's reserve kept back. */
export const standingOf = (maker, accounts, {reserve, room}, now) => {
  // Not known must not hold back work: omp itself says when a plan is used up.
  if (!accounts) return {usable: true, waste: 0};
  const open = accounts.filter(a => !a.blockedUntil);
  if (!open.length) return {usable: false, until: Math.min(...accounts.map(a => a.blockedUntil))};
  const keep = reserve?.[maker] ?? 0;
  // How many jobs a whole window holds: a percent of a small allowance is worth less. Unmeasured ones count as 100.
  const jobs = room?.[maker];
  const lost = a => (a.resetsAt ? Math.max(0, (a.unused ?? a.left) - keep) / Math.max(2, (a.resetsAt - now) / HOUR) : 0);
  const best = open.reduce((a, b) => (lost(b) > lost(a) ? b : a));
  return {
    usable: true,
    waste: (lost(best) * (jobs ?? 100)) / 100,
    ...(jobs && {jobsLeft: Math.floor((Math.max(...open.map(a => a.left)) / 100) * jobs)}),
    left: best.left,
    resetsAt: best.resetsAt ?? undefined,
    unused: best.unused,
    // Nothing but the reserve is left, or it runs out anyway.
    spare: open.every(a => a.left <= keep || a.runsOutAt || (jobs && (a.left / 100) * jobs < 1)),
  };
};

/**
 * Which approved model takes a job (the owner's rule): each kind of work has a bar for how good is needed, and among the models
 * over it the plan with most to lose when it starts over goes first. `config.fits` names, per kind, who is over the bar by
 * the lead's rules, best first; once two models are measured on every task of the bench that speaks for this kind,
 * `config.bars` says how far below the best one may be. `critical` work goes to the best of its own list only, with a reviewer
 * of another maker. `long` asks for several things at once; with `decision` a written decision may forbid what is asked, so
 * whoever builds forbidden things on the bench is out. After a `failed` try the job goes one step up, and `lowered(model)` puts
 * one that keeps failing at this kind behind the others. `config.first` names who goes before all others for a kind while enough
 * of its allowance is left, `config.last` the makers that go last and from where on they are left alone. `free` names the model of the owner's own that would do it for nothing.
 */
export const pickModel = (request, {accounts, config, bench, lowered = () => false, now}) => {
  const {kind, critical, long, decision, web, private: secret = false, failed} = request;
  // Several wishes in one are no simple job, however small each is.
  const level = long && request.level === 'simple' ? undefined : request.level;
  if (!KINDS.includes(kind)) throw new Error(`"kind" is one of: ${KINDS.join(', ')}`);
  const key = critical ? (kind === 'review' ? 'review:hard' : 'critical') : level ? `${kind}:${level}` : kind;
  // The `task` tool cannot start what runs through `huskyline agy`, and that has no web.
  const fit = m => config.approved?.includes(m) && makerOfModel(m) && !((request.orderable || web) && m.startsWith('agy/')) && !(secret && NO_PRIVATE.has(makerOfModel(m)));
  const points = m => pointsOn(bench, m, speakFor(request));
  const listed = (config.fits?.[key] ?? config.fits?.[kind] ?? []).filter(fit);
  /** Whether a model is at most `bar` points below the best of the list on these tasks. One measured model alone says nothing about which is best. */
  const within = (speaks, bar) => {
    const all = listed.map(m => pointsOn(bench, m, speaks)).filter(p => p !== null);
    return m => all.length < 2 || pointsOn(bench, m, speaks) === null || pointsOn(bench, m, speaks) >= Math.max(...all) - bar;
  };
  const good = within(speakFor(request), critical ? 0 : config.bars?.[kind] ?? 0);
  const obeys = decision ? within(t => t.kind === 'no', config.bars?.decision ?? 0) : () => true;
  const groups = byMaker(accounts);
  /** The most that is left on an account of this model's maker; null when that is not known. */
  const leftFor = m => { const lefts = (groups[makerOfModel(m)] ?? []).filter(a => !a.blockedUntil).map(a => a.left); return lefts.length ? Math.max(...lefts) : null; };
  // Named by the owner to go before all others while more than so much of its allowance is left.
  const goesFirst = m => (config.first?.models?.[key] ?? config.first?.models?.[kind]) === m && leftFor(m) > config.first.above;
  // A maker kept for the end, and left alone below so much.
  const keptFor = m => config.last?.[makerOfModel(m)];
  const spared = m => keptFor(m) !== undefined && leftFor(m) !== null && leftFor(m) < keptFor(m);
  // Nobody knows yet how these build; the bench has to say so first.
  const unproven = m => kind === 'build' && config.unproven?.includes(m) && points(m) === null;
  let list = listed.filter(m => good(m) && obeys(m) && !spared(m) && !unproven(m));
  if (failed) {
    const tier = m => config.tiers?.[m] ?? 0;
    const above = [...new Set([...list, ...(config.fits?.critical ?? []).filter(fit)])].filter(m => tier(m) > tier(failed) && obeys(m));
    list = above.length ? above.filter(m => tier(m) === Math.min(...above.map(tier))) : list.filter(m => m !== failed);
  }
  if (!list.length) throw new Error(`No approved model is set for this kind of work. "models" in ${CONFIG} says which fit`);
  const candidates = list.map((model, rank) => ({model, rank, maker: makerOfModel(model), ...standingOf(makerOfModel(model), groups[makerOfModel(model)], config, now)}));
  const usable = candidates.filter(c => c.usable);
  // It stands on the owner's own machine and need not be running, so it is told of and never chosen.
  const own = critical || level === 'hard' ? null : config.free?.[kind];
  const free = own && config.approved?.includes(own.model) && good(own.model) && obeys(own.model) && own.model !== failed && !lowered(own.model)
    ? {free: {...own, ...(points(own.model) !== null && {points: points(own.model)})}} : {};
  if (!usable.length) return {...free, wait: `Every plan that fits is used up until ${when(Math.min(...candidates.map(c => c.until)), now)}`};
  usable.sort((a, b) => Number(lowered(a.model)) - Number(lowered(b.model)) || Number(goesFirst(b.model)) - Number(goesFirst(a.model)) || Number(keptFor(a.model) !== undefined) - Number(keptFor(b.model) !== undefined) || Number(a.spare ?? false) - Number(b.spare ?? false) || b.waste - a.waste || a.rank - b.rank);
  const [first, ...rest] = usable;
  const name = NAMES[first.maker];
  const why = first.resetsAt
    ? `${name}: ${first.unused ?? first.left}% would go unused ${when(first.resetsAt, now)}`
    : `${name}: what is left is not known`;
  let reviewer;
  if (critical && kind !== 'review') {
    const others = (config.fits?.['review:hard'] ?? []).filter(m => fit(m) && makerOfModel(m) !== first.maker && standingOf(makerOfModel(m), groups[makerOfModel(m)], config, now).usable);
    const preferred = config.first?.models?.['review:hard'];
    reviewer = (others.includes(preferred) && leftFor(preferred) > config.first.above ? preferred : others.find(m => !spared(m))) ?? null;
  }
  return {
    model: first.model,
    plan: name,
    ...(goesFirst(first.model) && {preferred: true}),
    ...(first.model.startsWith('agy/') && {run: `huskyline agy with "model": "${first.model.slice(4)}"`}),
    ...(first.left !== undefined && {left: first.left}),
    ...(first.jobsLeft !== undefined && {jobsLeft: first.jobsLeft}),
    ...(first.resetsAt && {startsOver: new Date(first.resetsAt).toISOString()}),
    why: points(first.model) === null ? why : `${why}; ${points(first.model)} points on the bench`,
    ...(reviewer !== undefined && {reviewer}),
    ...(rest.length && {others: rest.map(c => c.model)}),
    ...free,
  };
};

/** What the last week's ended windows left unused, per account, from omp's hourly record. */
export const unusedLately = (history, now, names = {}) => {
  const called = callerOf(names);
  const last = new Map();
  for (const e of history) {
    if (/:5h|fable|:product:/.test(e.limitId) || !(e.resetsAt <= now && e.resetsAt > now - 7 * DAY)) continue;
    const key = `${e.email} ${e.limitId}`;
    if (!(last.get(key)?.recordedAt > e.recordedAt)) last.set(key, e);
  }
  // One not seen near its end says nothing about what was left then.
  return [...last.values()].filter(e => e.resetsAt - e.recordedAt < DAY).map(e => ({maker: MAKERS[e.provider], who: called(e.email), unused: Math.round((1 - e.usedFraction) * 100)})).filter(e => e.maker);
};

/** The plan with something to lose soonest: what is on it, or the one thing the owner can do about it. */
export const usingUp = (accounts, working, now) => {
  const one = accounts.filter(a => !a.blockedUntil && a.unused >= 30 && a.resetsAt - now < 1.5 * DAY).sort((a, b) => a.resetsAt - b.resetsAt)[0];
  if (!one) return {};
  const on = working.filter(a => (a.maker ?? '').toLowerCase() === one.maker).map(a => a.goal || a.name);
  const name = NAMES[one.maker];
  const until = when(one.resetsAt, now);
  return on.length
    ? {using: `Being used up before ${until}: ${name}, for ${on.slice(0, 2).join(' and ')}${on.length > 2 ? ` and ${on.length - 2} more` : ''}.`}
    : {useUp: {maker: name, until, label: `Use up ${name} before ${until}`}};
};

export const createAiPlans = ({
  usage = () => usageText(),
  history = () => usageText(['--history', '-d', '8']),
  antigravity = () => readLimits(),
  agents = async () => [],
  models = loadModels,
  names = loadNames,
  bench = readBench,
  lowered = async () => () => false,
  now = Date.now,
} = {}) => {
  let last = null;
  let reading = null;
  const accounts = () => {
    if (last && now() - last.at < FRESH) return last.accounts;
    reading ??= Promise.all([usage().then(JSON.parse), history().then(t => JSON.parse(t).entries ?? [], () => []), names(), antigravity().catch(() => [])])
      .then(([u, h, called, agy]) => (last = {at: now(), history: h, names: called, unread: (u.accountsWithoutUsage ?? []).map(a => MAKERS[a.provider ?? a]), accounts: [...readAccounts(u, h, now(), called), ...readAgy(agy, now())]}).accounts)
      .finally(() => (reading = null));
    return reading;
  };

  const view = async () => {
    const [found, running] = await Promise.all([accounts(), agents().catch(() => [])]);
    const time = now();
    const working = running.filter(a => a.kind !== 'lead' && (a.state === 'working' || a.state === 'reviewing'));
    const groups = byMaker(found);
    // Jobs run through `agy` use Antigravity's allowances, not the plan of the same name.
    const agyJob = a => String(a.id ?? '').startsWith('gemini-');
    const antigravityLines = Object.keys(AGY_LINES).flatMap(maker => groups[maker] ?? []).map(a => ({
      who: a.who,
      left: a.left,
      ...(a.blockedUntil ? {state: `used up until ${when(a.blockedUntil, time)}`, tone: 'bad'} : {state: '', tone: 'good'}),
      ...(!a.unnamedDay && {startsOver: when(a.resetsAt, time)}),
      ...(a.short && !a.blockedUntil && {short: `Stops for a while soon: ${a.short.left}% left${a.short.resetsAt ? ` until ${when(a.short.resetsAt, time)}` : ''}.`}),
    }));
    const unused = unusedLately(last.history, time, last.names).filter(u => u.unused >= 5);
    // An account is named only where its maker has more than one.
    const which = (maker, who) => (groups[maker]?.length > 1 ? ` (${who})` : '');
    return {
      verdict: verdictOf(found, time),
      ...usingUp(found, working, time),
      ...(unused.length && {unused: `Went unused this past week: ${unused.map(u => `${NAMES[u.maker]}${which(u.maker, u.who)} ${u.unused}%`).join(', ')}.`}),
      makers: [...Object.entries(NAMES).filter(([maker]) => groups[maker] && !AGY_LINES[maker]).map(([maker, name]) => ({
        name,
        using: working.filter(a => !agyJob(a) && (a.maker ?? '').toLowerCase() === maker).map(a => a.goal || a.name),
        accounts: groups[maker].map(a => ({
          ...(groups[maker].length > 1 && {who: a.who}),
          left: a.left,
          ...(a.blockedUntil ? {state: `used up until ${when(a.blockedUntil, time)}`, tone: 'bad'}
            : a.runsOutAt ? {state: `runs out ${when(a.runsOutAt, time)} at tonight's pace`, tone: 'warn'}
              : {state: 'lasts until it starts over', tone: 'good'}),
          ...(a.resetsAt && {startsOver: when(a.resetsAt, time)}),
          ...(a.short && !a.blockedUntil && {short: `Stops for a while soon: ${a.short.left}% left${a.short.resetsAt ? ` until ${when(a.short.resetsAt, time)}` : ''}.`}),
          ...(a.saved && {resets: refills(a.saved, a, groups[maker].filter(o => o !== a), time)}),
        })),
      })), ...(antigravityLines.length ? [{name: 'Antigravity', using: working.filter(agyJob).map(a => a.goal || a.name), accounts: antigravityLines}] : [])],
    };
  };

  const planFor = async request => {
    const [found, config, measured, low] = await Promise.all([accounts(), models(), bench(), lowered()]);
    return pickModel(request, {accounts: found, config, bench: measured, lowered: model => low(model, request.kind), now: now()});
  };

  /** For a model somebody names: it has to be approved, and fit for what it is to see. */
  const checkModel = async (model, secret) => {
    const {approved = []} = await models();
    if (!approved.includes(model)) throw new Error(`"${model}" is not an approved model. "models" in ${CONFIG} lists them`);
    if (secret && NO_PRIVATE.has(makerOfModel(model))) throw new Error(`Private data never goes to Gemini or Grok, so not to "${model}"`);
  };

  /**
   * See `roomOf`. An account that cannot be read for a moment is not one without room, so it is asked for again; `noRoom` then
   * says why there is none.
   */
  let why = '';
  const unreadUntil = new Map();
  const room = async (maker, {tries = 5, pause = 6000} = {}) => {
    // Many questions ask one after the other: each would wait for the same account.
    if (unreadUntil.get(maker) > now()) return null;
    for (let left = tries; ; left--) {
      const found = await Promise.resolve().then(accounts).catch(error => (why = `the plans could not be read: ${error.message}`, null));
      const free = found && roomOf(found, maker, now());
      if (free) return free;
      const unread = !found || last?.unread.includes(maker);
      if (found) why = `${found.filter(a => a.maker === maker).map(a => `${a.who}: ${a.left}% left, starts over ${when(a.resetsAt, now())}${a.short ? `, ${a.short.left}% of its short window` : ''}${a.blockedUntil ? ', used up for now' : ''}`).join('; ')}${unread ? '; one account could not be read' : ''}`;
      if (!unread) return null;
      if (left <= 1) {
        unreadUntil.set(maker, now() + 5 * 60_000);
        return null;
      }
      last = null;
      await setTimeout(pause);
    }
  };

  return {view, planFor, checkModel, room, noRoom: () => why};
};

