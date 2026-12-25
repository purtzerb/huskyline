// What the agents pane draws. Everything from a session is set as text, never as HTML.

const lasted = minutes => {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
  return `${Math.floor(minutes / 1440)} d`;
};

const worked = ms => {
  if (!ms || ms <= 0) return '';
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  return lasted(Math.round(ms / 60_000));
};

export const formatTokens = n => {
  if (!n || n <= 0) return '';
  if (n >= 100_000_000) return `${Math.round(n / 1_000_000)}M tok`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M tok`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}k tok`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k tok`;
  return `${Math.round(n)} tok`;
};

export const formatCost = dollars => {
  if (!dollars || dollars <= 0) return '';
  return dollars < 0.01 ? '<$0.01 list price' : `$${dollars.toFixed(2)} list price`;
};

export const details = ({model, workedMs, tokens, listCost} = {}) =>
  [model, workedMs > 0 && `worked ${worked(workedMs)}`, formatTokens(tokens), formatCost(listCost)].filter(Boolean).join(' · ');

export const ago = (at, now) => {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  return minutes < 1 ? 'just now' : `${lasted(minutes)} ago`;
};

/** When it ran: a job says for how long, which is what tells whether to wait for it. */
const times = ({kind, state, minutes, startedAt, lastAt}, now) => {
  if (kind !== 'job') return ` · started ${ago(startedAt, now)} · active ${ago(lastAt, now)}`;
  const ran = minutes < 1 ? 'under a minute' : lasted(minutes);
  return state === 'working' ? ` · running for ${ran}` : ` · ran ${ran} · ended ${ago(lastAt, now)}`;
};

export const stateLabel = ({state, stuck}) => {
  if (stuck) return 'Possibly stuck';
  return {idle: 'Idle', waiting: 'Waiting on you', asked: 'Asked the lead', working: 'Working', reviewing: 'Being reviewed', finished: 'Finished', failed: 'Failed'}[state];
};
export const tone = ({state, stuck}) => {
  if (state === 'failed') return 'bad';
  if (stuck || state === 'waiting') return 'warn';
  return state === 'finished' ? 'muted' : 'good';
};

export const maker = doc => (tag, props = {}, ...kids) => {
  const node = Object.assign(doc.createElement(tag), props);
  node.append(...kids.filter(k => k != null && k !== false));
  return node;
};

export const row = (el, agent, now) => {
  const stats = details(agent);
  return el('li', {},
    // A row with nothing to read behind it is not a link.
    el(agent.plain ? 'div' : 'a', {...(!agent.plain && {href: `#${encodeURIComponent(agent.id)}`}), className: 'row'},
      el('div', {className: 'top'},
        el('span', {className: 'name', textContent: agent.name}),
        el('span', {className: 'project', textContent: agent.project})),
      el('div', {className: 'goal', textContent: agent.goal}),
      el('div', {className: 'doing', textContent: agent.question ?? agent.doing}),
      el('div', {className: 'meta'},
        el('span', {className: tone(agent), textContent: stateLabel(agent)}),
        times(agent, now)),
      stats && el('div', {className: 'meta stats', textContent: stats})));
};

const totalsBar = (el, totals = []) => {
  if (!totals.length) return null;
  const parts = totals.map(({maker, agents, tokens}) => {
    const count = `${agents} ${agents === 1 ? 'agent' : 'agents'}`;
    const tok = formatTokens(tokens);
    return `${maker}: ${tok ? `${count}, ${tok}` : count}`;
  });
  return el('p', {className: 'meta totals', textContent: `Last 24h, listed here · ${parts.join(' · ')}`});
};

/** Failed agents stay in the main view for this long; older ones fold alongside finished work. */
export const RECENT_FAILED_MS = 4 * 3_600_000;

const PROJECT_ORDER = {Tools: 99};
export const projectGroup = project => (!project || project === 'Huskyline' || project === 'Other' ? 'Tools' : project);
const projectRank = name => PROJECT_ORDER[name] ?? 50;

