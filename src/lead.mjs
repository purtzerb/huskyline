import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {listChats, openChat} from './chats.mjs';
import {HOME, PRIVATE, run, TERN} from './util.mjs';

/** The lead chat is whichever omp chat works in this folder; its AGENTS.md holds the job description. */
export const LEAD_FOLDER = process.env.HUSKYLINE_LEAD ?? join(PRIVATE, 'lead');
export const isLead = chat => chat.agent === 'omp' && chat.folder === LEAD_FOLDER;

/** The same by a chat's id alone, without listing every chat. Its agents have ids and files of their own. */
export const isLeadId = async (id, sessions = join(HOME, '.omp/agent/sessions')) =>
  /^[\da-f-]{36}$/.test(id ?? '') && (await readdir(join(sessions, LEAD_FOLDER.replace(HOME, '').replaceAll('/', '-'))).catch(() => [])).some(n => n.endsWith(`_${id}.jsonl`));

/** The lead keeps its tab to itself and two batches; a third batch gets a tab of its own. */
const MOST_PANES = 3;

/** Which pane to split so a batch opens beside the lead: the first to its right, the next below that one. */
export const besideLead = (sessions, folder) => {
  for (const tab of sessions.flatMap(s => s.tabs)) {
    const lead = tab.blocks.find(b => b.live && b.cwd === folder);
    if (!lead) continue;
    if (tab.blocks.length >= MOST_PANES) return null;
    const other = tab.blocks.find(b => b !== lead);
    return other ? {block: other.id, dir: 'down'} : {block: lead.id, dir: 'right'};
  }
  return null;
};

/** A lead chat that Tern shows as open, whether or not it can take messages. */
export const leadIsOpen = async () => (await listChats()).some(c => isLead(c) && c.live);

export const openLead = async () => {
  const chats = (await listChats()).filter(isLead);
  const known = chats.find(c => c.live) ?? chats[0];
  if (known) return openChat(known.id);
  await run(TERN, ['new', 'tab', '--cwd', LEAD_FOLDER, '--keep-open', '--', '/bin/zsh', '-lic', 'omp "Tell me where everything stands."']);
  return {opened: 'Opened a new lead chat in Tern'};
};
