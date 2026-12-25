import {randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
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

/**
 * The lines of a stream as every other program counts them. Node's own reader also ends a line at U+2028, which stands in pasted
 * text: it then breaks that line in two and counts wrong from there on.
 */
export const linesIn = async function* (stream) {
  let rest = '';
  for await (const part of stream.setEncoding('utf8')) {
    const lines = (rest + part).split('\n');
    rest = lines.pop();
    yield* lines;
  }
  if (rest) yield rest;
};
export const linesOf = file => linesIn(createReadStream(file, {highWaterMark: 256 * 1024}));
