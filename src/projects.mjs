import {existsSync} from 'node:fs';
import {mkdir, readFile, readdir, rename, stat, writeFile} from 'node:fs/promises';
import {dirname, join, normalize} from 'node:path';
import {CONFIG, expand, feature, git, HOME, SETTINGS} from './util.mjs';
import {parse} from './todos.mjs';

const CODE = expand(SETTINGS.codeFolder ?? '~/Projects');
/** With many repos in one folder, the latest few are copied for every batch and the others only when picked. */
const USUAL_REPOS = 3;
const IGNORED = 'node_modules\n.env*\n!.env.example\n.DS_Store\n';

export const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const short = path => (path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path);

const isRepo = async path => (await stat(join(path, '.git')).catch(() => null))?.isDirectory() ?? false;
const committedAt = path => git(path, ['log', '-1', '--format=%ct']).then(Number, () => 0);

/** The folder itself, or the repos directly inside it, latest work first. Extra copies of a repo do not count. */
const reposIn = async folder => {
  if (await isRepo(folder)) return [folder];
  const paths = (await readdir(folder, {withFileTypes: true})).filter(e => e.isDirectory()).map(e => join(folder, e.name));
  const dated = await Promise.all(paths.map(async path => ((await isRepo(path)) ? {path, at: await committedAt(path)} : null)));
  return dated.filter(Boolean).sort((a, b) => b.at - a.at).map(r => r.path);
};

const createRepo = async (folder, name) => {
  await mkdir(folder, {recursive: true});
  await git(folder, ['init', '--quiet', '-b', 'main']);
  await writeFile(join(folder, 'README.md'), `# ${name}\n`);
  await writeFile(join(folder, '.gitignore'), IGNORED);
  await git(folder, ['add', 'README.md', '.gitignore']);
  await git(folder, ['commit', '--quiet', '-m', `Start ${name}`]);
};

/** A list the owner already keeps in the folder is used as it is; otherwise a new one is made outside the code. */
const todoFor = async (folder, id, lists) => {
  const own = join(folder, 'todo.txt');
  const section = parse(await readFile(own, 'utf8').catch(() => '')).find(i => i.section)?.section;
  if (section) return {todo: own, addTo: section};
  const todo = join(lists, `${id}.txt`);
  if (!existsSync(todo)) {
    await mkdir(lists, {recursive: true});
    await writeFile(todo, '================ TODO ================\n');
  }
  return {todo, addTo: 'TODO'};
};

/** Adds a project to the settings. A folder that does not exist yet becomes a new project with git turned on. */
export const addProject = async ({name, folder, about}, {config = CONFIG, home = HOME, code = CODE, lists = join(CODE, 'todos')} = {}) => {
  const title = name?.trim() ?? '';
  const id = slug(title);
  if (!id || title.length > 40) throw new Error('Give the project a name of up to 40 characters');
  const sentence = about?.trim() ?? '';
  if (sentence.length > 100) throw new Error('Say in one short sentence what it is, up to 100 characters');
  const path = normalize(folder?.trim() ? expand(folder.trim()) : join(code, id)).replace(/\/$/, '');
  if (!path.startsWith(`${home}/`)) throw new Error('Choose a folder inside your home folder');

  const settings = JSON.parse(await readFile(config, 'utf8'));
  if (settings.areas.some(a => slug(a.name) === id)) throw new Error(`There is already a project called ${title}`);
  const owner = settings.areas.find(a => a.folders.some(f => expand(f) === path));
  if (owner) throw new Error(`${short(path)} already belongs to ${owner.name}`);

  const files = existsSync(path) ? (await readdir(path)).filter(f => f !== '.DS_Store') : [];
  const created = !files.length;
  if (created) await createRepo(path, title);
  const repos = await reposIn(path);
  // Turning git on for the owner could commit passwords that happen to lie in the folder.
  if (!repos.length) throw new Error(`${short(path)} has files but no git yet. Set up git there first, then add it again.`);

  const {todo, addTo} = await todoFor(path, id, lists);
  const extra = repos.slice(USUAL_REPOS).map(short);
  settings.areas.push({
    name: title,
    ...(sentence && {about: sentence}),
    todo: short(todo),
    addTo,
    folders: [short(path)],
    repos: repos.slice(0, USUAL_REPOS).map(short),
    // Only copies whose work is all live and that hold nothing else; see planTidy.
    tidy: {copies: feature('cleanup')},
    ...(extra.length && {extraRepos: extra}),
  });
  const partial = join(dirname(config), '.config.json.tmp');
  await writeFile(partial, `${JSON.stringify(settings, null, 2)}\n`);
  await rename(partial, config);
  return {name: title, folder: path, created, repos: repos.length, todo};
};
