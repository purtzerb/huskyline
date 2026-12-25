import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join, resolve} from 'node:path';
import {WebSocketServer} from 'ws';
import {Deck} from './deck.mjs';
import {stopLeftovers} from './processes.mjs';
import {locate} from './project.mjs';
import {saved, save} from './store.mjs';
import {BASE_URL, PORT, ROOT} from './util.mjs';

const MAX_BUFFERED = 2 * 1024 * 1024;
const METHODS = new Set([
  'start', 'stop', 'build', 'state', 'devices', 'attach', 'detach', 'control', 'screenshot', 'tree', 'tap', 'swipe', 'type', 'press',
  'logs', 'check', 'profile', 'perfRun', 'perfLabels', 'flagsSince', 'draw', 'recentDrawings',
]);

const decks = new Map();

const deckAt = root => {
  if (!decks.has(root)) {
    const usedElsewhere = id =>
      [...decks.values()].find(d => d.root !== root && Object.values(d.slots).some(s => s.device.id === id))?.name;
    decks.set(root, new Deck(root, usedElsewhere));
  }
  return decks.get(root);
};

const isThere = root => existsSync(join(root, 'package.json'));
const known = new Map();

/** The app a caller means: the one it names, or the one its folder belongs to. */
const rootFor = ({cwd, project}) => {
  if (project) {
    const root = locate(resolve(cwd ?? '/', project));
    try {
      if (cwd) locate(cwd);
    } catch {
      // Only a folder that cannot answer for itself needs its choice remembered.
      saved.folders[cwd] = root;
      save();
    }
    return root;
  }
  if (!cwd) throw new Error('Say which app: pass "project"');
  const chosen = known.get(cwd) ?? saved.folders[cwd];
  if (chosen && isThere(chosen)) return chosen;
  const root = locate(cwd);
  known.set(cwd, root);
  return root;
};

const apps = () =>
  Object.keys(saved.apps)
    .filter(isThere)
    .map(root => ({root, name: saved.apps[root].name ?? root, open: Object.keys(decks.get(root)?.slots ?? {}).length > 0}));

// Any web page can reach a local port, so only our own page and local programs may talk to this one.
/** A picture or frame that another page asks for carries no Origin, but browsers say so here. Following a link is fine. */
const fromElsewhere = req => /^(?:cross-site|same-site)$/.test(req.headers['sec-fetch-site'] ?? '') && !(req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document');
const trusted = req =>
  ['127.0.0.1', 'localhost'].some(h => req.headers.host === `${h}:${PORT}`) &&
  (!req.headers.origin || req.headers.origin === `http://${req.headers.host}`) &&
  !fromElsewhere(req);

const readBody = async req => {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
};

const answer = async (req, res, json) => {
  if (!trusted(req)) return json(403, {error: 'Not allowed'});
  if (closing) return json(503, {error: 'Simdeck is shutting down'});
  const [pathname] = req.url.split('?');
  if (req.method === 'GET' && pathname === '/') {
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY'});
    return res.end(await readFile(join(ROOT, 'web/index.html')));
  }
  const method = pathname.slice('/api/'.length);
  if (req.method !== 'POST' || !pathname.startsWith('/api/') || !(METHODS.has(method) || ['apps', 'locate', 'takeDrawings'].includes(method)))
    return json(404, {error: 'Not found'});
  // Browsers cannot send this type across sites without asking first.
  if (req.headers['content-type'] !== 'application/json') return json(415, {error: 'Send JSON'});
  try {
    const {cwd, project, ...params} = await readBody(req);
    await cleaned;
    if (method === 'apps') return json(200, apps());
    // Every open chat asks for these, so asking must not open an app that is not in use.
    if (method === 'takeDrawings') {
      const deck = decks.get(rootFor({cwd}));
      return json(200, deck ? deck.takeDrawings(params) : []);
    }
    const root = rootFor({cwd, project});
    json(200, method === 'locate' ? root : await deckAt(root)[method](params));
  } catch (error) {
    json(400, {error: error.message});
  }
};

const server = createServer((req, res) => {
  const json = (status, value) => {
    res.writeHead(status, {'content-type': 'application/json'});
    res.end(JSON.stringify(value ?? null));
  };
  // Any page can send a request here, so none may bring the server down.
  answer(req, res, json).catch(error => {
    console.error(`${req.method} failed: ${error.message}`);
    res.headersSent ? res.destroy() : json(500, {error: 'That went wrong here'});
  });
});

const wss = new WebSocketServer({noServer: true});
server.on('upgrade', (req, socket, head) => {
  if (!trusted(req)) return socket.destroy();
  // `//` is no address, and any program can ask for it.
  if (!URL.canParse(req.url, BASE_URL)) return socket.destroy();
  const {pathname, searchParams} = new URL(req.url, BASE_URL);
  const [, kind, platform] = pathname.split('/');
  const root = searchParams.get('app');
  wss.handleUpgrade(req, socket, head, ws => {
    ws.on('error', () => {});
    if (!saved.apps[root] || !isThere(root)) return ws.close(4404, 'No such app');
    const deck = deckAt(root);
    if (kind === 'events') events(ws, deck);
    else if (kind === 'device' && Object.hasOwn(deck.slots, platform)) device(ws, deck, platform);
    else ws.close(4404, 'No such device');
  });
});

const events = (ws, deck) => {
  const send = event => ws.send(JSON.stringify(event));
  deck.on('event', send);
  ws.on('close', () => deck.off('event', send));
  send({type: 'hello', flags: deck.flags.slice(-30)});
};

/** Video goes out and touches come in on one socket, so both stay in order. */
const device = (ws, deck, platform) => {
  const target = deck.slots[platform].device;
  let waitingForKey = false;
  const stop = target.video(
    frame => {
      const tag = frame[0];
      if (ws.bufferedAmount > MAX_BUFFERED) waitingForKey = true;
      if (tag === 2) waitingForKey = false;
      if (!waitingForKey || tag === 1) ws.send(frame);
    },
    () => ws.close(4410, 'The capture ended'),
  );
  ws.on('close', stop);
  ws.on('message', data => {
    let order;
    try {
      order = JSON.parse(data);
    } catch {
      return ws.close(1003, 'Send JSON');
    }
    const {type, ...m} = order ?? {};
    const acts = {
      touch: () => target.touch(m.phase, m.x, m.y),
      scroll: () => target.scroll(m.x, m.y, m.dx, m.dy),
      press: () => target.press(m.button),
      text: () => target.type(m.text),
    };
    Promise.resolve(Object.hasOwn(acts, type) && acts[type]()).catch(error => deck.emit('event', {type: 'problem', text: error.message}));
  });
};

let closing = false;
const shutdown = async () => {
  closing = true;
  await Promise.all([...decks.values()].map(d => d.stop()));
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.on('error', error => {
  // Another start won the race; that server is the one everybody uses.
  if (error.code === 'EADDRINUSE') process.exit(0);
  throw error;
});
// Only the server that got the port may clean up; a second one would end the first one's processes.
const cleaned = new Promise(resolve => server.once('listening', resolve)).then(stopLeftovers);
server.listen(PORT, '127.0.0.1', () => console.log(`Simdeck is ready at ${BASE_URL}`));
