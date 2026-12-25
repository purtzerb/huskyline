# A script an agent runs is in no process list

**Versions:** omp 19.8.9 to 19.8.11. **State:** proven, workaround. It looks intended.

## What you see

An agent runs `bash long-job.sh`. `ps` in another terminal shows no such process, so no other program can tell that it is running.

## Cause

omp has a shell of its own inside its process. It runs `bash some.sh` by itself, without starting `/bin/bash`.

## Workaround

Call the shell by its full path. That starts a real process: `/opt/homebrew/bin/bash long-job.sh`.

Huskyline asks for this form when a release script is called without it (`visibleForm` in `src/release.mjs`), because "one release at a time" rests on the
process list. A command given to `huskyline heavy` is a process of its own already.
