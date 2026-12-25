import {spawn} from 'node:child_process';
import {openSync} from 'node:fs';
import {join} from 'node:path';
import {BASE_URL, DATA_DIR, ROOT, sleep} from './util.mjs';

const CLOSING_MS = 20_000;

const probe = () => fetch(BASE_URL, {signal: AbortSignal.timeout(1000)}).then(r => (r.status === 503 ? 'closing' : r.ok ? 'up' : 'down'), () => 'down');
const isUp = async () => (await probe()) === 'up';

export const ensureServer = async () => {
  // One that is shutting down still answers for a few seconds while it lets go of the devices.
  let now = await probe();
  for (const deadline = Date.now() + CLOSING_MS; now === 'closing' && Date.now() < deadline; now = await probe()) await sleep(200);
  if (now === 'up') return;
  const log = openSync(join(DATA_DIR, 'server.log'), 'a');
  spawn(process.execPath, [join(ROOT, 'src/server.mjs')], {detached: true, stdio: ['ignore', log, log]}).unref();
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    if (await isUp()) return;
  }
  throw new Error(`Simdeck did not start. See ${join(DATA_DIR, 'server.log')}`);
};

const send = (method, params) =>
  fetch(`${BASE_URL}/api/${method}`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify(params),
  });

export const call = async (method, params = {}) => {
  let res = await send(method, params).catch(error => error);
  // A server that was closing never did the work. One that was cut off might have, so only starting is safe to repeat.
  const untouched = res.status === 503 || res.cause?.code === 'ECONNREFUSED';
  if (untouched || (res instanceof Error && method === 'start')) {
    await ensureServer();
    res = await send(method, params);
  }
  if (res instanceof Error) throw new Error(`Simdeck stopped while answering "${method}": ${res.cause?.message ?? res.message}`);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
};
