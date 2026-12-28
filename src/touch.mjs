import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {cardText} from './trust.mjs';
import {APP_NAME} from './util.mjs';

const HELPER = fileURLToPath(new URL('approve.swift', import.meta.url));
/** How long the sheet may stand there. */
export const SHEET = 90_000;

const helper = (ask, timeout) => new Promise(done => {
  const child = execFile('/usr/bin/swift', [HELPER], {timeout}, (error, stdout) => done({code: error ? error.code ?? 1 : 0, text: stdout}));
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(ask));
});

export const enclave = {
  make: async () => {
    const {code, text} = await helper({op: 'make'}, 30_000);
    if (code) throw new Error('This Mac could not make a key for approvals');
    return JSON.parse(text);
  },
  sign: async (key, text) => {
    const answer = await helper({op: 'sign', key, text}, SHEET);
    return answer.code ? null : answer.text;
  },
  /** Whether it signs nothing when nobody is there to approve. */
  staysShut: async (key, text) => (await helper({op: 'probe', key, text}, 30_000)).code === 3,
};

/** Whether they confirmed on this Mac's own screen that this may happen from now on. */
export const createFinger = ({trust, lock = enclave}) => async what => {
  const {key} = await trust.useKey(lock.make);
  return Boolean(await lock.sign(key, cardText({project: `what ${APP_NAME} may do`, what})));
};

/** Asks on this Mac's own screen for one card. True when it was confirmed there and is kept. */
export const createTouch = ({trust, lock = enclave}) => async item => {
  const card = await trust.cardFor(item);
  if (!card) return false;
  const {key} = await trust.useKey(lock.make);
  const once = {...card, number: randomBytes(8).toString('hex')};
  const signature = await lock.sign(key, cardText(once));
  if (!signature) return false;
  await trust.keepTouched({...once, signature});
  return true;
};
