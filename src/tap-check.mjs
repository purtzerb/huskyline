import {randomBytes} from 'node:crypto';
import {realpath} from 'node:fs/promises';
import {run, TERN} from './util.mjs';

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

const programAt = async ({remotePort, localPort}) => {
  const found = await run(LSOF, ['-nP', '-a', `-iTCP:${remotePort}`, '-sTCP:ESTABLISHED', '-Fpn'], {allowFailure: true, timeout: 5000});
  // One block for each program: `p` with its number, then its connections.
  const block = found.split(/^(?=p\d)/m).find(b => names(b).some(n => n.includes(`:${remotePort}->`) && n.endsWith(`:${localPort}`)));
  const pid = block?.match(/^p(\d+)/)?.[1];
  // The first file it runs from is the program.
  return pid && names(await run(LSOF, ['-a', '-p', pid, '-d', 'txt', '-Fn'], {allowFailure: true, timeout: 5000}))[0];
};

const known = new WeakMap();
/** 'tern', 'browser' or 'other', and 'unknown' when macOS did not say. */
export const tapperOf = socket => {
  if (!known.has(socket)) {
    known.set(socket, programAt(socket).then(async path => {
      if (!path) return 'unknown';
      if (path === (await realpath(TAPPER).catch(() => TAPPER))) return 'tern';
      return BROWSER.test(path) ? 'browser' : 'other';
    }).catch(() => 'unknown'));
  }
  return known.get(socket);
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
