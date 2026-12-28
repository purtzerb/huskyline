# Asks Tern something and makes sure who answers. The kernel says which program is at the other end of a connection, and that end
# cannot be swapped any more, as a path can. Usage: tern-peer.pl <socket> <pid of the daemon> [<empty folder> <command...>]
# Ends with 4 when somebody else holds the socket. The command reaches the daemon through here, over that one connection.
use strict;
use warnings;
use Errno;
use IO::Select;
use Socket;

my ($daemon, $pid, $folder, @command) = @ARGV;
my $child;
$SIG{ALRM} = sub { kill 'KILL', $child if $child; exit 5 };
$SIG{PIPE} = 'IGNORE';
alarm 5;

# SOL_LOCAL and LOCAL_PEERPID
sub peer { my $is = getsockopt($_[0], 0, 2); return defined $is ? unpack('i', $is) : 0 }

socket(my $up, PF_UNIX, SOCK_STREAM, 0) or exit 3;
connect($up, pack_sockaddr_un($daemon)) or exit 3;
exit 4 if peer($up) != $pid;
exit 0 if !@command;

socket(my $door, PF_UNIX, SOCK_STREAM, 0) or exit 3;
bind($door, pack_sockaddr_un("$folder/s")) or exit 3;
listen($door, 8) or exit 3;
$child = fork // exit 3;
if (!$child) {
  $ENV{TERN_DAEMON_SOCKET} = "$folder/s";
  exec { $command[0] } @command or exit 3;
}
# Whoever else knocks is sent away.
my $down;
do { accept($down, $door) or exit 3 } until peer($down) == $child;
my $open = IO::Select->new($up, $down);
while ($open->count) {
  for my $from ($open->can_read) {
    my $read = sysread($from, my $data, 65536);
    next if !defined $read && $!{EINTR};
    my $to = $from == $up ? $down : $up;
    if (!$read) {
      # This side has said all it has to say. The other may still answer.
      $open->remove($from);
      shutdown($to, 1);
      next;
    }
    for (my $at = 0; $at < $read;) {
      my $sent = syswrite($to, $data, $read - $at, $at) // last;
      $at += $sent;
    }
  }
}
waitpid($child, 0);
exit($? >> 8);
