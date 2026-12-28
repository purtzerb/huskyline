// Loaded into a server of a test: a clipboard with a made-up picture, so that nobody's own is read.
import {Buffer} from 'node:buffer';
import child from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const real = child.execFile;
child.execFile = (command, args, options, done) => {
  if (command !== '/usr/bin/osascript' || !args.some(a => a.includes?.('generalPasteboard'))) return real(command, args, options, done);
  writeFileSync(args.at(-1), PNG);
  setImmediate(done, null, 'yes\n', '');
};
syncBuiltinESMExports();
