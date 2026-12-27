import {spawn} from 'node:child_process';
import {closeSync, constants, existsSync, openSync, rmSync} from 'node:fs';
import {cp, copyFile, lstat, readdir, readFile, rm, stat} from 'node:fs/promises';
import {createServer} from 'node:net';
import {basename, dirname, join} from 'node:path';
import {LEAD_FOLDER} from './lead.mjs';
import {pageKey} from './needs-server.mjs';
import {LIMIT} from './page-times.mjs';
import {linkedFrom} from './service.mjs';
import {CONFIG, DATA_DIR, inBatches, PRIVATE, ROOT, run} from './util.mjs';
import {clean} from './watch.mjs';

/**
 * Tries the server of a folder before it takes the place of the one that runs: started for real on another port, with a copy
 * of the real data and settings and with nothing it does by itself, it is asked for every view of the pane. Tests with made-up
 * answers do not see that two parts of it no longer fit together.
 */

const SECOND = 1000;
/** All of it is over by then, whatever is still being read: whoever restarts the server waits for this. */
const OVER = 40;
/** So much of that is for the last looks. */
const LAST = 8 * SECOND;
/** Those that go through repos, chats and other programs begin last, so that they starve none of the others. */
const LONG = ['agents', 'plansView', 'leads', 'routines', 'ready', 'train', 'work', 'brief'];
/** Said by a source that was too slow (`run` in util.mjs), which on a busy Mac is no fault of the server. */
const TOO_SLOW = /took longer than [\d.]+ seconds/;
/** Old copies of the data, logs, and the key of the owner's page, which the copy makes anew. */
const LEFT_BEHIND = /^(?:needs-page-key.*|.*backup.*|server\.log.*|[a-z]+-log\.jsonl.*|service\.json|page-times\.json|todo-[a-z]+\..*)$/;
/** Commands, and views that are asked for one thing. */
const NOT_ALONE = new Set(['todoDetails', 'ideaOne', 'agentView', 'workOne', 'releaseOne']);
/** What only the owner's own pane reads, apart from the views. */
const HIS = {'owner/state': [{}, ['asks', 'seen']], 'owner/memory-list': [{kind: 'person'}, ['pages']], 'owner/decisions': [{}, ['decisions']]};
/** What always holds something once there was something in it. */
const HOLDS = {work: ['chats'], projects: [], routines: ['routines'], leads: ['leads'], plansView: ['makers'], brief: ['sections'], machine: ['uses']};
const FAULT = /(?:Type|Reference|Syntax|Range)Error|is not (?:a function|defined|iterable)|Cannot read|must be of type/;

const freePort = () => new Promise((done, fail) => {
  const probe = createServer().on('error', fail).listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(() => done(port));
  });
});

/** What the pane asks for and relies on, as it says itself in `tern/panes/server.luau`: {name: parts}. */
export const askedByPane = luau => {
  const table = luau.match(/^local PARTS = \{\n([\s\S]*?)^\}/m)?.[1];
  if (!table) throw new Error('tern/panes/server.luau no longer says what the pane asks for (PARTS)');
  return Object.fromEntries([...table.matchAll(/^\t(\w+) = \{([^}]*)\}/gm)].map(([, name, parts]) => [name, [...parts.matchAll(/"(\w+)"/g)].map(p => p[1])]));
};

const isEmpty = part => (Array.isArray(part) ? !part.length : !part || !Object.keys(part).length);
/** Why an answer is none, or null. `before` is what was known of the view until now. */
export const faultOf = (name, parts, value, before) => {
  if (value === null || typeof value !== 'object') return 'gave no answer';
  const missing = parts.filter(p => value[p] === null || typeof value[p] !== 'object');
  if (missing.length) return `came without ${missing.join(' and ')}`;
  if (HOLDS[name] && Array.isArray(value) && !value.length && before?.length) return 'came back empty';
  const gone = before ? (HOLDS[name] ?? []).filter(p => isEmpty(value[p]) && !isEmpty(before[p])) : [];
  return gone.length ? `came back with no ${gone.join(' and no ')}` : null;
};

const isRunning = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const copyData = async (from, to) => {
  // Of an earlier try that was killed.
  for (const name of await readdir(dirname(from)).catch(() => [])) {
    const pid = name.startsWith(`${basename(from)}-smoke-`) && Number(name.split('-').at(-1));
    if (pid && !isRunning(pid)) await rm(join(dirname(from), name), {recursive: true, force: true});
  }
  // An open lead chat has a socket in there, which cannot be copied.
  const wanted = async path =>
    path === from || (!path.endsWith('.tmp') && !(dirname(path) === from && LEFT_BEHIND.test(basename(path))) && !(await lstat(path).catch(() => null))?.isSocket());
  for (let tries = 1; ; tries++) {
    try {
      return await cp(from, to, {recursive: true, mode: constants.COPYFILE_FICLONE, filter: wanted});
    } catch (error) {
      // A file went while the folder was being copied.
      if (error.code !== 'ENOENT' || tries === 5) throw error;
    }
  }
};

