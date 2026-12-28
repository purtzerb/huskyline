import {execFile, spawn} from 'node:child_process';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {secretIn} from './map-safety.mjs';
import {ANY, parse} from './shell.mjs';
import {HOME, ROOT} from './util.mjs';

/**
 * Stops an agent's command that would put a password or key on its screen, and so in its saved chat and with the model's
 * maker: a list of programs with their arguments, a file of secrets, or a search that prints lines of one. Loading such a
 * file, counting in it or listing its names is fine. It catches slips. It is no wall: a script that reads a file and
 * prints it gets through.
 */

/** Files that are there to hold secrets, by name. Files that only name them, such as `.env.example`, are not. */
const HOLDS = /^(?:\.env(?:rc|\.[^/]*)?|[^/]+\.env|creds(?:\.[^/]*)?|credentials(?:\.(?:json|ya?ml|ini|txt))?|[^/]*_credentials\.ya?ml|(?:client_)?secrets?\.(?:json|ya?ml|env|toml|ini|txt)|id_(?:rsa|ed25519|ecdsa)|[^/]*\.(?:pem|key|p8|p12|pfx|jks|keystore)|\.netrc|\.pgpass|[^/]*INFRASTRUCTURE_OVERVIEW[^/]*|needs-page-key)$/i;
const ONLY_NAMES = /\.(?:example|sample|template|dist|test)$|^\.env\.d\.ts$|(?:pub|public|cert|chain|ca)\.pem$/i;
/** Files that hold a secret now and then. Whether they do is looked up, without showing it. */
const MAY_HOLD = /^(?:deploy[^/]*\.ya?ml|docker-compose[^/]*\.ya?ml|database\.ya?ml|\.claude\.json|mcp\.json|\.npmrc)$/;
export const holds = path => HOLDS.test(basename(path)) && !ONLY_NAMES.test(basename(path));
/** In a list of names and values the values can be cut off; anywhere else nobody knows where the secret stands. */
const kindOf = path => ({what: /env/i.test(basename(path)) ? 'env' : 'text'});
const mayHold = path => MAY_HOLD.test(basename(path));

const PROCESSES = 'This prints the arguments of running programs, and some carry a password there, one of them right now. Use names only: `ps -axo pid,etime,%cpu,comm`. To find a program by its arguments: `pgrep -f "<words>"` gives just the ids, and `| wc -l` counts them. '
  + `If you need the arguments themselves, hide the secrets first: \`ps -axo pid,command | node ${ROOT}/src/masked.mjs | rg …\`, with the filter after it.`;
const MIXED = 'Leave those lines out (`grep -v`, or only the line numbers you need), or ask for the names: `grep -oE "^ *[A-Za-z_]+:" <file>`. This command is tried out first, so one that shows no secret goes through.';
const file = (path, instead = INSTEAD) => `${basename(path).replaceAll(ANY, '…')} holds passwords or keys, and this would print them into your chat. ${instead}`;
const INSTEAD = 'Do not open it, not even masked. To see which names it has: `grep -oE "^[A-Z0-9_]+=" <file>`; to check one: `grep -c "^NAME=." <file>`. To use a value, load the file without printing it (`node --env-file=<file>`, `set -a; . <file>; set +a`). If you need something else from it, ask for that.';
const search = path => `This search would print lines of ${basename(path)}, which holds passwords or keys. Leave such files out: \`git grep … -- . ':!*.env*' ':!${basename(path)}'\` or \`rg … -g '!*.env*' -g '!${basename(path)}'\`. File names alone are fine: \`-l\`.`;

const VARIABLES = 'This prints the settings programs are started with, and keys are among them. Ask for names only: `env | cut -d= -f1`; to check one: `[ -n "$NAME" ] && echo set`.';
const CONTAINER = 'This prints the settings of containers, and passwords are among them. Ask only for what you need: `docker ps`, `docker inspect -f "{{.State.Status}}" <name>`, `docker compose config --services`.';
const change = path => `This would print changes in ${basename(path)}, which holds passwords or keys. Leave it out: \`git … -- . ':!${basename(path)}'\`, or look at names only: \`--stat\`.`;

// --- What a program does with text ---

