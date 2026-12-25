# Runaway guard

A script that looks every ten seconds and stops what would take the Mac down with it:

- a process with more than 300 children (a test runner that starts itself, a loop in a hook): it and its children
- a process that uses 40 GB of memory or more
- more than 60 GB of swap: only a notification

**It ends programs without asking, and unsaved work in them is lost.** Try it for a few days with `DRY=1` first. It then only says what it would stop.

```sh
./install.sh --dry     # only says what it would do
./install.sh           # for real
./install.sh uninstall
```

It puts `runaway-guard.sh` into `~/.local/bin` and `local.runaway-guard.plist` into `~/Library/LaunchAgents`. No `sudo`. What it did is in
`~/Library/Logs/runaway-guard.log`.

## Set the limits for your Mac first

They fit a Mac with 128 GB. A good memory limit is about a third of yours: `MAX_GB=20 ./install.sh`. Do you run something that is meant to be large, such as a local
model? Name it: `KEEP='ollama|LM Studio' ./install.sh`. Virtual machines (Docker, Colima, Android's emulator, Parallels, VMware) are left alone whatever their size. `MAX_CHILDREN` and `SWAP_WARN_GB` work the same way.

It never touches macOS itself (`kernel_task`, `WindowServer`, Finder and the like) nor anything that belongs to root. What it could not stop is logged once
an hour.

[MIT](LICENSE)