const shownRank = a => {
  if (a.state === 'waiting') return 1;
  if (a.stuck) return 2;
  if (a.state === 'failed') return 3;
  if (a.state === 'asked') return 4;
  if (a.state === 'reviewing') return 5;
  return 6;
};

const isRecentFailed = (a, now) => a.state === 'failed' && (!now || !a.lastAt || now - a.lastAt < RECENT_FAILED_MS);

export const foldedLabel = (finishedCount, oldFailedCount) => {
  const parts = [];
  if (finishedCount > 0) parts.push(`${finishedCount} finished today`);
  if (oldFailedCount > 0) parts.push(`${oldFailedCount} older failed`);
  return parts.join(' · ');
};

const isFoldOpen = (foldOpen, name) => (foldOpen instanceof Set ? foldOpen.has(name) : Boolean(foldOpen));

const foldBox = (el, name, open, label, items) => {
  const node = el('details', {open}, el('summary', {textContent: label}), el('ul', {}, ...items));
  if (node.dataset) node.dataset.fold = name;
  return node;
};

/** Grouped by project: active, waiting, stuck and recent failed shown; finished and older failed folded per project, newest first. */
export const list = (el, {leadOpen, agents, totals}, now, foldOpen) => {
  const idle = agents.some(a => a.kind === 'lead' && a.state === 'idle') ? 'The lead chat is idle.' : '';
  const visible = agents.filter(a => !(a.kind === 'lead' && a.state === 'idle'));
  const byProject = new Map();
  let runningCount = 0;

  for (const a of visible) {
    const name = projectGroup(a.project);
    let g = byProject.get(name);
    if (!g) byProject.set(name, (g = {name, shown: [], folded: [], finishedCount: 0, oldFailedCount: 0}));
    if (a.state === 'finished') {
      g.folded.push(a);
      g.finishedCount++;
    } else if (a.state === 'failed' && !isRecentFailed(a, now)) {
      g.folded.push(a);
      g.oldFailedCount++;
    } else {
      g.shown.push(a);
      if (['working', 'asked', 'reviewing'].includes(a.state)) runningCount++;
    }
  }

  const groups = [...byProject.values()].sort((a, b) => projectRank(a.name) - projectRank(b.name) || a.name.localeCompare(b.name));
  const sections = groups.flatMap(g => {
    g.shown.sort((a, b) => shownRank(a) - shownRank(b) || (b.lastAt ?? 0) - (a.lastAt ?? 0));
    g.folded.sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
    return [
      el('h2', {textContent: g.name}),
      g.shown.length && el('ul', {}, ...g.shown.map(a => row(el, a, now))),
      g.folded.length && foldBox(el, g.name, isFoldOpen(foldOpen, g.name), foldedLabel(g.finishedCount, g.oldFailedCount), g.folded.map(a => row(el, a, now))),
    ].filter(Boolean);
  });

  return [
    totalsBar(el, totals),
    !leadOpen && el('p', {className: 'quiet', textContent: 'No lead chat is open.'}),
    leadOpen && !runningCount && el('p', {className: 'quiet', textContent: idle ? `Nothing is running. ${idle}` : 'Nothing is running.'}),
    runningCount > 0 && idle && el('p', {className: 'quiet', textContent: idle}),
    ...sections,
  ].filter(Boolean);
};

/** Without the markup agents write, which reads as noise in a narrow pane. */
export const readable = text => text.replace(/\*\*|^#{1,6} /gm, '');
const folded = (el, label, text) => el('details', {}, el('summary', {textContent: label}), el('div', {className: 'words', textContent: readable(text)}));

/** One line of the conversation. */
export const line = (el, {kind, text}) => {
  if (kind === 'did') return el('div', {className: 'did', textContent: text});
  const who = {said: 'It said', asked: 'It was asked', told: 'It told the lead', heard: 'Message'}[kind];
  return el('div', {className: `turn ${kind}`}, el('div', {className: 'who', textContent: who}), el('div', {className: 'words', textContent: readable(text)}));
};

/** What goes above the conversation: the assignment, folded, since it is long. */
export const assignment = (el, {task, background}) =>
  [task && folded(el, 'What it was asked', task), background && folded(el, 'Background it was given', background)].filter(Boolean);
