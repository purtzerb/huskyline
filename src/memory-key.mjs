import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {DATA_DIR, SETTINGS} from './util.mjs';

/**
 * Private facts are written encrypted, with a key that only the Mac's keychain holds: a copy of the file, a backup of it or
 * a stolen disk gives nothing. It does not protect from a program that runs as the owner, which can ask the keychain as well.
 */
const NAME = ['-s', 'huskyline-memory', '-a', SETTINGS.memory?.keyAccount ?? DATA_DIR];

/** Passed on its input where it holds the key: arguments can be seen by every program. */
const security = (args, input) => new Promise((done, fail) => {
  const child = spawn('/usr/bin/security', args, {stdio: ['pipe', 'pipe', 'ignore']});
  const late = setTimeout(() => child.kill(), 10_000);
  let said = '';
  child.stdout.on('data', d => (said += d));
  child.on('error', fail);
  child.on('close', code => {
    clearTimeout(late);
    done({code, said: said.trim()});
  });
  // It may be done before it has read its input, which is no fault.
  child.stdin.on('error', () => {});
  child.stdin.end(input ?? '');
});

const NOT_THERE = 44;
/** `isNew`: nothing was encrypted yet. Only then a key is made, as a second one would hide what the first one locked. */
export const keychainKey = async ({isNew}) => {
  const found = await security(['find-generic-password', ...NAME, '-w']);
  if (found.code === 0 && /^[0-9a-f]{64}$/.test(found.said)) return Buffer.from(found.said, 'hex');
  if (found.code !== NOT_THERE || !isNew) throw new Error('The key for private facts could not be read from the keychain ("huskyline-memory"). Nothing private was read or written.');
  const key = randomBytes(32);
  await security(['-i'], `add-generic-password ${NAME.map(n => `"${n}"`).join(' ')} -w ${key.toString('hex')}\n`);
  const kept = await security(['find-generic-password', ...NAME, '-w']);
  if (kept.said !== key.toString('hex')) throw new Error('The key for private facts could not be kept in the keychain');
  return key;
};

/** `about` ties the words to their fact, so that nothing can be moved from one to another. */
export const seal = (key, about, value) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(about));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
};
export const unseal = (key, about, sealed) => {
  const bytes = Buffer.from(sealed);
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)).setAAD(Buffer.from(about)).setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
};