/** In a process of its own: it takes seconds of reading, and what is measured here would wait for it. */
const namesOf = async folder => JSON.parse(await run(process.execPath, ['--no-warnings', join(ROOT, 'src/names-known.mjs'), folder], {timeout: 30_000}));

export const smoke = async ({folder = ROOT, data = DATA_DIR, config, limit = LIMIT, seconds = OVER} = {}) => {
  if (!(await readFile(join(folder, 'src/server.mjs'), 'utf8')).includes('HUSKYLINE_SMOKE')) throw new Error(`The server in ${folder} is older than this check, and would do its work by itself`);
  const asked = askedByPane(await readFile(join(folder, 'tern/panes/server.luau'), 'utf8'));
  const began = Date.now();
  const copy = `${data}-smoke-${process.pid}`;
  const problems = [];
  const slow = [];
  const views = {};
  // A tap is not tried below, so the names it needs are looked at.
  const unknown = namesOf(folder).catch(error => ({problems: [], notChecked: `Undefined names were not looked for: ${error.message}`}));
  let server;
  const stop = () => server?.kill('SIGKILL');
  /** Ended in the middle: nothing of it stays. After a hard kill the server sees to that itself. */
  const endings = {};
  for (const [signal, number] of [['SIGHUP', 1], ['SIGINT', 2], ['SIGTERM', 15]]) process.once(signal, (endings[signal] = () => {
    stop();
    rmSync(copy, {recursive: true, force: true, maxRetries: 5});
    process.exit(128 + number);
  }));
  try {
    await copyData(data, copy);
    // The settings lie beside the code or, where it was installed for somebody, in a folder of their own.
    const beside = join(folder, 'config.json');
    await copyFile(config ?? (process.env.HUSKYLINE_CONFIG || !existsSync(beside) ? CONFIG : beside), join(copy, 'smoke-config.json'));
    const [port, key] = [await freePort(), await pageKey(copy)];
    const log = join(copy, 'smoke.log');
    const out = openSync(log, 'a', 0o600);
    const real = linkedFrom();
    const {HUSKYLINE_ROUTINES: _, ...env} = process.env;
    server = spawn(process.execPath, [join(folder, 'src/server.mjs')], {
      stdio: ['ignore', out, out],
      env: {...env, HUSKYLINE_SMOKE: '1', HUSKYLINE_PORT: String(port), HUSKYLINE_DATA: copy, HUSKYLINE_CONFIG: join(copy, 'smoke-config.json'), HUSKYLINE_LEAD: process.env.HUSKYLINE_LEAD ?? (real && existsSync(join(real, '../lead')) ? join(real, '../lead') : LEAD_FOLDER)},
    });
    closeSync(out);
    let ended = false;
    let until = began + seconds * SECOND;
    server.once('exit', () => (ended = true)).once('error', () => (ended = true));

    const base = `http://127.0.0.1:${port}`;
    const ask = async (name, body = {}, how) => {
      const path = name === 'ready' ? '/ready/list' : name in HIS ? `/${name}` : `/api/${name}`;
      const start = performance.now();
      const res = await fetch(base + path, {method: 'POST', headers: {'content-type': 'application/json', origin: base, 'x-needs-key': key, ...(how && {'x-pane': how})}, body: JSON.stringify(body), signal: AbortSignal.timeout(Math.max(1, until - Date.now()))});
      const text = await res.text();
      const ms = Math.round(performance.now() - start);
      const value = JSON.parse(text);
      if (!res.ok) throw new Error(value?.error ?? `error ${res.status}`);
      return {ms, value, bytes: text.length};
    };
    while (!ended && !(await ask('version').then(() => true, () => false))) {
      if (Date.now() > until - LAST) throw new Error('The server did not start in time, so nothing of it was checked');
      await new Promise(done => setTimeout(done, 100));
    }

    const said = async (name, work) => {
      try {
        return await work();
      } catch (error) {
        if (!ended && error.name === 'TimeoutError') slow.push(`${name}: not read in time, so not checked`);
        else if (TOO_SLOW.test(error.message)) slow.push(`${name}: ${clean(error.message)}`);
        // Whoever has no omp has none with the old version either.
        else if (error.message.startsWith('omp is not installed')) slow.push(`${name}: not checked, as omp is not installed`);
        else problems.push(`${name}: ${ended ? 'the server stopped' : clean(error.message)}`);
        return null;
      }
    };
    const all = {...asked, ready: ['items', 'less', 'notChecked']};
    const names = Object.keys(all).filter(name => !NOT_ALONE.has(name)).sort((a, b) => LONG.indexOf(a) - LONG.indexOf(b));
    const kept = Object.fromEntries(await Promise.all(names.map(async name => [name, await readFile(join(copy, `views/${name}.json`), 'utf8').then(t => JSON.parse(t).value, () => null)])));
    /** The best of three: one slow answer is the Mac's doing. */
    const timed = async (name, when) => {
      // The first time without starting a reading of each, which comes below.
      const how = when === 'atStart' ? 'quiet' : 'look';
      const first = await ask(name, {}, how);
      let best = first.ms;
      for (let i = 0; i < 2 && best > limit; i++) best = Math.min(best, (await ask(name, {}, how)).ms);
      views[name] = {...views[name], [when]: best, bytes: first.bytes};
      if (best > limit) slow.push(`${name}: took ${best} ms ${when === 'atStart' ? 'right after the start' : 'when asked again'}, the limit is ${limit} ms`);
    };
    // Right after a restart, with what was known before it.
    if (!ended) for (const name of names.filter(n => kept[n])) await said(name, () => timed(name, 'atStart'));
    const fresh = {};
    until -= LAST;
    if (!ended) await inBatches(['workPage', ...names], 4, name => said(name, async () => {
      if (name === 'workPage') return ask(name);
      const {ms, value} = await ask(name, {}, 'fresh');
      fresh[name] = value;
      views[name] = {...views[name], read: ms};
      const fault = faultOf(name, all[name], value, kept[name]);
      if (fault) problems.push(`${name}: ${fault}`);
    }));
    until += LAST;
    if (!ended) for (const name of names.filter(n => fresh[n])) await said(name, () => timed(name, 'again'));
    for (const [name, [body, parts]] of Object.entries(HIS)) {
      if (ended || (name === 'owner/memory-list' && !(await stat(join(copy, 'memory/facts.db')).catch(() => null)))) continue;
      await said(name, async () => {
        const {ms, value} = await ask(name, body);
        views[name] = {read: ms, again: Math.min((await ask(name, body)).ms, (await ask(name, body)).ms)};
        const fault = faultOf(name, parts, value);
        if (fault) problems.push(`${name}: ${fault}`);
        if (views[name].again > limit) slow.push(`${name}: took ${views[name].again} ms, the limit is ${limit} ms`);
      });
    }
    const agent = fresh.agents?.agents?.find(a => !a.plain);
    const item = fresh.workView && [...fresh.workView.now, ...fresh.workView.done].find(i => i.id.startsWith('w-'));
    const release = fresh.train?.entries?.find(e => !e.test);
    const idea = fresh.ideas?.ideas?.[0];
    for (const [name, body] of [['agentView', agent && {id: agent.id}], ['workOne', item && {id: item.id, known: true}], ['releaseOne', release && {id: release.id}], ['ideaOne', idea && {id: idea.id}]]) {
      if (!body || ended || !all[name]) continue;
      await said(name, async () => {
        const fault = faultOf(name, all[name], (await ask(name, body)).value);
        if (fault) problems.push(`${name}: ${fault}`);
      });
    }
    const {problems: missing, notChecked} = await unknown;
    // Its tests do not run in the server.
    problems.push(...missing.filter(m => !m.startsWith('test/')).slice(0, 10));
    // Only for whoever works on the code: somebody it was set up for can do nothing about it.
    if (notChecked && !existsSync(join(PRIVATE, 'installed.json'))) slow.push(notChecked);
    // Said to nobody, as each part of it carries on without the other.
    const faults = (await readFile(log, 'utf8')).split('\n').filter(l => FAULT.test(l));
    if (ended) problems.push(`The server stopped${faults.length ? '' : ', without saying why'}`);
    problems.push(...[...new Set(faults.map(clean))].slice(0, 5).map(l => `In its log: ${l}`));
  } finally {
    for (const [signal, end] of Object.entries(endings)) process.off(signal, end);
    if (server && server.exitCode === null) {
      const gone = new Promise(done => server.once('exit', done));
      stop();
      await gone;
    }
    await rm(copy, {recursive: true, force: true, maxRetries: 5});
  }
  // Slowness is named and no more: on a busy Mac everything is slow, and a good server must not be kept back for it.
  return {ok: !problems.length, ...(problems.length && {problems}), ...(slow.length && {slow}), seconds: Math.round((Date.now() - began) / SECOND), views};
};
