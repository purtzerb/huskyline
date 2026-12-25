import {readFile, realpath} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {createSources} from './memory-source.mjs';
import {factLine} from './memory.mjs';
import {flat} from './memory-store.mjs';
import {mask} from './mask.mjs';
import {wordsIn} from './names.mjs';
import {isPrivateWork} from './private.mjs';
import {expand, git, HOME, inBatches} from './util.mjs';

/** What a line of `recall` rests on, whole, and what the live code itself says: for whoever is not sure yet. */

const LONGEST = 16_000;
const BEFORE = 6;
const AFTER = 8;
const LINES = 60;
const CODE = ['*.ts', '*.tsx', '*.js', '*.mjs', '*.py', '*.rb', '*.erb', '*.go', '*.sql', '*.json', '*.yml', ':!*test*', ':!*spec*', ':!*.lock', ':!*lock.json', ':!*fixture*', ':!*mock*', ':!*locale*', ':!node_modules', ':!*vendor*'];

/** Private lines are left out one by one, so that one of them does not hide the rest. */
const shown = text => text.split('\n').filter(l => !isPrivateWork(l)).map(l => mask(l)).join('\n').slice(0, LONGEST);

export const createLookup = ({memory, said, records, areas, folders, sources = createSources({areas})}) => {
  const branches = () => areas().flatMap(a => (a.branches ?? []).map(b => ({...b, project: a.name})));

  /** `of` is what stands in brackets or after # at the end of a line: a fact, commit, chat, report or decision. */
  const open = async ({of, private: secret = false}) => {
    const ref = flat(of).replace(/^\[|\]$/g, '').replace(/^chat:([\da-f-]{36})#\d+$/, 'chat $1');
    const fact = ref.match(/^#?(?:fact-)?([0-9a-f]{7,16})$/);
    if (fact) {
      const f = await memory.store().factNamed(fact[1], {open: secret});
      if (f) {
        const {text, partly} = f.private && !secret ? {text: ''} : await sources(f);
        return [factLine(f), partly ? `Its first words, all of it at ${f.url ?? f.source}: read it there with \`mailRead\` or \`slackRead\` when it matters.` : 'Its source, with >> at the words it rests on:', shown(text)].join('\n');
      }
    }
    const commit = ref.match(/^commit[: ]([\w.-]+)@([0-9a-f]{7,40})/);
    if (commit) {
      const repo = branches().find(b => basename(b.repo) === commit[1])?.repo;
      if (!repo) throw new Error(`No project here has a repo called ${commit[1]}`);
      return shown(await git(repo, ['show', '--stat=120', '--stat-count=25', '--format=%h, %ad, %an%n%B', commit[2]]));
    }
    const chat = ref.match(/^((?:agent:\/\/[\w.-]+ in )?chat [\w.-]+)(?:@(\d+))?$/);
    if (chat) {
      const pieces = said.part(chat[1], chat[2] ? Number(chat[2]) : undefined, BEFORE, AFTER);
      if (!pieces.length) throw new Error('Nothing of that chat is known');
      return shown(pieces.map(p => `${new Date(p.at).toLocaleString('sv').slice(0, 16)} ${p.who}: ${p.text}`).join('\n\n'));
    }
    if (/^dec-/.test(ref)) return JSON.stringify(await records.decisions({id: ref}), null, 1);
    if (/^(?:report:|~|\/)/.test(ref)) {
      const path = await realpath(expand(ref.replace(/^report:/, '').split('#')[0]));
      const known = await Promise.all(folders().map(f => realpath(f).catch(() => null)));
      if (!path.endsWith('.md') || !known.some(f => f && path.startsWith(`${f}/`))) throw new Error('Only reports, notes and the map are opened here');
      return shown(await readFile(path, 'utf8'));
    }
    throw new Error('Give in "open" what stands in brackets at the end of a line of `recall`, or its #');
  };

  /** Lines of the live code with these words. Files that have all of them come first. */
  const code = async ({words, project}) => {
    const wanted = [...new Set(wordsIn(words))].filter(w => w.length > 2).slice(0, 6);
    if (!wanted.length) throw new Error('Say in "code" the words that stand in the code');
    const repos = [...new Map(branches().filter(b => !project || b.project.toLowerCase() === String(project).toLowerCase()).map(b => [b.repo, b])).values()];
    const forms = wanted.map(w => w.replace(/(?:ings?|ed|es|s)$/, ''));
    const found = (await inBatches(repos, 4, async b => {
      const out = await git(b.repo, ['grep', '-n', '-I', '-i', '-E', '--max-count=40', '-e', forms.join('|'), b.live, '--', ...CODE], {timeout: 20_000}).catch(() => '');
      const lines = out.split('\n').filter(Boolean).map(l => l.slice(b.live.length + 1)).flatMap(l => {
        const [, path, n, text] = l.match(/^([^:]+):(\d+):([\s\S]*)$/) ?? [];
        return path && text.length < 400 ? [{path, n: Number(n), text: text.trim(), has: forms.filter(f => text.toLowerCase().includes(f))}] : [];
      });
      return [...Map.groupBy(lines, l => l.path)].map(([path, list]) => {
        const has = new Set([...list.flatMap(l => l.has), ...forms.filter(f => path.toLowerCase().includes(f))]);
        return {repo: b, path, list: list.sort((x, y) => y.has.length - x.has.length || x.n - y.n), score: has.size * 10 + Math.max(...list.map(l => l.has.length)) * 3 + (forms.some(f => basename(path).toLowerCase().includes(f)) ? 5 : 0)};
      });
    })).flat().sort((a, b) => b.score - a.score);
    let left = LINES;
    const out = [];
    for (const f of found) {
      if (left <= 0 || out.length >= 12) break;
      const lines = f.list.slice(0, Math.min(8, left)).sort((a, b) => a.n - b.n);
      left -= lines.length;
      out.push(`## ${basename(f.repo.repo)}/${f.path} (live: ${f.repo.live})\n${lines.map(l => `${l.n}: ${l.text}`).join('\n')}`);
    }
    return out.length ? shown(out.join('\n\n')) : `The live code has none of: ${wanted.join(', ')}`;
  };
  /** A file of the live code, or some lines of it. */
  const file = async ({path}) => {
    const [, repo, inner, from, to] = flat(path).match(/^([\w.-]+)\/([^:]+?)(?::(\d+)(?:-(\d+))?)?$/) ?? [];
    const b = branches().find(x => basename(x.repo) === repo);
    if (!b || /(?:^|\/)\.env|secret|credential|\.pem$|\.key$/i.test(inner)) throw new Error('Give a file as `code` shows it, like "shop-api/src/prices.ts:10-60"');
    const lines = (await git(b.repo, ['show', `${b.live}:${inner}`])).split('\n');
    const first = Math.max(1, Number(from ?? 1));
    return shown(lines.slice(first - 1, to ? Number(to) : first + 250).map((l, i) => `${first + i}: ${l}`).join('\n'));
  };
  return {open: given => open(given), code, file};
};
export const noteFolders = ({root, reports, folder, areas}) => () => [reports, join(root, 'lead'), join(folder, 'ai-scout'), join(folder, 'guides'), join(HOME, '.claude/projects'), ...areas().flatMap(a => [a.tasks, ...[a.folders?.[0] ?? a.tasks].filter(Boolean).map(f => join(f, 'reports'))]).filter(Boolean)];
