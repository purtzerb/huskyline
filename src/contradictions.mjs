import {createHash} from 'node:crypto';
import {readdir, readFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {writeWhole} from './backup.mjs';
import {readJsonFile} from './files.mjs';
import {mapFiles} from './map-reality.mjs';
import {ALL, createRecords, saying} from './records.mjs';
import {DATA_DIR, git, HOME, inBatches, loadConfig, PRIVATE} from './util.mjs';

/**
 * Whether anything a chat reads still says what a decision ended. Each decision names the wordings it ends; they are
 * looked for in instructions, the map, guides, memory notes, the lead's notes, open questions and the other decisions that hold. No model is asked.
 */

const FILE = 'facts.json';
/** A note marked as overruled says so near its top, with the decision's id. */
const HEAD_LINES = 15;
/** The notes' own log of what was said when, which is history. */
const HISTORY = 'history_index.md';

const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 8);
/** What was found with some words on both sides, as a line of a note can be a page long. */
const around = (text, {index, 0: found}) => {
  const from = Math.max(text.lastIndexOf('\n', index - 1) + 1, index - 60);
  const end = text.indexOf('\n', index + found.length);
  const to = Math.min(end < 0 ? text.length : end, index + found.length + 60);
  return text.slice(from, to).replace(/\s+/g, ' ').trim();
};
const onDisk = path => readFile(path, 'utf8').catch(error => {
  if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
  throw error;
});

export const createContradictions = ({folder = DATA_DIR, root = PRIVATE, home = HOME, areas = loadConfig, records = createRecords({folder}), now = Date.now} = {}) => {
  /** Everything a chat may read, as {name, text, project}. Without a project, decisions of every project count in it. */
  const texts = async () => {
    const all = areas();
    const shared = [join(home, '.omp/agent/AGENTS.md'), join(home, '.omp/agent/RULES.md'), join(home, '.claude/CLAUDE.md'), ...['AGENTS.md', 'rules.md', 'commands.md'].map(f => join(root, 'lead', f)), ...(await mapFiles(root)).map(f => join(root, f)),
      ...(await readdir(join(folder, 'guides')).catch(() => [])).filter(f => f.endsWith('.md')).map(f => join(folder, 'guides', f))];
    const owner = path => all.find(a => basename(path) === `${a.name.toLowerCase()}.md` && path.includes('/lead/map/'))?.name;
    const files = shared.map(path => ({name: path, project: owner(path), read: () => onDisk(path)}));

    for (const area of all) {
      if (area.folders[0]) for (const f of ['AGENTS.md', 'CLAUDE.md', 'RELEASING.md']) files.push({name: join(area.folders[0], f), project: area.name, read: () => onDisk(join(area.folders[0], f))});
      for (const repo of [...area.repos, ...area.extraRepos]) {
        // As work is started from it, whatever branch the folder happens to be on.
        const ref = area.branches?.find(b => b.repo === repo)?.next ?? 'origin/HEAD';
        for (const f of ['AGENTS.md', 'CLAUDE.md']) files.push({name: join(repo, f), project: area.name, read: () => git(repo, ['show', `${ref}:${f}`]).catch(() => onDisk(join(repo, f)))});
      }
    }

    const memories = join(home, '.claude/projects');
    const slug = path => path.replace(/[^A-Za-z0-9]/g, '-');
    for (const dir of await readdir(memories).catch(() => [])) {
      const project = all.find(a => a.folders.some(f => dir === slug(f) || dir.startsWith(`${slug(f)}-`)))?.name;
      for (const f of await readdir(join(memories, dir, 'memory')).catch(() => [])) {
        if (f.endsWith('.md') && f !== HISTORY) files.push({name: join(memories, dir, 'memory', f), project, read: () => onDisk(join(memories, dir, 'memory', f))});
      }
    }
    const found = await inBatches(files, 16, async ({read, ...file}) => ({...file, text: await read()}));
    const {items} = await readJsonFile(join(folder, 'needs.json'), {items: []});
    return [
      ...found.filter(f => f.text),
      ...Object.entries(await records.pages()).map(([project, {text}]) => ({name: `the lead's note for ${project}`, project, text})),
      ...(await records.decisions()).decisions.map(d => ({name: `decision ${d.id}`, project: d.project === ALL ? undefined : d.project, text: `${d.title}\n\n${d.what}`})),
      ...items.filter(i => i.status === 'open' && i.source?.type !== 'inbox').map(i => ({name: `Needs list, ${i.id}`, project: i.project, text: `${i.question}\n${i.background ?? ''}`})),
    ];
  };

  const settled = () => readJsonFile(join(folder, FILE), {fine: {}});

  const find = async ({decision} = {}) => {
    const [read, {fine}, {decisions}] = await Promise.all([texts(), settled(), records.decisions()]);
    const found = [];
    for (const d of decisions.filter(d => d.ends?.length && (!decision || d.id === decision))) {
      for (const {name, project, text} of read) {
        if (d.project !== ALL && project && project !== d.project) continue;
        const lines = text.split('\n');
        if (lines.slice(0, HEAD_LINES).some(l => l.includes(d.id) && /overruled/i.test(l))) continue;
        // The marks for bold, code and quotes go, the line breaks stay, so that the lines can be counted.
        const plain = text.replace(/[*`]/g, '').replace(/^[ \t]*(?:>[ \t]?)+/gm, '');
        const seen = new Set();
        for (const phrase of d.ends) {
          for (const match of plain.matchAll(new RegExp(saying(phrase).source, 'giu'))) {
            const line = plain.slice(0, match.index).split('\n').length;
            const key = `${d.id}:${hash(`${name}\n${lines[line - 1].trim()}`)}`;
            const last = line + match[0].split('\n').length - 1;
            if (seen.has(line) || lines.slice(line - 1, last).some(l => l.includes(d.id)) || fine[key]) continue;
            seen.add(line);
            found.push({key, decision: d.id, title: d.title, file: name.replace(home, '~'), line, says: around(plain, match)});
          }
        }
      }
    }
    return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  };

  /** Keeps a line from being told again: it is history, or means something else. It counts again when it is reworded. */
  const fine = async ({key, why} = {}) => {
    if (!(await find()).some(f => f.key === key)) throw new Error(`Nothing found is called ${key}. \`contradictions\` lists what is.`);
    if (!String(why ?? '').trim()) throw new Error('Say "why" it is not a contradiction');
    const kept = await settled();
    kept.fine[key] = {why: String(why).trim().slice(0, 200), at: now()};
    await writeWhole(join(folder, FILE), JSON.stringify(kept, null, 1));
    return {fine: key};
  };

  return {find, fine};
};

export const inWords = found => `${found.file}:${found.line} still says “${found.says.replace(/[“”]/g, '"')}”, but it was decided: ${found.title} (${found.decision})`;
