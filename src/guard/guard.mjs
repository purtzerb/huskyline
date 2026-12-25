// The outer part of the check of what leaves this Mac. `huskyline trustSetup` puts a copy of this folder beside Huskyline's data, so
// that it stands on its own: it starts the real check (src/trust-guard.mjs) and gives it two seconds. When that is missing,
// broken or slow, ordinary commands go on, and what would go live for a project that asks first is refused.
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKS = join(HERE, 'hooks');
const LIMIT = 2000;
const read = name => {
  try {
    return JSON.parse(readFileSync(join(HERE, name), 'utf8'));
  } catch {
    return null;
  }
};
const checkFile = () => join(read('setup.json')?.root ?? '/nowhere', 'src/trust-guard.mjs');

/** Settings that make every git below a chat ask the hooks here, whichever repo, shell or language it starts from. */
export const hookSettings = (env = process.env) => {
  const count = Number(env.GIT_CONFIG_COUNT) || 0;
  for (let i = 0; i < count; i++) if (env[`GIT_CONFIG_KEY_${i}`] === 'core.hooksPath' && env[`GIT_CONFIG_VALUE_${i}`] === HOOKS) return {};
  return {GIT_CONFIG_COUNT: String(count + 1), [`GIT_CONFIG_KEY_${count}`]: 'core.hooksPath', [`GIT_CONFIG_VALUE_${count}`]: HOOKS};
};

