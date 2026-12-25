import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {setPriority, tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {HOME} from './util.mjs';

const HOOK = fileURLToPath(new URL('connector-hook.mjs', import.meta.url));
const PATH = `/opt/homebrew/bin:${join(HOME, '.local/bin')}:${process.env.PATH}`;
const quoted = text => `'${text.replaceAll("'", "'\\''")}'`;
const server = tool => tool.split('__').slice(0, 2).join('__');

/** Something only the owner can switch on. `steps` says exactly how. */
export class NotConnected extends Error {
  constructor(message, steps) {
    super(message);
    this.steps = steps;
  }
}

/** The only connector tools this program can ever call. All of them only read. */
export const READS = {
  mail: 'mcp__claude_ai_Gmail__search_threads',
  thread: 'mcp__claude_ai_Gmail__get_thread',
  events: 'mcp__claude_ai_Google_Calendar__list_events',
  slackSearch: 'mcp__claude_ai_Slack__slack_search_public_and_private',
  slackChannel: 'mcp__claude_ai_Slack__slack_read_channel',
  slackThread: 'mcp__claude_ai_Slack__slack_read_thread',
  slackMe: 'mcp__claude_ai_Slack__slack_read_user_profile',
};
const ALLOWED = new Set(Object.values(READS));

/**
 * Claude Code puts the contents of a file in its request wherever a prompt says @ and a path, even without any tool.
 * Prompts here are JSON, where \u0040 means the same and is never taken for a path.
 */
export const withoutPaths = text => text.replaceAll('@', '\\u0040');

/** Lets everything else on this Mac go first. */
export const yields = child => {
  try {
    if (child.pid) setPriority(child.pid, 10);
  } catch {} // Already over
};
/** Text goes in through stdin: arguments can be seen by every program on this Mac. */
const claude = (args, {input, cwd, timeout, env, cage, low}) =>
  new Promise((done, fail) => {
    const [program, first] = cage ? ['/usr/bin/sandbox-exec', ['-p', cage, 'claude']] : ['claude', []];
    const child = execFile(program, [...first, '-p', '--no-session-persistence', '--setting-sources', '', '--tools', '', '--permission-mode', 'dontAsk', '--output-format', 'stream-json', '--verbose', ...args],
      {cwd, env: {...process.env, PATH, CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', ...env}, timeout, maxBuffer: 64 * 1024 * 1024}, (error, stdout) => {
        const log = stdout.split('\n').flatMap(line => {
          try {
            return [JSON.parse(line)];
          } catch {
            return [];
          }
        });
        // The program answers with exit code 1 when a run fails, and says why in its log.
        if (error && (error.killed || !log.length)) return fail(new Error(error.killed ? 'Claude took too long' : 'Claude could not be started'));
        done({init: log.find(e => e.subtype === 'init'), result: log.find(e => e.type === 'result')});
      });
    if (low) yields(child);
    child.stdin.on('error', () => {});
    child.stdin.end(withoutPaths(input));
  });

const usageOf = ({usage, total_cost_usd: dollars = 0} = {}) => ({
  runs: 1,
  input: (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0),
  output: usage?.output_tokens ?? 0,
  dollars,
});

/** The program can open nothing of the owner's but its own sign-in, whatever a prompt might make it try. */
const cageFor = folder => `(version 1)(allow default)
(deny file-read-data (subpath ${JSON.stringify(HOME)}) (subpath "/Volumes"))
(allow file-read-data ${['.claude.json', '.claude/.credentials.json'].map(f => `(literal ${JSON.stringify(join(HOME, f))})`).join(' ')} (subpath ${JSON.stringify(join(HOME, 'Library/Keychains'))}) (subpath ${JSON.stringify(folder)}))`;

/** Words and pictures as one message, the only form in which the program takes pictures without a tool. */
const withPictures = (prompt, pictures) => JSON.stringify({type: 'user', message: {role: 'user', content: [
  ...pictures.flatMap(({name, jpeg}) => [{type: 'text', text: name}, {type: 'image', source: {type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64')}}]),
  {type: 'text', text: prompt},
]}});

/** One question to a model that has no tools at all, so nothing in the text it reads can make it do anything. `pictures` are [{name, jpeg}]. */
export const askModel = async ({system, prompt, model, timeout, dollars, pictures, low}) => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'huskyline-empty-')));
  const {init, result} = await claude(['--model', model, '--strict-mcp-config', '--disable-slash-commands', ...(dollars ? ['--max-budget-usd', dollars.toFixed(4)] : []), ...(pictures ? ['--input-format', 'stream-json'] : []), '--system-prompt', system], {
    input: pictures ? withPictures(prompt, pictures) : prompt, cwd: folder, timeout, low, cage: cageFor(folder), env: {ENABLE_CLAUDEAI_MCP_SERVERS: 'false'},
  }).finally(() => rm(folder, {recursive: true, force: true}));
  if (init?.tools?.length) throw new Error('The model was given tools, so its answer is not used');
  if (!result || result.is_error) throw Object.assign(new Error(`Claude: ${String(result?.result ?? result?.subtype ?? 'no answer').slice(0, 200)}`), result && {usage: usageOf(result)});
  return {text: String(result.result), usage: usageOf(result)};
};

/** Every tool that is not needed is taken away by name: that keeps the run cheap and leaves nothing that can write. */
export const denied = (known, wanted) => {
  const servers = new Set(wanted.map(server));
  return [...new Set([
    ...known.filter(t => !servers.has(server(t))).map(server),
    ...known.filter(t => servers.has(server(t)) && !wanted.includes(t)),
  ])];
};

const textOf = value => (typeof value === 'string' ? value : Array.isArray(value) ? value.map(b => b.text ?? '').join('') : JSON.stringify(value));
const parsed = value => {
  const text = textOf(value);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const CONNECT = {ENABLE_CLAUDEAI_MCP_SERVERS: 'true', MCP_CONNECTION_NONBLOCKING: '0', MAX_MCP_OUTPUT_TOKENS: '2000000'};
const PER_RUN = 12;
const AT_ONCE = 3;

/**
 * Reads through the connectors the owner already gave Claude. A model has to press the button, but it only learns "Saved.":
 * the hook runs planned calls only and keeps every answer away from it. So text from outside never meets a model that
 * holds a tool.
 */
export const openConnectors = ({folder, model, left, spend = work => work()}) => {
  let known;
  // A model that does not exist: the program lists its tools first and then stops, so looking is free.
  const look = () => (known ??= claude(['--model', 'only-list-the-tools'], {input: 'hi', cwd: folder, timeout: Math.min(left(), 60_000), env: CONNECT})
    .then(({init}) => (init?.tools ?? []).filter(t => t.startsWith('mcp__'))));

  const press = async calls => {
    const wanted = [...new Set(calls.map(c => c.tool))];
    const work = await mkdtemp(join(folder, 'fetch-'));
    try {
      await writeFile(join(work, 'plan.json'), JSON.stringify(calls), {mode: 0o600});
      const command = `${quoted(process.execPath)} ${quoted(HOOK)} ${quoted(work)}`;
      const hooks = Object.fromEntries(['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].map(e => [e, [{matcher: '*', hooks: [{type: 'command', command}]}]]));
      await writeFile(join(work, 'settings.json'), JSON.stringify({hooks, permissions: {deny: denied(await look(), wanted)}}), {mode: 0o600});
      const input = `Make exactly these ${calls.length} tool calls, once each, all at once, then answer DONE. Their answers are stored elsewhere: "Saved." is all you will see.\n\n${calls.map(c => `${c.tool} ${JSON.stringify(c.input)}`).join('\n')}`;
      await spend(async dollars => {
        const answer = await claude(['--model', model, ...(dollars ? ['--max-budget-usd', dollars.toFixed(4)] : []), '--settings', join(work, 'settings.json'), '--allowedTools', wanted.join(',')], {input, cwd: work, timeout: Math.min(left(), 180_000), env: CONNECT});
        return {...answer, usage: usageOf(answer.result)};
      });
      return Promise.all(calls.map((_, i) => readFile(join(work, `${i}.json`), 'utf8').then(JSON.parse, () => null)));
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  };

  return {
    has: async tool => (await look()).includes(tool),
    /**
     * The answers in the order asked. Any call that fails throws: half an answer must not look like the whole one.
     * A `witness` is one more call made in every run, whose answer says whose account that run was on.
     */
    read: async (calls, witness) => {
      const wrong = [...calls, ...(witness ? [witness.call] : [])].find(c => !ALLOWED.has(c.tool));
      if (wrong) throw new Error(`${wrong.tool} is not on the list of tools that only read`);
      const answers = new Array(calls.length).fill(null);
      for (let attempt = 0; attempt < 2; attempt++) {
        const open = calls.flatMap((call, i) => (answers[i]?.value === undefined ? [{call, i}] : []));
        const runs = [];
        while (open.length) runs.push(open.splice(0, PER_RUN));
        const worker = async () => {
          for (let part = runs.shift(); part; part = runs.shift()) {
            const got = await press([...part.map(p => p.call), ...(witness ? [witness.call] : [])]);
            if (witness) {
              const seen = got.pop();
              if (seen?.value === undefined) continue; // Tried again: without it nobody knows whose answers these are
              witness.check(parsed(seen.value));
            }
            got.forEach((a, n) => (answers[part[n].i] = a));
          }
        };
        await Promise.all(Array.from({length: Math.min(AT_ONCE, runs.length)}, worker));
      }
      const bad = answers.find(a => a?.value === undefined);
      if (bad !== undefined) throw new Error(`The connector did not answer: ${bad?.error?.slice(0, 200) ?? 'no reply'}`);
      return answers.map(a => parsed(a.value));
    },
  };
};

export const privateFolder = async folder => {
  await mkdir(folder, {recursive: true, mode: 0o700});
  return folder;
};
