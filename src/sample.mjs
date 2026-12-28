import {spawn} from 'node:child_process';
import {closeSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readJsonFile} from './files.mjs';
import {pageKey} from './needs-server.mjs';
import {startServer, stopServer, untilUp} from './service.mjs';
import {BASE_URL, DATA_DIR, ROOT} from './util.mjs';

/**
 * Made-up projects to look around in, before there is anything of one's own. They have settings, lists and data of their own in one folder,
 * and a server that takes the place of the real one until they go. As with every trial, it runs no routine and reaches no Tern.
 */
const FOLDER = join(DATA_DIR, 'sample');
const HOUR = 3_600_000;

export const sampleIsOn = () => existsSync(FOLDER);

/** Whoever has something of their own here would miss it, and agents at work would write into the made-up lists. */
const inUse = async () => {
  const [needs, requests, ideas] = await Promise.all(['needs.json', 'requests.json', 'ideas.json'].map(f => readJsonFile(join(DATA_DIR, f), {})));
  return [needs.items, needs.history, requests.requests, ideas.ideas].some(all => Object.keys(all ?? {}).length);
};

const write = (file, value) => writeFileSync(join(FOLDER, file), typeof value === 'string' ? value : JSON.stringify(value), {mode: 0o600});

const REPORT = `# The garden shop, looked at

Three things on the order page can be better.

1. **The price comes late.** It stands on the last page only.
2. **A pot can be ordered that is sold out.** The page looks once a day.
3. **The thank-you mail names no day.** People write to ask when it comes.
`;

const prepare = now => {
  for (const folder of ['home', 'garden', 'bakery']) mkdirSync(join(FOLDER, folder), {recursive: true, mode: 0o700});
  const project = (name, folder) => ({name, folders: [join(FOLDER, folder)], repos: [], todo: join(FOLDER, `${folder}.txt`), addTo: 'TODO'});
  write('config.json', {me: {name: 'Kim'}, features: {chatWindow: true, things: true}, areas: [project('Garden', 'garden'), project('Bakery', 'bakery')]});
  write('garden.txt', '================ TODO ================\n1. -[] Larger photos on the order page\n2. -[] Say when a pot is sold out\n3. -[x] New opening hours\n');
  write('bakery.txt', '================ TODO ================\n1. -[] Order form for birthday cakes\n2. -[] Send the invoice for December\n');
  const request = (id, project, title, hours, more) => ({[id]: {id, title, project, words: [{at: now - hours * HOUR, text: title}], at: now - hours * HOUR, ...more}});
  write('requests.json', {requestsSince: now - 72 * HOUR, requests: {
    ...request('r-00000a', 'Garden', 'Larger photos on the order page', 3, {urgent: true, now: 'It comes first, as soon as an agent is free'}),
    ...request('r-00000b', 'Bakery', 'Order form for birthday cakes', 20),
    ...request('r-00000c', 'Garden', 'New opening hours on every page', 30, {result: {text: 'They stand on every page, also on the phone.', at: now - HOUR}}),
  }});
  write('ready.json', {said: {text: 'The new order page is ready. It waits for your yes.', at: now}});
};

const ask = async (method, body) => {
  const res = await fetch(`${BASE_URL}/api/${method}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  if (!res.ok) throw new Error((await res.json()).error);
};
const fill = async () => {
  await ask('need', {project: 'Garden', kind: 'approval', question: 'May the new order page go live?', background: 'Two customers could not order on an iPhone. That is mended.', covers: {commit: 'a1b2c3d', target: 'production', changes: 'Only the order page.', risk: 'Low. It can be taken back within minutes.', tested: 'On an iPhone and an Android phone.'}});
  await ask('need', {project: 'Bakery', question: 'Should reminders go out on weekends too?', background: 'Three customers asked for it.', choices: ['Yes', 'No', 'Only on Saturday'], recommended: 'Only on Saturday'});
  // Nothing in a hidden folder is ever shown, and a copy is taken of what is.
  const aside = mkdtempSync(join(tmpdir(), 'sample-'));
  const file = join(aside, 'report.md');
  writeFileSync(file, REPORT);
  await ask('show', {file, title: 'The garden shop, looked at', project: 'Garden', ask: 'Get these three repairs ready?', go: 'An agent builds them. Nothing goes live by that.', parts: [
    {title: 'Show the price on the first page', line: 'It stands on the last page only.'}, {title: 'Keep a sold-out pot from being ordered', line: 'The page looks once a day.'}, {title: 'Name the day in the thank-you mail', line: 'People write to ask when it comes.'},
  ]}).finally(() => rmSync(aside, {recursive: true}));
};

const off = async () => {
  if (!sampleIsOn()) return {sample: 'off'};
  await stopServer();
  rmSync(FOLDER, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  await startServer();
  return {sample: 'off', note: 'The made-up projects are gone, and your own are back'};
};

export const sample = async ({off: end} = {}) => {
  if (end) return off();
  if (sampleIsOn()) throw new Error('The sample is there already. `huskyline sample \'{"off":true}\'` takes it away');
  if (await inUse()) throw new Error('You have things of your own here, and the sample would take their place while it is on. It is for a new setup');
  await stopServer();
  try {
    prepare(Date.now());
    // The panes read the key where the real one lies.
    write('needs-page-key', await pageKey(DATA_DIR));
    const log = openSync(join(FOLDER, 'server.log'), 'a', 0o600);
    // With a home folder of its own it lists none of the chats that are really here.
    spawn(process.execPath, [join(ROOT, 'src/server.mjs')], {cwd: FOLDER, detached: true, stdio: ['ignore', log, log], env: {...process.env, HOME: join(FOLDER, 'home'), HUSKYLINE_HOME: FOLDER, HUSKYLINE_CONFIG: join(FOLDER, 'config.json'), HUSKYLINE_DATA: FOLDER, HUSKYLINE_TASKS: join(FOLDER, 'tasks')}}).unref();
    closeSync(log);
    await untilUp(`The sample did not start. See ${join(FOLDER, 'server.log')}`);
    await fill();
  } catch (error) {
    await off().catch(() => {});
    throw error;
  }
  return {sample: 'on', address: `${BASE_URL}/needs`, note: 'Two made-up projects. In Tern press ⌘K and type Huskyline. `huskyline sample \'{"off":true}\'` takes them away again'};
};
