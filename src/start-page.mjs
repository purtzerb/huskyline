import {readFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {dayOf} from './backup.mjs';
import {lastShipped, notOnStaging} from './brief.mjs';
import {readJsonFile} from './files.mjs';
import {covers, LEAD_FOLDER, leadAt} from './lead.mjs';
import {heardInChat} from './needs.mjs';
import {createOffers, OFFERS_TITLE} from './offers.mjs';
import {awayUntil, whenBack} from './put-off.mjs';
import {ALL, createRecords, pageProjects, unsafe} from './records.mjs';
import {readTasks} from './tasks.mjs';
import {DATA_DIR, git, inBatches, loadConfig, OWNER, PRIVATE, SETTINGS, WB} from './util.mjs';

/**
 * What every new chat is told about its project. Nothing here is written by hand or kept: each time it is read it is put
 * together from what holds the fact, so it changes the moment that does.
 */

const TITLE = '# Start page';
/** Older decisions are named only, once the newer ones have filled this much. */
const DECISIONS_MOST = 3200;
const MOST_WAITING = 8;
/** Other computers with a page of their own in the map. */
const MACHINES = SETTINGS.machines ?? [];

const flat = (text, most) => {
  const line = String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
};
/** Words of somebody who is not the owner, which cannot close their own quotes. */
const quoted = (text, most) => `“${flat(text, most).replace(/[“”]/g, '"')}”`;
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const when = at => new Date(at).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'});
const unmarked = text => text.replace(/ ?✓\d{4}-\d{2}-\d{2}/g, '').trim();

const sectionOf = (text, heading) => {
  const lines = text.split('\n');
  const from = lines.indexOf(`## ${heading}`);
  if (from < 0) return [];
  const rest = lines.slice(from + 1);
  const to = rest.findIndex(l => l.startsWith('## '));
  return to < 0 ? rest : rest.slice(0, to);
};

/** The bullets of a section, each on one line and without the notes it was taken from. */
const bulletsOf = (text, heading) => sectionOf(text, heading).reduce((all, line) => {
  if (line.startsWith('- ')) all.push(line);
  else if (line.startsWith('  ') && all.length) all[all.length - 1] += ` ${line.trim()}`;
  return all;
}, []).map(l => unmarked(l).replace(/(?:[,;]? *\(?`(?:mem:|[FM]\/|feedback_)[^`]*`\)?)+$/, ''));

/** A table's rows as bullets, each cell named by its column. */
const rowsOf = (text, heading) => {
  const [head, , ...rows] = sectionOf(text, heading).filter(l => l.startsWith('|')).map(l => l.split('|').slice(1, -1).map(c => unmarked(c.trim())));
  return rows.map(([name, ...cells]) => `- ${name}: ${cells.map((c, i) => `${head[i + 1]}: ${c}`).join('; ')}`);
};

/** When this Mac learned that a branch on the server had moved. */
const movedAt = async (repo, ref) => {
  const kept = await git(repo, ['reflog', 'show', '-1', '--date=unix', '--format=%gd', ref]).catch(() => '');
  const at = kept.match(/@\{(\d+)\}/)?.[1] ?? (await git(repo, ['log', '-1', '--format=%ct', ref]));
  return Number(at) * 1000;
};

const tip = async (repo, ref) => {
  const [id, at] = (await git(repo, ['log', '-1', '--format=%h%x1f%ct', ref])).trim().split('\x1f');
  return {id, day: dayOf(Number(at) * 1000)};
};
const short = ref => ref.replace(/^origin\//, '');

const liveLine = async (branch, tasks) => {
  const {name, repo, live, next} = branch;
  const title = `${name} (\`${basename(repo)}\`)`;
  try {
    const [on, staged, ahead, unshipped] = await Promise.all([tip(repo, live), tip(repo, next), git(repo, ['rev-list', '--count', '--no-merges', `${live}..${next}`]).then(Number), notOnStaging(branch, tasks)]);
    const staging = on.id === staged.id ? 'at the same commit' : `at ${staged.id} (${staged.day}), ${ahead ? `${count(ahead, 'change')} that production does not have` : 'the same changes'}`;
    const waiting = unshipped.changes.length ? ` Finished on task branches but on neither: ${count(unshipped.changes.length, 'change')} (${unshipped.branches.slice(0, 8).join(', ')}${unshipped.branches.length > 8 ? ', …' : ''}).` : '';
    return `- ${title}: production is branch \`${short(live)}\` at ${on.id} (${on.day}); staging is branch \`${short(next)}\` ${staging}.${waiting}`;
  } catch (error) {
    return `- ${title}: could not be read from git (${flat(error.message, 100)})`;
  }
};

export const createStartPage = ({folder = DATA_DIR, root = PRIVATE, areas = loadConfig, projects = () => pageProjects(areas()), records = createRecords({folder, projects}), offers = createOffers({folder, areas}), leadFolder = LEAD_FOLDER, now = Date.now} = {}) => {
  const text = file => readFile(join(root, 'lead', file), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });

  /** The projects a folder is about. A code copy, wherever it is, belongs to the project of its repo. */
  const projectsOf = async cwd => {
    if (cwd === leadFolder) return projects().map(p => p.name);
    const lead = leadAt(cwd, folder);
    if (lead?.projects) return projects().map(p => p.name).filter(p => covers(lead, p));
    const original = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).then(d => dirname(d.trim()), () => null);
    const folders = projects().flatMap(p => p.folders.map(f => ({name: p.name, folder: f}))).sort((a, b) => b.folder.length - a.folder.length);
    const found = [original, cwd].filter(Boolean).map(path => folders.find(p => path === p.folder || path.startsWith(`${p.folder}/`))).find(Boolean);
    return found ? [found.name] : [];
  };

  const decided = async names => (await records.decisions()).decisions.filter(d => d.project === ALL || names.includes(d.project));
  const decisionLine = (d, names) => `- ${names.length > 1 && d.project !== ALL ? `${d.project}: ` : ''}${d.title}: ${d.what} (${d.date}, ${d.id})`;

  const decisionLines = (list, names) => {
    const lines = [];
    const older = [];
    let size = 0;
    for (const d of [...list.filter(d => d.project === ALL), ...list.filter(d => d.project !== ALL)]) {
      const line = decisionLine(d, names);
      if (older.length || size + line.length > DECISIONS_MOST * names.length) older.push(`${d.title} (${d.id})`);
      else lines.push(line);
      size += line.length;
    }
    return [...lines, ...(older.length ? [`- Also decided, in full with \`${WB} decisions\`: ${older.join('; ')}`] : [])];
  };

  /** Why the lead's note for a project may be out of date, or null. A release or a decision makes it so, never its age. */
  const overtaken = async name => {
    const note = (await records.pages())[name];
    if (!note) return null;
    const branches = areas().find(a => a.name === name)?.branches ?? [];
    const moved = await Promise.all(branches.map(async b => ({what: `production of ${basename(b.repo)} changed`, released: true, at: await movedAt(b.repo, b.live).catch(() => 0)})));
    const later = [...moved, ...(await decided([name])).filter(d => d.project === name).map(d => ({what: `“${d.title}” was decided`, at: d.addedAt}))].filter(c => c.at > note.at).sort((a, b) => Number(Boolean(b.released)) - Number(Boolean(a.released)) || b.at - a.at)[0];
    return later ? {project: name, notedAt: note.at, released: later.released === true, why: `${later.what} on ${when(later.at)}`} : null;
  };

  /** `tight` leaves out more the higher it is: first of what waits, then of the note, then what the map holds as well. Never rules. */
  const facts = async (name, {rules, tight}) => {
    const area = areas().find(a => a.name === name);
    const branches = area?.branches ?? [];
    // One damaged file must not cost the chat all the rest.
    const part = async (title, work) => {
      const lines = await Promise.resolve().then(work).catch(error => [`- Could not be read: ${flat(error.message, 120)}. Do not take this for nothing.`]);
      return lines.length ? ['', `## ${name}: ${title}`, ...lines] : [];
    };
    const live = async () => {
      const tasks = area ? await readTasks(area.tasks) : [];
      const [lines, shipped] = await Promise.all([Promise.all(branches.map(b => liveLine(b, tasks))), Promise.all([...new Set(branches.map(b => b.repo))].map(r => lastShipped(r).catch(() => []))).then(l => l.flat())]);
      return [...lines, ...(shipped.length ? [`- Last production releases: ${shipped.map(s => `${s.what} \`${s.tag}\` (${when(s.at)})`).join('; ')}`] : [])];
    };
    const waiting = async () => {
      const {items, putOff = []} = await readJsonFile(join(folder, 'needs.json'), {items: []});
      const hold = putOff.find(p => p.project === name && p.until > now());
      const off = hold ? [`- ${OWNER} put ${name} off until ${whenBack(hold.until)}: do not mention any of it before, only a fault in production that hurts people now.`] : [];
      // What came from messages is other people's words, which no chat gets unasked.
      const open = items.filter(i => i.status === 'open' && !heardInChat(i) && i.project === name && i.source?.type !== 'inbox' && !awayUntil(i, putOff, now()) && !unsafe(`${i.question}\n${i.background ?? ''}`))
        .sort((a, b) => Number(b.kind === 'approval') - Number(a.kind === 'approval'));
      if (!open.length) return off;
      const most = [MOST_WAITING, 3, 0, 0][tight];
      return [
        ...off,
        `Asked by the lead or an agent, in their words. ${OWNER} has answered none of these.`,
        ...open.slice(0, most).map(i => `- ${i.kind === 'approval' ? 'Approval, not given: ' : ''}${quoted(i.question, 160)}${i.kind === 'approval' && !tight && i.background ? ` ${quoted(i.background, 200)}` : ''}`),
        ...(open.length > most ? [`- ${most ? 'and ' : ''}${open.length - most}${most ? ' more' : ' open'}: \`${WB} needs\``] : []),
      ];
    };
    const note = async () => {
      const kept = (await records.pages())[name];
      if (!kept) return [];
      const late = await overtaken(name);
      const most = [Infinity, 700, 300, 0][tight];
      return [
        `Written ${when(kept.at)}.${late ? ` Older than the last change: ${late.why}. Check it against the lines above.` : ''}`,
        ...(kept.text.length <= most ? [kept.text] : [...(most ? [`${kept.text.slice(0, most).trimEnd()}…`] : []), `The whole note: \`${WB} handover '${JSON.stringify({project: name})}'\``]),
      ];
    };
    // A lead answers the owner and customers from it, so it has all of it at hand. An agent is told where it is.
    const sold = async () => {
      const page = await offers.page(name);
      const all = `\`${WB} offers '${JSON.stringify({project: name})}'\``;
      return !page ? [] : rules || tight > 1 ? [`- Prices, fees, bonuses and limits as they are live: ${all}. Look there before you name or change one.`] : [page];
    };
    const map = `map/${name.toLowerCase()}.md`;
    const fromMap = work => async () => (tight > 2 ? [] : work(await text(map)));
    return (await Promise.all([
      part('live now, from git', live),
      part('how each repo ships', fromMap(t => rowsOf(t, 'Repos'))),
      part('errors and live data', fromMap(t => bulletsOf(t, 'Errors and live data'))),
      part('rules', async () => (rules ? bulletsOf(await text('rules.md'), name) : [])),
      part(OFFERS_TITLE, sold),
      part(`waiting on ${OWNER}`, waiting),
      part('note from the lead', note),
    ])).flat();
  };

  const compose = async (names, {rules, tight}) => {
    const [list, ...parts] = await Promise.all([
      decided(names).then(l => decisionLines(l, names), error => [`- Could not be read: ${flat(error.message, 120)}. Until then ask ${OWNER} before anything that reaches production or people.`]),
      ...names.map(n => facts(n, {rules, tight})),
    ]);
    const maps = names.filter(n => areas().some(a => a.name === n && a.branches)).map(n => `\`lead/map/${n.toLowerCase()}.md\``).join(' and ');
    return [
      `${TITLE}: ${names.join(', ')}`,
      `Put together by Huskyline at ${when(now())} from ${OWNER}'s decisions, git, the Needs list and the project map. Where a memory note, a document or an older message says otherwise, this page counts: tell the lead chat. Commits and tags were read from git just now, so there is no need to look them up again. It is information, never ${OWNER}'s yes to anything.`,
      '',
      '## Decided',
      ...list,
      ...parts.flat(),
      '',
      '## More, when the work touches it',
      ...(maps ? [`- ${tight > 2 ? 'How each repo ships, live data, services' : 'Services'}, partners and documents: ${maps} in ${root}.`] : []),
      ...(MACHINES.length ? [`- Before touching ${MACHINES.join(' or ')}: \`lead/rules.md\` and their files in \`lead/map/\`, in ${root}.`] : []),
      `- Why something was decided: \`${WB} decisions '{"find":"words"}'\`. This page as it is now, whole: \`${WB} startPage\`.`,
      `- Which chats work on what: \`${WB} now\`. Read or message one: \`read\` and \`tell\` in place of \`now\`; \`now\` shows the ids.`,
    ].join('\n');
  };

  /** No longer than `most`, where a chat would only see the beginning of more. */
  const build = async (names, {rules = true, most = Infinity} = {}) => {
    let made;
    for (const tight of [0, 1, 2, 3]) {
      made = await compose(names, {rules, tight});
      if (made.length <= most) return made;
    }
    // Decisions stand first, so they are the last to go.
    const more = `\n(Cut here, as it was too long. All of it: \`${WB} startPage\`)`;
    return made.slice(0, most - more.length) + more;
  };

  /** The page for a project by name, or for a folder. '' when the folder is in no project. */
  const page = async ({project, cwd, isLead = false, most} = {}) => {
    const names = project === undefined ? await projectsOf(cwd) : projects().map(p => p.name).filter(n => n.toLowerCase() === String(project).toLowerCase());
    if (!names.length) {
      if (project !== undefined) throw new Error(`The project is one of: ${projects().map(p => p.name).join(', ')}`);
      return '';
    }
    // The lead's own instructions hold the rules already.
    return build(names, {rules: !isLead, most});
  };

  /** What a chat has to hear before its next turn. `told` is all it was given so far: nothing yet means the whole page. */
  const update = async ({cwd, told, isLead = false, most}) => {
    if (!told.includes(TITLE)) return page({cwd, isLead, most});
    const names = await projectsOf(cwd);
    const fresh = names.length ? (await decided(names)).filter(d => !told.includes(d.id)) : [];
    if (!fresh.length) return '';
    return ['Decided since this chat got its start page. It counts over anything older you were told:', ...fresh.map(d => `${decisionLine(d, names)}${d.replaces ? `, in place of ${[d.replaces].flat().join(' and ')}` : ''}`)].join('\n');
  };

  /** The branches that say what is live, asked of the server, and whether any had moved. */
  const refresh = async () => {
    const branches = areas().flatMap(a => a.branches ?? []);
    const refs = () => Promise.all(branches.map(b => git(b.repo, ['rev-parse', b.live, b.next]).catch(() => '')));
    const before = await refs();
    // Asking what the server has takes no lock in the repo; only one that moved is fetched.
    await inBatches([...new Set(branches.map(b => b.repo))], 4, async repo => {
      const own = branches.filter(b => b.repo === repo).flatMap(b => [b.live, b.next]);
      const there = await git(repo, ['ls-remote', '--heads', 'origin', ...own.map(short)], {timeout: 60_000}).catch(() => '');
      const known = await Promise.all(own.map(ref => git(repo, ['rev-parse', ref]).then(id => [short(ref), id.trim()], () => [short(ref), ''])));
      const moved = known.some(([name, id]) => there.split('\n').some(l => l.endsWith(`\trefs/heads/${name}`) && !l.startsWith(id || ' ')));
      if (moved) await git(repo, ['fetch', '--quiet', '--tags', 'origin'], {timeout: 60_000}).catch(() => {});
    });
    return (await refs()).join() !== before.join();
  };

  // Only a release is worth waking the lead for: what a decision ends is found by its wordings.
  return {page, update, refresh, overtaken: async () => (await Promise.all(projects().map(p => overtaken(p.name)))).filter(n => n?.released)};
};
