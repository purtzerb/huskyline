import {basename} from 'node:path';
import {parse} from './shell.mjs';
import {SETTINGS} from './util.mjs';

/**
 * Which commands are heavy work: whole test suites, gates and builds, and the smaller checks an agent runs while it
 * builds. Only the words of a command are read. A script that runs tests inside it is not seen.
 */

/** Scripts that run a suite or a build, as the settings name them besides this one. */
const HEAVY_SCRIPTS = ['scripts/gate.sh', ...(SETTINGS.heavyScripts ?? [])];
const WRAPPERS = {env: /^-[uC]$/, nohup: null, time: null, command: null, exec: null, nice: /^-n$/, caffeinate: /^-[tw]$/, timeout: /^-[sk]$/, gtimeout: /^-[sk]$/, npx: /^(?:-p|--package)$/, bunx: null, arch: null};
/** The words of the program that really runs, without the settings and helpers in front of it. */
const unwrap = given => {
  let words = given;
  for (;;) {
    while (/^\w+\+?=/.test(words[0] ?? '')) words = words.slice(1);
    const name = basename(words[0] ?? '');
    if (name === 'bundle' && words[1] === 'exec') words = words.slice(2);
    else if (!Object.hasOwn(WRAPPERS, name) || (name === 'command' && /^-[vV]$/.test(words[1] ?? ''))) return words;
    else {
      let i = 1;
      while (/^-/.test(words[i] ?? '')) i += WRAPPERS[name]?.test(words[i]) ? 2 : 1;
      words = words.slice(name.endsWith('timeout') ? i + 1 : i);
    }
  }
};

const ONLY_ASKS = /^(?:--?(?:help|version|showConfig|listTests|list|init|clearCache|dry-run|collect-only|co)|-h|-list|-version|-showsdks|-showBuildSettings|-showdestinations)$/;
/** Options of test runners whose value is the next word. */
const TAKES = /^(?:-w|-c|-j|-n|-p|--(?:maxWorkers|config|testEnvironment|testTimeout|reporter|reporters|workers|project|test-concurrency|import|require|format|outputFile|coverageDirectory|shard|seed))$/;
const named = args => {
  const found = [];
  for (let i = 0; i < args.length; i++) {
    if (TAKES.test(args[i])) i++;
    else if (!args[i].startsWith('-')) found.push(args[i]);
  }
  return found;
};
/** `src` or a pattern of everything is the whole suite as well. */
const all = path => /^(?:\.\/)?(?:\.|src|tests?|spec|app|lib)?\/?$|^(?:\.\/)?(?:src|tests?|spec)\/\*[^/]*$/.test(path);
const narrow = args => args.some(w => /^(?:-t|-o|--(?:testNamePattern|findRelatedTests|onlyChanged|onlyFailures|testPathPatterns?|test-name-pattern|related|changedSince|grep|lastCommit)(?:=.*)?)$/.test(w)) || named(args).some(path => !all(path));
const tests = args => (narrow(args) ? 'some' : 'whole');

