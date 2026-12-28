import {mask} from './mask.mjs';

/** The most lines of one conversation that are kept; older ones make way. What it was asked is kept apart. */
const MOST_ITEMS = 600;
const LONGEST = 6000;
/** Commands and code that take less than this are not worth listing as jobs. */
export const LONG_JOB = 30_000;
const JOB_TOOLS = new Set(['bash', 'eval']);
const JOB_ENDS = {completed: 'finished', failed: 'failed', cancelled: 'failed'};
const PRIVATE_ICONS = /[\ue000-\uf8ff\u{f0000}-\u{fffff}]/gu;
const PLAIN = {read: 'Reading files', grep: 'Searching the code', glob: 'Looking for files', edit: 'Editing files', write: 'Writing a file', bash: 'Running a command', eval: 'Running code', task: 'Starting agents', web_search: 'Searching the web', wait: 'Waiting for a job', ask: 'Asking a question'};

const clip = (text, most) => (text.length > most ? `${text.slice(0, most).trimEnd()}…` : text);
const textOf = content => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter(b => b.type === 'text').map(b => b.text).join('\n') : '').trim();
/** What an agent handed back: words, or a structure such as a reviewer's, whose words are read out. */
const resultText = data =>
  typeof data === 'string' || Array.isArray(data) ? textOf(data) : Object.values(data ?? {}).filter(v => typeof v === 'string').join('\n\n').trim();
const toLead = path => /^agent:\/\/(Main|\d+)$/.test(path ?? '');
const toAgent = path => /^agent:\/\/([\w.-]+)(?:\?.*)?$/.exec(path ?? '')?.[1];

/** Plain name for a model id, stripping provider prefixes and effort suffixes. */
export const plainModel = raw => {
  if (typeof raw !== 'string') return null;
  const id = raw.trim().split('/').at(-1).split(':')[0].trim();
  if (!id) return null;
  const claude = id.match(/^claude-(?:\d+(?:[.-]\d+)*-)?(opus|sonnet|haiku)\b/i);
  if (claude) return claude[1][0].toUpperCase() + claude[1].slice(1).toLowerCase();
  if (/^claude\b/i.test(id)) {
    const words = id
      .replace(/^claude[-_]?/i, '')
      .replace(/-\d{8}$/, '')
      .split(/[-_]+/)
      .filter(w => w && !/^\d+(?:\.\d+)*$/.test(w))
      .map(w => w[0].toUpperCase() + w.slice(1).toLowerCase());
    return words.length ? `Claude ${words.join(' ')}` : 'Claude';
  }
  if (/^gemini\b/i.test(id)) {
    const words = id
      .replace(/^gemini[-_]?/i, '')
      .replace(/-\d{8}$/, '')
      .replace(/-(?:preview|exp|latest)(?:-\d{2}-\d{2})?$/i, '')
      .split(/[-_]+/)
      .filter(w => w && !/^\d+(?:\.\d+)*$/.test(w))
      .map(w => w[0].toUpperCase() + w.slice(1).toLowerCase());
    return words.length ? `Gemini ${words.join(' ')}` : 'Gemini';
  }
  return id.replace(/-\d{8}$/, '');
};

/** The company behind a provider or model id, for 24-hour totals. */
export const makerOf = (provider, rawModel) => {
  const text = `${provider ?? ''} ${rawModel ?? ''}`.toLowerCase();
  if (text.includes('anthropic') || text.includes('claude')) return 'Claude';
  if (text.includes('google') || text.includes('gemini')) return 'Gemini';
  if (/\b(?:openai|codex)\b/.test(text) || /\bgpt[-_]/.test(text)) return 'OpenAI';
  return null;
};

