import {CODE_FOLDER, SETTINGS} from './util.mjs';

/**
 * How the map is written, so that it can be checked without a model: every bullet, table row and paragraph under a
 * heading is one fact and ends with the day it was last confirmed, like ✓2026-12-23.
 */
const DAY = 86_400_000;
export const DUE_AFTER = 60;
const MARK = /✓(\d{4}-\d{2}-\d{2})/g;

export const blocksOf = text => {
  const lines = text.split('\n');
  const blocks = [];
  let open = null;
  let under = false;
  const close = () => {
    if (open) blocks.push(open);
    open = null;
  };
  lines.forEach((line, i) => {
    if (/^#{1,6} /.test(line)) {
      close();
      under ||= line.startsWith('## ');
    } else if (!line.trim()) close();
    else if (line.startsWith('|')) {
      close();
      // A table's header and the line under it say nothing by themselves.
      if (under && !/^\|[-| :]+\|$/.test(line) && !/^\|[-| :]+\|$/.test(lines[i + 1] ?? '')) blocks.push({line: i + 1, text: line});
    } else if (/^\s*- /.test(line) || !open) {
      close();
      if (under) open = {line: i + 1, text: line};
    } else open.text += `\n${line}`;
  });
  close();
  return blocks;
};

/** Facts with no date, and facts nobody has confirmed for too long. */
export const datedness = (text, now = Date.now()) => {
  const undated = [];
  const due = [];
  for (const block of blocksOf(text)) {
    const day = [...block.text.matchAll(MARK)].map(m => m[1]).sort().at(0);
    if (!day) undated.push(block);
    else if (now - Date.parse(`${day}T12:00:00`) > DUE_AFTER * DAY) due.push({...block, day});
  }
  return {undated, due};
};

/** Short forms from the settings: `folders` like {"A": "~/Projects/acme"} for `A/…`, `memory` like {"web": "acme-web"} for `mem:web/…`. */
const {folders: SHORT_FOLDERS = {}, memory: SHORT_MEMORY = {}} = SETTINGS.map?.short ?? {};
const LETTERS = Object.keys(SHORT_FOLDERS).join('|');
const SHORT_PATH = LETTERS ? new RegExp(`^(${LETTERS})/`) : /(?!)/;
const STARTS = LETTERS ? `~|${LETTERS}` : '~';
const FOLDER_PATH = new RegExp(String.raw`^(${STARTS}|mem:[\w-]+)\/.*\/$`);
const WITH_SPACES = new RegExp(String.raw`^(${STARTS})\/`);

/** The short forms the map explains at its top, written out. */
export const written = (path, home) => {
  const memory = /^mem:([\w-]+)\/(.*)$/.exec(path);
  // Claude names a project's notes after its folder, with a dash for everything else.
  if (memory) return `${home}/.claude/projects/${`${CODE_FOLDER.replace(/^~(?=\/)/, home)}/${SHORT_MEMORY[memory[1]] ?? memory[1]}`.replace(/[^A-Za-z0-9]/g, '-')}/memory/${memory[2]}`;
  return path.replace(SHORT_PATH, (_, short) => `${SHORT_FOLDERS[short]}/`).replace(/^~(?=\/)/, home);
};

const FILE = /\.(md|mjs|js|json|ts|tsx|rb|py|sh|yml|yaml|txt|toml)$/;

/** The files and folders a text names in backticks. Patterns, addresses and places on other machines are left out. */
export const pathsIn = text => [...new Set([...text.matchAll(/`([^`\n]+)`/g)].map(m => m[1].replace(/:\d+(-\d+)?$/, ''))
  .filter(t => (FILE.test(t) || FOLDER_PATH.test(t)) && !/[<>*{}…$|]|:\/\/|^(?!mem:)[\w.-]+:|^\/(api|v1)\//.test(t) && (!t.includes(' ') || WITH_SPACES.test(t))))];
