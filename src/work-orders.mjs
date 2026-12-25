import {createHash} from 'node:crypto';

/**
 * Every order the lead chat gave, read from omp's own record of that chat: a new agent, a message to one, how each ended
 * and whether the lead did something with what came back. Nobody has to keep a list for it, and a chat that dies in the
 * middle leaves its orders behind.
 */

const textOf = content => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter(b => b.type === 'text').map(b => b.text).join('\n') : '').trim();
const toAgent = path => /^agent:\/\/([\w.-]+)$/.exec(path ?? '')?.[1];
/** Not one agent of this chat: everybody, the lead itself, or another chat by its process number, which answers for itself. */
const NOBODY = /^(?:all|peers|Main|\d+)$/;
const flat = text => text.replace(/\s+/g, ' ').trim();
const LONGEST = 12_000;
const clip = (text, most = LONGEST) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

export const workId = (...parts) => `w-${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 6)}`;
/** Written behind an order that waited, so that it is known again when it goes out. */
export const markOf = text => text.match(/\((w-[0-9a-f]{6})\)/)?.[1];
/** What the guard answers when a new agent has to wait. The order itself is in the call, so nothing else is needed to keep it. */
export const KEPT = 'Kept as waiting work';

/** The entry the lead's own program leaves in the chat when it has sent waiting work on to an agent. */
export const SENT = 'huskyline.work.sent';

/** "Until I write go on" makes the agent wait for the lead; "go on" ends that. */
const HOLDS = /\b(?:until|before|unless|wait(?:s|ing)? for)\b[^.\n]{0,80}\bgo[ -]on\b/i;
const FREES = /\bgo(?:es)? (?:on|ahead)\b|\bis a go\b|\byou may\b|\bbuild it now\b|^yes\b/im;
export const holdOf = text => text.split(/(?<=[.!?])\s+|\n/).find(s => HOLDS.test(s))?.trim() ?? null;

