import {randomUUID} from 'node:crypto';
import {readFile, rename, writeFile} from 'node:fs/promises';

export const readJsonFile = (file, fallback) => readFile(file, 'utf8').then(JSON.parse, error => {
  if (error.code === 'ENOENT') return fallback;
  throw error;
});

/** Written whole or not at all, for the owner's own user only. */
export const writePrivate = async (file, value) => {
  const partial = `${file}.${randomUUID()}.tmp`;
  await writeFile(partial, JSON.stringify(value, null, 1), {mode: 0o600});
  await rename(partial, file);
};
