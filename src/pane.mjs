import {ternSessions} from './chats.mjs';
import {LEAD_FOLDER} from './lead.mjs';
import {BASE_URL, run, TERN} from './util.mjs';

export const PANE_URL = `${BASE_URL}/agents`;

const browser = async op => {
  const out = JSON.parse(await run(TERN, ['browser', JSON.stringify(op)], {allowFailure: true, timeout: 10_000}) || '{}');
  if (!out.ok) throw new Error(out.error?.message ?? 'Tern did not answer. Is it running?');
  return out.ok;
};

/** Where the keyboard is now: the focused block of the tab on screen. */
export const focusedBlock = sessions => sessions.find(s => s.shown)?.tabs.find(t => t.shown)?.blocks.find(b => b.focused)?.id;

/** Opens the agents pane to the right of the lead chat and leaves the keyboard where it was. */
export const openAgentsPane = async ({tern = {sessions: ternSessions, browser, focus: id => run(TERN, ['focus', String(id)])}} = {}) => {
  const {blocks = []} = await tern.browser({op: 'blocks'});
  if (blocks.some(b => b.url?.split('#')[0] === PANE_URL)) return {opened: 'The agents pane is already open'};
  const sessions = await tern.sessions();
  const allBlocks = sessions.flatMap(s => s.tabs.flatMap(t => t.blocks));
  if (allBlocks.some(b => b.live && b.program === 'huskyline.agents')) return {opened: 'The agents pane is already open'};
  const lead = allBlocks.find(b => b.live && b.cwd === LEAD_FOLDER);
  if (!lead) throw new Error('Open the lead chat in Tern first; the pane goes beside it');
  const before = focusedBlock(sessions);
  await tern.browser({op: 'open', owner: lead.id, url: PANE_URL, how: 'beside', profile: null});
  // Tern focuses what it opens.
  if (before) await tern.focus(before);
  return {opened: 'Opened the agents pane beside the lead chat'};
};
