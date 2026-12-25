# Findings: Tern, omp and macOS

What we ran into while running many agents on one Mac, December 2026: omp 19.8.9 to 19.8.11, Tern 1.0.1 and Node 25.2, unless a page says
otherwise.

**Proven** means seen or measured by us. **From the source** means read in the public code and not run. **Guess** means neither.

| Page | You see | State |
|---|---|---|
| [empty-locale.md](empty-locale.md) | Dates come out as `M11 23, Mon` in commands an agent runs | Proven, one-line workaround, not reported |
| [wait-beside-command.md](wait-beside-command.md) | An agent sits still for up to half an hour although its command has finished | Proven, workaround, not reported |
| [scripts-inside-omp.md](scripts-inside-omp.md) | A script an agent runs doesn't show up in any process list | Proven, workaround |
| [phone-keyboard.md](phone-keyboard.md) | iPhone: the keyboard closes right after a tap into a text field in a browser block | Proven, cause half found, [tern#817](https://github.com/stencil-hq/tern/issues/817) open |
| [phone-rename.md](phone-rename.md) | iPhone: the rename field is hidden under the Dynamic Island | [tern#656](https://github.com/stencil-hq/tern/issues/656) open, workaround |
| [phone-localhost.md](phone-localhost.md) | iPhone: a page on the Mac's localhost returns 403 | Proven, fixed on our side, not reported |
| [phone-plugins.md](phone-plugins.md) | iPhone: a plugin's commands and buttons do nothing; sites ask you to sign in again | Explained, not a bug |
| [server-at-login.md](server-at-login.md) | A program started at login may be unable to read Documents, or stops when the last tab closes | Proven, workaround |
| [fseventsd.md](fseventsd.md) | macOS's `fseventsd` holds tens of gigabytes; restarting it logged everybody out | Proven, cause a guess |
| [leftovers.md](leftovers.md) | Watchman and Gradle hold gigabytes after the work is over | Proven, we clean it up if that option is on |
