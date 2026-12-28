import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

/** The number Tern gives Kim's phone here. */
export const PHONE = 7;
/**
 * This test in place of Tern's daemon: it holds the socket and sends the requests, and a program in place of `tern` says that the phone is
 * connected. The server finds out for itself whether a tap was made there. Gives the server's environment and settings for it.
 */
export const withPhone = async t => {
  // The path of a socket has to be short.
  const dir = mkdtempSync(join(tmpdir(), 'ph-'));
  const daemon = createServer({allowHalfOpen: true}, c => c.on('error', () => {}).on('data', () => c.end('yes')));
  await new Promise(done => daemon.listen(join(dir, 'd'), done));
  t.after(() => {
    daemon.close();
    rmSync(dir, {recursive: true, force: true});
  });
  const clients = [{conn: 1, kind: 'window', identity: {hops: [{method: 'local', from: ''}]}}, {conn: PHONE, kind: 'remote', identity: {hops: [{method: 'ssh-key', principal: 'SHA256:kim tern@phone', from: 'relay'}]}}];
  writeFileSync(join(dir, 'tern'), `#!/usr/bin/perl
use Socket;
exit 1 unless "@ARGV" eq 'inspect --json';
socket(my $s, PF_UNIX, SOCK_STREAM, 0); connect($s, pack_sockaddr_un($ENV{TERN_DAEMON_SOCKET})) or exit 1;
syswrite($s, 'who'); sysread($s, my $heard, 9);
print '${JSON.stringify({clients})}';
`);
  chmodSync(join(dir, 'tern'), 0o755);
  return {env: {HUSKYLINE_TERN: join(dir, 'tern'), TERN_DAEMON_SOCKET: join(dir, 'd')}, phones: ['SHA256:kim']};
};
