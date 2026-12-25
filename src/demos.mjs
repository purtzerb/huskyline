import {existsSync} from 'node:fs';
import {mkdir, readdir, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {git} from './util.mjs';

/** A video's name starts with its date and the batch it shows: `2026-01-31_batch-4-7_what-it-shows.mp4`. */
const NAMED = /^\d{4}-\d{2}-\d{2}_([^_]+?)(?:_.*)?\.mp4$/;

/** Videos stay out of git, also when the project's folder is itself a repo. */
export const prepareDemos = async folder => {
  await mkdir(folder, {recursive: true});
  const inRepo = await git(folder, ['rev-parse', '--is-inside-work-tree']).then(out => out.trim() === 'true', () => false);
  // Ignoring everything in a folder git already uses would hide new files that belong there.
  if (inRepo && (await git(folder, ['ls-files', '-z'])).split('\0').some(f => f && f !== '.gitignore')) {
    throw new Error(`${folder} has files that are in git, so videos do not belong there. Set another "demos" folder for this project.`);
  }
  const ignore = join(folder, '.gitignore');
  if (!existsSync(ignore)) await writeFile(ignore, '*\n');
  if (inRepo && !(await git(folder, ['check-ignore', '-q', 'probe.mp4']).then(() => true, () => false))) {
    throw new Error(`Git would pick up videos saved in ${folder}. Make its .gitignore ignore them, or set another "demos" folder for this project.`);
  }
};

export const listDemos = async (areas, limit = 20) => {
  const found = await Promise.all(areas.map(async ({name, demos}) => {
    const files = (await readdir(demos).catch(() => [])).filter(f => f.endsWith('.mp4'));
    return Promise.all(files.map(async file => {
      const path = join(demos, file);
      return {project: name, batch: file.match(NAMED)?.[1] ?? null, path, at: (await stat(path)).mtimeMs};
    }));
  }));
  return found.flat().sort((a, b) => b.at - a.at).slice(0, limit).map(v => ({...v, at: new Date(v.at).toISOString()}));
};
