import {existsSync} from 'node:fs';
import {mkdir, open, readdir, readFile, rename, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {turn} from './follow.mjs';
import {DATA_DIR, expand, HOME, inBatches, SETTINGS} from './util.mjs';

/**
 * Claude Code's chats, read from the conversations it keeps on this Mac. Nothing in them is changed: archiving moves a
 * whole conversation to another folder, from where it can be brought back.
 */

const CLAUDE = join(HOME, '.claude');
const HEAD = 400_000;
const TAIL = 3_000_000;
/** Runs without a person, which Claude leaves out of its own list too. */
const NOT_A_CHAT = new Set(['sdk-cli', 'sdk-ts', 'sdk-py']);
const FILE = 'claude-chats.json';
/** Folders whose chats are left out, such as those of bots: `claude.ignoreFolders` in the settings. */
const IGNORED = (SETTINGS.claude?.ignoreFolders ?? []).map(expand);
const ignored = folder => IGNORED.some(f => folder === f || folder?.startsWith(`${f}/`));

const lines = async text => {
  const found = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    const wait = turn();
    if (wait) await wait;
    try {
      found.push(JSON.parse(line));
    } catch {
      // Cut in half where the part that was read begins or ends
    }
  }
  return found;
};

const promptIn = ({message}) => {
  const said = Array.isArray(message?.content) ? message.content.filter(p => p?.type === 'text').map(p => p.text).join(' ') : message?.content;
  const text = typeof said === 'string' ? said.replace(/\s+/g, ' ').trim() : '';
  return /^(?:<|\[Request interrupted|Caveat:|$)/.test(text) ? null : text;
};

/** What a list needs of one conversation, from its beginning and its end. */
export const summarize = entries => {
  const chat = {prompts: 0};
  for (const e of entries) {
    if (e.type === 'custom-title' && e.customTitle) chat.title = e.customTitle;
    else if (e.type === 'agent-name' && e.agentName) chat.agentName = e.agentName;
    else if (['summary', 'ai-title'].includes(e.type)) chat.title ??= e.summary ?? e.aiTitle ?? e.title;
    else if (e.type === 'last-prompt' && e.lastPrompt) chat.last = String(e.lastPrompt).replace(/\s+/g, ' ').trim();
    // The folder it started in is where it can be resumed, wherever its shell went later.
    if (e.cwd) chat.folder ??= e.cwd;
    if (e.entrypoint) chat.entrypoint ??= e.entrypoint;
    if (e.type !== 'user' || e.isMeta || e.isSidechain) continue;
    const prompt = promptIn(e);
    if (!prompt) continue;
    chat.prompts++;
    chat.first ??= prompt.slice(0, 200);
  }
  return chat;
};

const read = async (file, size) => {
  const handle = await open(file);
  const part = async (from, length) => {
    const {buffer, bytesRead} = await handle.read(Buffer.alloc(length), 0, length, from);
    return lines(buffer.toString('utf8', 0, bytesRead));
  };
  try {
    const head = await part(0, Math.min(size, HEAD));
    const from = Math.max(HEAD, size - TAIL);
    return summarize(size > HEAD ? [...head, ...(await part(from, size - from))] : head);
  } finally {
    await handle.close();
  }
};

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The chats a running Claude holds open, by id. */
const running = async root => {
  const names = (await readdir(join(root, 'sessions')).catch(() => [])).filter(n => n.endsWith('.json'));
  const found = await Promise.all(names.map(n => readFile(join(root, 'sessions', n), 'utf8').then(JSON.parse, () => null)));
  return new Map(found.filter(s => s?.sessionId && Number(s.pid) > 0 && alive(Number(s.pid))).map(s => [s.sessionId, s]));
};

/** Each conversation is read again only when it changed: some are very long, and there can be hundreds. */
export const claudeChats = async ({root = CLAUDE, folder = DATA_DIR} = {}) => {
  const projects = join(root, 'projects');
  const files = (await Promise.all((await readdir(projects).catch(() => [])).map(async p =>
    (await readdir(join(projects, p)).catch(() => [])).filter(n => n.endsWith('.jsonl')).map(n => join(projects, p, n))))).flat();
  if (!files.length) return [];
  const cache = join(folder, FILE);
  const [known, open_] = await Promise.all([readJsonFile(cache, {}).catch(() => ({})), running(root)]);
  const next = {};
  let changed = false;
  const chats = await inBatches(files, 16, async path => {
    const info = await stat(path).catch(() => null);
    if (!info) return null;
    const key = `${info.mtimeMs}:${info.size}`;
    if (known[path]?.key !== key) changed = true;
    const chat = known[path]?.key === key ? known[path].chat : await read(path, info.size).catch(() => null);
    if (!chat) return null;
    next[path] = {key, chat};
    const id = path.slice(path.lastIndexOf('/') + 1, -'.jsonl'.length);
    const live = open_.get(id);
    if (ignored(chat.folder) || (!live && (NOT_A_CHAT.has(chat.entrypoint) || !chat.prompts))) return null;
    return {
      id, agent: 'Claude', title: live?.name ?? chat.title ?? chat.agentName ?? chat.first ?? '(untitled)', folder: chat.folder, at: info.mtimeMs,
      prompts: chat.prompts, last: chat.last, live: live ? live.status ?? 'open' : null,
      // A chat the desktop app holds open must not be opened a second time in a terminal.
      where: live ? (live.entrypoint === 'claude-desktop' ? 'Claude app' : 'a terminal') : null,
    };
  });
  if (changed || Object.keys(known).length !== Object.keys(next).length) {
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writePrivate(cache, next);
  }
  return chats.filter(Boolean);
};

/** The conversations of every chat a running Claude holds open, with its own agents', and where they sit. Unlike the list, this throws at what it cannot read. */
export const openClaude = async ({root = CLAUDE} = {}) => {
  const none = error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  };
  const who = {live: [], folders: []};
  const chats = [];
  for (const name of (await readdir(join(root, 'sessions')).catch(none)).filter(n => n.endsWith('.json'))) {
    // One that closed just now has none any more.
    for (const text of [await readFile(join(root, 'sessions', name), 'utf8').catch(none)].flat()) chats.push(JSON.parse(text));
  }
  const open = chats.filter(c => alive(Number(c.pid)));
  who.folders.push(...open.map(c => c.cwd));
  const projects = open.length ? (await readdir(join(root, 'projects'), {withFileTypes: true})).filter(e => e.isDirectory()).map(e => join(root, 'projects', e.name)) : [];
  for (const project of projects) {
    const names = await readdir(project);
    for (const {sessionId: id} of open) {
      if (names.includes(`${id}.jsonl`)) who.live.push(join(project, `${id}.jsonl`));
      const agents = join(project, id, 'subagents');
      if (names.includes(id)) who.live.push(...(await readdir(agents).catch(none)).filter(n => n.endsWith('.jsonl')).map(n => join(agents, n)));
    }
  }
  return who;
};

/** Moves a conversation, and the folder of the same name beside it, out of Claude's list or back into it. */
export const moveChat = async (id, {back = false, root = CLAUDE} = {}) => {
  const [from, to] = [join(root, 'projects'), join(root, 'session-archive')][back ? 'toReversed' : 'slice']();
  for (const project of await readdir(from).catch(() => [])) {
    const file = join(from, project, `${id}.jsonl`);
    if (!existsSync(file)) continue;
    await mkdir(join(to, project), {recursive: true});
    await rename(file, join(to, project, `${id}.jsonl`));
    if (existsSync(join(from, project, id))) await rename(join(from, project, id), join(to, project, id));
    return true;
  }
  return false;
};
