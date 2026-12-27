// Loaded before the real server in a test: git, ps and the made-up programs of the test run, every other program fails, and
// nothing leaves the Mac.
import child from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {basename} from 'node:path';

const {spawn, execFile} = child;
const allowed = program => ['git', 'ps'].includes(basename(program)) || program === process.env.HUSKYLINE_TERN || program === process.execPath;
child.spawn = (program, args, options) => (allowed(program) ? spawn(program, args, options) : spawn('/usr/bin/false', [], options));
child.execFile = (program, args, ...rest) => (allowed(program) ? execFile(program, args, ...rest) : execFile('/usr/bin/false', [], ...rest));
syncBuiltinESMExports();
globalThis.fetch = async () => {
  throw new Error('A test server asks nobody');
};
