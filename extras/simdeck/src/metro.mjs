import {realpathSync} from 'node:fs';
import {startProcess} from './processes.mjs';
import {envFor} from './project.mjs';
import {run, sleep} from './util.mjs';

const FIRST_PORT = 8081;
const START_MS = 90_000;

const listening = async () => {
  const out = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fcn']).catch(() => '');
  const ports = new Map();
  let command;
  for (const line of out.split('\n')) {
    if (line[0] === 'c') command = line.slice(1);
    const port = line[0] === 'n' && Number(line.split(':').at(-1));
    if (port) ports.set(port, command);
  }
  return ports;
};

/** Which app folder a dev server serves; Metro states it in its status answer. */
const servedRoot = async port => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/status`, {signal: AbortSignal.timeout(1500)});
    const root = res.headers.get('x-react-native-project-root');
    return root ? realpathSync(decodeURI(root)) : null;
  } catch {
    return null;
  }
};

const find = async (root, ports) => {
  const candidates = [...ports].filter(([, command]) => /node|bun/i.test(command)).map(([port]) => port);
  const roots = await Promise.all(candidates.map(servedRoot));
  return candidates[roots.indexOf(root)];
};

/** Finds this app's dev server, or starts one on a free port. Another app's server is never reused. */
export const devServer = async (app, {port: wanted} = {}) => {
  if (wanted && (await servedRoot(wanted)) === app.root) return {port: wanted};
  const ports = await listening();
  const existing = await find(app.root, ports);
  if (existing) return {port: existing};
  let port = wanted ?? FIRST_PORT;
  while (ports.has(port)) port++;

  const [command, ...args] = app.startCommand;
  const running = await startProcess(command, [...args, '--port', String(port)], {cwd: app.root, env: envFor(app.root)});
  for (const deadline = Date.now() + START_MS; Date.now() < deadline && !running.ended; await sleep(250))
    if ((await servedRoot(port)) === app.root) return {port, stop: running.stop};
  running.stop();
  throw new Error(`The dev server did not start (${running.ended ?? 'no answer'}): ${running.output().slice(-600)}`);
};
