import {existsSync} from 'node:fs';
import {mkdir, open, readdir, readFile, rename, stat, writeFile} from 'node:fs/promises';
import {basename, dirname, join, sep} from 'node:path';
import {follow} from './follow.mjs';
import {GEMINI_DIR, readGemini} from './gemini.mjs';
import {listQueue} from './heavy.mjs';
import {allLeads, isMain, MAIN} from './lead.mjs';
import {maskOnce} from './mask.mjs';
import {runningReleases} from './release.mjs';
import {LONG_JOB, makerOf, plainModel, readSession} from './session.mjs';
import {readTasks} from './tasks.mjs';
import {linesOf} from './files.mjs';
import {DATA_DIR, expand, HOME, inBatches, loadConfig, OWNER, program, run, SETTINGS, usualName} from './util.mjs';

const OMP = program('omp');
/** No activity for this long while it says it is running: for a chat of its own, which nobody waits for. */
export const STUCK_AFTER = 10 * 60_000;
/** An agent that waits this long while nothing of its own runs waits for nothing. */
export const IDLE_AFTER = 3 * 60_000;
/** Thinking writes nothing until it is done. The longest seen took 4 minutes; after this long the model is not answering. */
export const SILENT_AFTER = 45 * 60_000;
/** After what an agent waited for has ended or answered, it has this long to go on. */
const AFTER_WAIT = 10 * 60_000;
/** However long what it waits for lasts, after this long of nothing but waiting it is worth a look. */
const LONGEST_WAIT = 90 * 60_000;
/** An agent says it waits for this when it is not somebody: the phones, which a release holds too. */
const PHONES_OR_RELEASE = /\b(releases?|app update|store build|deploy(ment)?|bundle|phones?|slot|simulators?|emulators?)\b/i;
/** Where the comparison of models runs its tries. */
const BENCH_ROOMS = SETTINGS.modelBenchRooms && expand(SETTINGS.modelBenchRooms);
/** A release runs, or a job that drives phones has its turn. */
export const phonesInUse = async () => (await runningReleases()).length > 0 || (await listQueue()).some(t => t.startedAt && t.apart === false);
/** How long before a batch's last activity its report to the lead may have arrived. */
const REPORT_LEAD = 5 * 60_000;
/** Finished work stays listed this long. */
const RECENT = 24 * 3_600_000;
/** Failed or stopped agents stay visible at most this long unless dealt with sooner. */
export const FAILED_KEEP = 4 * 3_600_000;
/** Which chats are open changes seldom, and asking starts a program. */
const LEASE_FOR = 15_000;
let leases = {key: '', at: 0};
/** Which of these omp sessions a running omp holds open, asked from omp itself. */
export const heldByOmp = async ids => {
  const key = ids.join();
  if (key === leases.key && Date.now() - leases.at < LEASE_FOR) return leases.held;
  const out = await run(existsSync(OMP) ? OMP : 'omp', ['session', 'lease', '--json', '--', ...ids], {timeout: 10_000});
  leases = {key, at: Date.now(), held: new Set(JSON.parse(out).held)};
  return leases.held;
};

