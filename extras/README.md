# Extras

Small tools that go well with Huskyline. Each stands alone, has its own install steps and licence (MIT), and nothing here is installed by Huskyline's setup.

| Folder | For you when |
|---|---|
| [simdeck/](simdeck/README.md) | You build a React Native app: the live iPhone and Android device in a Tern pane, shared with your agent |
| [demo-video/](demo-video/SKILL.md) | You want to show what changed in a web app: a skill that records a video with captions, rings and a transcript |
| [do-it-in-the-browser/](do-it-in-the-browser/SKILL.md) | An omp agent should do a job on a website for you: a skill with helpers for stubborn fields and for keys that must not end up in the chat |
| [claude-sessions/](claude-sessions/README.md) | You lose track of your Claude Code sessions: one page with all of them and the command that resumes each |
| [runaway-guard/](runaway-guard/README.md) | A process has frozen your Mac before: a script that stops the next one. Read its warning first |
| [approval-timeout/](approval-timeout/README.md) | A question nobody answers holds up omp all night: after five minutes the answer is no |

A skill is a folder with a `SKILL.md`. Link it where your program looks: `ln -s ~/huskyline/extras/demo-video ~/.claude/skills/demo-video`, or
`~/.omp/agent/skills/` for omp.

## Made by others, and worth having

| What | Licence |
|---|---|
| [find-skills](https://github.com/vercel-labs/skills): finds a skill for what you want to do | MIT |
| [orca-cli](https://github.com/stablyai/orca): works with Orca's worktrees and terminals | MIT |
| [Sentry's command line tool](https://github.com/getsentry/cli) and its skill: reads errors | see there |
| [Microsoft's Azure skills](https://github.com/microsoft/azure-skills) | MIT |