const flags = words => words.filter(w => /^-[A-Za-z]/.test(w)).join(' ');
const short = (words, letter) => words.some(w => new RegExp(`^-[A-Za-z]*${letter}`).test(w));
/** A pattern that can only match names, never what stands behind them. */
const onlyNames = pattern => pattern !== undefined && !/(?:\.|\\[SwWDs]|\[\^[^\]]*\]|\))[*+{]|\\K/.test(pattern) && !/=[^"'|)$]/.test(pattern);
const SEARCHES = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ggrep']);
/** Options whose value is the next word. */
const TAKES = {
  grep: /^(?:-[A-Za-z]*[efmABCdD]|--(?:regexp|file|max-count|context|include|exclude|exclude-dir))$/,
  rg: /^(?:-[A-Za-z]*[efgtTmABCMrjE]|--(?:regexp|file|glob|iglob|type|type-not|max-count|context|after-context|before-context|max-columns|replace|max-depth|sort|sortr|colors|color|engine|threads))$/,
  git: /^(?:-[A-Za-z]*[efmABC]|--(?:max-depth|threads))$/,
};

/** The pattern of a search and the words after it. */
const readSearch = (kind, args) => {
  const rest = [];
  let pattern;
  let dashed = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (!dashed && word === '--') {
      dashed = true;
      continue;
    }
    if (!dashed && /^-./.test(word)) {
      const given = /^(?:-e|--regexp=)(.+)$/.exec(word)?.[1];
      if (given) pattern ??= given;
      if (TAKES[kind].test(word)) {
        i++;
        if (/^(?:-[A-Za-z]*e|--regexp)$/.test(word)) pattern ??= args[i];
        else if (/^(?:-[A-Za-z]*f|--file)$/.test(word)) pattern ??= ANY;
      }
    } else if (pattern === undefined) pattern = word;
    else rest.push(word);
  }
  return {pattern, paths: rest};
};
const quietSearch = args => args.some(w => /^--(?:count|quiet|silent|files|files-with-matches|files-without-match|name-only|count-matches|type-list|version|help)$/.test(w)) || /(?:^| )-[A-Za-z]*[cqlL]/.test(flags(args));

/** `names`: how many columns stand before the arguments of a program. The one after them is the program itself. */
const quietAwk = (args, names) => {
  const program = args.filter((w, i) => !/^-/.test(w) && !/^-[Fv]$/.test(args[i - 1] ?? ''))[0] ?? '';
  if (/\$(?:0|NF|[A-Za-z(])|\bprint\s*(?:[;}]|$)|^[^{]*$/.test(program)) return false;
  const most = Math.max(0, ...[...program.matchAll(/\$(\d+)/g)].map(m => Number(m[1])));
  return names === undefined ? args.some(w => /^-F/.test(w)) && most <= 1 : most <= names + 1;
};

/** `=.*` and the like replaced: what is left are names. */
const hidesValues = args => args.some(w => /(?:^|[;\s])s(.)[^\n]*?[=:](?:\\?\))?\s*\(?(?:\.|\[\^?[^\]]*\])[*+]/.test(w));

/** Whether a program lets the text it is given through to its output. One that is not known here uses it for something. */
const PLAIN = new Set(['cat', 'bat', 'head', 'tail', 'less', 'more', 'sort', 'uniq', 'nl', 'tac', 'tr', 'tee', 'column', 'fold', 'fmt', 'rev', 'strings', 'expand', 'paste', 'base64', 'xxd', 'od', 'hexdump']);
const passes = ({name, args}, {what, fields}) => {
  if (SEARCHES.has(name)) {
    if (quietSearch(args)) return false;
    const {pattern} = readSearch(name === 'rg' ? 'rg' : 'grep', args);
    if (short(args, 'o') || args.includes('--only-matching')) return !onlyNames(pattern);
    // `rg -v '\.env'` after a search that printed file names
    return !(what === 'search' && short(args, 'v') && /env/.test(pattern ?? ''));
  }
  if (name === 'sed') return !(what === 'env' && hidesValues(args));
  if (name === 'cut') {
    const field = /^-f(1)$/.test(args.find(w => /^-f/.test(w)) ?? `-f${args[args.indexOf('-f') + 1] ?? ''}`);
    return !(what !== 'processes' && field && args.some(w => /^-d/.test(w)));
  }
  if (name === 'awk' || name === 'gawk') return what === 'text' || !quietAwk(args, what === 'processes' ? fields : undefined);
  if (name === 'jq' || name === 'yq') return !args.some(w => /\bkeys\b|\bdel\(|\blength\b|\btype\b|\bhas\(/.test(w));
  if (name === 'diff') return !args.some(w => /^-[a-z]*q|^--brief/.test(w));
  return PLAIN.has(name) || name === 'comm';
};

// --- Programs in front of the real one ---

const WRAPPERS = {sudo: /^-[ugh]$/, env: /^-[uC]$/, nohup: null, time: null, command: null, exec: null, builtin: null, nice: /^-n$/, caffeinate: /^-[tw]$/, timeout: /^-[sk]$/, gtimeout: /^-[sk]$/, stdbuf: /^-[ioe]$/, xargs: /^-[nIPLsEdJR]$/};
const unwrap = words => {
  let rest = words;
  let wrapped = false;
  for (;;) {
    while (/^\w+\+?=/.test(rest[0] ?? '')) rest = rest.slice(1);
    const name = basename(rest[0] ?? '');
    if (!Object.hasOwn(WRAPPERS, name)) return {name, args: rest.slice(1), wrapped};
    if (name === 'command' && /^-[vV]$/.test(rest[1] ?? '')) return {name, args: rest.slice(1), wrapped};
    wrapped ||= name === 'xargs';
    let i = 1;
    while (/^-/.test(rest[i] ?? '')) i += WRAPPERS[name]?.test(rest[i]) ? 2 : 1;
    if (name.endsWith('timeout')) i++;
    rest = rest.slice(i);
  }
};

/** What macOS hands to its own extensions looks like a key and is none. */
const carries = line => secretIn(line.replace(/ -LaunchArguments \S+/, ''));

/** Parts of a container's settings that hold no password. */
const PARTS = '(?:State|Status|Health|Running|ExitCode|IPAddress|Ports|Mounts|Image|Name|Created|StartedAt|RestartCount)';
const JQ_PART = new RegExp(`^(?:\\.\\[\\d*\\]|\\.?[A-Za-z]+|\\.)*\\.${PARTS}$`);
const GREP_PART = new RegExp(`^"?${PARTS}"?:?$`, 'i');
/** Variables whose value looks like a key and is none. */
const HARMLESS = new Set(['PWD', 'OLDPWD', 'PATH', 'PI_TOOL_CALL_ID', 'PI_TOUCH_ID', 'TERN_PROMPT_ENV', 'GOOGLE_APPLICATION_CREDENTIALS']);

/** How many columns of `ps` come before the arguments, or null when it does not show them. */
const argumentsAfter = args => {
  const columns = args.flatMap((w, i) => {
    const own = /^-[A-Za-z]*o(.*)$/.exec(w);
    if (own) return [own[1] || (args[i + 1] ?? '')];
    return w === '--format' ? [args[i + 1] ?? ''] : (/^--format=(.*)$/.exec(w)?.slice(1) ?? []);
  }).flatMap(c => c.split(/[,\s]+/)).map(c => c.split('=')[0]).filter(Boolean);
  if (!columns.length) return args.some(w => /^--(?:help|version)/.test(w)) ? null : 3;
  const at = columns.findIndex(c => /^(?:command|args|cmd)$/.test(c));
  // `lstart` is five words
  return at < 0 ? null : columns.slice(0, at).reduce((n, c) => n + (c === 'lstart' ? 5 : 1), 0);
};

// --- Looking things up ---

const quietly = (program, args, cwd, timeout) => new Promise(done => {
  if ([cwd, ...args].some(w => w.includes(ANY))) return done('');
  const child = execFile(program, args, {cwd, timeout, maxBuffer: 8 * 1024 * 1024, env: {...process.env, GIT_OPTIONAL_LOCKS: '0', RIPGREP_CONFIG_PATH: ''}}, (error, stdout) => done(stdout ?? ''));
  child.stdin?.end();
});
/** One program with `input` on its standard input. Null when it fails: then nobody knows what it would have printed. */
const through = (program, args, input, cwd, timeout) => new Promise(done => {
  const child = spawn(program, args, {cwd, timeout, stdio: ['pipe', 'pipe', 'ignore'], env: {...process.env, LC_ALL: 'en_US.UTF-8', RIPGREP_CONFIG_PATH: ''}});
  const chunks = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  child.stdin.on('error', () => {});
  child.on('error', () => done(null));
  // A search that finds nothing ends with 1
  child.on('close', code => done(code === 0 || (code === 1 && SEARCHES.has(program)) ? Buffer.concat(chunks).toString() : null));
  child.stdin.end(input);
});
const RUNS_CODE = /^-[A-Za-z]*O|^--(?:pre|hostname-bin|op|ext|textconv|out)/;
/** A `sed` script of line numbers, patterns, `p`, `d`, `q` and plain replacements. Anything else could write or run something. */
const plainSed = script => {
  let rest = script.trim();
  const address = /^(?:\d+|\$|\/(?:[^/\\\n]|\\.)*\/I?)/;
  while (rest) {
    rest = rest.replace(address, '').replace(/^\s*,\s*/, '').replace(address, '').replace(/^\s*!?\s*/, '');
    if (/^[pdq]/.test(rest)) rest = rest.slice(1);
    else {
      const mark = /^s([^\w\s\\])/.exec(rest)?.[1];
      if (!mark) return false;
      let at = 2;
      for (let found = 0; found < 2; at++) {
        if (at >= rest.length) return false;
        if (rest[at] === '\\') at++;
        else if (rest[at] === mark) found++;
      }
      rest = rest.slice(at).replace(/^[gpI\d]*/, '');
    }
    rest = rest.trimStart();
    if (rest && !/^[;}]/.test(rest) && !/^[pdqs\d$/]/.test(rest)) return false;
    rest = rest.replace(/^[;\s]+/, '');
  }
  return true;
};
const sedScripts = args => {
  const given = args.flatMap((w, i) => (/^-[nEru]*e$/.test(args[i - 1] ?? '') ? [w] : []));
  return given.length ? given : args.filter(w => !/^-/.test(w)).slice(0, 1);
};
/** Filters that only read what they are given, so that they can be tried out. */
const TRIED = {
  cat: () => true, head: () => true, cut: () => true, tr: () => true, nl: () => true, jq: () => true, grep: () => true, egrep: () => true, fgrep: () => true, rg: () => true,
  tail: args => !args.some(w => /^-[A-Za-z\d]*[fFr]|^--f/.test(w)),
  sort: args => args.every((w, i) => /^-[bdfgiMhnRrVsuzkt\d.,:]+$/.test(w) || /^-[kt]$/.test(args[i - 1] ?? '')),
  uniq: args => args.every(w => /^-[cdiu]+$/.test(w)),
  sed: args => args.every((w, i) => /^-[nEru]*e?$/.test(w) || !/^-/.test(w) || /e$/.test(args[i - 1] ?? '')) && sedScripts(args).every(plainSed),
  awk: args => !args.some(w => /system|getline|\bprintf?\b[\s\S]*>|^-[A-Za-z]*[fi]|^--|@/.test(w) || /\|/.test(w.replaceAll('||', ''))),
};
const canTry = ({name, args}) => Object.hasOwn(TRIED, name) && !args.some(w => w.includes(ANY) || RUNS_CODE.test(w)) && TRIED[name](args);

const pattern = glob => new RegExp(`^${glob.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*+|\0+/g, '.*').replace(/\?/g, '.')}$`);
const named = (path, names) => {
  const base = basename(path);
  // A name that is only a variable could be any file
  if (!/[A-Za-z]{2}/.test(base)) return [];
  const like = pattern(base);
  return names.filter(n => like.test(n)).map(n => join(dirname(path), n));
};
const list = folder => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};
const onDisk = path => (/[*?\0]/.test(path) ? (dirname(path).includes(ANY) ? [] : named(path, list(dirname(path)))) : [path]);
const contentHolds = path => {
  try {
    return statSync(path).size < 5_000_000 && secretIn(readFileSync(path, 'utf8'));
  } catch {
    return false;
  }
};

const MOST_WAYS = 24;
/** Every text a word can stand for, as far as the command itself says. */
const braces = (text, most = MOST_WAYS) => {
  const [all, before, inner, after] = (text.length < 2000 && /^([^{]*)\{([^{}]*,[^{}]*)\}(.*)$/s.exec(text)) || [];
  if (!all) return [text];
  const found = [];
  for (const one of inner.split(',')) {
    if (found.length >= most) break;
    found.push(...braces(before + one + after, most - found.length));
  }
  return found;
};
const LONGEST = 20_000;
const spell = (word, env) => {
  let ways = [''];
  for (const part of word) {
    const texts = part.text !== undefined ? (part.quoted ? [part.text] : braces(part.text)) : part.name ? (env.get(part.name) ?? [ANY]) : [ANY];
    ways = ways.flatMap(way => texts.map(text => (way + text).slice(0, LONGEST))).slice(0, MOST_WAYS);
  }
  return word[0]?.quoted ? ways : ways.map(way => way.replace(/^~(?=\/|$)/, HOME));
};

const PRINTS_FILES = new Set([...PLAIN, 'sed', 'awk', 'gawk', 'cut', 'jq', 'yq', 'diff', 'comm']);
PRINTS_FILES.delete('tr');
const SHELLS = new Set(['bash', 'sh', 'zsh']);

/** Why this command must not run, or null. `cwd` is where it starts. */
export const secretShown = async (command, {cwd = process.cwd(), timeout = 3000} = {}) => {
  const until = Date.now() + timeout;
  const left = () => Math.max(1, until - Date.now());
  const functions = new Map();
  let depth = 0;

  const git = (at, args) => quietly('git', ['-c', 'core.fsmonitor=false', '-C', at, ...args], at, left());

  /** Runs the same search first and looks at what it would print. Only lines of files that hold secrets matter. */
  const searched = async (kind, at, words, filtered) => {
    if (words.some(w => w.includes(ANY)) || words.some(w => RUNS_CODE.test(w)) || Date.now() >= until) return null;
    // The name and number in front of each line are what says where it comes from
    const hiding = {git: /[h]/g, rg: /[IN]/g, grep: /[h]/g}[kind];
    const plain = words.map(w => (/^-[A-Za-z]+$/.test(w) ? w.replace(hiding, '') : w)).filter(w => w !== '-' && !/^--(?:no-filename|no-line-number|heading|json|pretty|vimgrep)$/.test(w));
    const output = kind === 'git' ? await quietly('git', ['grep', '-n', '--color=never', ...plain], at, left())
      : kind === 'rg' ? await quietly('rg', ['-n', '--with-filename', '--no-heading', '--color=never', ...plain], at, left())
        : await quietly('/usr/bin/grep', ['-n', '-H', '--color=never', ...plain], at, left());
    const start = kind === 'git' ? /^(?:[^:\n]+:)?([^:\n]+):\d+:|^(?:[^:\n]+:)?([^:\n]+?)[=-]\d+[=-]/ : /^([^:\n]+):\d+:|^([^:\n]+?)-\d+-/;
    const verdicts = new Map();
    const mixed = new Map();
    for (const line of output.split('\n')) {
      const [before, one, other] = start.exec(line) ?? [];
      const path = one ?? other;
      if (!path) continue;
      if (!verdicts.has(path)) verdicts.set(path, holds(path) ? 'holds' : mayHold(path) ? 'may' : '');
      const verdict = verdicts.get(path);
      if (verdict === 'holds') return search(path);
      if (verdict === 'may' && secretIn(line.slice(before.length))) mixed.set(path, `${mixed.get(path) ?? ''}${line}\n`);
    }
    for (const [path, lines] of mixed) if (secretIn(await filtered(lines))) return search(path);
    return null;
  };

  /** One program with its words spelled out. */
  const program = async (words, {at, visible, remote, env, body, fed, later, loaded, before = []}) => {
    const {name, args, wrapped} = unwrap(words);
    const bare = words.filter(w => !/^\w+=/.test(w));
    const inner = (text, more) => list_(parse(text), {at, env: new Map(env), remote, ...more, visible, later, loaded});
    if (functions.has(name) && depth < 4) {
      const given = new Map(env);
      args.forEach((a, i) => given.set(String(i + 1), [a]));
      given.set('@', args).set('*', [args.join(' ')]);
      return list_(functions.get(name), {at, env: given, remote, visible, later, loaded});
    }
    if (name === 'eval') return inner(args.join(' '));
    if (SHELLS.has(name)) {
      const code = args.findIndex(w => /^-[a-z]*c$/.test(w));
      return code >= 0 ? inner(args[code + 1] ?? '') : body ? inner(body) : null;
    }
    if (name === 'ssh') {
      let i = 0;
      while (/^-/.test(args[i] ?? '')) i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[i]) ? 2 : 1;
      const code = args.slice(i + 1).join(' ');
      return !code || /^\s*(?:ba|z)?sh\b[^'"]*$/.test(code) ? (body ? inner(body, {remote: true}) : null) : inner(code, {remote: true});
    }
    if (name === 'docker' && args[0] === 'exec') {
      let i = 1;
      while (/^-/.test(args[i] ?? '')) i += /^(?:-[euw]|--env|--user|--workdir)$/.test(args[i]) ? 2 : 1;
      return program(args.slice(i + 1), {at, visible, remote: true, env, body, later, loaded});
    }

    /** What of `text` is left after the filters behind this program, which are run on it. */
    const filtered = async (text, {wider = 0} = {}) => {
      let left_ = text;
      for (const {name: filter, args: given} of later) {
        const next = {name: filter, args: SEARCHES.has(filter) ? given.map(w => w.replaceAll(ANY, '.*')) : given};
        if (!canTry(next)) continue;
        // `cut -c1-120` can cut a password in two, and half of one is too much
        const own = wider && next.name === 'cut' ? next.args.map(w => w.replace(/^(-c)?(\d*-)(\d+)$/, (all, c = '', from, to) => `${c}${from}${Number(to) + wider}`)) : next.args;
        left_ = (await through(next.name, own, left_, at ?? HOME, left())) ?? left_;
      }
      return left_;
    };
    /** Whether a program carries a password right now, and whether this command would show it. */
    const shows = async list => (await filtered(list.split('\n').filter(carries).join('\n'), {wider: 40})).split('\n').some(carries);
    const listed = async () => {
      if (remote) return true;
      if (name === 'ps' && (wrapped || args.some(w => w.includes(ANY)))) {
        // Programs picked by numbers found earlier. Those that `pgrep` finds are looked up by the same words.
        const wanted = [...command.matchAll(/\bpgrep\s+(?:-\w+\s+)*(?:"([^"]+)"|'([^']+)'|([^\s|;&)]+))/g)].map(m => m[1] ?? m[2] ?? m[3]);
        const everything = wanted.length ? (await quietly('/bin/ps', ['-axww', '-o', 'command='], HOME, left())).split('\n').filter(carries) : [];
        return wanted.some(words => everything.some(line => {
          try {
            return new RegExp(words).test(line);
          } catch {
            return line.includes(words);
          }
        }));
      }
      return shows(await quietly(`/${name === 'ps' ? '' : 'usr/'}bin/${name}`, args, at ?? HOME, left()));
    };
    if (name === 'printenv' || (!name && basename(bare[0] ?? '') === 'env')) {
      if (!visible({what: 'env'})) return null;
      if (remote) return VARIABLES;
      const wanted = name ? args.filter(w => !/^-/.test(w)) : [];
      const all = Object.entries(process.env).filter(([key]) => (!wanted.length || wanted.includes(key)) && !HARMLESS.has(key)).map(([key, value]) => `${key}=${value}`).join('\n');
      return secretIn(await filtered(all)) ? VARIABLES : null;
    }
    if (name === 'docker' || name === 'docker-compose') {
      const compose = name === 'docker-compose' || args[0] === 'compose';
      const told = args.findIndex(w => /^(?:-f|--format)/.test(w));
      const shows = compose ? args.includes('config') && !args.some(w => /^(?:-q|--(?:quiet|services|images|volumes|profiles|networks|hash.*))$/.test(w))
        : (args[0] === 'inspect' || (args[0] === 'container' && args[1] === 'inspect')) && (told < 0 || /\.Env|\{\{\s*json\s+\.(?:Config)?\s*\}\}/.test(args.slice(told, told + 2).join(' ')));
      // One named part of it, such as `| jq '.[0].State'` or `| grep IPAddress`
      const part = later.some(({name: filter, args: given}) => (filter === 'jq'
        ? given.filter(w => !/^-[rcMe]+$/.test(w)).length === 1 && JQ_PART.test(given.at(-1))
        : SEARCHES.has(filter) && given.every(w => /^-[inowEFe]+$/.test(w) || GREP_PART.test(w)) && given.some(w => GREP_PART.test(w))));
      return shows && !part && visible({what: 'env'}) ? CONTAINER : null;
    }
    // Names found by one program and read by another
    const finds = [...(name === 'find' && args.some((w, n) => /^-(?:exec|execdir|ok)$/.test(w) && passes(unwrap(args.slice(n + 1)), {what: 'text'})) ? args : []), ...(wrapped && passes({name, args}, {what: 'text'}) ? before : [])];
    const leftOut = (w, n) => /^:?!/.test(w) || (/^-i?(?:name|path)$/.test(finds[n - 1] ?? '') && /^(?:!|-not)$/.test(finds[n - 2] ?? ''));
    const picked = finds.filter((w, n) => !leftOut(w, n)).map(w => w.replace(/[*?]+/g, '')).find(holds);
    if (picked && visible(kindOf(picked))) return file(picked);

    if (name === 'ps') {
      const fields = argumentsAfter(args);
      return fields !== null && visible({what: 'processes', fields}) && await listed() ? PROCESSES : null;
    }
    if (name === 'pgrep') return ((short(args, 'l') && short(args, 'f')) || short(args, 'a') || args.some(w => /^--list-full/.test(w))) && visible({what: 'processes', fields: 1}) && await listed() ? PROCESSES : null;

    const place = path => (path.startsWith('/') ? path : at && resolve(at, path));
    /** For a file named in the command. */
    const opened = async (by, paths) => {
      const shown = path => passes(by, kindOf(path)) && visible(kindOf(path));
      for (const path of paths) {
        if (holds(path) && shown(path)) return file(path);
        const full = !remote && place(path);
        if (!full) continue;
        for (const found of onDisk(full)) {
          if (!shown(found)) continue;
          if (found !== full && holds(found)) return file(found);
          if (!mayHold(found) || !contentHolds(found)) continue;
          const own = canTry(by) && !fed ? await through(by.name, by.args.map(w => (w === path ? found : w)), '', at ?? HOME, left()) : null;
          if (secretIn(await filtered(own ?? readFileSync(found, 'utf8')))) return file(found, MIXED);
        }
      }
      return null;
    };

    if (name === 'git') {
      let i = 0;
      let where = at;
      while (/^-/.test(args[i] ?? '')) {
        if (args[i] === '-C') where = where && !args[i + 1]?.includes(ANY) ? resolve(where, args[i + 1] ?? '') : null;
        i += /^-[Cc]$/.test(args[i]) ? 2 : 1;
      }
      const rest = args.slice(i + 1);
      if (args[i] === 'show' || args[i] === 'cat-file') {
        const blobs = rest.filter(w => /^[^:-][^:]*:.+$|^:.+$/.test(w));
        for (const word of blobs) {
          const [, ref, path] = /^([^:]*):(.+)$/.exec(word) ?? [];
          if (!path) continue;
          if (holds(path) && visible(kindOf(path))) return file(path);
          if (remote || !where || ref.includes(ANY) || dirname(path).includes(ANY)) continue;
          const names = /[\0]/.test(path) ? named(path, (await git(where, ['ls-tree', '--name-only', ref, `${dirname(path)}/`])).split('\n').map(n => basename(n))) : [path];
          for (const one of names) {
            if (!visible(kindOf(one))) continue;
            if (one !== path && holds(one)) return file(one);
            if (mayHold(one) && secretIn(await filtered(await git(where, ['cat-file', '-p', `${ref}:${one}`])))) return file(one, MIXED);
          }
        }
        if (blobs.length || args[i] === 'cat-file') return null;
      }
      const patch = rest.some(w => /^(?:-p|-u|--patch|-U\d*|--unified.*|-c|--cc)$/.test(w));
      if ((args[i] === 'diff' || args[i] === 'show' || (args[i] === 'log' && patch)) && (patch || !rest.some(w => /^(?:-s|-q|--(?:stat|name-only|name-status|shortstat|numstat|dirstat|no-patch|quiet|summary|check)(?:=.*)?)$/.test(w)))) {
        if (remote || !where || rest.some(w => w.includes(ANY) || RUNS_CODE.test(w)) || !visible({what: 'text'})) return null;
        const only = rest.filter(w => !/^(?:-p|-u|--patch|-U\d*|--unified.*|-c|--cc)$/.test(w));
        const names = [...new Set((await git(where, [args[i], '--no-ext-diff', '--name-only', ...only])).split('\n'))];
        const secret = names.find(holds);
        if (secret) return change(secret);
        if (!names.some(mayHold)) return null;
        const parts = (await git(where, [args[i], '--no-ext-diff', '--no-textconv', ...rest])).split(/^(?=diff --git )/m);
        for (const part of parts) {
          const path = /^diff --git a\/(\S+)/.exec(part)?.[1];
          if (path && mayHold(path) && secretIn(await filtered(part))) return change(path);
        }
        return null;
      }
      if (args[i] !== 'grep' || remote || !where || quietSearch(rest) || !visible({what: 'search'})) return null;
      return searched('git', where, rest, filtered);
    }

    if (SEARCHES.has(name)) {
      if (quietSearch(args)) return null;
      const kind = name === 'rg' ? 'rg' : 'grep';
      const {pattern: wanted, paths} = readSearch(kind, args);
      if ((short(args, 'o') || args.includes('--only-matching')) && onlyNames(wanted)) return null;
      const said = paths.find(path => holds(path));
      if (said) return visible(kindOf(said)) ? file(said) : null;
      const deep = kind === 'rg' || /(?:^| )-[A-Za-z]*[rR]/.test(flags(args)) || args.includes('--recursive');
      if (remote || !at || wrapped || (!paths.length && (!deep || fed))) return null;
      const globs = paths.filter(path => /[*?]/.test(path));
      const risky = paths.some(path => mayHold(path)) || globs.some(path => onDisk(resolve(at, path)).some(p => holds(p) || mayHold(p)));
      const folders = !paths.length || paths.some(path => !/\.\w+$/.test(path));
      if ((!risky && !(deep && folders)) || !visible({what: 'search'})) return null;
      const spelled = args.flatMap(w => (globs.includes(w) ? onDisk(resolve(at, w)) : [w]));
      if (kind === 'rg') return searched(kind, at, paths.length ? spelled : [...spelled, '.'], filtered);
      if (!deep) return searched(kind, at, spelled, filtered);
      // `grep -r` reads everything, packages and pictures included. Only the files that could hold a secret matter here.
      const wantedNames = args.flatMap(w => /^--include=(.*)$/.exec(w)?.slice(1) ?? []).map(pattern);
      const unwanted = args.flatMap(w => /^--exclude=(.*)$/.exec(w)?.slice(1) ?? []).map(pattern);
      const near = await quietly('rg', ['--files', '-uu', '--max-depth', '3', '-g', '!node_modules', '-g', '!.git', '--', ...(paths.length ? spelled.filter(w => paths.includes(w) || !args.includes(w)) : ['.'])], at, left());
      const found = near.split('\n').filter(path => (holds(path) || mayHold(path)) && (!wantedNames.length || wantedNames.some(p => p.test(basename(path)))) && !unwanted.some(p => p.test(basename(path))));
      if (!found.length) return null;
      const options = spelled.filter(w => !/^--(?:include|exclude|exclude-dir|recursive)/.test(w) && (!paths.includes(w) || w === wanted) && args.includes(w));
      return searched(kind, at, [...options.map(w => (/^-[A-Za-z]+$/.test(w) ? w.replace(/[rR]/g, '') : w)).filter(w => w !== '-'), '--', ...found], filtered);
    }

    if (PRINTS_FILES.has(name)) {
      if (name === 'sed' && short(args, 'i')) return null;
      return opened({name, args}, args.filter((w, i) => !/^-/.test(w) && !(i === 0 && /^(?:sed|g?awk|jq|yq)$/.test(name))));
    }
    return null;
  };

  /** `visible(kind)` says whether what a program prints, of that kind, still reaches the chat. */
  async function list_(pipelines, given) {
    const scope = {...given};
    depth++;
    try {
      for (const pipeline of pipelines) {
        for (const [n, stage] of pipeline.entries()) {
          const {env} = scope;
          const later = pipeline.slice(n + 1);
          const silent = stage.writes.some(target => target && !/^\/dev\/(?:stdout|stderr|tty)$/.test(spell(target, env)[0]));
          const filters = later.filter(next => !next.group).map(next => unwrap(next.words.map(w => spell(w, env)[0])));
          const visible = kind => !silent && later.every(next => {
            if (next.group || next.writes.some(target => target && !/^\/dev\/(?:stdout|stderr|tty)$/.test(spell(target, env)[0]))) return Boolean(next.group);
            return passes(unwrap(next.words.map(w => spell(w, env)[0])), kind);
          }) && scope.visible(kind);

          if (stage.defines) {
            functions.set(stage.defines, stage.group ?? []);
            continue;
          }
          if (stage.group) {
            if (stage.each?.name) env.set(stage.each.name, stage.each.values.flatMap(v => spell(v, env)).slice(0, MOST_WAYS));
            const found = await list_(stage.group, {...scope, env: stage.each ? env : new Map(env), visible, later: [...filters, ...(scope.later ?? [])]});
            if (found) return found;
            continue;
          }

          const spelled = stage.words.map(w => spell(w, env));
          const first = spelled[0]?.[0] ?? '';
          const says = /^(?:echo|printf)$/.test(first);
          for (const part of stage.words.flat()) {
            // `$( )` goes into a variable or to a program, and only `echo` shows it
            const found = part.list && says && await list_(part.list, {...scope, env: new Map(env), visible, later: []});
            if (found) return found;
          }

          if (/^\w+=/.test(first) || first === 'export') {
            for (const [w, ways] of spelled.entries()) {
              const name = /^(\w+)=/.exec(ways[0])?.[1];
              if (name) env.set(name, stage.words[w].some(p => p.list) ? [ANY] : ways.map(way => way.slice(name.length + 1).replace(/^~(?=\/)/, HOME)));
            }
          }
          if ((first === '.' || first === 'source') && holds(spelled[1]?.[0] ?? '')) scope.loaded.add('yes');
          if (says && scope.loaded.size && stage.words.flat().some(p => /KEY|SECRET|TOKEN|PASS|PWD|UR[IL]|DSN/i.test(p.name ?? '') && !env.has(p.name)) && visible({what: 'text'})) return VARIABLES;
          if (first === 'cd') {
            const to = spelled[1]?.[0] ?? HOME;
            scope.at = to.includes(ANY) || (!scope.at && !to.startsWith('/')) ? null : resolve(scope.at ?? '/', to);
            continue;
          }

          // Each way the words can be read, one word varying at a time
          const plain = spelled.map(ways => ways[0]);
          const ways = [plain, ...spelled.flatMap((texts, w) => texts.slice(1).map(text => plain.with(w, text)))].slice(0, MOST_WAYS);
          for (const words of ways) {
            const found = await program(words, {...scope, visible, body: stage.body, fed: n > 0 || stage.reads.length > 0, later: [...filters, ...(scope.later ?? [])], before: pipeline.slice(0, n).flatMap(one => one.words.map(w => spell(w, env)[0]))});
            if (found) return found;
          }
          const read = stage.reads.map(target => spell(target, env)[0]).find(holds);
          const {name, args} = unwrap(plain);
          if (read && passes({name, args}, kindOf(read)) && visible(kindOf(read))) return file(read);
        }
      }
      return null;
    } finally {
      depth--;
    }
  }

  return list_(parse(command), {at: cwd, env: new Map([['HOME', [HOME]], ['PWD', [cwd]]]), visible: () => true, remote: false, loaded: new Set()});
};

/** The same for the other tools that read files. */
const CODE_SHELL = /\b(?:sh|os\.system|os\.popen|execSync|check_output|getoutput|subprocess\.run|Bun\.\$)\s*\(?\s*[fr]?(?:"""([\s\S]*?)"""|"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g;
const CODE_PRINTS = /\b(?:print|console\.log|stdout\.write)\s*\((?:(?!\n)[\s\S]){0,60}?\b(?:open|read|readFileSync|readFile|read_text|file)\s*\(\s*[^)\n]{0,80}?([\w./~-]*\.env(?:\.\w+)?)["'`]/;

export const secretToolCall = async (tool, input, {cwd} = {}) => {
  if (tool === 'bash') return typeof input.command === 'string' ? secretShown(input.command, {cwd}) : null;
  if (tool === 'read' && typeof input.path === 'string') {
    const path = input.path.replace(/(?::(?:raw|[-+\d,]+))+$/, '');
    if (/^(?!ssh:|git:)\w+:\/\//.test(path)) return null;
    const plain = path.replace(/^git:\/\/show\/[^:]*:/, '');
    if (holds(plain)) return file(plain);
    return mayHold(plain) && contentHolds(resolve(cwd ?? '.', plain.replace(/^~(?=\/)/, HOME))) ? file(plain) : null;
  }
  if (tool === 'grep' && typeof input.pattern === 'string') {
    const paths = String(input.path ?? '.').split(';').map(p => p.trim()).filter(Boolean);
    const quote = text => `'${text.replaceAll("'", String.raw`'\''`)}'`;
    const [out, inside] = [paths.filter(p => p.startsWith('!')), paths.filter(p => !p.startsWith('!'))].map(all => all.map(p => p.replace(/:\d[-+\d,]*$/, '')));
    if (inside.some(p => /^\w+:\/\//.test(p))) return null;
    const globs = inside.filter(p => /[*?{]/.test(p));
    const where = inside.filter(p => !globs.includes(p)).map(p => p.replace(/^~(?=\/)/, HOME));
    return secretShown(['rg --hidden', input.case === false ? '-i' : '', input.gitignore === false ? '--no-ignore' : '', ...[...globs, ...out].map(g => `-g ${quote(g)}`), '-e', quote(input.pattern), '--', ...where.map(quote)].join(' '), {cwd});
  }
  if (tool === 'eval' && typeof input.code === 'string') {
    const printed = CODE_PRINTS.exec(input.code)?.[1];
    if (printed && holds(printed)) return file(printed);
    for (const [, ...texts] of input.code.matchAll(CODE_SHELL)) {
      const found = await secretShown(texts.find(t => t !== undefined).replaceAll('\\n', '\n').replaceAll('\\"', '"'), {cwd});
      if (found) return found;
    }
  }
  return null;
};
