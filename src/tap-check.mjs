import {randomBytes} from 'node:crypto';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {networkInterfaces, tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {HOME, run, TERN, ternPath} from './util.mjs';

/**
 * Where a tap on the Needs list came from. A yes there counts as the owner's own, so it has to come out of Tern itself, which draws
 * the pane and carries the pages to the phone. The program at the other end of the connection is asked of macOS and never of
 * the request, which can say anything.
 *
 * This keeps agents, scripts and the command line out. It is no wall against a program of the same user that is made to get
 * around it: that one can drive Tern or the screen as a person would, or write the list's file itself.
 */

const LSOF = '/usr/sbin/lsof';
/** Tests reach the server through a program of their own. */
const TAPPER = process.env.HUSKYLINE_TAPPER ?? TERN;
const BROWSER = /\/(?:Safari|Google Chrome|Google Chrome Helper|Firefox|firefox|Arc|Brave Browser|Microsoft Edge|com\.apple\.WebKit\.Networking)$/;
const names = text => text.split('\n').filter(l => l.startsWith('n')).map(l => l.slice(1));

/** The first file a program runs from is the program. `-b` asks nothing that can wait for a disk, which takes a third off each look. */
const programOf = async pid => names(await run(LSOF, ['-bw', '-a', '-p', String(pid), '-d', 'txt', '-Fn'], {allowFailure: true, timeout: 5000, first: true}))[0];
const programAt = async ({remotePort, localPort}) => {
  const found = await run(LSOF, ['-nPbw', '-a', `-iTCP:${remotePort}`, '-sTCP:ESTABLISHED', '-Fpn'], {allowFailure: true, timeout: 5000, first: true});
  // One block for each program: `p` with its number, then its connections.
  const blocks = found.split(/^(?=p\d)/m).filter(b => names(b).some(n => n.includes(`:${remotePort}->`) && n.endsWith(`:${localPort}`)));
  // A program can hand its connection on to Tern and go on using it. Shared by two, it is nobody's.
  if (blocks.length > 1) return {pid: undefined, path: 'shared'};
  const pid = blocks[0]?.match(/^p(\d+)/)?.[1];
  return {pid, path: pid && (await programOf(pid))};
};

const isTern = async path => path === (await realpath(TAPPER).catch(() => TAPPER));
const known = new WeakMap();
const behind = socket => {
  if (!known.has(socket)) {
    known.set(socket, programAt(socket).then(async ({pid, path}) => {
      if (!path) return {kind: 'unknown'};
      if (await isTern(path)) return {kind: 'tern', pid};
      return {kind: BROWSER.test(path) ? 'browser' : 'other'};
    }).catch(() => ({kind: 'unknown'})).then(is => {
      // Asked again at the next tap: the connection stays, and macOS may only have been slow.
      if (is.kind === 'unknown') known.delete(socket);
      return is;
    }));
  }
  return known.get(socket);
};
/** 'tern', 'browser' or 'other', and 'unknown' when macOS did not say. */
export const tapperOf = async socket => (await behind(socket)).kind;

/*
 * Whether a tap was made on the owner's own phone. That the request comes out of Tern is not enough for a yes: `tern ctl` lets any program
 * in a Tern pane press buttons in the window that shows it, and draw them elsewhere, so that a real click of the mouse says nothing
 * either. On this Mac their finger is asked for instead (touch.mjs). Nothing on this Mac can press a button on the phone.
 *
 * What stays open, and is not built against: a program with the owner's own rights can write the files a yes is kept in, link a plugin into
 * Tern, or let another device in.
 */

/** Where the daemon listens that the windows and the phone are connected to. */
const DAEMON = process.env.TERN_DAEMON_SOCKET ?? join(HOME, 'Library/Application Support/Tern/daemon.sock');
const PEER = fileURLToPath(new URL('tern-peer.pl', import.meta.url));
/** Throws unless the program that sent the request is the one that answers there: a path can be swapped, a connection cannot. */
const fromSender = async (req, ...more) => {
  const {kind, pid} = await behind(req.socket);
  if (kind !== 'tern') throw new Error('It did not come from Tern');
  return run('/usr/bin/perl', [PEER, DAEMON, pid, ...more], {timeout: 8000, first: true, env: {TERN_PANE: '', TERN_WINDOW_KEY: ''}});
};
/** Whether it is the Tern the owner works in, and not a second one a script started. */
export const fromDaemon = req => fromSender(req).then(() => true, () => false);
/** A page in a browser cannot leave these out, wherever it is shown, and Tern's plugins send none. */
const plain = headers => headers['user-agent'] === 'Tern' && !['accept-encoding', 'accept-language', 'referer', 'cookie', 'sec-fetch-mode', 'sec-fetch-site'].some(name => name in headers);
/** This Mac by its addresses, as somebody who comes back to it over the network. */
const here = () => ['', ...Object.values(networkInterfaces()).flat().map(i => i.address.replace(/%.*$/, ''))];
/**
 * Whether the tap came from another device. `client` is the number Tern gives whoever tapped, `clients` is who is connected: what comes
 * from elsewhere Tern marks itself, after it has checked its key. Of the chain only the last link is what this Mac checked.
 */
export const isAway = ({client, clients, own = here()}) => {
  const {kind, identity} = (Number.isSafeInteger(client) && clients.find(c => c.conn === client)) || {};
  const {method, from = ''} = identity?.hops?.at(-1) ?? {};
  // "relay", "<address>:5000", "[<address>]:5000", or a name with one of these behind it.
  const address = from.replace(/^.*\(|\)$/g, '').replace(/^\[(.*)\](?::\d+)?$/, '$1').replace(/^([^:]*):\d+$/, '$1').replace(/^::ffff:/i, '').replace(/%.*$/, '');
  return kind === 'remote' && Boolean(method) && method !== 'local' && !own.includes(address);
};
/** The same for a request, as far as this Mac can tell. */
export const fromPhone = async (req, client) => {
  if (!plain(req.headers)) return false;
  const folder = await mkdtemp(join(tmpdir(), 'tern-'));
  try {
    const {clients} = JSON.parse(await fromSender(req, folder, ternPath(), 'inspect', '--json'));
    return isAway({client, clients});
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
};

const LASTS = 60_000;
/**
 * A value for one tap on one card as it stands there: asked for at the tap, good once and for a minute, and only over the kind of
 * program that asked. So nothing that was sent before can be sent again as another yes.
 */
export const createOnce = ({now = Date.now} = {}) => {
  const given = new Map();
  return {
    give: ({id, version}, program) => {
      for (const [value, g] of given) if (now() - g.at > LASTS) given.delete(value);
      const value = randomBytes(24).toString('hex');
      given.set(value, {card: `${id}:${version}`, program, at: now()});
      return value;
    },
    take: (value, {id, version}, program) => {
      const g = given.get(value);
      given.delete(value);
      return Boolean(g && g.card === `${id}:${version}` && g.program === program && now() - g.at <= LASTS);
    },
  };
};
