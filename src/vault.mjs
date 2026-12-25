import {execFile} from 'node:child_process';

const NOT_THERE = 44;

/** What `security` is told goes in through stdin: arguments can be seen by every program on this Mac. */
const security = (args, input = '') =>
  new Promise(done => {
    const child = execFile('/usr/bin/security', args, {timeout: 30_000}, (error, stdout) => done({code: error ? error.code ?? 1 : 0, stdout}));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });

/**
 * The macOS Keychain, one item per data folder, so a copy of Huskyline with a folder of its own never sees the owner's sign-ins.
 * What `security` says is never passed on, as it could repeat what it was given.
 */
export const keychainOf = service => {
  const vault = {
    read: async folder => {
      const {code, stdout} = await security(['find-generic-password', '-s', service, '-a', folder, '-w']);
      if (code === NOT_THERE) return null;
      if (code) throw new Error('The Keychain could not be read. Is this Mac unlocked?');
      try {
        return JSON.parse(stdout);
      } catch {
        // What went wrong would repeat a part of it.
        throw new Error(`The sign-ins in the Keychain are damaged. Delete the item "${service}" in Keychain Access and connect again.`);
      }
    },
    write: async (folder, value) => {
      const text = JSON.stringify(value);
      const {code} = await security(['-i'], `add-generic-password -U -s "${service}" -a "${folder}" -X ${Buffer.from(text).toString('hex')}\n`);
      if (code || JSON.stringify(await vault.read(folder)) !== text) throw new Error('The sign-in could not be kept in the Keychain. Nothing changed that you can rely on: try again.');
    },
  };
  return vault;
};

export const keychain = keychainOf('Huskyline sign-ins');