/** Gathers from one omp session file, entry by entry, what the summary and the reading view need. */
export const readSession = () => {
  const toolStarts = new Map();
  const s = {
    id: null,
    cwd: null,
    title: '',
    task: '',
    context: '',
    agent: null,
    model: null,
    provider: null,
    startedAt: 0,
    lastAt: 0,
    /** Active time spent working across finished turns, in ms. */
    workedMs: 0,
    /** When the current active turn began, or 0 while idle/finished. */
    workStart: 0,
    tokens: 0,
    cost: 0,
    /** Tokens per maker per minute (`maker:minute -> tokens`), for 24-hour totals. */
    usageBuckets: new Map(),
    /** 'running' until a turn ends with words and no action, or ends in an error. */
    turn: 'running',
    exited: false,
    /** How the last assistant message stopped. */
    stop: null,
    /** The program running this chat ended or started again, and nothing has happened since. */
    cut: false,
    /** Long commands and code, by the call that started them. Only the call's stated purpose is kept, never the command. */
    jobs: new Map(),
    /** The calls of the last message that have no answer yet, in order. omp starts nothing after a `wait` until it returns. */
    unanswered: new Map(),
    /** Commands and services still running behind the conversation, by name, and when omp ends each at the latest. */
    background: new Map(),
    /** Agents this one wrote to and has not heard from since. */
    awaiting: new Set(),
    /** Its last message ran something else beside its `wait`, so it waits for that and not for an answer. */
    waitsForWork: false,
    /** What its last `wait` was for, in its own words. */
    waitsFor: '',
    /** Since when it has done nothing but wait, or 0. A wait that runs out and is begun again goes on. */
    waitsSince: 0,
    doing: '',
    report: '',
    /** A question this agent sent the lead and has not heard back on. */
    askedLead: '',
    asks: new Map(),
    approvals: new Map(),
    /** When it last did something of its own: a call other than a word to an agent or a wait. */
    workedAt: 0,
    /** How agents this session started ended, by their name. */
    ended: new Map(),
    /** Messages this session sent to other agents (`write` to `agent://<peer>`). */
    sent: [],
    labels: [],
    labelOf: new Map(),
    batches: new Set(),
    /** What this chat was told had ended: a batch it saw listed as done, or a chat that sent it a message. */
    told: new Map(),
    items: [],
    dropped: 0,
  };

  const push = (kind, text, at) => {
    s.items.push({kind, text: clip(mask(text), LONGEST), at});
    if (s.items.length > MOST_ITEMS) {
      s.items.shift();
      s.dropped++;
    }
  };

  const outcome = (name, status, at) => s.ended.set(name, {ok: status === 'completed' || status === 'done', status, at});

  const endJob = (id, state, at, ran, why = '') => {
    const job = s.jobs.get(id);
    if (job?.state !== 'running') return;
    if ((ran ?? at - job.startedAt) < LONG_JOB) s.jobs.delete(id);
    else Object.assign(job, {state, why, endedAt: at, startedAt: ran ? at - ran : job.startedAt});
  };

  /** omp's own report on a background job, which it knows only by the job's name. */
  const reported = (jobId, status, at, ran) => {
    if (status === 'running') return;
    // Any other word, such as `timed_out`, is an end too, and not a good one.
    const state = JOB_ENDS[status] ?? 'failed';
    s.background.delete(jobId);
    for (const [id, job] of s.jobs) {
      if (job.jobId === jobId && job.state === 'running') endJob(id, state, at, ran, status === 'cancelled' ? 'It was cancelled' : '');
    }
  };

  const setModel = (raw, provider) => {
    if (typeof raw !== 'string' || !raw.trim()) return;
    s.model = raw.trim();
    if (provider) s.provider = provider;
    else if (s.model.includes('/')) s.provider = s.model.split('/')[0];
  };

  const startWork = at => {
    if (!s.workStart && at > 0 && !s.asks.size && !s.approvals.size) s.workStart = at;
  };

  const stopWork = (at, fallbackMs = 0) => {
    if (s.workStart) {
      if (at >= s.workStart) s.workedMs += at - s.workStart;
      s.workStart = 0;
    } else if (fallbackMs > 0) {
      s.workedMs += fallbackMs;
    }
  };

  const addUsage = (m, at) => {
    const u = m.usage;
    if (!u || typeof u !== 'object') return;
    const rawTokens = typeof u.totalTokens === 'number'
      ? u.totalTokens
      : (u.input ?? u.input_tokens ?? 0) + (u.output ?? u.output_tokens ?? 0) + (u.cacheRead ?? u.cache_read_input_tokens ?? 0) + (u.cacheWrite ?? u.cache_creation_input_tokens ?? 0);
    const tokens = Number.isFinite(rawTokens) && rawTokens > 0 ? Math.round(rawTokens) : 0;
    const rawCost = typeof u.cost?.total === 'number' ? u.cost.total : (typeof u.cost === 'number' ? u.cost : 0);
    const cost = Number.isFinite(rawCost) && rawCost > 0 ? rawCost : 0;
    if (tokens) {
      s.tokens += tokens;
      const maker = makerOf(m.provider ?? s.provider, m.model ?? s.model);
      if (maker && at > 0) {
        const minute = Math.floor(at / 60_000);
        const key = `${maker}:${minute}`;
        s.usageBuckets.set(key, (s.usageBuckets.get(key) ?? 0) + tokens);
        if (s.usageBuckets.size > 3000) {
          const keep = minute - 2880;
          for (const k of s.usageBuckets.keys()) {
            if (Number(k.slice(k.indexOf(':') + 1)) < keep) s.usageBuckets.delete(k);
          }
        }
      }
    }
    if (cost) s.cost += cost;
  };

  /** Whatever was running died with the program that ran it. */
  const cutOff = (at, stopAt = at) => {
    s.cut = true;
    stopWork(stopAt);
    s.unanswered.clear();
    s.background.clear();
    for (const id of s.jobs.keys()) endJob(id, 'failed', at, undefined, 'The lead chat restarted before it finished');
  };

  const call = (block, at) => {
    const args = block.arguments ?? {};
    // Code cells say what they are for in their title.
    const intent = [args.i, block.name === 'eval' && args.title].find(v => typeof v === 'string' && v) ?? '';
    // A wait with no reason says less than what was being done before it.
    if (intent || block.name !== 'wait') s.doing = intent || PLAIN[block.name] || 'Working';
    push('did', intent || PLAIN[block.name] || `Using ${block.name}`, at);
    if (JOB_TOOLS.has(block.name)) {
      s.jobs.set(block.id, {tool: block.name, intent, cwd: typeof args.cwd === 'string' ? args.cwd : '', jobId: null, state: 'running', why: '', startedAt: at, endedAt: 0});
    }
    if (block.name === 'wait') s.waitsFor = intent;
    if (block.name === 'ask') {
      s.asks.set(block.id, (Array.isArray(args.questions) && args.questions.map(q => q.question).join(' ')) || args.question || 'It has a question');
      stopWork(at);
    }
    if (block.name === 'write' && toLead(args.path) && typeof args.content === 'string') {
      push('told', args.content, at);
      if (args.content.includes('?')) s.askedLead = args.content;
    } else if (block.name === 'write' && toAgent(args.path)) {
      const peer = toAgent(args.path);
      s.awaiting.add(peer);
      if (typeof args.content === 'string' && args.content.trim()) {
        s.sent.push({to: peer, text: args.content.slice(0, LONGEST), at});
        if (s.sent.length > 200) s.sent.splice(0, s.sent.length - 200);
      }
    }
    if (block.name === 'yield') s.report = resultText(args.result?.data ?? args.data) || s.report;
    if (block.name === 'bash' && /\btaskStart\b/.test(args.command ?? '')) toolStarts.set(block.id, true);
  };

  const hear = (from, words, at) => {
    s.waitsSince = 0;
    push('heard', `${from === 'Main' ? 'Lead' : from}: ${words.trim()}`, at);
    if (from === 'Main') s.askedLead = '';
    s.awaiting.delete(from);
  };

  const message = (m, at, entry) => {
    s.cut = false;
    if (m.role === 'assistant') {
      s.stop = m.stopReason;
      if (m.model) setModel(m.model, m.provider);
      addUsage(m, at);
      // Every call made before this message has had its answer, so one without is not running.
      for (const [id, job] of s.jobs) if (job.state === 'running' && !job.jobId) s.jobs.delete(id);
      const blocks = typeof m.content === 'string' ? [{type: 'text', text: m.content}] : (m.content ?? []);
      const calls = blocks.filter(b => b.type === 'toolCall');
      s.unanswered = new Map(calls.map(b => [b.id, b.name]));
      s.waitsForWork = calls.some(b => b.name !== 'wait' && !(b.name === 'write' && String(b.arguments?.path).startsWith('agent://')));
      if (!calls.length || s.waitsForWork) s.waitsSince = 0;
      else if (calls.some(b => b.name === 'wait')) s.waitsSince ||= at;
      let words = '';
      let acted = false;
      for (const block of blocks) {
        if (block.type === 'text' && block.text.trim()) {
          words += `${words ? '\n' : ''}${block.text.trim()}`;
          push('said', block.text.trim(), at);
        } else if (block.type === 'toolCall') {
          acted = true;
          if (block.name !== 'wait' && !(block.name === 'write' && String(block.arguments?.path).startsWith('agent://'))) s.workedAt = at;
          call(block, at);
        }
      }
      if (words) s.report = words;
      s.turn = m.stopReason === 'error' || m.stopReason === 'aborted' ? 'error' : m.stopReason === 'stop' && !acted ? 'ended' : 'running';
      const dur = typeof m.duration === 'number' && Number.isFinite(m.duration) && m.duration > 0 ? m.duration : 0;
      if (s.turn === 'ended' || s.turn === 'error') stopWork(at, dur);
      else if (!s.workStart && at > 0 && !s.asks.size && !s.approvals.size) s.workStart = dur ? Math.max(0, at - dur) : at;
      return;
    }
    s.turn = 'running';
    if (m.role === 'toolResult') {
      const answeredAsk = s.asks.delete(m.toolCallId);
      s.unanswered.delete(m.toolCallId);
      if (answeredAsk) startWork(at);
      const details = m.details ?? {};
      if (details.async?.state === 'running') s.background.set(details.async.jobId, Infinity);
      // Started with `&`, or as a named service.
      for (const j of details.backgroundJobs ?? []) s.background.set(j.id, j.deadlineAt ?? Infinity);
      if (['running', 'ready'].includes(details.service?.state)) s.background.set(details.service.name, Infinity);
      const job = s.jobs.get(m.toolCallId);
      if (job && details.async?.state === 'running') job.jobId = details.async.jobId;
      else if (job) endJob(m.toolCallId, m.isError ? 'failed' : 'finished', at);
      // Looking at the jobs, or waiting for one, can be where its end is told.
      for (const j of details.jobs ?? details.proc?.jobs ?? []) {
        reported(j.id, j.status, at, j.durationMs);
        // Not every start says which name it was given.
        if (j.status === 'running' && !s.background.has(j.id)) s.background.set(j.id, Infinity);
      }
      for (const j of details.proc?.cancelled ?? []) reported(j.id, j.status, at);
      const output = textOf(m.content);
      if (toolStarts.delete(m.toolCallId)) {
        const name = output.match(/"name":\s*"([^"\\/]+)"/)?.[1];
        if (name) s.batches.add(name);
      }
      // As `now` lists a batch.
      for (const [, name] of output.matchAll(/"name":\s*"([^"\\/]+)",\s*"folder":\s*"[^"]*",\s*"stage":\s*"done"/g)) s.told.set(name, at);
      return;
    }
    if (m.role !== 'user' || entry.isMeta) return;
    startWork(at);
    // A message from its lead that arrived while it waited is recorded as if a user had typed it.
    if (m.parentIrc) return hear(m.parentIrc.from, m.parentIrc.body, at);
    const text = textOf(m.content);
    // A subagent's first message is its assignment, which is already shown.
    if (text && !text.startsWith('<') && !(s.task && text.includes(s.task.slice(0, 200)))) push('asked', text, at);
  };

  const custom = (entry, at) => {
    const data = entry.data ?? entry.details ?? {};
    switch (entry.customType) {
      case 'tool_execution_start':
        if (data.intent) s.doing = data.intent;
        return true;
      case 'tool_approval_requested':
        s.approvals.set(data.toolCallId, data.toolName);
        stopWork(at);
        return true;
      case 'tool_approval_resolved':
        s.approvals.delete(data.toolCallId);
        startWork(at);
        return true;
      case 'session_exit':
        s.exited = true;
        cutOff(at);
        return false;
      case 'session_activation':
        // After a crash with no session_exit, work stopped at the last recorded event, not hours later on reopen.
        cutOff(at, s.lastAt || at);
        return false;
      case 'huskyline.message': {
        // A message from another chat says how to answer it, which names the sender.
        const from = String(entry.content).match(/cli\.mjs tell '\{"to":"([^"]+)"/)?.[1];
        if (from) s.told.set(from, at);
        return false;
      }
      case 'fleet-receipt':
        if (data.kind === 'agent') outcome(data.name, data.status, at);
        return false;
      case 'launch-completion':
        for (const d of data.daemons ?? []) if (d.state !== 'running') s.background.delete(d.key);
        s.turn = 'running';
        startWork(at);
        return true;
      case 'job_result':
        s.background.delete(data.result?.details?.async?.jobId);
        // Written just before the wait for it returns.
        if (s.turn === 'running') s.lastAt = at;
        for (const p of data.result?.details?.progress ?? []) {
          if (p.description) s.labelOf.set(p.id, p.description);
          if (p.status !== 'pending' && p.status !== 'running') outcome(p.id, p.status, at);
        }
        return false;
      case 'async-result':
        for (const j of entry.details?.jobs ?? []) reported(j.jobId, j.status, at, j.durationMs);
        for (const [, name, status] of String(entry.content).matchAll(/<task-result id="([^"]+)"[^>]*? status="([^"]+)"/g)) outcome(name, status, at);
        s.turn = 'running';
        startWork(at);
        return true;
      case 'irc:incoming': {
        const [, from, words] = String(entry.content).match(/message from agent `([^`]+)`:\n\n([\s\S]*?)(?:\n\n(?:Sent while|If response expected)|\n<\/irc>|$)/) ?? [];
        if (words) hear(from, words, at);
        s.turn = 'running';
        startWork(at);
        return true;
      }
      default:
        return false;
    }
  };

  s.add = entry => {
    // One without a time happened no earlier than what stands before it.
    const at = Date.parse(entry.timestamp) || s.lastAt;
    switch (entry.type) {
      case 'session':
        s.id = entry.id;
        s.cwd = entry.cwd;
        s.startedAt = s.lastAt = at;
        if (entry.title) s.title = entry.title.replace(PRIVATE_ICONS, '').trim();
        return;
      case 'title':
      case 'title_change':
        if (entry.title) s.title = entry.title.replace(PRIVATE_ICONS, '').trim();
        return;
      case 'session_init':
        s.task = entry.task ?? '';
        s.context = entry.context ?? '';
        s.agent = entry.agent ?? null;
        if (entry.resolvedModel) setModel(entry.resolvedModel);
        startWork(at);
        return;
      case 'model_change':
        setModel(entry.model ?? entry.modelId, entry.provider);
        return;
      case 'model_usage': {
        // omp has a small model put a short label on each agent it starts; that is the goal in one line.
        if (entry.purpose !== 'task-label') return;
        const body = entry.completion?.prompt?.replace(/^<user>\n/, '').slice(0, 200);
        const title = entry.completion?.reply?.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1].trim();
        if (body && title) s.labels.push({body, title});
        return;
      }
      case 'message':
        s.lastAt = at;
        s.exited = false;
        message(entry.message, at, entry);
        return;
      case 'custom':
      case 'custom_message':
        if (custom(entry, at)) {
          s.lastAt = at;
          s.exited = false;
          s.cut = false;
        }
        return;
    }
  };

  return s;
};
