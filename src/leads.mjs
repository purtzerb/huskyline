import {existsSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {isAbsolute, join, relative, resolve} from 'node:path';
import {writeWhole} from './backup.mjs';
import {writePrivate} from './files.mjs';
import {allLeads, covers, isMain, leadForProject, leadNamed, leadsFile, leadsRoot, MAIN, storedLeads} from './lead.mjs';
import {DATA_DIR, OWNER, ROOT} from './util.mjs';

/**
 * Lead chats for some projects only, beside the main one. They share one work list, one queue, one Needs list and one set of
 * decisions; what is kept here is only who they are. Everything a lead's folder holds is written from `leads.json`, so that
 * the daily copies of that one file bring all of it back.
 */

const WB = `node ${ROOT}/src/cli.mjs`;
const NOTES_MOST = 8000;
/** The author keeps it with his own guide; whoever installed the program has it beside the general one. */
const COMMANDS = [join(MAIN.folder, 'commands.md'), join(ROOT, 'guide/commands.md')].find(existsSync);
const flat = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();

/** What a lead made for some projects reads first. The main lead's guide holds for it as well, except for what stands here. */
export const guideOf = lead => `# You are ${OWNER}'s lead chat for ${lead.name}

There are several lead chats. The main one is for everything; this one is only for: ${lead.projects.join(', ')}. The main lead's guide
stands below and is yours too (its \`commands.md\` is ${COMMANDS}). Where it says otherwise, this part counts:

- **Your projects are yours alone:** order the work, check it, bring it to ${OWNER} and follow the rules of that project. The work list,
  the queue, the Needs list, the decisions and the lessons are shared with the other leads, so nothing is started twice.
- **Something else comes up?** Say in one sentence that you pass it on, and do it at once:
  \`${WB} tell '{"to":"lead","text":"…"}'\`. Never refuse ${OWNER}, and never start it yourself. Not sure whose it is? Then it is the main lead's.
- **${OWNER}'s yes counts only in the chat where they give it,** and only for what you asked there. One they gave the main lead is not yours,
  and yours is not another lead's. Note it with \`needAnswer\`; when the commit changes, ask them again.
- **What may go live by itself** is set for each project (\`${WB} trust\`), and a check holds every push and release to it. You release only your own projects.
  A yes to a release you record with \`${WB} approve\`; the main lead's \`commands.md\`, "What may go live", says how.
- **Accounts, keys, settings of this Mac, routines, the 3D printer, the map and ${OWNER}'s private life** are the main lead's. You get how they are available
  (\`${WB} memory\`), never why. Need more for your work? Ask the main lead what you need it for, and take the smallest answer.
- Nothing about their private life goes into orders, tickets, commits or messages, also when you happen to know it.
- **Never write in ${MAIN.folder}.** What you want added to the rules you tell the main lead. Your own additions: \`${WB} leadSet '{"lead":"${lead.name}","notes":"…"}'\`.
- Tell the main lead about deadlines and heavy load of your projects as soon as you know them.
- No morning report or good morning sync of your own: those are the main lead's.
${lead.notes ? `\n## Only for this chat\n\n${lead.notes}\n` : ''}
@${MAIN.folder}/AGENTS.md
`;

const writeGuide = lead => writeWhole(join(lead.folder, 'AGENTS.md'), guideOf(lead));

/** `known` gives the names of all projects there are. */
export const createLeads = ({folder = DATA_DIR, known, now = Date.now}) => {
  let queue = Promise.resolve();
  const change = work => {
    const done = queue.then(async () => {
      const list = storedLeads(folder);
      const result = await work(list);
      await mkdir(folder, {recursive: true, mode: 0o700});
      await writePrivate(leadsFile(folder), {leads: list.map(({folder: _, ...kept}) => kept)});
      return result;
    });
    queue = done.catch(() => {});
    return done;
  };

  const nameOf = (value, list, self) => {
    const name = flat(value);
    if (!/^[\p{L}\p{N}][\p{L}\p{N} &.-]{0,29}$/u.test(name)) throw new Error('Give the lead a "name" of up to 30 letters and numbers');
    if (['main', 'lead', 'lead chat'].includes(name.toLowerCase()) || list.some(l => l !== self && !l.removedAt && l.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is a lead called "${name}" already`);
    return name;
  };
  const projectsOf = (value, list, self) => {
    const names = known();
    const wanted = [value ?? []].flat().map(given => {
      const name = names.find(n => n.toLowerCase() === flat(given).toLowerCase());
      if (!name) throw new Error(`There is no project "${flat(given)}". There are: ${names.join(', ')}`);
      return name;
    });
    if (!wanted.length) throw new Error(`Say in "projects" what it is for: ${names.join(', ')}`);
    for (const p of wanted) {
      const other = list.find(l => l !== self && !l.removedAt && covers(l, p));
      // Two for one project could both take the same thing up.
      if (other) throw new Error(`${p} belongs to the ${other.name} lead already`);
    }
    return [...new Set(wanted)];
  };
  const notesOf = value => {
    const text = String(value ?? '').trim();
    if (text.length > NOTES_MOST) throw new Error(`Keep "notes" under ${NOTES_MOST} characters`);
    return text;
  };
  const stored = (list, name) => {
    const lead = leadNamed(name, [MAIN, ...list.filter(l => !l.removedAt)]);
    if (isMain(lead)) throw new Error('The main lead is always there and is for everything');
    return lead;
  };

  return {
    create: ({name, projects, notes} = {}) => change(async list => {
      const called = nameOf(name, list);
      const base = called.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'lead';
      let id = base;
      // A removed one keeps its folder, and with it its chats.
      for (let n = 2; id === MAIN.id || list.some(l => l.id === id); n++) id = `${base}-${n}`;
      const lead = {id, name: called, projects: projectsOf(projects, list), notes: notesOf(notes), madeAt: now(), folder: join(leadsRoot(folder), id)};
      await writeGuide(lead);
      list.push(lead);
      return lead;
    }),
    set: ({lead: which, name, projects, notes} = {}) => change(async list => {
      const lead = stored(list, which);
      if (name !== undefined) lead.name = nameOf(name, list, lead);
      if (projects !== undefined) lead.projects = projectsOf(projects, list, lead);
      if (notes !== undefined) lead.notes = notesOf(notes);
      await writeGuide(lead);
      return lead;
    }),
    /** Its chat and all it ordered stay; it only is no lead any more. */
    remove: ({lead: which} = {}) => change(async list => {
      const lead = stored(list, which);
      lead.removedAt = now();
      return lead;
    }),
    /** The guide as it is today, before the chat opens: the main one may have changed, or the folder be gone. */
    ready: async lead => (isMain(lead) ? undefined : writeGuide(lead)),
  };
};

/** Whose an item of a shared list is: the lead's that asked or ordered it as long as there is one, else the one made for its project. */
export const ownerOf = (item, leads = allLeads()) => leads.find(l => l.id === item.lead) ?? leadForProject(item.project, leads);

/** Whether a `write` or `edit` changes the main lead's own files. */
export const writesMainLead = ({cwd, input}, main = MAIN.folder) => {
  const paths = [input.path, ...(typeof input.input === 'string' ? [...input.input.matchAll(/^@@:open (.+)$/gm)].map(m => m[1]) : [])].filter(p => typeof p === 'string');
  return paths.some(p => {
    const path = relative(main, resolve(cwd, p.replace(/^local:\/\//, '')));
    return !path.startsWith('..') && !isAbsolute(path);
  });
};
