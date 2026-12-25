import {existsSync, readFileSync, statSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {ANY, parse} from './shell.mjs';

/**
 * What a command would send out of this Mac: pushes, releases, deploys, store builds, and what makes something public or
 * changes keys. Only words are read, nothing is run. A push hidden from here still meets `git-hooks/pre-push`; a deploy
 * hidden inside a program is not seen.
 *
 * Each find is `{act, dir, name, …}`: `push` with `args`; `deploy` with `to` (live, staging or away, which is a preview or a
 * build in the cloud) and `ref` (what it takes; `tree` when it takes the folder as it lies there); `always` with `why`.
 */

const WRAPPERS = {
  sudo: /^-[ugh]$/, env: /^-[uCS]$/, nohup: null, time: null, command: null, exec: null, builtin: null, nice: /^-n$/, caffeinate: /^-[tw]$/,
  timeout: /^-[sk]$/, gtimeout: /^-[sk]$/, stdbuf: /^-[ioe]$/, xargs: /^-[nIPLsEdJR]$/, arch: null, setsid: null,
};
const SHELL = /^(?:ba|z|da|k)?sh$/;
const MOST_WAYS = 24;
const DEEPEST = 5;
const BIGGEST = 200_000;
const MOST_STEPS = 5000;
const LONGEST_MS = 1000;
/** A command or script without any of these words sends nothing out. */
export const LOOKS = /push|send-pack|deploy|releas|publish|promote|submit|vercel|\beas\b|eas-cli|kamal|fastlane|altool|docker|railway|surge|\bg(?:h|lab)\b|\bcap\b/i;

const flagged = (args, ...names) => {
  for (let i = 0; i < args.length; i++) {
    for (const name of names) {
      if (args[i] === name) return args[i + 1] ?? '';
      if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
    }
  }
  return undefined;
};
const plain = args => args.filter(a => !a.startsWith('-'));
/** Options whose value is free text, which may look like an option. */
const TEXT = /^(?:-[mtbF]|--(?:message|title|body|notes|name|description|reason))$/;
const ASKS = /^(?:--help|-h|--version|--dry-run|--dryrun|--list)$/;
const PLACED = /^(?:-[edptT]|--(?:env|environment|target|destination|profile|build-profile|channel|branch|stage|alias|to))$/;
const FREE_TEXT = /^(?:-[mF]|--(?:message|title|body|notes|description|reason|from|image|tag))$/;
/**
 * Staging only when an option or a word of its own says so, as in `--env staging`, `deploy:staging` or `environment=staging`,
 * and nothing there says production. Anything else counts as live.
 */
const placeIn = given => {
  const args = [given].flat();
  const words = args.flatMap((a, i) => (FREE_TEXT.test(args[i - 1] ?? '') ? [] : a.startsWith('--') && !a.includes('=') ? [a.slice(2)] : a.startsWith('--') && (FREE_TEXT.test(a.split('=')[0]) || !PLACED.test(a.split('=')[0])) ? [] : [a.replace(/^[^=]*=/, '')]));
  const segments = words.flatMap(w => w.split(/[:_/-]/)).map(w => w.toLowerCase());
  if (segments.some(w => /^(?:prod|production|live)$/.test(w))) return 'live';
  return words.some(w => /^(?:staging|stage|stg|preview|preprod|uat)$/i.test(w) || /^(?:deploy|release|publish|ship)[:_-](?:staging|stg|preview|preprod|uat)$/i.test(w)) ? 'staging' : 'live';
};

/**
 * Of these programs only what is known to read or to stay on this Mac passes; every other word counts as sending something
 * out, so that a new command of theirs is asked about and not missed.
 */
const VALUED = /^(?:-[tSAQm]|--(?:token|scope|cwd|target|environment|global-config|local-config|name|regions|meta|env|build-env))$/;
const vercel = args => {
  // The value of an option is no command: `vercel --token x deploy`.
  const at = args.findIndex((a, i) => !a.startsWith('-') && !VALUED.test(args[i - 1] ?? ''));
  const what = at < 0 ? 'deploy' : args[at];
  const next = args.slice(at + 1).find((a, i, rest) => !a.startsWith('-') && !VALUED.test(rest[i - 1] ?? '')) ?? '';
  const target = flagged(args, '--target', '--environment');
  if (/^(?:ls|list|logs?|inspect|whoami|login|logout|link|pull|build|dev|help|init|open|bisect|switch|teams?|metrics|schedules?|curl|telemetry|git|api|webhooks?)$/.test(what)) return null;
  if (/^(?:projects?|domains|dns|certs|alias|aliases|env|secrets|integration|blob|cache|flags|rolling-release|target|targets)$/.test(what) && (/^(?:|ls|list|inspect|pull|run|get|find|status|fetch)$/.test(next))) return null;
  if (what === 'env' || what === 'secrets') return args.includes('--no-sensitive') ? {to: placeIn(plain(args).slice(3)), name: 'a change of settings in Vercel'} : {act: 'always', why: 'keys'};
  if (what === 'redeploy') return {to: target ? placeIn(target) : 'live'};
  // Without a command it deploys, and so does a folder's name in its place.
  const folder = what !== 'deploy' && /[./]/.test(what) ? what : what === 'deploy' && next ? next : undefined;
  if (what !== 'deploy' && !folder) return {to: 'live', rollback: what === 'rollback'};
  if (args.includes('--prod') || target) return {to: args.includes('--prod') ? 'live' : placeIn(target), ref: 'HEAD', tree: true, folder};
  return {to: 'away', folder};
};

const eas = args => {
  const [what = ''] = plain(args);
  const channel = flagged(args, '--channel', '--branch', '--profile', '-e', '--build-profile') ?? '';
  const to = channel ? placeIn(channel) : 'live';
  if (/^(?:|whoami|login|logout|help|init|config|open|analytics|diagnostics|autocomplete|account:.*|device:.*|project:.*|fingerprint.*|(?:build|update|branch|channel|env|secret|webhook|workflow|metadata|submit|deploy|worker):(?:list|view|get|pull|exec|configure|cancel|inspect|download|run|resign|version:get|lint|validate|runs|logs|status|info|create))$/.test(what) && !/^(?:env|secret|workflow):(?:create|run)$|^channel:create$/.test(what)) return null;
  if (/^(?:env|secret):|^credentials/.test(what)) return {act: 'always', why: 'keys'};
  if (what === 'submit') return {to, name: 'a store upload', ref: 'HEAD'};
  if (what === 'update') return {to, ref: 'HEAD', tree: true};
  if (what === 'build') return args.some(a => /^--auto-submit/.test(a)) ? {to, name: 'a store upload', ref: 'HEAD', tree: true} : args.includes('--local') ? null : {to: 'away'};
  return {to, rollback: /roll|republish|revert/.test(what)};
};

const gh = raw => {
  // `-Racme/shop` and `-XPUT` are one word each.
  const given = raw.flatMap(a => (/^-[RX]./.test(a) ? [a.slice(0, 2), a.slice(2).replace(/^=/, '')] : [a]));
  const repo = flagged(given, '-R', '--repo');
  const args = given.filter((a, i) => !/^(?:-R|--repo)(?:=|$)/.test(a) && !/^(?:-R|--repo)$/.test(given[i - 1] ?? ''));
  const [area, what] = plain(args);
  const inside = args.map(a => /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)/.exec(a)?.[1]).find(Boolean);
  const named = repo?.replace(/^.*github\.com[/:]/, '') ?? inside;
  const url = named && `https://github.com/${named}`;
  const out = more => ({to: 'live', name: 'a change on GitHub', ...(url && {url}), ...more});
  if (area === 'pr' && what === 'merge') return out({name: 'a merge on GitHub'});
  if (area === 'workflow' && what === 'run') return /\b(?:tests?|lint|checks?|ci|e2e)\b/i.test(plain(args).slice(2).join(' ')) && !/deploy|releas|publish|prod|ship/i.test(args.join(' ')) ? null : out({to: placeIn(args), name: 'a workflow on GitHub'});
  if (area === 'run' && what === 'rerun') return out({name: 'a workflow on GitHub'});
  if (area === 'release' && /^(?:create|edit|upload)$/.test(what)) return out({name: 'a release on GitHub'});
  if (/^(?:secret|variable)$/.test(area) && /^(?:set|delete|remove)$/.test(what)) return {act: 'always', why: 'keys', ...(url && {url})};
  if (area === 'repo' && (what === 'create' || what === 'edit')) return args.includes('--public') || /^public$/i.test(flagged(args, '--visibility') ?? '') ? {act: 'always', why: 'public'} : null;
  if (area === 'gist' && what === 'create') return args.includes('--public') || args.includes('-p') ? {act: 'always', why: 'public'} : null;
  if (area === 'api') {
    const method = flagged(args, '-X', '--method') ?? (args.some(a => /^(?:-[fF]|--(?:raw-)?field|--input)/.test(a)) ? 'POST' : 'GET');
    const path = args.join(' ');
    const owner = /\brepos\/([\w.-]+\/[\w.-]+)/.exec(path)?.[1];
    if (/\bgraphql\b/.test(path) && /\bmutation\b/.test(path)) return out();
    if (method.toUpperCase() !== 'GET' && /\/(?:merges?|git\/refs|dispatches|deployments|releases|contents|rerun)\b/.test(path)) return out(owner ? {url: `https://github.com/${owner}`} : {});
  }
  return null;
};