/** What sends something out, in one part of a command. */
const TOOLS = 'vercel|vc|eas|eas-cli|kamal|fastlane|wrangler|netlify|fly|flyctl|firebase|serverless|sls|railway|heroku|kubectl|helm|terraform|tofu|pulumi|gcloud|supabase|cdk|sst|eb|just|rake|mvn|gradlew|aws|convex|turbo|nx';
const OUT = new RegExp(String.raw`--prod\b|\bsend-pack\b|\b(?:${TOOLS})(?:@\S+)?\b[^\n]*\b(?:deploy|promote|rollback|redeploy|submit|update|publish|apply|up|upgrade|release|beta|sync|cp|rm|alias set|env (?:add|rm))\b|\s--target\b|(?:^|\s)(?:vercel|vc)(?:@\S+)?\s*$|\b(?:run|yarn|pnpm|make) [\w:-]*(?:deploy|release|publish|live)|\/release\/\w+\.sh|\b(?:deploy|release|publish)[\w.-]*\.sh|\b(?:npm|pnpm|yarn|bun|cargo) publish\b|\bsemantic-release\b|\bgh\b[^\n]*(?:pr merge|workflow run|run rerun|release create|repo edit|secret set|-X ?(?:P|D)|--method)|\bdocker\b[^\n]*(?:\bpush\b|--push\b)|(?:\bssh\b|DOCKER_HOST|--context)[^\n]*\bcompose\b[^\n]*\bup\b`, 'i');
const PUSH = /\bgit\b[^\n]*\bpush\b/;
const LOOKS_ONLY = /--dry-?run\b|\bstash push\b|\s--help\b/;
const git = (dir, ...args) => {
  try {
    return execFileSync('git', ['-C', dir, ...args], {encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore']}).trim();
  } catch {
    return '';
  }
};
const keyOf = url => url.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).filter(Boolean).slice(-2).join('/').toLowerCase();
const AGAIN = 'Run it again in a moment. If it stays so, tell the lead, who can see what is wrong with `huskyline health`; do not try another way.';

/** Without the real check: whether this names or stands in a project that asks first. What is in no known project asks as well. */
export const withoutCheck = ({command = '', cwd = process.cwd(), url, text}) => {
  const all = read('levels.json');
  const told = `Not run: whether this may leave this Mac could not be checked, and`;
  if (url !== undefined) {
    if (/^(?:file:|[/.~])/.test(url)) return null;
    const project = all?.find(p => p.repos.includes(keyOf(url)));
    if (project?.level === 'trust') return null;
    const live = text.split('\n').map(l => l.trim().split(/\s+/)[2]).filter(Boolean).map(ref => ref.replace(/^refs\/heads\//, ''));
    const open = ref => project?.level !== 'prepare' && !/^(?:main|master|prod(?:uction)?|live|release|stable|gh-pages|stag(?:ing|e)|stg|preprod|uat)$/i.test(ref) && !project?.branches.includes(ref);
    return live.every(open) ? null : `${told} ${project ? `${project.name} asks before anything goes live` : 'its project is not known'}. ${AGAIN}`;
  }
  // Quoted text is only words, except where a shell gets it to run.
  const said = /\b(?:eval|ssh|(?:ba|z)?sh)\b|\$\(|`/.test(command) ? command : command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''");
  // git asks for its pushes itself, unless it is told not to.
  const asked = existsSync(join(HOOKS, 'pre-push')) && !Object.keys(hookSettings()).length && !/--no-verify|hooksPath|GIT_CONFIG/i.test(said);
  const out = text => text.split(/&&|\|\||[;|\n]/).some(part => !LOOKS_ONLY.test(part) && (OUT.test(part) || (!asked && PUSH.test(part))));
  const files = [...said.matchAll(/(?:^|[\s;&|=])((?:~|\.{1,2})?(?:\/[\w.@-]+)+\/?|\.\.|[\w.-]+\.sh)(?=$|[\s;&|])/g)].map(([, path]) => resolve(cwd, path.replace(/^~/, process.env.HOME)));
  const scripts = files.filter(f => f.endsWith('.sh')).map(f => {
    try {
      return readFileSync(f, 'utf8').slice(0, 200_000);
    } catch {
      return '';
    }
  });
  if (!out(said) && !scripts.some(out)) return null;
  // Where it runs, and every other folder it names: `cd ../shop && …`.
  const places = [cwd, ...files.filter(existsSync)].flatMap(d => [d, git(d, 'rev-parse', '--path-format=absolute', '--git-common-dir').replace(/\/\.git$/, '')]).filter(Boolean);
  const remotes = places.map(d => keyOf(git(d, 'remote', 'get-url', '--push', 'origin')));
  const named = (all ?? []).filter(p => p.folders.some(f => places.some(d => d === f || d.startsWith(`${f}/`)) || command.includes(f)) || p.repos.some(r => remotes.includes(r) || command.toLowerCase().includes(r)) || p.hosts.some(h => new RegExp(`\\b${h}\\b`).test(command)));
  if (named.length && named.every(p => p.level === 'trust')) return null;
  const asks = named.find(p => p.level !== 'trust');
  return `${told} ${asks ? `${asks.name} asks before anything goes live` : 'it is not clear for which project it is'}. ${AGAIN}`;
};

/** The real check in a program of its own, which can be ended whatever it does. `null` in place of an answer: there is none. */
const ask = (args, input) => new Promise(done => {
  const file = checkFile();
  if (!existsSync(file)) return done(null);
  const child = spawn(process.execPath, [file, ...args], {stdio: ['pipe', 'pipe', 'ignore']});
  let out = '';
  const timer = setTimeout(() => child.kill('SIGKILL'), LIMIT);
  child.stdout.on('data', chunk => (out += chunk));
  child.stdin.on('error', () => {});
  child.on('error', () => done(null));
  child.on('close', () => {
    clearTimeout(timer);
    try {
      const answer = JSON.parse(out);
      done('reason' in answer ? answer : null);
    } catch {
      done(null);
    }
  });
  child.stdin.end(input);
});

/** omp's extension. There the check runs inside the chat, so it costs nothing, and reads only so much of a command. */
export const omp = pi => {
  if (existsSync(HOOKS)) Object.assign(process.env, hookSettings());
  let check;
  pi.on('tool_call', async (event, ctx) => {
    const given = event.toolName === 'bash' ? event.input.command : event.toolName === 'eval' ? event.input.code : undefined;
    if (typeof given !== 'string') return undefined;
    let timer;
    const real = async () => {
      check ??= import(pathToFileURL(checkFile()).href).catch(error => {
        check = undefined;
        throw error;
      });
      return {reason: await (await check).trustRefusal(given, {cwd: ctx.cwd, file: ctx.sessionManager.getSessionFile() ?? null, code: event.toolName === 'eval'})};
    };
    const late = new Promise(done => (timer = setTimeout(done, LIMIT, null)));
    const answer = await Promise.race([real(), late]).catch(error => void pi.logger?.warn('trust guard failed', {error: String(error)})).finally(() => clearTimeout(timer));
    const reason = answer ? answer.reason : withoutCheck({command: given, cwd: ctx.cwd});
    return reason ? {block: true, reason} : undefined;
  });
};

const stdin = async () => {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
};
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , mode, , url = ''] = process.argv;
  const text = await stdin();
  if (mode === 'push') {
    const answer = await ask(['push', url], text);
    // git points these at the repo that pushes, which is the one that is meant here.
    const reason = answer ? answer.reason : withoutCheck({url, text});
    if (reason) {
      console.error(reason);
      process.exitCode = 1;
    }
  } else {
    let given = {};
    try {
      given = JSON.parse(text);
    } catch {}
    const command = given.tool_input?.command;
    if (typeof command === 'string') {
      const answer = await ask(['claude'], text);
      const reason = answer ? answer.reason : withoutCheck({command, cwd: given.cwd});
      if (reason) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason}}));
    }
  }
}