/** `whole` (a suite, a gate or a build), `some` (a few tests, types, lint), `server`, or null. */
const sizeOf = words => {
  const [program = '', ...args] = unwrap(words);
  const name = basename(program);
  if (args.some(w => ONLY_ASKS.test(w))) return null;
  if (/^(?:npm|pnpm|yarn|bun)$/.test(name)) {
    const rest = args.filter(w => !/^(?:-s|--silent|--if-present)$/.test(w));
    const at = rest[0] === 'run' || rest[0] === 'run-script' ? 1 : 0;
    const script = rest[at] ?? '';
    if (/^(?:gate|build)(?::|$)/.test(script)) return 'whole';
    if (/^(?:t|tst|test)(?::|$)/.test(script)) return /watch/.test(script) ? null : tests(rest.slice(at + 1).filter(w => w !== '--'));
    if (at && /^(?:check|lint|types?|type-?check|verify)(?::|$)/.test(script)) return 'some';
    return (at || script === 'start') && /^(?:dev|start)(?::|$)/.test(script) ? 'server' : null;
  }
  if (/^(?:jest|vitest|pytest|rspec|playwright)$/.test(name)) return name === 'playwright' ? (args[0] === 'test' ? tests(args.slice(1)) : null) : tests(args.filter(w => w !== 'run'));
  if (name === 'node') return /(?:^|\/)jest(?:\.js)?$/.test(args.find(w => !w.startsWith('-')) ?? '') ? tests(args.slice(args.findIndex(w => !w.startsWith('-')) + 1)) : args.includes('--test') ? tests(args) : null;
  if (/^(?:tsc|eslint|rubocop)$/.test(name)) return 'some';
  if (/^gradlew?$/.test(name)) return args.some(w => /^(?:--stop|--status|-v|help|(?::?[\w-]+)*:?(?:tasks|projects|properties|dependencies|help))$/.test(w)) ? null : 'whole';
  if (name === 'xcodebuild') return 'whole';
  if (name === 'next') return args[0] === 'build' ? 'whole' : args[0] === 'dev' ? 'server' : null;
  if (name === 'expo') return /^(?:run:|export|prebuild)/.test(args[0] ?? '') ? 'whole' : args[0] === 'start' ? 'server' : null;
  if (/^eas(?:-cli)?(?:@|$)/.test(name)) return args[0] === 'build' && args.includes('--local') ? 'whole' : null;
  if (name === 'maestro') return !args.includes('test') ? null : args.slice(args.indexOf('test') + 1).some(w => /\.ya?ml$/.test(w)) ? 'some' : 'whole';
  if (/^(?:cargo|swift)$/.test(name)) {
    if (args[0] === 'test') return args.some(w => /^--filter/.test(w)) || (name === 'cargo' && named(args.slice(1)).length) ? 'some' : 'whole';
    return args[0] === 'build' ? 'whole' : null;
  }
  if (name === 'pod') return args[0] === 'install' ? 'whole' : null;
  if (name === 'docker') return args[0] === 'build' || (args[0] === 'compose' && args.includes('build')) ? 'whole' : null;
  // `bash -n` only reads a script for mistakes.
  if (/^(?:ba|z)?sh$/.test(name) && args.some(w => /^-\w*n\w*$/.test(w))) return null;
  const script = /^(?:ba|z)?sh$/.test(name) ? args.find(w => !w.startsWith('-')) ?? '' : program;
  return script && HEAVY_SCRIPTS.some(s => script === s || script.endsWith(`/${s}`)) && !args.includes('--stop') ? 'whole' : null;
};

/** `far` runs on another machine, and through the queue when it has to run here. */
const QUEUES = new Set(['heavy', 'far']);
const isQueued = words => {
  const [program = '', ...args] = unwrap(words);
  return (['huskyline', 'hl'].includes(basename(program)) && QUEUES.has(args[0])) || (basename(program) === 'node' && /cli\.mjs$/.test(args[0] ?? '') && QUEUES.has(args[1]));
};

const text = word => word.map(p => p.text ?? '\0').join('');
const stages = list => list.flatMap(pipeline => pipeline.flatMap(stage => [stage, ...(stage.group ? stages(stage.group) : []), ...stage.words.flatMap(w => w.flatMap(p => (p.list ? stages(p.list) : [])))]));

/** The heavy work a command starts beside the queue, each with its size and its words. */
export const heavyIn = command => stages(parse(command)).flatMap(({words: parts}) => {
  const words = parts.map(text);
  if (isQueued(words)) return [];
  const [program = '', ...args] = unwrap(words);
  if (/^(?:ba|z)?sh$/.test(basename(program))) {
    const at = args.findIndex(w => /^-\w*c$/.test(w));
    if (at >= 0) return heavyIn(args[at + 1] ?? '');
  }
  const size = sizeOf(words);
  return size ? [{size, words: unwrap(words).join(' ').replaceAll('\0', '…').slice(0, 80)}] : [];
});

/** The words of each program a command runs outside the queue, in order. */
export const commandsIn = command => stages(parse(command)).flatMap(({words: parts}) => {
  const words = parts.map(text);
  if (isQueued(words)) return [];
  const [program = '', ...args] = unwrap(words);
  const at = /^(?:ba|z)?sh$/.test(basename(program)) ? args.findIndex(w => /^-\w*c$/.test(w)) : -1;
  return at >= 0 ? commandsIn(args[at + 1] ?? '') : [[program, ...args]];
});

/** Whether a command runs only a few test files or checks, which take far less than a suite. */
export const onlySomeTests = command => {
  const found = heavyIn(command);
  return found.length > 0 && found.every(f => f.size === 'some');
};
