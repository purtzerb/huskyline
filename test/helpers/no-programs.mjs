// Loaded before the real server in a test. It then starts with all it does on the owner's Mac, but every program it calls fails
// and nothing leaves the Mac: no Watchman is shut down, no agent started and nobody told.
import child from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';

// The server starts nearly all of them through a program of its own.
if (/\/src\/(?:server|starter)\.mjs$/.test(process.argv[1])) {
  const {spawn, execFile} = child;
  child.spawn = (program, args, options) => spawn('/usr/bin/false', [], options);
  child.execFile = (program, args, ...rest) => execFile('/usr/bin/false', [], ...rest);
  syncBuiltinESMExports();
  globalThis.fetch = async () => {
    throw new Error('A test server asks nobody');
  };
}
