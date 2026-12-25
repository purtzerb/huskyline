# A server that starts at login and can read Documents

**Versions:** Tern 1.0.1, macOS. **State:** proven, in use here.

## What you see

A small server started by `launchd` cannot read `~/Documents`. Started from Tern's own background program, it can, but that program ends a minute after the last tab
has closed, and what the plugin watches ends with it.

## What works

A Tern plugin with only a host half (`tern-server/`):

- Every half minute it runs `service.mjs ensure`, which starts the server when nothing answers, and waits longer after each crash.
- It keeps one listener open on Tern's events (`tern events`). Listening counts as being attached, so the background program stays.
- `hold.sh` ends that listener when the plugin goes away, because a background program that replaces itself drops the plugin without telling it.

In Tern's Settings, Sessions, Daemon, turn on **Start at login**, or nothing starts until Tern is opened.
