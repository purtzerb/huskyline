/**
 * Imported before anything else by the programs others start as `node …`: Tern's plugins, omp and chats take whichever
 * `node` they find first, and on many Macs an old one lies in front of the new. An old one hands over to one that is new enough.
 */
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  const NEW_ENOUGH = 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || (a == 22 && b >= 13) ? 0 : 1)';
  let known;
  try {
    // The one it was set up with stands in the command.
    known = /^exec '([^']+)'/m.exec(readFileSync(join(homedir(), '.local/bin/huskyline'), 'utf8'))?.[1];
  } catch {}
  const folders = [join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH ?? '').split(':')];
  const node = [...new Set([known, ...folders.map(f => join(f, 'node'))])].find(path => path && spawnSync(path, ['-e', NEW_ENOUGH]).status === 0);
  if (!node) {
    console.error(`This is Node ${process.versions.node}, and 22.13 or newer is needed: brew install node`);
    process.exit(1);
  }
  process.exit(spawnSync(node, process.argv.slice(1), {stdio: 'inherit'}).status ?? 1);
}