const clip = (text, most) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);
/** Markdown as one plain line, keeping the first sentence. */
export const firstSentence = (text, most = 140) => {
  const line = text
    .split('\n')
    .map(l => l.replace(/^\s*(?:[-*>]|\d+\.)\s+/, '').trim())
    .find(l => l && !/^(#|```|\||<|Complete assignment thoroughly)/.test(l) && !/^\*\*[^*]+\*\*:?$/.test(l));
  if (!line) return '';
  const plain = line.replace(/[*`]+/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  return clip(plain.match(/^.{12,}?[.!?](?=\s|$)/)?.[0] ?? plain, most);
};
const shown = text => firstSentence(maskOnce(text));

/** Words written in capitals, among them the projects whose names are. */
const CAPITALS = new Set(['api', 'ui', 'db', ...(SETTINGS.areas ?? []).map(a => a.name).filter(n => /^[A-Z]{2,5}$/.test(n)).map(n => n.toLowerCase())]);
/** "ApiBillingFixes" reads as "API billing fixes". */
export const plainName = id =>
  id
    .split('.')
    .at(-1)
    .replace(/([a-z\d])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, (_, a, b, c) => (c ? `${c} ` : `${a} ${b}`))
    .split(/[ _-]+/)
    .map((w, i) => (CAPITALS.has(w.toLowerCase()) ? w.toUpperCase() : i && /^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w))
    .join(' ');

/** The project named in its name or label, else the one whose folders its assignment mentions most. */
export const projectOf = (areas, names, text) => {
  const known = [...areas.map(a => a.name), 'Huskyline'];
  for (const words of names) {
    const named = known.find(n => new RegExp(`\\b${n}\\b`, 'i').test(words));
    if (named) return named;
  }
  const count = new Map();
  for (const [token] of text.matchAll(/(?:~|\/(?:Users|Volumes)\/[^\s/`'"]+)\/[^\s`'",)]+/g)) {
    const path = token.replace(/^~/, HOME);
    const area = areas.find(a => a.folders.some(f => path === f || path.startsWith(`${f}/`)))?.name ?? (/huskyline/i.test(path) ? 'Huskyline' : null);
    if (area) count.set(area, (count.get(area) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Other';
};

const pendingQuestion = s => {
  if (s.asks.size) return [...s.asks.values()].at(-1);
  if (s.approvals.size) return `Approve its use of ${[...s.approvals.values()].at(-1)}?`;
  return null;
};

/**
 * Whether it stands still: nothing happened for a while and no command of its own is running. omp's `wait` returns when a
 * command ends, but one that was over before the wait began wakes nobody, and it then sits there for up to half an hour.
 */
export const standsStill = (s, {now, lastAt = s.lastAt}) => {
  if ([...s.background.values()].some(deadline => deadline > now)) return false;
  const [next] = s.unanswered.values();
  // Any other call without an answer is a command that is still running.
  if (next && next !== 'wait') return false;
  return now - lastAt > (next ? IDLE_AFTER : s.turn === 'ended' ? STUCK_AFTER : SILENT_AFTER);
};

/** Whether what it waits for is the lead's to bring: an answer, a "go on" or a job of the lead's own. */
const waitsForLead = s => s.unanswered.size > 0 && /\bMain\b|\bthe lead\b|\bgo[- ]on\b/i.test(s.waitsFor);

/**
 * Where a subagent stands. `ended` is what its parent recorded about it, which counts only when nothing happened after.
 * @returns {{state: 'working'|'asked'|'finished'|'failed', stuck?: boolean, doing: string, question?: string}}
 */
export const agentState = (s, {ended, parentOpen, now}) => {
  const latest = ended && ended.at >= s.lastAt - 5000 ? ended : null;
  const failed = why => ({state: 'failed', doing: why});
  // `told`: the parent's own conversation recorded how it ended, so it knows.
  if (latest && !latest.ok) return {...failed(latest.status === 'failed' ? shown(s.report) || 'It failed' : 'It was stopped'), told: true};
  if (s.turn === 'error') return failed('It stopped on an error');
  // Also when it has only answered a message since its result was delivered there.
  const delivered = latest || (ended?.ok && s.workedAt <= ended.at + 5000);
  if (s.turn === 'ended' || latest) return {state: 'finished', doing: shown(s.report) || 'Done', ...(delivered && {told: true})};
  if (s.exited || !parentOpen) return failed('Its chat closed before it finished');
  // One that only waits for the lead's answer has asked for it, which is told apart.
  const stuck = standsStill(s, {now}) && !(s.askedLead && s.unanswered.size && !s.waitsForWork) && !waitsForLead(s);
  const doing = shown(s.doing) || 'Getting started';
  if (s.askedLead) return {state: 'asked', stuck, doing, question: shown(s.askedLead)};
  return {state: 'working', stuck, doing};
};

/** Who started an agent, and so recorded how it ended: another agent, or else the chat itself. */
const bossOf = (ref, byRef, chat) => byRef.get(ref.slice(0, ref.lastIndexOf('.'))) ?? chat;

/**
 * An agent that waits for something that is still there is not stuck: an agent it wrote to or names, one of its own, a
 * release or a phone. It is once that has ended or answered and it still does nothing, and after `LONGEST_WAIT` anyway.
 * `heldAt` remembers when each was last seen waiting, as a release that is over leaves nothing behind to say when.
 */
const spareWaiting = async (rows, {now, heldAt, phonesTaken}) => {
  const candidates = rows.filter(r => r.row.stuck);
  if (!candidates.length) return;
  const byRef = new Map(rows.map(r => [r.ref, r]));
  const alive = o => ['working', 'asked'].includes(o.row.state);
  const gettingOn = o => alive(o) && !o.row.stuck;
  const naming = new Map(rows.map(o => [o, new RegExp(`\\b${o.ref.replaceAll('.', '\\.')}\\b`)]));
  const peersOf = new Map(rows.map(r => {
    const {ref, s} = r;
    if (!s.unanswered.size) return [r, []];
    // A command beside the wait is what it waits for, not an answer from someone it wrote to.
    const written = s.waitsForWork ? [] : [...s.awaiting].flatMap(peer => byRef.get(peer) ?? []);
    const named = rows.filter(o => o !== r && naming.get(o).test(s.waitsFor));
    return [r, [...new Set([...written, ...named, ...rows.filter(o => o.ref.startsWith(`${ref}.`))])]];
  }));
  // Written to, and it has not stirred since: it was asked and is about to start.
  const asked = ({s}, peer) => !s.waitsForWork && s.awaiting.has(peer.ref) && peer.row.state === 'finished' && s.sent.some(m => m.to === peer.ref && m.at >= peer.s.lastAt);
  // Each one found to be fine can mean that whoever waits for it is too.
  for (let found = true; found; ) {
    found = false;
    for (const r of candidates) if (r.row.stuck && peersOf.get(r).some(p => gettingOn(p) || asked(r, p))) found = !(r.row.stuck = false);
  }
  // Behind one that stands still itself, that one is the news. In a ring of them nobody would be, so they all stay.
  const reaches = (from, end, seen = new Set()) => peersOf.get(from).filter(alive).some(o => o === end || (!seen.has(o) && reaches(o, end, seen.add(o))));
  for (const r of candidates.filter(r => r.row.stuck && peersOf.get(r).some(alive) && !reaches(r, r))) r.row.stuck = false;

  let taken;
  for (const r of candidates) {
    const {s, row} = r;
    const [next] = s.unanswered.values();
    if (next !== 'wait') continue;
    if (row.stuck && !s.waitsForWork) {
      if (PHONES_OR_RELEASE.test(s.waitsFor) && (await (taken ??= phonesTaken().catch(() => false)))) row.stuck = false;
      else {
        const over = Math.max(heldAt.get(s.id) ?? 0, ...peersOf.get(r).filter(p => !alive(p)).map(p => p.s.lastAt));
        if (now - over < AFTER_WAIT) {
          row.stuck = false;
          continue;
        }
        // Told from when it was worth it, not from its last word.
        if (over + AFTER_WAIT > s.lastAt) row.dueAt = over + AFTER_WAIT;
      }
    }
    if (row.stuck) continue;
    heldAt.set(s.id, now);
    if (s.waitsSince && now - s.waitsSince >= LONGEST_WAIT) Object.assign(row, {stuck: true, dueAt: s.waitsSince + LONGEST_WAIT, waitingSince: s.waitsSince});
  }
};

/**
 * The same for a batch, whose own brief says its stage. `s` is its chat's session, when it has one, and `helped` whether an
 * agent of its own is getting on.
 */
export const batchState = (task, s, {open, lastAt, now, helped = false}) => {
  if (task.stage === `waiting on ${OWNER}`) return {state: 'waiting', doing: 'Waiting for your answer', question: shown(task.question || 'It needs an answer from you')};
  if (task.stage === 'done') return {state: 'finished', doing: shown(s?.report ?? '') || 'Done'};
  if (task.unopened) return {state: 'failed', doing: 'Its chat did not open'};
  if (!s || !open) return {state: 'failed', doing: 'Its chat is closed and it is not done'};
  const question = pendingQuestion(s);
  if (question) return {state: 'waiting', doing: 'Waiting for your answer', question: shown(question)};
  if (s.turn === 'error') return {state: 'failed', doing: 'It stopped on an error'};
  const stuck = !helped && standsStill(s, {now, lastAt});
  if (task.stage === 'reviewing') return {state: 'reviewing', stuck, doing: shown(s.doing) || 'A fresh agent is checking it'};
  return {state: 'working', stuck, doing: shown(s.doing) || 'Getting started'};
};

/** What the lead chat's own turn is at. */
const leadState = (s, {busy, now}) => {
  const question = pendingQuestion(s);
  if (question) return {state: 'waiting', doing: 'Waiting for your answer', question: shown(question)};
  const quiet = s.cut || s.stop === 'aborted' || s.lastAt <= s.startedAt;
  if (!quiet && s.turn === 'error') return {state: 'failed', doing: 'It stopped on an error'};
  if (quiet || s.turn === 'ended') return {state: 'idle', doing: 'Waiting for a message'};
  // A long job of its own is reason enough to say nothing for a while.
  return {state: 'working', stuck: !busy && now - s.lastAt > STUCK_AFTER, doing: shown(s.doing) || 'Getting started'};
};

/** The lead's own long running commands and code, named by what each call said it was for. */
const jobRows = (parent, chat, areas, now) =>
  [...parent.jobs].flatMap(([call, job]) => {
    if (job.state !== 'running') return [];
    const ran = now - job.startedAt;
    if (ran < LONG_JOB) return [];
    return [{
      id: `job:${chat}:${call}`, kind: 'job', plain: true,
      name: shown(job.intent) || (job.tool === 'eval' ? 'Running code' : 'Running a command'),
      project: projectOf(areas, [job.intent], job.cwd),
      goal: 'Run by the lead chat itself',
      state: 'working',
      doing: job.why || (job.jobId ? 'Running in the background' : 'Running'),
      minutes: Math.floor(ran / 60_000),
      startedAt: job.startedAt, lastAt: job.startedAt,
    }];
  });

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const taskBranches = text => [...new Set(String(text ?? '').match(/\btask\/[\w-]+/g))];

const isReviewer = r => r.s.agent === 'reviewer' || /review/i.test(r.row.name);

/** Whether text names this failed agent (by task branch or ref; a plain one-word ref must be `agent://Ref` or backticked). */
const mentionsFailed = (text, failed, branches) => {
  if (!text) return false;
  if (branches.some(b => new RegExp(`${escapeRe(b)}(?![\\w-])`).test(text))) return true;
  const ref = failed.ref;
  if (!ref || ref.length < 4) return false;
  const esc = escapeRe(ref);
  if (/[A-Z].*[A-Z]|[-_.]/.test(ref)) return new RegExp(`(?<![\\w-])${esc}(?![\\w-])`).test(text);
  return new RegExp(`(?:agent://${esc}(?![\\w-])|\`${esc}\`)`).test(text);
};

/** Whether a later non-reviewer agent (started after the failure) or a later lead message took over this failed agent's work. */
const takenOver = (failed, rows, sent) => {
  const branches = taskBranches(failed.s.task);
  for (const other of rows) {
    if (other === failed || other.row.state === 'failed' || isReviewer(other)) continue;
    if (other.s.startedAt <= failed.s.lastAt || other.s.lastAt <= failed.s.lastAt) continue;
    if (mentionsFailed(other.s.task, failed, branches)) return true;
    if (failed.row.goal && other.row.goal === failed.row.goal && other.row.project === failed.row.project) return true;
  }
  for (const msg of sent) {
    if (msg.at <= failed.s.lastAt || msg.to === failed.ref) continue;
    if (mentionsFailed(msg.text, failed, branches)) return true;
  }
  return false;
};

const MAKER_ORDER = ['Claude', 'Gemini'];

/** Model, active time worked, tokens and list-price cost recorded on a session. Unknown fields are omitted, never 0. */
const usageFields = (s, {state, stuck}, time) => {
  if (!s) return {};
  const model = plainModel(s.model);
  const maker = makerOf(s.provider, s.model);
  const active = ['working', 'reviewing'].includes(state) && !stuck;
  const end = active ? Math.max(time, s.lastAt) : s.lastAt;
  const open = s.workStart && end > s.workStart ? end - s.workStart : 0;
  const workedMs = Math.round(s.workedMs + open);
  const listCost = s.cost > 0 ? Math.round(s.cost * 10_000) / 10_000 : 0;
  return {
    ...(model && {model}),
    ...(maker && {maker}),
    ...(workedMs > 0 && {workedMs}),
    ...(s.tokens > 0 && {tokens: s.tokens}),
    ...(listCost > 0 && {listCost}),
  };
};

/** Last 24 hours per maker: how many agents ran on it and how many tokens omp recorded. */
const makerTotals = (sessions, time) => {
  const cutoff = Math.floor((time - RECENT) / 60_000);
  const byMaker = new Map();
  const add = (maker, tokens) => {
    let entry = byMaker.get(maker);
    if (!entry) byMaker.set(maker, (entry = {agents: 0, tokens: 0}));
    entry.agents++;
    entry.tokens += tokens;
  };
  for (const s of sessions) {
    if (!s) continue;
    const recent = new Map();
    for (const [key, tokens] of s.usageBuckets) {
      const sepAt = key.indexOf(':');
      if (Number(key.slice(sepAt + 1)) < cutoff) continue;
      const maker = key.slice(0, sepAt);
      recent.set(maker, (recent.get(maker) ?? 0) + tokens);
    }
    if (recent.size) {
      for (const [maker, tokens] of recent) add(maker, tokens);
    } else if (time - s.lastAt < RECENT) {
      const maker = makerOf(s.provider, s.model);
      if (maker) add(maker, 0);
    }
  }
  return [...byMaker]
    .sort(([a], [b]) => {
      const ia = MAKER_ORDER.indexOf(a), ib = MAKER_ORDER.indexOf(b);
      if (ia !== ib) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      return a.localeCompare(b);
    })
    .map(([maker, {agents, tokens}]) => ({maker, agents, ...(tokens > 0 && {tokens})}));
};

const batchName = items => {
  const numbers = items.flatMap(i => (i.number ? [i.number] : []));
  if (items.length === 1) return numbers.length ? `Todo ${numbers[0]}` : 'One todo';
  return numbers.length === items.length ? `Todos ${numbers.join(', ')}` : `${items.length} todos`;
};

const sessionHead = async file => {
  const handle = await open(file);
  try {
    const {buffer, bytesRead} = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
    for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
      try {
        const entry = JSON.parse(line);
        if (entry.type === 'session') return entry;
      } catch {
        // cut off, or not written yet
      }
    }
    return null;
  } finally {
    await handle.close();
  }
};

/** Subagent transcripts lie in a folder named after their session, theirs in turn under it. */
const subFiles = async (folder, strict = false) => {
  const entries = await readdir(folder, {withFileTypes: true}).catch(error => {
    if (strict) throw error;
    return [];
  });
  const found = await Promise.all(entries.map(async e => {
    const path = join(folder, e.name);
    if (e.isDirectory()) return e.name === 'local' || e.name === 'blobs' ? [] : subFiles(path, strict);
    return e.name.endsWith('.jsonl') && e.name !== 'changes.jsonl' && !e.name.startsWith('__') ? [path] : [];
  }));
  return found.flat();
};

/**
 * The batches a chat started, which is all that is wanted of a closed one. Only the lines that can say so are read,
 * and nothing else of the conversation is kept.
 */
const batchesOf = async file => {
  const session = readSession();
  const awaited = [];
  for await (const line of linesOf(file)) {
    const starts = line.includes('taskStart');
    if (!starts && !awaited.some(id => line.includes(id))) continue;
    try {
      const entry = JSON.parse(line);
      session.add(entry);
      const {message} = entry;
      if (starts && message?.role === 'assistant') awaited.push(...message.content.flatMap(b => (b.type === 'toolCall' ? [b.id] : [])));
      else if (message?.role === 'toolResult') awaited.splice(awaited.indexOf(message.toolCallId) >>> 0, 1);
    } catch {
      // half written
    }
  }
  return session.batches;
};

export const createAgents = ({
  sessions = join(HOME, '.omp/agent/sessions'),
  lead,
  leadChats = () => (lead ? [{...MAIN, folder: lead}] : allLeads()),
  areas = loadConfig,
  held = heldByOmp,
  handledFile = join(DATA_DIR, 'agents-handled.json'),
  gemini = GEMINI_DIR,
  benchRooms = BENCH_ROOMS,
  phonesTaken = phonesInUse,
  now = Date.now,
} = {}) => {
  const heads = new Map();
  /** When each agent was last seen waiting for something that was still there. */
  const heldAt = new Map();

  const loadHandled = async () => {
    if (!handledFile) return {};
    try {
      const parsed = JSON.parse(await readFile(handledFile, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  };

  const saveHandled = async map => {
    if (!handledFile) return;
    await mkdir(dirname(handledFile), {recursive: true});
    const tmp = `${handledFile}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, `${JSON.stringify(map, null, 2)}\n`, {mode: 0o600});
    await rename(tmp, handledFile);
  };
  const readers = new Map();
  /** Closed lead chats: their batches, and the size and time they were read at. */
  const closed = new Map();
  /** What can be read in the view, by the id shown in the list. */
  let known = new Map();
  /**
   * Of an open lead's agents, those that are done: the conversation, and when it ended. Whoever started one has recorded so, omp has
   * closed its session after its last words, and no question of its to the lead is open. Written to again, it is none of these.
   */
  let endedFiles = new Map();

  const read = async file => {
    let reader = readers.get(file);
    if (!reader) readers.set(file, (reader = follow(file, readSession)));
    await reader.update();
    return reader;
  };

  /** Every top-level session file with the folder it works in. */
  const mainSessions = async () => {
    const folders = await readdir(sessions).catch(() => []);
    const files = (await Promise.all(folders.map(async f =>
      (await readdir(join(sessions, f)).catch(() => [])).filter(n => n.endsWith('.jsonl')).map(n => join(sessions, f, n)),
    ))).flat();
    await inBatches(files.filter(f => !heads.has(f)), 16, async file => {
      const head = await sessionHead(file).catch(() => null);
      if (head) heads.set(file, {id: head.id, cwd: head.cwd});
    });
    // File names begin with when they were made, so the last one for a folder is its newest.
    return files.filter(f => heads.has(f)).sort((a, b) => basename(a).localeCompare(basename(b))).map(file => ({file, ...heads.get(file)}));
  };

  const closedBatches = async file => {
    for (const path of readers.keys()) {
      if (path === file || path.startsWith(`${file.slice(0, -'.jsonl'.length)}${sep}`)) readers.delete(path);
    }
    const info = await stat(file);
    const stamp = `${info.size}:${info.mtimeMs}`;
    let kept = closed.get(file);
    if (kept?.stamp !== stamp) closed.set(file, (kept = {stamp, batches: await batchesOf(file)}));
    return kept.batches;
  };

  const readList = async () => {
    const all = areas();
    const main = await mainSessions();
    const byFolder = new Map(leadChats().map(l => [l.folder, l]));
    const leads = main.filter(s => byFolder.has(s.cwd));
    const tasks = (await Promise.all(all.map(async a => (await readTasks(a.tasks)).map(t => ({...t, area: a.name}))))).flat();
    const chatOf = new Map(main.map(s => [usualName(s.cwd), s]));
    const ids = [...leads, ...tasks.flatMap(t => chatOf.get(usualName(t.folder)) ?? [])].map(s => s.id);
    const open = ids.length ? await held(ids) : new Set();
    const time = now();
    const found = new Map();
    const agents = [];
    const counted = [];
    const startedBatches = new Set();
    /** Ends of batches that an open lead's own conversation holds, by batch name or chat id, and when. */
    const toldLead = new Map();
    let leadOpen = false;
    const ended = new Map();

    for (const session of leads) {
      if (!open.has(session.id)) {
        for (const name of await closedBatches(session.file)) startedBatches.add(name);
        continue;
      }
      closed.delete(session.file);
      const reader = await read(session.file);
      const parent = reader.state;
      for (const name of parent.batches) startedBatches.add(name);
      for (const [key, at] of parent.told) toldLead.set(key, Math.max(at, toldLead.get(key) ?? 0));
      const its = byFolder.get(session.cwd);
      if (isMain(its)) leadOpen = true;
      const jobs = jobRows(parent, session.id, all, time);
      const turn = leadState(parent, {busy: jobs.some(j => j.state === 'working'), now: time});
      // Its conversation is opened from here only while it needs the owner.
      if (turn.state === 'waiting') found.set(session.id, {reader, chat: session.id});
      counted.push(parent);
      agents.push({id: session.id, kind: 'lead', ...(turn.state !== 'waiting' && {plain: true}), name: isMain(its) ? 'Lead chat' : `${its.name} lead chat`, project: its.projects?.[0] ?? 'Other', ...(!isMain(its) && {lead: its.id}), goal: shown(parent.title), ...turn, ...usageFields(parent, turn, time), startedAt: parent.startedAt, lastAt: parent.lastAt}, ...jobs);
      const files = await subFiles(session.file.slice(0, -'.jsonl'.length));
      const subs = (await Promise.all(files.map(async file => {
        const sub = await read(file);
        return sub.state.id && {reader: sub, s: sub.state, ref: basename(file, '.jsonl'), file};
      }))).filter(Boolean);
      // An agent's own agents are recorded by it, not by the lead.
      const byRef = new Map(subs.map(x => [x.ref, x.s]));
      const rows = subs.map(({reader: sub, s, ref, file}) => {
        const boss = bossOf(ref, byRef, parent);
        const label = boss.labelOf.get(ref) ?? boss.labels.findLast(l => s.task.includes(l.body))?.title ?? '';
        const name = plainName(ref);
        found.set(s.id, {reader: sub, chat: session.id, name, ref});
        counted.push(s);
        return {
          s, ref, file, recorded: boss.ended.get(ref),
          row: {
            id: s.id, kind: 'agent', chat: session.id, ...(!isMain(its) && {lead: its.id}), ref, name, goal: shown(label || s.task),
            project: projectOf(all, [name, label], `${s.task}\n${s.context}`),
            ...agentState(s, {ended: boss.ended.get(ref), parentOpen: true, now: time}),
            startedAt: s.startedAt, lastAt: s.lastAt,
          },
        };
      });
      await spareWaiting(rows, {now: time, heldAt, phonesTaken});
      // A reviewer at work names the branch it checks; whoever reported that branch is being reviewed.
      for (const reviewer of rows) {
        if (reviewer.row.state !== 'working' || !isReviewer(reviewer)) continue;
        const branches = new Set(`${reviewer.s.context}\n${reviewer.s.task}`.match(/\btask\/[\w-]+/g));
        for (const other of rows) {
          if (other === reviewer || other.row.state !== 'finished') continue;
          if (![...branches].some(b => new RegExp(`${b}(?![\\w-])`).test(other.s.report))) continue;
          Object.assign(other.row, {state: 'reviewing', doing: `Being checked by ${reviewer.row.name}`});
        }
      }
      for (const r of rows) {
        Object.assign(r.row, usageFields(r.s, r.row, time));
        if (r.row.state === 'failed' && takenOver(r, rows, parent.sent)) r.row.takenOver = true;
      }
      agents.push(...rows.map(r => r.row));
      for (const {file, s, recorded} of rows) if (recorded?.ok && s.exited && s.turn === 'ended' && !s.askedLead) ended.set(file, s.lastAt);
    }

    // A batch that waits on the owner is listed whoever started it.
    for (const task of tasks.filter(t => startedBatches.has(t.name) || t.stage === `waiting on ${OWNER}`)) {
      const session = chatOf.get(usualName(task.folder));
      const reader = session && (await read(session.file));
      const s = reader?.state;
      // Its own agents may be busy while it waits for them.
      const files = session ? await subFiles(session.file.slice(0, -'.jsonl'.length)) : [];
      const below = await Promise.all(files.map(f => stat(f).then(i => i.mtimeMs, () => 0)));
      const lastAt = Math.max(s?.lastAt ?? 0, ...below) || (await stat(join(task.folder, 'TASK.md')).then(i => i.mtimeMs, () => 0));
      const name = batchName(task.items);
      const id = session?.id ?? `batch:${task.name}`;
      if (reader) found.set(id, {reader, chat: session.id, name});
      const [first, ...more] = task.items;
      const at = {open: session && open.has(session.id), lastAt, now: time};
      let state = batchState(task, s, at);
      // Only then are its agents read: one of them may be busy with a command that says nothing for long.
      if (state.stuck && files.length) {
        const own = new Map(await Promise.all(files.map(async f => [basename(f, '.jsonl'), (await read(f)).state])));
        const busy = ([ref, a]) =>
          ['working', 'asked'].includes(agentState(a, {ended: bossOf(ref, own, s).ended.get(ref), parentOpen: true, now: time}).state) && !standsStill(a, {now: time});
        state = batchState(task, s, {...at, helped: [...own].some(busy)});
      }
      // Its report is sent just before its last words.
      const told = state.state === 'finished' && Math.max(toldLead.get(task.name) ?? 0, toldLead.get(session?.id) ?? 0) >= lastAt - REPORT_LEAD;
      if (s) counted.push(s);
      agents.push({
        id, kind: 'batch', name, project: task.area,
        goal: shown(first?.text ?? task.name) + (more.length ? ` (and ${more.length} more)` : ''),
        ...state,
        ...usageFields(s, state, time),
        ...(told && {told}),
        startedAt: s?.startedAt ?? lastAt, lastAt,
      });
    }

    for (const job of await readGemini(gemini, time)) {
      const maker = /^claude/.test(job.model) ? 'Claude' : /^gpt/.test(job.model) ? 'OpenAI' : 'Gemini';
      const name = `${maker === 'Gemini' ? maker : `Antigravity ${maker}`} ${job.kind}`;
      const goal = shown(job.goal);
      // Whoever ran `huskyline gemini` gets the answer back from it, so it is already told, unless that was cut off.
      agents.push({
        id: job.id, kind: 'agent', plain: true, name, goal,
        project: projectOf(all, [job.goal], job.folder),
        state: job.state, doing: shown(job.doing) || 'Done',
        ...(benchRooms && job.folder.startsWith(`${benchRooms}/`) && {bench: true}),
        ...(job.state !== 'working' && !job.unheard && {told: true}),
        model: plainModel(job.model), maker,
        ...(job.workedMs > 0 && {workedMs: job.workedMs}),
        ...(job.tokens > 0 && {tokens: job.tokens}),
        startedAt: job.startedAt, lastAt: job.lastAt,
      });
      counted.push({provider: 'google', model: job.model, lastAt: job.lastAt, usageBuckets: new Map(job.tokens > 0 ? [[`Gemini:${Math.floor(job.lastAt / 60_000)}`, job.tokens]] : [])});
    }

    known = found;
    endedFiles = ended;
    const handled = await loadHandled();
    const isHandled = a => {
      const entry = handled[a.id] ?? (a.ref ? handled[a.ref] : null);
      return Boolean(entry && typeof entry.at === 'number' && entry.at >= a.lastAt);
    };
    const totals = makerTotals(counted, time);
    const full = agents
      .filter(a => {
        if (a.state === 'finished') return time - a.lastAt < RECENT;
        if (a.state === 'failed') return time - a.lastAt < RECENT && !isHandled(a);
        return true;
      })
      .sort((a, b) => b.lastAt - a.lastAt);
    const forOwner = full.filter(a => !(a.state === 'failed' && a.kind !== 'batch' && (time - a.lastAt >= FAILED_KEEP || a.takenOver)));
    return {
      full: {now: time, leadOpen, agents: full, ...(totals.length && {totals})},
      forOwner: {now: time, leadOpen, agents: forOwner, ...(totals.length && {totals})},
    };
  };

  let listing = null;
  const readAll = () => (listing ??= readList().finally(() => (listing = null)));
  const list = async ({all = false} = {}) => (await readAll())[all ? 'full' : 'forOwner'];

  return {
    list,
    /** The files of the lead chats somebody wrote in since then, open or not. */
    leadFiles: async since => {
      const leads = new Set(leadChats().map(l => l.folder));
      const files = (await mainSessions()).filter(s => leads.has(s.cwd)).map(s => s.file);
      const dates = await Promise.all(files.map(f => stat(f).then(i => i.mtimeMs)));
      return files.filter((_, i) => dates[i] >= since);
    },
    /**
     * The conversations of omp by who may still want what they name: `live` ones, those of `leads`, and those of agents that have `ended`
     * by the record of whoever started them. Any other counts as live. `folders` are where the open chats sit. Null while no lead chat is
     * open. Unlike the list, which leaves out what it cannot read, this throws.
     */
    whoWorks: async () => {
      if (!(await list({all: true})).leadOpen) return null;
      const who = {live: [], leads: [], ended: [], folders: []};
      const files = (await Promise.all((await readdir(sessions, {withFileTypes: true})).filter(e => e.isDirectory()).map(async e =>
        (await readdir(join(sessions, e.name))).filter(n => n.endsWith('.jsonl')).map(n => join(sessions, e.name, n))))).flat();
      const idOf = file => basename(file, '.jsonl').split('_').at(-1);
      const open = await held(files.map(idOf));
      const leads = new Set(leadChats().map(l => l.folder));
      for (const file of files.filter(f => open.has(idOf(f)))) {
        const {cwd} = await sessionHead(file);
        who.folders.push(cwd);
        who[leads.has(cwd) ? 'leads' : 'live'].push(file);
        const below = file.slice(0, -'.jsonl'.length);
        for (const sub of existsSync(below) ? await subFiles(below, true) : []) {
          if (endedFiles.has(sub)) who.ended.push({file: sub, at: endedFiles.get(sub)});
          else who.live.push(sub);
        }
      }
      return who;
    },
    /** The files whose conversations are in memory. */
    holding: () => [...readers.keys()],
    /** The conversation from line `since` on; all of it again when `generation` no longer matches. */
    view: async ({id, since = 0, generation}) => {
      if (!known.has(id)) await list();
      const entry = known.get(id);
      if (!entry) throw new Error('That agent is no longer listed');
      await entry.reader.update();
      const s = entry.reader.state;
      const from = generation === entry.reader.generation ? Math.max(since - s.dropped, 0) : 0;
      return {
        generation: entry.reader.generation,
        start: s.dropped + from,
        total: s.dropped + s.items.length,
        task: maskOnce(s.task),
        background: maskOnce(s.context),
        report: s.turn === 'ended' ? maskOnce(s.report) : '',
        items: s.items.slice(from),
      };
    },
    /** Mark a failed or stopped agent as dealt with so it leaves the list. */
    markHandled: async ({id, why} = {}) => {
      const key = typeof id === 'string' ? id.trim() : '';
      const reason = typeof why === 'string' ? why.trim() : '';
      if (!key) throw new Error('Give the agent id or name to mark handled');
      if (!reason) throw new Error('Say why it is handled');
      const {agents: allFailed} = await list({all: true});
      const failed = allFailed.filter(a => a.state === 'failed');
      const exact = failed.find(a => a.id === key);
      const matches = exact ? [exact] : failed.filter(a => a.ref === key || a.name === key);
      if (matches.length === 0) throw new Error(`No failed agent matches "${key}"`);
      if (matches.length > 1) throw new Error(`Several failed agents match "${key}"; pass the id`);
      const target = matches[0];
      const time = now();
      const map = await loadHandled();
      for (const [k, v] of Object.entries(map)) {
        if (!v || typeof v.at !== 'number' || time - v.at >= RECENT) delete map[k];
      }
      const record = {at: time, why: reason};
      map[target.id] = record;
      if (target.ref && target.ref !== target.id) map[target.ref] = record;
      await saveHandled(map);
      return {handled: true, id: target.id, why: reason};
    },
    /** The chat that holds this agent, where omp itself can show it. */
    chatOf: id => {
      const entry = known.get(id);
      if (!entry) throw new Error('That agent is no longer listed');
      return entry;
    },
  };
};
