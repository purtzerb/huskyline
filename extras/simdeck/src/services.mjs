import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {copyFile} from 'node:fs/promises';
import {connect} from 'node:net';
import {join, relative, resolve} from 'node:path';
import {z} from 'zod';
import {startProcess} from './processes.mjs';
import {envFor, mainCopy} from './project.mjs';
import {run, sleep} from './util.mjs';

const READY_MS = 120_000;
const DOCKER_MS = 120_000;

export const SERVICE_FORMAT =
  '"simdeck": {"services": [{"name": "Database", "run": "docker compose up -d --wait", "cwd": "../.."}, {"name": "API", "run": "npm run dev", "cwd": "../api", "ready": "http://localhost:3000/api/health"}]}';

const services = z.array(
  z.strictObject({
    name: z.string().min(1),
    run: z.string().min(1),
    /** Relative to the app. A folder missing from a worktree is taken from the main checkout. */
    cwd: z.string().default('.'),
    /** A port or address that answers once the service is up. Without one, the command runs to its end each time. */
    ready: z.union([z.number().int(), z.url()]).optional(),
    /** Further ports the phone itself talks to, such as photo storage. */
    ports: z.array(z.number().int()).default([]),
    /** Files git ignores, such as .env.local, that a new worktree gets from the main checkout. */
    worktreeFiles: z.array(z.string()).default([]),
  }),
);

export const parseServices = value => {
  const parsed = services.safeParse(value ?? []);
  if (!parsed.success) throw new Error(`"simdeck.services" in package.json is not valid: ${z.prettifyError(parsed.error)}\nExample: ${SERVICE_FORMAT}`);
  return parsed.data;
};

export const portOf = ({ready}) => {
  if (typeof ready !== 'string') return ready;
  const {port, protocol} = new URL(ready);
  return Number(port) || (protocol === 'https:' ? 443 : 80);
};

const listens = (port, host) =>
  new Promise(done => {
    const socket = connect({port, host, timeout: 1000});
    const end = answer => (socket.destroy(), done(answer));
    socket.once('connect', () => end(true)).once('error', () => end(false)).once('timeout', () => end(false));
  });
export const answers = async port => (await listens(port, '127.0.0.1')) || listens(port, '::1');

const isReady = async ({ready}) => {
  if (typeof ready === 'number') return answers(ready);
  // A dev server compiles the route on its first request, so this also warms it up for the app.
  return fetch(ready, {signal: AbortSignal.timeout(30_000)}).then(r => r.status < 500, () => false);
};

const folderBehind = async port => {
  const pid = (await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).catch(() => '')).split('\n')[0];
  if (!pid) return null;
  return (await run('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn']).catch(() => '')).match(/^n(.+)/m)?.[1] ?? null;
};

const within = (dir, parent) => dir === parent || dir.startsWith(`${parent}/`);

const usesDocker = (command, cwd) => {
  const script = command.match(/^(?:npm|pnpm|yarn|bun) run ([\w:.-]+)/)?.[1];
  const file = join(cwd, 'package.json');
  const text = script && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).scripts?.[script] : command;
  return /\bdocker\b/.test(text ?? '');
};

const dockerUp = () => run('docker', ['info', '--format', '{{.ID}}'], {timeout: 10_000}).then(() => true, () => false);

const ensureDocker = async () => {
  if (await dockerUp()) return;
  const hasColima = await run('which', ['colima']).then(() => true, () => false);
  if (hasColima) await run('colima', ['start'], {timeout: DOCKER_MS});
  else await run('open', ['-ga', 'Docker']);
  for (const deadline = Date.now() + DOCKER_MS; Date.now() < deadline; await sleep(1000)) if (await dockerUp()) return;
  throw new Error('Docker did not start');
};

/** Runs what an app needs besides its own dev server: databases, containers, its API. */
export class Services {
  #running = new Map();
  status = {};

  constructor({root, onLine, onStopped}) {
    Object.assign(this, {root, onLine, onStopped});
  }

  /** Starts them in the listed order, since later ones usually need earlier ones. Returns what went wrong. */
  async start(list) {
    const problems = {};
    for (const service of list) {
      try {
        this.status[service.name] = 'starting';
        this.status[service.name] = await this.#start(service);
      } catch (error) {
        this.status[service.name] = 'failed';
        problems[service.name] = error.message;
        break;
      }
    }
    return problems;
  }

  async #folder(cwd) {
    const here = resolve(this.root, cwd);
    if (existsSync(here)) return realpathSync(here);
    const main = await mainCopy(this.root);
    const there = main && resolve(main, cwd);
    if (there && existsSync(there)) return realpathSync(there);
    throw new Error(`Its folder is missing: ${here}`);
  }

  async #bringFiles(cwd, files) {
    const main = files.length && (await mainCopy(cwd));
    if (!main || main === cwd) return;
    for (const file of files)
      if (!existsSync(join(cwd, file)) && existsSync(join(main, file))) await copyFile(join(main, file), join(cwd, file));
  }

  async #start(service) {
    const {name, run: command, ready, worktreeFiles} = service;
    const cwd = await this.#folder(service.cwd);
    if (ready !== undefined && (await answers(portOf(service)))) return this.#reuse(service, cwd);
    await this.#bringFiles(cwd, worktreeFiles);
    if (usesDocker(command, cwd)) await ensureDocker();

    const running = await startProcess('/bin/zsh', ['-c', command], {
      cwd,
      env: envFor(cwd),
      onLine: line => this.onLine(name, line),
      onExit: ({output}) => {
        if (ready === undefined || this.status[name] !== 'running') return;
        this.status[name] = 'stopped';
        this.#running.delete(name);
        this.onStopped(name, output().slice(-600));
      },
    });
    const fail = reason => new Error(`${reason}: ${running.output().slice(-800)}`);
    for (const deadline = Date.now() + READY_MS; Date.now() < deadline; await sleep(200)) {
      if (ready === undefined && running.ended === 'it exited with code 0') return 'done';
      // A command that ends well may have left its server running in the background.
      if (running.ended && running.ended !== 'it exited with code 0') throw fail(`"${command}" did not start, ${running.ended}`);
      if (ready !== undefined && (await isReady(service))) {
        this.#running.set(name, running);
        return 'running';
      }
    }
    running.stop();
    throw fail(`"${command}" was not ready after ${READY_MS / 1000} s`);
  }

  /** Something already has the port. Another worktree of the same project will do; another project will not. */
  async #reuse(service, cwd) {
    if (this.#running.has(service.name)) return 'running';
    const folder = await folderBehind(portOf(service));
    if (!folder || within(folder, cwd)) return 'already running';
    const [theirs, ours] = await Promise.all([mainCopy(folder), mainCopy(cwd)]);
    if (theirs && ours && (within(theirs, ours) || within(ours, theirs))) return `already running from ${folder}`;
    throw new Error(`Port ${portOf(service)} is taken by another project in ${folder}. Stop that first.`);
  }

  /** Ends only what was started here. Containers stay up: they are cheap, and others may use them. */
  stop() {
    for (const running of this.#running.values()) running.stop();
    this.#running.clear();
    this.status = {};
  }
}

/** Points out a backend the app expects on this Mac that nothing provides. */
export const missingBackend = async (root, ports) => {
  const silent = [];
  for (const port of ports) if (!(await answers(port))) silent.push(port);
  if (!silent.length) return undefined;
  return `The app expects a backend at localhost:${silent.join(', ')} but nothing answers. List it in ${relative(process.env.HOME ?? '/', join(root, 'package.json'))} and start again, for example ${SERVICE_FORMAT}`;
};