export const branchesIn = text => [...new Set(text.match(/\btask\/[\w-]*\w/g))];
/** What an order is about, by the names that mean one thing only: a branch, a ticket, a question to the owner, a piece of work. */
export const keysIn = text => [...new Set([...branchesIn(text), ...(text.match(/(?<![\w&])#\d{2,6}\b|\b(?:need-[0-9a-f]{8}|w-[0-9a-f]{6})\b/g) ?? [])])];
/** What names a result: the branch or commit it handed over. A plain word or a common file name would match by chance. */
const namesIn = text => [...branchesIn(text), ...(text.match(/\b(?=[0-9a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}\b/g) ?? []).map(c => c.slice(0, 7))];
const reportsIn = (text, ref) => (text.match(/(?:reports\/)?[\w-]+\.md\b/g) ?? []).filter(f => f.startsWith('reports/') || f.toLowerCase().includes(ref.toLowerCase())).map(f => f.replace('reports/', ''));

/** Tools that only look: reading a report is not yet doing something with it. */
const LOOKS = new Set(['read', 'grep', 'glob', 'wait', 'web_search']);

export const readOrders = () => {
  /** Spawns and messages whose outcome is not known yet, by call. */
  const calls = new Map();
  /** The order each agent works on, by its name. */
  const current = new Map();
  const labels = [];
  let byOwner = false;
  const s = {
    session: null, cwd: null, lastAt: 0,
    /** When the program running this chat last ended or started: nothing that ran before went on. */
    restartedAt: 0,
    orders: new Map(),
    /** What the owner wrote here, the newest last: {id, at, text}, `over` when its turn ended, `worked` when something was done in it. */
    asks: [],
    /** Each time an agent reported that it was done, by its name. */
    ends: new Map(),
  };

  const open = (order) => {
    s.orders.set(order.id, order);
    return order;
  };
  const drop = (order, why) => Object.assign(order, {dropped: why});
  /** Work that waited on the list keeps its number when it goes out; given a second time, the second one replaces the first. */
  const idFor = (text, ...parts) => {
    const mark = markOf(text);
    return mark && !s.orders.has(mark) ? mark : workId(s.session, ...parts);
  };

  const spawn = (block, at) => {
    const args = block.arguments ?? {};
    const tasks = Array.isArray(args.tasks) ? args.tasks : [args];
    calls.set(block.id, tasks.map((t, i) => {
      const text = String(t.task ?? t.assignment ?? t.prompt ?? '');
      const {context = '', ...rest} = args;
      delete rest.tasks;
      const order = open({
        id: idFor(text, block.id, i), kind: 'agent', name: t.name ?? '', ref: null, model: t.model ?? '', reviewer: t.agent === 'reviewer' || /review/i.test(t.name ?? ''),
        at, lastAt: at, byOwner, ask: byOwner ? s.asks.at(-1)?.id : undefined, intent: String(args.i ?? ''), context: clip(String(context)),
        parts: [{at, text: clip(text), about: String(args.i ?? '')}], hold: holdOf(`${context}\n${text}`),
        call: {...rest, ...(context && {context: clip(String(context))}), tasks: [Array.isArray(args.tasks) ? t : Object.fromEntries(Object.entries(t).filter(([k]) => k !== 'context' && k !== 'i'))]},
      });
      // Given again after it could not start: one order, not two.
      for (const old of s.orders.values()) {
        if (old !== order && !old.dropped && (old.id === markOf(text) || (old.unstarted && flat(old.parts[0].text) === flat(order.parts[0].text)))) drop(old, 'It was ordered again');
      }
      return order;
    }));
  };

  const spawned = (id, m, at) => {
    const orders = calls.get(id);
    calls.delete(id);
    const details = m.details ?? {};
    const text = textOf(m.content);
    const names = [...text.matchAll(/`([^`]+)` \(job/g)].map(found => found[1]);
    orders.forEach((order, i) => {
      const row = (details.progress ?? []).find(p => p.index === i) ?? details.progress?.[i];
      const ref = row?.id ?? details.results?.[i]?.id ?? names[i];
      if (m.isError || !ref) {
        order.unstarted = clip(text, 400) || 'It did not start';
        return;
      }
      order.ref = ref;
      order.lastAt = order.sent = at;
      const before = current.get(ref);
      // The name went to a new agent after a restart. What the old one was at is not done by that.
      if (before && !before.ended && !before.dropped) {
        if (flat(before.parts[0].text) === flat(order.parts[0].text)) drop(before, 'It was ordered again');
        else before.ended = {at, ok: false, status: 'lost', report: ''};
      }
      current.set(ref, order);
      // One that ran in the foreground comes back with its result.
      const result = details.results?.[i];
      if (result) end(ref, result.exitCode === 0 && !result.aborted, result.exitCode === 0 ? 'done' : 'failed', at, String(result.output ?? ''));
    });
  };

  const sentTo = ({ref, text, about, id, owner}, at, unsure) => {
    const now = current.get(ref);
    const mark = markOf(text);
    // The same work goes on while it is not finished, after it failed, and when what was finished only waited for this word.
    if (now && (!now.ended || !now.ended.ok || (mark ? now.id === mark : now.hold && FREES.test(text)))) {
      now.parts.push({at, text, about});
      if (now.parts.length > 30) now.parts.splice(1, 1);
      now.lastAt = now.sent = at;
      const hold = holdOf(text);
      if (hold) now.hold = hold;
      else if (now.hold && (mark || FREES.test(text))) now.hold = null;
      if (now.ended) Object.assign(now, {ended: null, used: null});
      if (unsure) now.unsure = at;
      return;
    }
    const order = open({
      id: idFor(text, id, 0), kind: 'message', name: ref, ref, sent: at, model: now?.model ?? '', reviewer: now?.reviewer ?? /review/i.test(ref), at, lastAt: at, byOwner: owner, ask: owner ? s.asks.at(-1)?.id : undefined,
      intent: about, context: '', parts: [{at, text, about}], hold: holdOf(text), ...(now && {after: now.id}), ...(unsure && {unsure: at}),
    });
    if (now && !now.used) now.used = {at, how: 'answered'};
    current.set(ref, order);
  };

  const end = (ref, ok, status, at, report = '') => {
    if (!s.ends.has(ref)) s.ends.set(ref, []);
    const ends = s.ends.get(ref);
    const last = ends.at(-1);
    // omp tells one end in several ways, the short receipt first.
    if (last && at - last.at < 5000 && last.ok === ok) {
      if (report.length > last.report.length) last.report = clip(report);
    } else ends.push({at, ok, status, report: clip(report)});
    const order = current.get(ref);
    if (!order) return;
    order.ended = ends.at(-1);
    order.lastAt = Math.max(order.lastAt, at);
    delete order.unsure;
  };

  /** What names the result of an order, looked for again only when the order or its result says something new. */
  const named = new Map();
  const namesOf = order => {
    const said = [order.ended.report, order.said, order.context, order.parts.length, order.parts.at(-1).at];
    const known = named.get(order.id);
    if (known && said.every((v, i) => v === known.said[i])) return known.names;
    // Not by the agent's name: an order to somebody else often says who works beside it. Nor by what it was given to
    // start from, except for the branch a reviewer was given to judge.
    const result = `${order.ended.report}\n${order.said ?? ''}`;
    const given = new Set(namesIn(`${order.context}\n${order.parts.map(p => p.text).join('\n')}`));
    const names = [...namesIn(result).filter(name => !given.has(name) || (order.reviewer && name.startsWith('task/'))), ...reportsIn(result, order.ref), `${order.ref}.md`, `agent://${order.ref}`];
    named.set(order.id, {said, names});
    return names;
  };

  /** Whatever the lead does or says after a result came back and that names it, is what became of it. */
  const uses = (text, at, how) => {
    if (!text) return;
    for (const order of s.orders.values()) {
      if (!order.ended || order.used || order.ended.at >= at) continue;
      if (namesOf(order).some(n => text.includes(n))) order.used = {at, how};
    }
  };

  /** Those of the owner's messages whose turn is not over yet. */
  let answering = [];

  const message = (m, at, id) => {
    if (m.role === 'assistant') {
      const blocks = typeof m.content === 'string' ? [{type: 'text', text: m.content}] : m.content ?? [];
      let acts = false;
      for (const b of blocks) {
        if (b.type === 'text') uses(b.text, at, 'told');
        if (b.type !== 'toolCall') continue;
        acts = true;
        const args = b.arguments ?? {};
        const ref = b.name === 'write' ? toAgent(args.path) : null;
        // Writing down what was asked is not yet doing it.
        if (!LOOKS.has(b.name) && !/\bcli\.mjs request\b/.test(args.command ?? '')) for (const ask of answering) ask.worked = true;
        if (!LOOKS.has(b.name)) uses(JSON.stringify(args), at, ref || b.name === 'task' ? 'ordered on' : 'acted on');
        if (b.name === 'task') spawn(b, at);
        else if (ref && !NOBODY.test(ref) && typeof args.content === 'string' && args.content.trim()) calls.set(b.id, {ref, text: clip(args.content), about: String(args.i ?? ''), id: b.id, owner: byOwner});
      }
      if (!acts && m.stopReason === 'stop') {
        byOwner = false;
        for (const ask of answering) ask.over = at;
        answering = [];
      }
      return;
    }
    if (m.role === 'toolResult') {
      const call = calls.get(m.toolCallId);
      if (!call) return;
      if (Array.isArray(call)) return spawned(m.toolCallId, m, at);
      calls.delete(m.toolCallId);
      if (!m.isError) sentTo(call, at);
      return;
    }
    if (m.role === 'user' && !m.parentIrc && m.attribution === 'user') {
      byOwner = true;
      const text = textOf(m.content);
      s.asks.push({id, at, text: clip(text || '(a picture)', 4000)});
      if (s.asks.length > 500) s.asks.shift();
      answering.push(s.asks.at(-1));
    }
  };

  /** What was asked for and never answered was cut off with the program: nobody knows whether it arrived. */
  const restarted = at => {
    s.restartedAt = at;
    byOwner = false;
    for (const [id, call] of calls) {
      if (Array.isArray(call)) for (const order of call) order.unstarted = 'The lead chat ended while this was being started';
      else sentTo(call, at, true);
      calls.delete(id);
    }
  };

  const custom = (entry, at) => {
    const data = entry.data ?? entry.details ?? {};
    const text = textOf(entry.content);
    switch (entry.customType) {
      case 'session_exit':
      case 'session_activation':
        return restarted(at);
      case SENT:
        if (data.id && data.to && data.text) sentTo({ref: data.to, text: clip(String(data.text)), about: String(data.what ?? ''), id: data.id, owner: false}, at);
        return;
      case 'fleet-receipt':
        if (data.kind === 'agent') end(data.name, data.status === 'done' || data.status === 'completed', data.status, at, String(data.summary ?? ''));
        return;
      case 'job_result':
        for (const p of data.result?.details?.progress ?? []) if (p.id && p.status !== 'pending' && p.status !== 'running') end(p.id, p.status === 'completed', p.status, at);
        return;
      case 'async-result':
        for (const [, ref, status, rest] of text.matchAll(/<task-result id="([^"]+)"[^>]*? status="([^"]+)"[^>]*>([\s\S]*?)(?=<\/task-result>|<task-result |$)/g)) end(ref, status === 'completed', status, at, rest.replace(/<\/?output>/g, '').trim());
        // A turn that a message woke is told without that frame.
        for (const j of data.jobs ?? []) if (j.type === 'task' && j.agentId) end(j.agentId, j.status === 'completed', j.status, at, data.jobs.length === 1 && !text.includes('<task-result') ? text.replace(/<[^>]*>/g, '').split('below.\n').at(-1).trim() : '');
        return;
      case 'irc:incoming': {
        const from = data.from ?? text.match(/message from agent `([^`]+)`/)?.[1];
        const order = current.get(from);
        if (!order) return;
        order.lastAt = at;
        order.said = clip(String(data.message ?? text), 4000);
        delete order.unsure;
      }
    }
  };

  s.add = entry => {
    const at = Date.parse(entry.timestamp) || s.lastAt;
    s.lastAt = Math.max(s.lastAt, at);
    switch (entry.type) {
      case 'session':
        s.session = entry.id;
        s.cwd = entry.cwd;
        return;
      case 'message':
        return message(entry.message, at, entry.id);
      case 'custom':
      case 'custom_message':
        return custom(entry, at);
      case 'model_usage': {
        // omp has a small model put a short name on each agent it starts.
        if (entry.purpose !== 'task-label') return;
        const body = entry.completion?.prompt?.replace(/^<user>\n/, '').slice(0, 200);
        const title = entry.completion?.reply?.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1].trim();
        const order = body && title && [...s.orders.values()].findLast(o => o.kind === 'agent' && !o.title && o.parts[0].text.includes(body));
        if (order) order.title = title;
      }
    }
  };
  /** Calls the program never got to answer, as when it was killed and nobody opened the chat again. */
  s.hanging = () => [...calls.values()].flatMap(c => (Array.isArray(c) ? c.map(o => o.id) : [{...c}]));
  s.currentOf = ref => current.get(ref);
  return s;
};
