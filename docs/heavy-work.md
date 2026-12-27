# Heavy work and the Mac

![Chats hand their work to huskyline heavy, which waits until there is room and then runs it in the caller's own shell](diagrams/queue.svg)

## Taking turns

```sh
huskyline heavy '{"kind":"suite","what":"api tests"}' -- npm test
```

Kinds: `build`, `suite`, `server`, `release`. The command waits for its turn, runs in your own shell with your folder and environment, and ends with the command's own exit code.
`huskyline heavy` alone lists who is waiting and who is running.

- A job starts when what it took in its last five runs fits into the memory, disk and cores that are free. For the disk that is what macOS can free when it is needed, as deleted files stay in Time Machine's hourly snapshots for a day; with less than 12 GB free at the moment nothing begins. How many are already running does not matter. A job that is new
  here is treated as a typical one of its kind; the numbers were found on a Mac with 128 GB and 18 cores, and a smaller Mac gets its share of them.
- A smaller job may pass a larger one that waits, for ten minutes. With nothing else running, a job starts after 15 minutes even if memory looks short, so nothing
  hangs forever.
- A release runs alone: running jobs finish first, nothing new starts, and the line moves on by itself afterward.
- What a job leaves running when it ends (Gradle, Metro, a dev server, test workers, test databases) is stopped too. Gradle, Metro and a dev server stay while something still uses them. It is known by a
  mark in its environment, so nothing of yours is mistaken for it. Simulators stay.
- A place is a small file named for its process. When that process is gone, the place is free. A place held for too long stops counting and is reported.

`huskyline room` says how much fits now and why.

## The Machine page

It looks at processes once a minute, ports and chats every fifth time, and keeps a day of data. It names each group of processes, whose it is (from the chat's id in its
environment, not from the folder) and what is wasted: dev servers nobody is connected to, daemons left by a build, a process that keeps growing. Memory is
`phys_footprint`, which is what Activity Monitor shows; `ps` leaves out what is compressed or swapped.

**It stops only what a finished job left running.** Three features may do more: `watchman`, `daemons` and `fsevents`, each off by default.

## Holding agents to it

With `features.queue`, an agent that starts a whole test suite or a build outside the queue is refused, and told the command to use instead. Single test files are
always fine, except during a release.

## Tests at night

`nightTests` in the settings names a script that runs once a night on a branch, in a copy of its own: `{"repo":"garden","branch":"main","script":"scripts/slow-tests.sh","what":"the slow
tests"}`. The lead hears about it when they are red.

## When `fseventsd` grows

macOS's own service for changed files can grow to tens of gigabytes when many programs follow many files:
[what we measured](findings/fseventsd.md). Huskyline shows it. Restarting it needs `sudo`, and **can log you out and unmount disk images**: read that
page first. With `features.fsevents` Huskyline does it itself, in the queue with nothing else running, and mounts test disks again.
