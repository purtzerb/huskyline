import {readFileSync} from 'node:fs';
import {open, readdir} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {listChats, openChat} from './chats.mjs';
import {DATA_DIR, HOME, OWNER, PRIVATE, run, TERN} from './util.mjs';

/**
 * A lead chat is whichever omp chat works in a lead's folder; the AGENTS.md there holds its job description. The main lead is
 * for everything and is on no list. Others can be made for some projects only (see leads.mjs), each with a folder of its own.
 */
export const LEAD_FOLDER = process.env.HUSKYLINE_LEAD ?? join(PRIVATE, 'lead');
export const MAIN = {id: 'main', name: 'Main', projects: null, folder: LEAD_FOLDER};
export const leadsFile = (folder = DATA_DIR) => join(folder, 'leads.json');
export const leadsRoot = (folder = DATA_DIR) => join(folder, 'leads');

/** Every lead made for some projects, also the removed ones, whose chats can still hold work. Throws when the list is damaged. */
export const storedLeads = (folder = DATA_DIR) => {
  let text;
  try {
    text = readFileSync(leadsFile(folder), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const {leads} = JSON.parse(text);
  if (!Array.isArray(leads)) throw new Error('leads.json holds no list');
  return leads.map(l => ({...l, folder: join(leadsRoot(folder), l.id)}));
};

/** The main lead first. A damaged list costs the others, never the main one. */
export const allLeads = ({removed = false, folder = DATA_DIR} = {}) => {
  try {
    return [MAIN, ...storedLeads(folder).filter(l => removed || !l.removedAt)];
  } catch (error) {
    console.error(`Lead chats: the list could not be read: ${error.message}`);
    return [MAIN];
  }
};

/** The lead that works in this folder, or undefined. */
export const leadAt = (path, folder = DATA_DIR) => (path === LEAD_FOLDER ? MAIN : path?.startsWith(`${leadsRoot(folder)}/`) ? allLeads({folder}).find(l => l.folder === path) : undefined);
export const leadOf = chat => (chat.agent === 'omp' ? leadAt(chat.folder) : undefined);
export const isLead = chat => Boolean(leadOf(chat));
export const isMain = lead => lead?.id === MAIN.id;

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
/** Whether something of this project is that lead's to act on. What is in no project is the main lead's alone. */
export const covers = (lead, project) => !lead.projects || lead.projects.some(p => same(p, project ?? ''));
/** Whose it is by default: the lead made for that project, else the main one. */
export const leadForProject = (project, leads = allLeads()) => leads.find(l => l.projects && covers(l, project)) ?? leads[0];

export const leadNamed = (name, leads = allLeads()) => {
  const found = leads.find(l => same(l.id, name) || same(l.name, name));
  if (!found) throw new Error(`There is no lead chat called "${name}". There are: ${leads.map(l => l.name).join(', ')}`);
  return found;
};

/** How a focused lead says no: it hands the wish on instead of leaving the owner with it. */
export const outside = (lead, what) => `${what} is not for the ${lead.name} lead chat (${lead.projects.join(', ')}). Pass it on yourself: \`huskyline tell '{"to":"lead","text":"…"}'\`, and tell ${OWNER} so in one sentence.`;

export const sessionsOf = (path, sessions = join(HOME, '.omp/agent/sessions')) => join(sessions, path.replace(HOME, '').replaceAll('/', '-'));
/** The lead by its chat's id alone, without listing every chat. Its agents have ids and files of their own. */
export const leadById = async (id, sessions, leads = allLeads()) => {
  if (!/^[\da-f-]{36}$/.test(id ?? '')) return undefined;
  for (const lead of leads) {
    if ((await readdir(sessionsOf(lead.folder, sessions)).catch(() => [])).some(n => n.endsWith(`_${id}.jsonl`))) return lead;
  }
  return undefined;
};

const firstLine = async file => {
  const handle = await open(file);
  try {
    const {buffer, bytesRead} = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
};
/**
 * Whose limits hold for a chat: a lead itself, or an agent of a lead for some projects, which may learn no more than that
 * lead. A chat in the folder of a lead that was removed, or that the damaged list no longer names, is `former`: it knows
 * itself to be a lead, so it must not get what any other chat gets.
 */
export const limitsOf = async (id, sessions = join(HOME, '.omp/agent/sessions'), folder = DATA_DIR) => {
  const lead = await leadById(id, sessions, allLeads({folder}));
  if (lead || !id) return lead;
  const root = basename(sessionsOf(leadsRoot(folder), sessions));
  for (const name of (await readdir(sessions).catch(() => [])).filter(n => n.startsWith(`${root}-`))) {
    const its = allLeads({folder}).find(l => l.projects && basename(sessionsOf(l.folder, sessions)) === name) ?? {id: name, name: 'former', projects: [], folder: '', former: true};
    for (const file of (await readdir(join(sessions, name), {recursive: true})).filter(f => f.endsWith('.jsonl'))) {
      if (file.endsWith(`_${id}.jsonl`) || (file.includes('/') && (await firstLine(join(sessions, name, file)).catch(() => '')).includes(`"id":"${id}"`))) return its;
    }
  }
  return undefined;
};
export const isLeadId = async id => Boolean(await leadById(id));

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

/** Whether Tern shows a chat of this lead as open, whether or not it can take messages. */
export const leadIsOpen = async (lead = MAIN) => (await listChats()).some(c => leadOf(c)?.id === lead.id && c.live);

/** Brings up the chat of one lead: the one that is open, else its last one, else a new one. */
export const openLead = async (lead = MAIN, {first = 'Tell me where everything stands.'} = {}) => {
  const chats = (await listChats()).filter(c => leadOf(c)?.id === lead.id);
  const known = chats.find(c => c.live) ?? chats[0];
  if (known) return openChat(known.id);
  await run(TERN, ['new', 'tab', '--cwd', lead.folder, '--keep-open', '--', '/bin/zsh', '-lic', `omp ${JSON.stringify(first)}`]);
  return {opened: `Opened a new ${isMain(lead) ? '' : `${lead.name} `}lead chat in Tern`};
};
