import {execFile} from 'node:child_process';
import {readdir, readFile, realpath} from 'node:fs/promises';
import {createRequire, stripTypeScriptTypes} from 'node:module';
import {extname, join, relative} from 'node:path';

/**
 * Finds names that are used and never made: a forgotten import only shows when that line runs, which may be the owner's tap.
 * JavaScript and TypeScript are read by eslint, which also names imports nobody uses. Luau has no such program here, so a name
 * counts as missing when nothing further up in its file makes it; one that is out of reach by then is not found.
 */
const FOLDERS = ['src', 'omp', 'scripts', 'share', 'test', 'web', 'tern', 'tern-server'];
const BROWSER = ['document', 'window', 'location', 'history', 'localStorage', 'sessionStorage', 'EventSource', 'requestAnimationFrame', 'cancelAnimationFrame', 'IntersectionObserver', 'MutationObserver', 'ResizeObserver', 'matchMedia', 'visualViewport', 'Node', 'NodeFilter', 'Element', 'HTMLElement', 'CSS', 'getSelection', 'scrollTo', 'scrollY', 'innerHeight', 'innerWidth', 'addEventListener', 'removeEventListener', 'getComputedStyle', 'scrollBy', 'alert', 'confirm', 'Notification', 'screen', 'KeyboardEvent', 'InputEvent'];
const SCRIPT = new Set(['.mjs', '.js', '.ts']);

/** eslint of this folder, or the one that is installed for the whole Mac. Null without one. */
const linter = async folder => {
  const onPath = () => new Promise(done => execFile('/usr/bin/which', ['eslint'], (error, out) => done(error ? null : out.trim())));
  for (const from of [async () => join(folder, 'package.json'), async () => realpath(await onPath())]) {
    try {
      return new (createRequire(await from())('eslint').Linter)({configType: 'eslintrc'});
    } catch {} // Not there. The next one, or none
  }
  return null;
};

const known = names => Object.fromEntries(names.map(n => [n, 'readonly']));
const OF_NODE = Object.getOwnPropertyNames(globalThis);

const inScript = (eslint, file, text) => {
  // Of the same length, so that every line keeps its number.
  const plain = (extname(file) === '.ts' ? stripTypeScriptTypes(text) : text).replace(/(?<=^import .*) with \{[^}\n]*\}/gm, m => ' '.repeat(m.length));
  const lines = new Set([...plain.matchAll(/^import\b[^;]*?\bfrom\b.*$/gm)].flatMap(m => {
    const first = plain.slice(0, m.index).split('\n').length;
    return m[0].split('\n').map((_, i) => first + i);
  }));
  const found = eslint.verify(plain, {
    parserOptions: {ecmaVersion: 'latest', sourceType: 'module'}, globals: known([...OF_NODE, ...(file.startsWith('web/') ? BROWSER : [])]),
    rules: {'no-undef': 'error', 'no-unused-vars': ['error', {args: 'none', caughtErrors: 'none'}]},
  }, {allowInlineConfig: false});
  return found.filter(m => m.ruleId !== 'no-unused-vars' || lines.has(m.line)).map(m => ({line: m.line, text: m.ruleId === 'no-unused-vars' ? `${m.message.match(/'(.+?)'/)?.[1]} is imported and never used` : m.ruleId ? m.message.replace(/'(.+?)'/, '$1').replace(/\.$/, '') : m.message}));
};

const WORDS = new Set('and break continue do else elseif end export false for function if in local nil not or repeat return then true type typeof until while self'.split(' '));
const LUAU = new Set('_G _VERSION assert error getmetatable ipairs loadstring next newproxy pairs pcall print rawequal rawget rawlen rawset require select setmetatable tonumber tostring unpack xpcall bit32 buffer coroutine debug math os string table utf8 vector any boolean never number thread unknown tern'.split(' '));

