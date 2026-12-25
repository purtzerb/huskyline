import {existsSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DATA_DIR} from './util.mjs';

const FILE = join(DATA_DIR, 'apps.json');

/** What Simdeck remembers: each app's devices and port, folder choices, builds on devices, and its own processes. */
export const saved = {
  apps: {},
  folders: {},
  installs: {},
  running: {},
  ...(existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {}),
};

export const save = () => {
  writeFileSync(`${FILE}.new`, JSON.stringify(saved, null, 2));
  renameSync(`${FILE}.new`, FILE);
};