const kamal = args => {
  const [what = ''] = plain(args);
  if (/^(?:|version|config|details|audit|docs|help|init|build|registry)$/.test(what) || (/^(?:app|accessory|proxy|traefik|lock|server)$/.test(what) && args.some(a => /^(?:logs|details|containers|images|status|version|live_version)$/.test(a)))) return null;
  return {to: placeIn(flagged(args, '-d', '--destination') ?? ''), ref: 'HEAD', rollback: what === 'rollback'};
};
const fastlane = args => {
  const words = plain(args).filter(a => !a.includes(':'));
  if (words.some(w => /deploy|release|beta|deliver|supply|pilot|upload|submit|publish|store|prod|live/i.test(w))) return {to: placeIn(args), ref: 'HEAD', tree: true};
  return words.some(w => /^(?:lanes|init|env|action|actions|help|run|update_fastlane|gym|scan|match|snapshot|screengrab|sigh|cert|produce)$|test|build|lint|screenshot/i.test(w)) || !words.length ? null : {to: 'live', ref: 'HEAD', tree: true};
};
/** Programs with a word that deploys, wherever it stands, to what `placeIn` finds. */
const DEPLOYS = {
  wrangler: /^(?:deploy|publish|rollback)$/, fly: /^(?:deploy|launch)$/, flyctl: /^(?:deploy|launch)$/, firebase: /^(?:deploy|hosting:clone|hosting:channel:deploy)$/, serverless: /^(?:deploy|rollback)$/, sls: /^(?:deploy|rollback)$/,
  cdk: /^deploy$/, railway: /^(?:up|deploy|redeploy)$/, surge: /./, cap: /deploy/, gem: /^push$/, twine: /^upload$/, eb: /^deploy$/, copilot: /^deploy$/, deployctl: /^deploy$/, sst: /^deploy$/, amplify: /^(?:push|publish)$/, render: /^deploys?$/,
  heroku: /^(?:container:release|releases:rollback|rollback|pipelines:promote|config:set|config:unset|maintenance:.*|ps:.*)$/, kubectl: /^(?:apply|create|delete|patch|replace|rollout|scale|set|edit)$/, helm: /^(?:install|upgrade|rollback|uninstall)$/,
  terraform: /^(?:apply|destroy|import)$/, tofu: /^(?:apply|destroy|import)$/, pulumi: /^(?:up|update|destroy)$/, 'ansible-playbook': /./, 'semantic-release': null, 'gh-pages': null,
  aws: /^(?:deploy|sync|cp|mv|rm|update-.*|create-.*|put-.*|delete-.*|publish.*|invoke)$/, turbo: /(?:^|[:#])(?:deploy|release|publish)\b/, nx: /(?:^|:)(?:deploy|release|publish)\b/, lerna: /^publish$/,
};
/** A cluster or service that runs on this Mac. */
const HERE = /\b(?:docker-desktop|minikube|kind-[\w-]+|orbstack|localhost|127\.0\.0\.1)\b/;
const PUBLIC = /^(?:gem|twine)$/;

/** The project's own release scripts: which commit they take when none is named. */
/** What stands by itself, without the values of options. */
const alone = args => args.filter((a, i) => !a.startsWith('-') && !/^--(?:sha|ref|message|platform|profile|allow-[\w-]+|skip-[\w-]+)$/.test(args[i - 1] ?? ''));
const SCRIPTS = {
  ota: a => ({to: placeIn(alone(a)), name: 'an app update', ref: flagged(a, '--ref') ?? 'HEAD', rollback: a.some(w => w.startsWith('--allow-rollback'))}),
  staging: a => ({to: 'staging', name: 'a staging release', ref: flagged(a, '--sha') ?? 'origin/staging'}),
  deploy: a => (alone(a).some(w => /^prod/.test(w)) ? {to: 'live', name: 'a production release', ref: 'origin/HEAD'} : SCRIPTS.staging(a)),
  prod: a => ({to: 'live', name: 'a production release', ref: alone(a)[0] ?? 'origin/staging'}),
  jobs: a => ({to: placeIn(alone(a)), name: 'a jobs worker release', ref: flagged(a, '--sha') ?? 'origin/staging'}),
  android: () => ({to: 'live', name: 'a store build', ref: 'HEAD'}),
};
SCRIPTS.promote = SCRIPTS.prod;
const OTHER_SCRIPT = /^(?:deploy|release|publish|ship|live|go-live|prod)(?:$|[:_-])(?!(?:.*[:_-])?(?:status|check|compat|notes|dry|dry-run|test|tag|tag-binary|list|logs?|build|reload|watch|start|dev|preview-local)(?:$|[:_-]))/;

/** Where a script's text does not tell what it does, its name has to. */
const OPAQUE = /\.\/|\.sh\b|\b(?:node|bun|deno|python3?|ruby|tsx|ts-node|ssh|scp|rsync|curl|wget)\b|\$[({\w]|`/;

/** One program with its words. Null when it sends nothing out. */
const readProgram = (name, args, {remote}) => {
  if (args.some((a, i) => ASKS.test(a) && !TEXT.test(args[i - 1] ?? '') && !(/^(?:-h|--version|--list)$/.test(a) && args[i + 1] !== undefined && !args[i + 1].startsWith('-')))) return null;
  if (/^(?:vercel|vc)(?:@|$)/.test(name)) return {name: 'Vercel', ...(vercel(args) ?? {act: null})};
  if (/^eas(?:-cli)?(?:@|$)/.test(name)) return {name: 'an app update', ...(eas(args) ?? {act: null})};
  if (name === 'gh') return gh(args);
  if (name === 'glab') return /^(?:mr merge|ci run|pipeline run|release create)$/.test(plain(args).slice(0, 2).join(' ')) ? {to: 'live', name: 'a change on GitLab'} : null;
  if (name === 'kamal') return {name: 'Kamal', ...(kamal(args) ?? {act: null})};
  if (name === 'fastlane') return {name: 'fastlane', ...(fastlane(args) ?? {act: null})};
  if (name === 'netlify') return args.includes('deploy') || args[0] === 'deploy' ? {to: args.includes('--prod') || args.includes('-p') ? 'live' : 'away', name: 'Netlify', ref: 'HEAD', tree: true} : null;
  if (name === 'cargo') return args[0] === 'publish' ? {act: 'always', why: 'public'} : null;
  if (name === 'xcrun') return args[0] === 'altool' && args.some(a => /^--upload/.test(a)) ? {to: 'live', name: 'a store upload'} : null;
  if (name === 'gcloud') return /\b(?:(?:app|run|functions) deploy|builds submit)\b/.test(plain(args).join(' ')) ? {to: placeIn(args), name: 'Google Cloud', ref: 'HEAD', tree: true} : null;
  if (Object.hasOwn(DEPLOYS, name.replace(/@.*/, ''))) {
    const word = DEPLOYS[name.replace(/@.*/, '')];
    if (HERE.test(args.join(' '))) return null;
    if (word && !plain(args).some(a => word.test(a))) return null;
    if (name === 'aws') {
      const at = args.findIndex(a => /^(?:sync|cp|mv|rm)$/.test(a));
      // `aws s3 cp s3://… here` only fetches: what comes second is where it goes.
      if (args.includes('s3') && at >= 0) {
        const [from = '', to = ''] = args.slice(at + 1).filter((a, i, rest) => !a.startsWith('-') && !/^--(?!recursive|delete|quiet|only-show-errors|no-progress|follow-symlinks)/.test(rest[i - 1] ?? ''));
        if (!/^s3:/.test(args[at] === 'rm' ? from : to)) return null;
      } else if (args.includes('deploy') && args.some(a => /^(?:list|get|batch-get|wait)/.test(a))) return null;
    }
    if (/^(?:kubectl|render|heroku|wrangler)$/.test(name) && args.some(a => /^(?:status|history|list|ls|logs|view)$/.test(a))) return null;
    return PUBLIC.test(name) ? {act: 'always', why: 'public'} : {to: placeIn(args), name, ref: 'HEAD', tree: true};
  }
  if (/^docker(?:-compose)?$/.test(name) && (args.includes('--push') || plain(args).slice(0, 3).includes('push'))) return {to: placeIn(args), name: 'an upload of an image', ref: 'HEAD', tree: true};
  // On a machine of a project this is what changes the running service.
  if (remote && (name === 'docker' || name === 'docker-compose') && (name !== 'docker' || plain(args).includes('compose') || args.includes('stack')) && /\b(?:up|deploy)\b/.test(plain(args).join(' '))) return {to: placeIn(args), name: 'a deploy on that machine'};
  const script = /(?:^|\/)scripts\/release\/(\w+)\.sh$/.exec(name)?.[1];
  if (script && Object.hasOwn(SCRIPTS, script)) return SCRIPTS[script](args);
  if (/(?:^|\/)(?:deploy|release|publish)(?:[-_.](?:prod\w*|staging|live|all))?\.sh$/.test(name)) return {to: placeIn(args), name: basename(name), ref: 'HEAD'};
  return null;
};

/** `$(which vercel)` is `vercel`. */
const found = list => {
  const words = list?.length === 1 && list[0].length === 1 ? list[0][0].words.map(w => w.map(p => p.text ?? ANY).join('')) : [];
  return /^(?:which|command)$/.test(words[0]) && !words.at(-1).includes(ANY) ? words.at(-1) : undefined;
};
const spell = (word, env) => {
  let ways = [''];
  for (const part of word) {
    const texts = part.text !== undefined ? [part.text] : part.name ? env.get(part.name) ?? [ANY] : [found(part.list) ?? ANY];
    ways = ways.flatMap(way => texts.map(text => way + text)).slice(0, MOST_WAYS);
  }
  return word[0]?.quoted ? ways : ways.map(way => way.replace(/^~(?=\/|$)/, process.env.HOME));
};
/** The same words once for each value a variable may have, all of one round of a loop together. */
const spellAll = (words, env) => {
  const open = [...new Set(words.flat().flatMap(p => (p.name && (env.get(p.name)?.length ?? 1) > 1 ? [p.name] : [])))].slice(0, 2);
  let envs = [env];
  for (const name of open) envs = envs.flatMap(e => env.get(name).map(value => new Map(e).set(name, [value])));
  return envs.slice(0, MOST_WAYS).map(e => words.map(w => spell(w, e)[0]));
};

const unwrap = given => {
  let words = given;
  const set = [];
  for (;;) {
    while (/^\w+\+?=/.test(words[0] ?? '')) set.push(words[0]), (words = words.slice(1));
    const name = basename(words[0] ?? '');
    const queued = name === 'huskyline' ? 1 : name === 'node' && /cli\.mjs$/.test(words[1] ?? '') ? 2 : 0;
    if (queued && words[queued] === 'heavy' && words.includes('--')) words = words.slice(words.indexOf('--') + 1);
    else if (name === 'bundle' && words[1] === 'exec') words = words.slice(2);
    else if (!Object.hasOwn(WRAPPERS, name) || (name === 'command' && /^-[vV]$/.test(words[1] ?? ''))) return {words, set};
    else {
      let i = 1;
      while (/^-/.test(words[i] ?? '')) {
        if (name === 'env') set.push(words[i], words[i + 1] ?? '');
        i += WRAPPERS[name]?.test(words[i]) ? 2 : 1;
      }
      words = words.slice(name.endsWith('timeout') ? i + 1 : i);
    }
  }
};

/** What changes no file and no commit, so that what is read now is still so a moment later. */
const STILL = /^(?:|cd|pushd|popd|echo|printf|true|:|export|set|date|pwd|sleep|test|\[|\[\[|cat|head|tail|wc|grep|rg|ls|jq|which|command|type|env|sort|uniq|cut|tr|exit|return|wait|local|shift|read|ssh)$/;
const LOOKING = /^(?:status|log|show|diff|rev-parse|rev-list|merge-base|describe|ls-remote|ls-files|remote|cat-file|for-each-ref|branch|config|blame|push|send-pack)$/;

/** Programs in whose arguments the name of a deploy program is only a name. */
const TALKS = /^(?:brew|pip3?|apt(?:-get)?|port|asdf|man|tldr|open|du|rsync|stat|file|install|basename|dirname|realpath|readlink|code|vim?|nano|node|python3?|ruby|perl|sed|awk|say|osascript|curl|wget|huskyline|omp|claude|agy|pgrep|pkill|kill|killall|ps|security|touch|mkdir|rm|cp|mv|ln|chmod|diff|tee|npx|tern|sentry|jq|fd)$/;
/** What is given a word such as `release` as the name of a file. */
const TESTS = /^(?:jest|vitest|playwright|maestro|eslint|prettier|tsc|rspec|pytest|stylelint|mocha|ava|tap|cypress|detox|shellcheck|wc|cloc|tar|zip|unzip|xcodebuild|swift|go)$/;
/** Read above, so that nothing found there means nothing goes out. */
const KNOWN = new RegExp(`^(?:gh|glab|make|cargo|xcrun|gcloud|netlify|fastlane|${Object.keys(DEPLOYS).join('|')})(?:@|$)`);
const RUNS = /^(?:git|npx|npm|pnpm|yarn|bun|bunx|vercel|vc|eas|eas-cli|kamal|fastlane|gh|glab|wrangler|netlify|fly|flyctl|firebase|serverless|sls|railway|gcloud|aws|heroku|kubectl|helm|terraform|ssh|docker|(?:ba|z)?sh)(?:@.*)?$/;
/** Programs that are there to run another one. */
const RUNNERS = /^(?:op|mise|rtx|direnv|doppler|chamber|aws-vault|infisical|dotenv|dotenvx|env-cmd|cross-env|with-env|varlock|watch|entr|parallel|script|unbuffer|fnm|volta|nvm|asdf|devbox|nix|nix-shell|nix-develop|uv|uvx|poetry|pipenv|concurrently|retry|flock|setpriv|systemd-run|tsx)$/;

const GIT = /^(?:add|am|apply|archive|bisect|blame|branch|bundle|cat-file|checkout|cherry|cherry-pick|clean|clone|commit|commit-tree|config|describe|diff|diff-tree|fetch|filter-branch|for-each-ref|format-patch|fsck|gc|grep|hash-object|help|init|log|ls-files|ls-remote|ls-tree|maintenance|merge|merge-base|merge-tree|mv|name-rev|notes|pull|push|range-diff|read-tree|rebase|reflog|remote|repack|replace|reset|restore|rev-list|rev-parse|revert|rm|send-pack|shortlog|show|show-ref|sparse-checkout|stash|status|submodule|switch|symbolic-ref|tag|update-index|update-ref|var|version|worktree|write-tree)$/;

/** Settings of git that would take the check before a push away. */
const AROUND = /core\.hookspath|GIT_CONFIG|^-i$|^--ignore-environment$/i;

/** The same for a script of many lines, where a word alone says little. */
const SENDS = new RegExp(String.raw`\bgit\b[^\n]*\b(?:push|send-pack)\b|\b(?:vercel|vc|eas|eas-cli|kamal|fastlane|altool|netlify|gcloud|glab|supabase|${Object.keys(DEPLOYS).join('|')})\b|\bgh (?:pr|workflow|run|release|api|repo|secret|-)|\bdocker\b[^\n]*\bpush\b|\b(?:run|yarn|pnpm|npm|make) [\w:-]*(?:deploy|release|publish|live|ship)|\brelease\/\w+\.sh|\bcompose\b[^\n]*\bup\b|\bpublish\b|--prod\b`);

export const shipsIn = (command, {cwd = process.cwd()} = {}) => {
  const found = [];
  const functions = new Map();
  /** Scripts this command writes itself, so that one written and run at once is read as well. */
  const written = new Map();
  const called = new Set();
  let steps = 0;
  const began = Date.now();
  /** Something ran before that can change what goes out. */
  let moved = false;
  const send = ship => found.push({...ship, ...(moved && {after: true})});

  const code = (text, state) => state.depth < DEEPEST && list(parse(text), {...state, env: new Map(state.env), depth: state.depth + 1});

  const program = (given, state, body, {writes = false, fed} = {}) => {
    if (++steps > MOST_STEPS || (steps % 50 === 0 && Date.now() - began > LONGEST_MS)) throw new Error('it is too long to be read');
    const {words: [first = '', ...args], set} = unwrap(given);
    const name = basename(first);
    if (set.some(s => AROUND.test(s))) state.around = true;
    const {dir} = state;
    if (writes && name) moved = true;
    if (functions.has(first) && state.depth < DEEPEST) {
      const same = JSON.stringify([given, dir]);
      if (called.has(same)) return undefined;
      called.add(same);
      const env = new Map(state.env);
      args.forEach((a, i) => env.set(String(i + 1), [a]));
      return list(functions.get(first), {...state, env, depth: state.depth + 1});
    }
    if (name === 'cd' || name === 'pushd') {
      const to = args.find(a => !a.startsWith('-'));
      state.dir = to === undefined || to.includes(ANY) || dir === null ? null : resolve(dir, to);
      return undefined;
    }
    if (name === 'export') {
      for (const a of args) assign(a, state);
      if (args.some(a => AROUND.test(a))) state.around = true;
      return undefined;
    }
    if (name === 'unset' && args.some(a => AROUND.test(a))) return void (state.around = true);
    if (name === 'eval') return code(args.join(' '), state);
    if (/^(?:npx|bunx|pnpx)$/.test(name)) return program(['npm', 'exec', ...args], state, body);
    if (name === 'ssh') {
      let i = 0;
      while (/^-/.test(args[i] ?? '')) i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[i]) ? 2 : 1;
      const there = {...state, dir: null, remote: args[i]?.replace(/^.*@/, '') ?? ANY};
      const said = args.slice(i + 1).join(' ');
      return code(!said || /^\s*(?:ba|z)?sh\b[^'"]*$/.test(said) ? body ?? '' : said, there);
    }
    if (SHELL.test(name) || name === 'source' || name === '.') {
      if (args.some(a => /^-[a-z]*n[a-z]*$/.test(a))) return undefined;
      const at = args.findIndex(a => /^-[a-z]*c$/.test(a));
      if (at >= 0) return code(args[at + 1] ?? '', state);
      const file = args.findIndex(a => !/^[-+]/.test(a) || a === '-');
      if (file < 0 || args[file] === '-') return code(body ?? fed ?? '', state);
      return script(args[file], args.slice(file + 1), state);
    }
    if (name === 'find') {
      const at = args.findIndex(a => /^-(?:exec|execdir|ok|okdir)$/.test(a));
      return at < 0 ? undefined : program(args.slice(at + 1).filter(a => a !== ';' && a !== '+'), state, body);
    }
    if (name === 'git') {
      let at = 0;
      let where = dir;
      let around = state.around;
      for (; /^-/.test(args[at] ?? ''); at++) {
        const its = /^--git-dir(?:=(.*))?$/.exec(args[at]);
        if (its) {
          const path = its[1] ?? args[++at] ?? '';
          where = path.includes(ANY) || where === null ? null : resolve(where, path);
        } else if (/^--(?:work-tree|namespace|exec-path|config-env)$/.test(args[at]) || args[at] === '-c') around ||= AROUND.test(args[++at] ?? '');
        else if (args[at] === '-C') where = where === null && !(args[at + 1] ?? '').startsWith('/') ? null : (args[at + 1] ?? '').includes(ANY) ? null : resolve(where ?? '/', args[++at] ?? '');
        else around ||= AROUND.test(args[at]);
      }
      const what = args[at];
      if (what === 'config' && args.some(a => /core\.hookspath/i.test(a)) && plain(args.slice(at + 1)).length > 1) state.around = true;
      if (!LOOKING.test(what ?? 'status') || (what === 'branch' && args.some(a => /^-[fmMdDcC]|^--(?:force|move|delete|copy)/.test(a)))) moved = true;
      const rest = args.slice(at + 1);
      // A name of one's own for a command, which may be a push. Without tricks git asks its hook about it.
      if (what && !GIT.test(what) && (around || rest.includes('--no-verify'))) return void send({act: 'push', dir: where, remote: state.remote, args: ['origin', ANY], around: true});
      if (what !== 'push' && what !== 'send-pack') return undefined;
      if (rest.some(a => /^(?:-n|--dry-run|--help|-h)$/.test(a))) return undefined;
      send({act: 'push', dir: where, remote: state.remote, args: rest, around: Boolean(around || what === 'send-pack' || rest.includes('--no-verify')), inScript: state.inScript});
      return undefined;
    }
    if (/^(?:npm|pnpm|yarn|bun)$/.test(name)) return packaged(name, args, state, body);
    if (/^docker(?:-compose)?$/.test(name)) {
      const context = flagged(args, '--context', '-H', '--host', ...(args[0] === '-c' ? ['-c'] : [])) ?? set.concat([...state.env].map(([k, v]) => `${k}=${v[0]}`)).map(s => /^DOCKER_(?:HOST|CONTEXT)=(.+)$/.exec(s)?.[1]).find(Boolean);
      const host = context && !/^(?:default|desktop-linux|colima|orbstack|unix:.*)$/.test(context) ? context.replace(/^\w+:\/\//, '').replace(/^.*@/, '').replace(/[:/].*$/, '') : null;
      const ship = readProgram(name, args, {remote: state.remote ?? host});
      if (ship) send({act: 'deploy', dir, remote: state.remote ?? host, ...ship});
      moved ||= args.includes('compose') || args.includes('build');
      return undefined;
    }
    const cwd = flagged(args, '--cwd', ...(name === 'make' ? ['-C', '--directory'] : []));
    const at = cwd && dir !== null && !cwd.includes(ANY) ? resolve(dir, cwd) : cwd ? null : dir;
    if (name === 'make') {
      const targets = plain(args).filter(a => !a.includes('=') && a !== cwd);
      const before = found.length;
      const read = recipe(targets, {...state, dir: at});
      const named = targets.find(a => OTHER_SCRIPT.test(a));
      if (found.length === before && named && (read === undefined || OPAQUE.test(read))) send({act: 'deploy', dir: at, remote: state.remote, to: placeIn(args), name: `\`make ${named}\``, ref: 'HEAD', tree: true});
      moved = true;
      return undefined;
    }
    const ship = readProgram(first.includes('/') && /\.sh$/.test(first) ? first : name, args, {remote: state.remote});
    if (ship) {
      if (ship.act !== null) send({act: 'deploy', dir: ship.folder && at !== null ? resolve(at, ship.folder) : at, remote: state.remote, ...ship});
      return undefined;
    }
    // `op run -- vercel --prod`: a program that runs another one.
    if (RUNNERS.test(name)) {
      const inner = args.findIndex(a => RUNS.test(basename(a)));
      if (inner >= 0) return program(args.slice(inner), state, body);
    }
    // One nobody thought of here, with the word itself among its first ones: `just deploy`, `supabase functions deploy x`.
    if (!STILL.test(name) && !TALKS.test(name) && !TESTS.test(name) && !KNOWN.test(name) && !HERE.test(args.join(' ')) && !args.some(a => ASKS.test(a)) && (args.includes('--prod') || plain(args).slice(0, 3).some(a => /^:?(?:deploy|publish|release)(?::[\w:]+)?$/.test(a)))) {
      send({act: 'deploy', dir: at, remote: state.remote, to: placeIn(args), name: `\`${name}\``, ref: 'HEAD', tree: true});
      return undefined;
    }
    if (first.includes('/') && !/\.(?:[cm]?js|ts|py|rb)$/.test(first) && !state.remote) script(first, args, state, true);
    if (!STILL.test(name)) moved = true;
    return undefined;
  };

  /** npm and its like: a script of `package.json` is read, and with some of them a program is run by its bare name. */
  const packaged = (name, given, state, body) => {
    const prefix = flagged(given, '--prefix', '--cwd', '--dir', '-C');
    const dir = prefix ? (state.dir === null || prefix.includes(ANY) ? null : resolve(state.dir, prefix)) : state.dir;
    const takes = /^(?:--prefix|--cwd|--dir|-C|-w|--workspace|--filter|-F)$/;
    // In another workspace: which folder that is only the program knows.
    const elsewhere = given.some(a => /^(?:-w|--workspaces?|--filter|-F|-r|--recursive|workspace|workspaces)(?:=|$)/.test(a));
    const args = given.filter((a, i) => !/^(?:--prefix|--cwd|--dir|-C)(?:=|$)/.test(a) && !takes.test(given[i - 1] ?? '') && !(given[i - 1] === 'workspace') && !/^(?:workspace|foreach|-w|--workspace|--filter|-F)$/.test(a));
    const at = args.findIndex(a => !a.startsWith('-') && !/^(?:run|run-script)$/.test(a));
    const what = args[at] ?? '';
    const rest = args.slice(at + 1).filter(a => a !== '--');
    if (/^(?:exec|dlx|x)$/.test(what)) {
      const said = flagged(given, '-c', '--call');
      if (said !== undefined) return code(said, {...state, dir});
      const inner = given.slice(given.indexOf(what) + 1);
      let i = 0;
      while (/^-/.test(inner[i] ?? '')) i += /^(?:-p|--package|-w|--workspace)$/.test(inner[i]) ? 2 : 1;
      return inner[i] === undefined ? undefined : program(inner.slice(i), {...state, dir}, body);
    }
    if (what === 'publish') return ASKS.test(rest.find(a => ASKS.test(a)) ?? '') ? undefined : void send({act: 'always', dir, why: 'public'});
    if (rest.some((a, i) => ASKS.test(a) && !TEXT.test(rest[i - 1] ?? ''))) return undefined;
    const own = SCRIPTS[/^release:(\w+)$/.exec(what)?.[1]];
    if (own) return void send({act: 'deploy', dir, remote: state.remote, ...own(rest)});
    let scripts;
    try {
      if (!elsewhere) scripts = JSON.parse(readFileSync(join(dir ?? '/', 'package.json'), 'utf8')).scripts ?? {};
    } catch {}
    const texts = [`pre${what}`, what, `post${what}`].map(n => scripts?.[n]).filter(t => typeof t === 'string');
    const before = found.length;
    if (state.depth < DEEPEST) for (const text of texts) if (SENDS.test(text)) list(parse(`${text} ${rest.map(a => `'${a.replaceAll("'", '')}'`).join(' ')}`), {...state, dir, env: new Map(state.env), depth: state.depth + 1});
    if (found.length > before) return undefined;
    // By its name alone when nobody can read what it does, or when what it does hides it.
    if (OTHER_SCRIPT.test(what) && (scripts === undefined || (texts.length && texts.some(t => OPAQUE.test(t))))) return void send({act: 'deploy', dir, remote: state.remote, to: placeIn([what, ...rest]), ref: 'HEAD', name: `\`${what}\``});
    if (name !== 'npm' && !texts.length && !/^(?:|install|i|add|remove|up|update|test|exec|dlx|x|create|init|link|why|list|outdated|audit)$/.test(what)) return program([what, ...args.slice(at + 1)], {...state, dir}, body);
    moved = true;
    return undefined;
  };

  /** What `make` does for these targets, as far as its file says it in plain lines. */
  const recipe = (targets, state) => {
    if (state.dir === null || state.remote || state.depth >= DEEPEST) return undefined;
    const text = ['Makefile', 'makefile', 'GNUmakefile'].map(n => {
      try {
        return readFileSync(join(state.dir, n), 'utf8');
      } catch {
        return undefined;
      }
    }).find(Boolean);
    if (!text) return undefined;
    let all;
    const lines = text.split('\n');
    for (const target of targets.length ? targets : [/^([\w.-]+)\s*:(?!=)/m.exec(text)?.[1]]) {
      const start = lines.findIndex(l => l.match(/^([\w.-]+)\s*:(?!=)/)?.[1] === target);
      if (start < 0) continue;
      const body = [];
      for (let i = start + 1; i < lines.length && /^(?:\t|\s*$|#)/.test(lines[i]); i++) body.push(lines[i].replace(/^\t[@-]*/, '').replaceAll('$$', '$'));
      all = `${all ?? ''}${body.join('\n')}\n`;
      if (SENDS.test(body.join('\n'))) list(parse(body.join('\n')), {...state, env: new Map(state.env), depth: state.depth + 1});
    }
    return all;
  };

  /** A script run by name is read too, with what it was given. `loose`: it may as well be a program. */
  const script = (path, args, state, loose = false) => {
    const known = readProgram(path, args, {remote: state.remote});
    if (known) return void send({act: 'deploy', dir: state.dir, remote: state.remote, ...known});
    if (state.remote || path.includes(ANY) || state.dir === null || state.depth >= DEEPEST) return undefined;
    const file = resolve(state.dir, path);
    let text = written.get(file);
    try {
      if (text === undefined && existsSync(file) && statSync(file).size < BIGGEST) text = readFileSync(file, 'utf8');
    } catch {}
    if (text === undefined || !SENDS.test(text)) moved = true;
    if (text === undefined || !SENDS.test(text) || text.includes('\0') || (loose && !/^#!.*sh\b/.test(text))) return undefined;
    const env = new Map(state.env);
    args.forEach((a, i) => env.set(String(i + 1), [a]));
    // A long library such as nvm's is left after a while, and the rest of the command is read on.
    const before = steps;
    try {
      steps = MOST_STEPS - 1000;
      return list(parse(text), {...state, env, depth: state.depth + 1, inScript: true});
    } catch {
      return undefined;
    } finally {
      steps = before + 50;
    }
  };

  /** What a shell gets to read from `echo … |`, `cat file |` or `< file`. */
  const feeds = (stage, before, state) => {
    const read = target => {
      const [path] = spell(target, state.env);
      if (path.includes(ANY) || state.dir === null) return undefined;
      const file = resolve(state.dir, path);
      try {
        return written.get(file) ?? (statSync(file).size < BIGGEST ? readFileSync(file, 'utf8') : undefined);
      } catch {
        return undefined;
      }
    };
    if (stage.reads?.[0]) return read(stage.reads[0]);
    const [first, ...rest] = before?.words ?? [];
    const name = first && spell(first, state.env)[0];
    if (name === 'echo' || name === 'printf') return rest.map(w => spell(w, state.env)[0]).join(' ').replaceAll('\\n', '\n');
    return name === 'cat' ? (before.body ?? rest.map(read).filter(Boolean).join('\n')) : undefined;
  };

  const assign = (text, state) => {
    const [, name, more, value] = /^(\w+)(\+?)=([\s\S]*)$/.exec(text) ?? [];
    if (name) state.env.set(name, more ? (state.env.get(name) ?? ['']).map(old => old + value) : [value]);
  };

  function list(pipelines, state) {
    for (const pipeline of pipelines) {
      // What a pipe or `&` runs has a folder of its own.
      const own = pipeline.length > 1 || pipeline.background ? {...state, env: new Map(state.env)} : state;
      let before;
      for (const stage of pipeline) {
        for (const part of stage.words.flat()) if (part.list) list(part.list, {...own, env: new Map(own.env)});
        if (stage.defines) {
          functions.set(stage.defines, stage.group ?? []);
          continue;
        }
        if (stage.group) {
          if (stage.each?.name) own.env.set(stage.each.name, stage.each.values.flatMap(v => spell(v, own.env)).slice(0, MOST_WAYS));
          list(stage.group, own);
        }
        const target = stage.writes.find(Boolean);
        const text = stage.body ?? (stage.here && spell(stage.here, own.env)[0]) ?? undefined;
        const spoken = /^(?:echo|printf)$/.test(stage.words[0]?.[0]?.text ?? '') ? feeds({}, stage, own) : undefined;
        if ((text ?? spoken) !== undefined && target && own.dir !== null) {
          const [path] = spell(target, own.env);
          if (!path.includes(ANY)) written.set(resolve(own.dir, path), text ?? spoken);
        }
        if (!stage.words.length) continue;
        for (const words of spellAll(stage.words, own.env)) {
          if (words.every(w => /^\w+\+?=/.test(w))) {
            for (const w of words) assign(w, own);
            if (words.some(w => AROUND.test(w))) own.around = true;
          } else program(words, own, text, {writes: stage.writes.some(w => w && !/^\/dev\/|\.log$/.test(spell(w, own.env)[0])), fed: feeds(stage, before, own)});
          before = stage;
        }
      }
    }
  }
  list(parse(command), {dir: cwd, env: new Map(), depth: 0, remote: null, around: false, inScript: false});
  return found;
};

/** The shell commands inside a cell of JavaScript or Python, where they stand as text: sh("…"), $`…`, ["git", "push"]. */
export const commandsInCode = code => {
  const found = [];
  const call = /(?:(?:(?<![.\w])|\b(?:subprocess|child_process|cp|os|Bun|asyncio|shell|tool)\.)(?:sh|run|exec(?:Sync|File|FileSync)?|spawn(?:Sync)?|system|popen|Popen|call|check_call|check_output|getoutput)\s*\(\s*f?|\$)(`(?:\\.|[^`\\])*`|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')(?:\s*,\s*(\[[^\]]*\]))?/g;
  const text = quoted => quoted.replace(/^(?:"""|'''|["'`])|(?:"""|'''|["'`])$/g, '').replace(/\\(["'`$\\])/g, '$1');
  const word = quoted => `'${text(quoted).replaceAll("'", `'\\''`)}'`;
  const strings = list => list.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g) ?? [];
  for (const [, first, rest] of code.matchAll(call)) found.push([rest ? word(first) : text(first), ...strings(rest ?? '').map(word)].join(' '));
  for (const [list] of code.matchAll(/\[\s*(?:"(?:git|npx|npm|vercel|eas|gh|kamal|ssh|bash|sh|zsh)"|'(?:git|npx|npm|vercel|eas|gh|kamal|ssh|bash|sh|zsh)')[^\]]*\]/g)) found.push(strings(list).map(word).join(' '));
  // `!git push` in a Python cell
  for (const [, line] of code.matchAll(/^\s*!(.+)$/gm)) found.push(line);
  return found;
};
