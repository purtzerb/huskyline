# Claude sessions

One page, `~/Documents/Claude Sessions.md`, with every Claude Code session on this Mac: those that run now first, then the others by folder. Each has
its title, when it was last used, the branch, your last prompt and **the command that resumes it**. Claude's own `/resume` shows one folder at a time.

It needs Python 3, which comes with Apple's command line tools. It changes nothing of Claude's unless you archive something.

```sh
python3 claude-sessions.py                  # writes the page
python3 claude-sessions.py --list-stale     # sessions nobody used for a week, but never the newest of a folder
python3 claude-sessions.py --archive <id>   # out of /resume, into ~/.claude/session-archive
python3 claude-sessions.py --restore <id>   # and back
```

## Kept up to date by itself

Add this for `SessionStart`, `Stop` and `SessionEnd` under `hooks` in `~/.claude/settings.json`, with your own path:

```json
[{"hooks": [{"type": "command", "timeout": 5, "command": "(/usr/bin/python3 /path/to/claude-sessions.py </dev/null >/dev/null 2>&1 &) ; exit 0"}]}]
```

Only transcripts that changed are read again, so it takes moments after the first time.

## Good to know

- The page and its cache (`~/.cache/claude-sessions`) hold what you wrote to Claude. Only your user can read them. `~/Documents` may be synced to iCloud:
  change `OUT` at the top of the file when it should not be.
- Sessions of `claude -p` and the Agent SDK are left out. `CLAUDE_SESSIONS_SKIP=~/bots:~/other` leaves out more folders.
- In very long transcripts only the beginning and the end are read, so the number of prompts then has a `+`.
- It follows how Claude Code keeps its files today. That is not documented and may change.

To take it off: remove the hooks, the page and `~/.cache/claude-sessions`.

[MIT](LICENSE)
