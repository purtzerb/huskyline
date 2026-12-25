import {existsSync} from 'node:fs';
import {open, readdir, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {claudeChats, moveChat} from './claude-chats.mjs';
import {HOME, inBatches, run, TERN} from './util.mjs';

const OMP_SESSIONS = join(HOME, '.omp/agent/sessions');
const PRIVATE_ICONS = /[\ue000-\uf8ff\u{f0000}-\u{fffff}]/gu;

const readHead = async file => {
  const handle = await open(file);
  try {
    const {buffer, bytesRead} = await handle.read(Buffer.alloc(16_384), 0, 16_384, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
};

export const ternSessions = async () => {
  if (!existsSync(TERN)) return [];
  const out = await run(TERN, ['ls', '--json'], {allowFailure: true, timeout: 5000});
  try {
    return JSON.parse(out).sessions;
  } catch {
    return [];
  }
};

const ompChats = async () => {
  const folders = await readdir(OMP_SESSIONS).catch(() => []);
  const files = (await Promise.all(folders.map(async f =>
    (await readdir(join(OMP_SESSIONS, f)).catch(() => [])).filter(n => n.endsWith('.jsonl')).map(n => join(OMP_SESSIONS, f, n)),
  ))).flat();
  const blocks = (await ternSessions()).flatMap(s => s.tabs.flatMap(t => t.blocks));
  const chats = await inBatches(files, 16, async file => {
    const [head, info] = await Promise.all([readHead(file), stat(file)]);
    const entries = head.split('\n').flatMap(l => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
    const session = entries.find(e => e.type === 'session');
    if (!session) return null;
    const named = entries.find(e => e.type === 'title')?.title ?? session.title;
    const block = blocks.find(b => b.live && (b.command?.includes(session.id) || (named && b.title === named)));
    return {
      id: session.id,
      agent: 'omp',
      title: named?.replace(PRIVATE_ICONS, '').trim() || '(untitled)',
      folder: session.cwd,
      at: info.mtimeMs,
      live: block ? 'open' : null,
      where: block ? 'Tern' : null,
      block: block?.id,
    };
  });
  return chats.filter(Boolean);
};

export const listChats = async () => {
  const chats = (await Promise.all([claudeChats(), ompChats()])).flat();
  return chats.map(c => ({...c, folderGone: !c.folder || !existsSync(c.folder)})).sort((a, b) => b.at - a.at);
};

const find = async id => {
  const chat = (await listChats()).find(c => c.id === id);
  if (!chat) throw new Error('That chat is no longer there');
  return chat;
};

export const openChat = async id => {
  const chat = await find(id);
  if (chat.block) {
    await run(TERN, ['focus', String(chat.block)]);
    return {opened: 'It was already open, so I brought it forward'};
  }
  if (chat.live) throw new Error(`This chat is already open in ${chat.where}`);
  if (chat.folderGone) throw new Error('Its folder was deleted, so it cannot be resumed');
  const command = chat.agent === 'omp' ? `omp --resume ${chat.id}` : `claude --resume ${chat.id}`;
  await run(TERN, ['new', 'tab', '--cwd', chat.folder, '--keep-open', '--', '/bin/zsh', '-lic', command]);
  return {opened: 'Opened in a new Tern tab'};
};

/** Moves a Claude chat out of the lists, or back. Nothing is deleted. */
export const archiveChat = async (id, restore = false) => {
  if (!/^[\da-f-]{36}$/.test(id)) throw new Error('Not a chat id');
  if (!restore) {
    const chat = await find(id);
    if (chat.agent !== 'Claude') throw new Error('Only Claude chats can be archived');
    if (chat.live) throw new Error('This chat is open. Close it first.');
  }
  if (!(await moveChat(id, {back: restore}))) throw new Error('Nothing was moved');
  return {moved: id};
};