/** Its words and signs as [text, line, is a name]. Of a text in backticks also what stands in its braces. */
const tokens = (text, line = 1) => {
  const out = [];
  for (let at = 0; at < text.length;) {
    const rest = text.slice(at, at + 200);
    const long = /^(?:--)?\[(=*)\[/.exec(rest);
    let length;
    if (long) length = (text.indexOf(`]${long[1]}]`, at) + long[1].length + 2 || text.length) - at;
    else if (rest.startsWith('--')) length = (text.indexOf('\n', at) + 1 || text.length + 1) - 1 - at;
    else if (/^["']/.test(rest)) {
      length = 1;
      while (at + length < text.length && text[at + length] !== rest[0]) length += text[at + length] === '\\' ? 2 : 1;
      length++;
      out.push(['""', line, false]);
    } else if (rest[0] === '`') {
      length = 1;
      out.push(['""', line, false]);
      while (at + length < text.length && text[at + length] !== '`') {
        if (text[at + length] === '\\') length += 2;
        else if (text[at + length] === '{') {
          const inner = endOf(text, at + length);
          out.push(['(', line, false], ...tokens(text.slice(at + length + 1, inner), line + text.slice(at, at + length).split('\n').length - 1), [')', line, false]);
          length = inner + 1 - at;
        } else length++;
      }
      length++;
    } else if (/^[A-Za-z_]/.test(rest)) {
      const [word] = /^\w+/.exec(rest);
      length = word.length;
      out.push([word, line, !WORDS.has(word)]);
    } else if (/^\d/.test(rest)) {
      length = /^[\w.]+/.exec(rest)[0].length;
      out.push(['0', line, false]);
    } else if (/^\s/.test(rest)) length = 1;
    else {
      length = /^(?:\.\.\.|\.\.=?|::|->|[=~<>+\-*/%^]=|\/\/=?)/.exec(rest)?.[0].length ?? 1;
      out.push([rest.slice(0, length), line, false]);
    }
    line += text.slice(at, at + length).split('\n').length - 1;
    at += length;
  }
  return out;
};
/** Where the brace that opens at `at` in a backtick text closes. */
const endOf = (text, at) => {
  for (let i = at + 1, open = 1; i < text.length; i++) {
    if (text[i] === '`') {
      for (i++; i < text.length && text[i] !== '`'; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '{') i = endOf(text, i);
      }
    } else if (/["']/.test(text[i])) {
      const quote = text[i];
      for (i++; i < text.length && text[i] !== quote; i++) if (text[i] === '\\') i++;
    } else if (text[i] === '{') open++;
    else if (text[i] === '}' && !--open) return i;
  }
  return text.length;
};

export const inLuau = text => {
  const all = tokens(text);
  const made = new Set(LUAU);
  const missing = [];
  /** `name: type` of a table or a function, and not `name:method()`. */
  const typed = i => all[i + 1]?.[0] === ':' && !(all[i + 2]?.[2] && ['(', '""', '{'].includes(all[i + 3]?.[0]));
  /** The names from `i` on up to where the list ends, each with its type. */
  const list = (i, ends) => {
    const names = [];
    for (let deep = 0, wanted = true; i < all.length; i++) {
      const [word, , isName] = all[i];
      if (!deep && ends(word)) break;
      if (/^[({[]$/.test(word)) deep++;
      else if (/^[)}\]]$/.test(word)) {
        if (!deep--) break;
      } else if (!deep && word === ',') wanted = true;
      else if (!deep && wanted && isName) {
        names.push(word);
        wanted = false;
        // The end of a `local` without a value: the next word is no longer part of it.
        if (![',', '=', ':', 'in', ')', '<'].includes(all[i + 1]?.[0])) break;
      }
    }
    return names;
  };
  for (let i = 0; i < all.length; i++) {
    const [word, line, isName] = all[i];
    const before = all[i - 1]?.[0];
    const after = all[i + 1]?.[0];
    if (word === 'local' && after !== 'function') {
      // `local x = x` reads the older one, so it is made only after its value has been looked at.
      const names = list(i + 1, w => w === '=');
      const value = all.findIndex((t, at) => at > i && t[0] === '=');
      if (names.length && value > 0 && all[value + 1]?.[0] === names[0] && !made.has(names[0])) missing.push({line, text: names[0]});
      for (const n of names) made.add(n);
    } else if (word === 'for') for (const n of list(i + 1, w => w === 'in' || w === '=')) made.add(n);
    else if (word === 'function') {
      let at = i + 1;
      if (before === 'local' && all[at]?.[2]) made.add(all[at][0]);
      while (at < all.length && all[at][0] !== '(') at++;
      for (const n of list(at + 1, w => w === ')')) made.add(n);
    } else if (word === 'type' && all[i + 1]?.[2] && ['=', '<'].includes(all[i + 2]?.[0])) made.add(after);
    else if (isName && !made.has(word) && !['.', ':', '::', '->'].includes(before) && !(['{', ',', ';'].includes(before) && after === '=') && !typed(i)) missing.push({line, text: word});
  }
  return missing.map(({line, text}) => ({line, text: `${text} is not defined`}));
};
/** What is wrong in the code of a folder, as "src/x.mjs:12: BASE_URL is not defined". `notChecked` says what could not be looked at. */
export const missingNames = async folder => {
  const eslint = await linter(folder);
  const files = (await Promise.all(FOLDERS.map(async f => (await readdir(join(folder, f), {recursive: true, withFileTypes: true}).catch(() => [])).filter(e => e.isFile()).map(e => relative(folder, join(e.parentPath, e.name)))))).flat().filter(f => !f.includes('node_modules/') && !f.startsWith('share/extra/')).sort();
  const problems = [];
  for (const file of files) {
    const luau = extname(file) === '.luau';
    if (!luau && !(eslint && SCRIPT.has(extname(file)))) continue;
    const text = await readFile(join(folder, file), 'utf8');
    problems.push(...(luau ? inLuau(text) : inScript(eslint, file, text)).map(p => `${file}:${p.line}: ${p.text}`));
  }
  return {problems, ...(!eslint && {notChecked: 'Undefined names in JavaScript were not looked for: eslint is not installed (npm install -g eslint)'})};
};

if (process.argv[1] === import.meta.filename) console.log(JSON.stringify(await missingNames(process.argv[2])));
