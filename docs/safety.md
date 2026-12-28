# Safety

## The server

- It listens on `127.0.0.1:4737`, never on the network.
- It refuses requests whose `Host` is not this computer or whose `Origin` is another page, so a web page you visit cannot use it.
- **It has no password.** Any program on this Mac can call it, **even one from another user account**: it can read your chats and lists, and start agents.
  Do not use it on a Mac you share with people you do not trust.
- Answers on the Decide page and changes to routines also need a key that is in the page. That stops mistakes, not a program that reads the page first.

- The Chat page speaks for you, so what is written there is taken only from Tern itself. Words there are never a yes to a release; "stop" takes back every yes. A yes is typed in omp, or tapped on its card if you [allowed that](settings.md#a-yes-on-the-page).

## What agents may do

Huskyline starts omp and Claude Code with your normal settings. What they may run, write and send is decided there, not here. Huskyline adds:

- rules in every brief: no push, merge or release
- a second release is refused while one runs (for release scripts it recognises)
- approvals that name the exact commit, and that no message between chats can give

None of this stops an agent that ignores it. Give agents accounts that cannot do what must never happen.

## What is sent where

Huskyline has no server of its own. Out of the box it only talks to the `origin` of your repositories (`git fetch`) and looks up the address of github.com to see
whether you are online. Your agents talk to the makers of their models, as they do without Huskyline.

| When | Who gets what |
|---|---|
| Your chat sends a message to a Claude chat (`huskyline tell`) | Anthropic: the message, through a small Claude that passes it on |
| You write on the Chat page, or add a photo or file there | The maker of the model your lead chat uses, as when you type in omp. The file itself is kept on this Mac, in `~/.local/state/huskyline` |
| `features.map` | Anthropic: the project map and copies of committed files that changed. Files that look as if they hold a secret are held back |
| `sync.sources` | Google and Slack: read-only requests. Anthropic: the messages, except those that look private, to be sorted |
| `sentry`, `watch` | Sentry, Vercel, PostHog, Slack: read-only requests |
| `features.gemini` | Google: the task and the code in that one folder |
| `features.memory` | Google, Slack: read-only requests. Anthropic: messages, meeting notes, reports and what you wrote to chats of your projects, without keys, codes and anything about health |
| `googleAdmin` | Google: reads users and groups of that domain; changes groups only when told to, each noted with its way back |
| `features.printer` | Anthropic: camera pictures of the plate |
| `features.releaseNotes` | Anthropic: the messages of commits that went live or wait to |
| `offers` of a project | Anthropic: the files and public pages you named there |
| `features.data` | Your own MongoDB only |

## Keys

- Sign-ins are in the macOS Keychain, in no file. Google and Slack are asked only for read access, and a token that could do more is refused. The one
  exception is `googleAdmin.account`, which may also change groups of its domain.
- The production database login is locked with a key of the Secure Enclave: each use asks for Touch ID or your password.
- Chat text is masked before it is shown: what looks like a password, key or token becomes dots. A secret of an unusual shape gets through.

## What it deletes

Its own copies of what it showed you, after 30 days. Nothing of yours, unless `features.cleanup` is on. Then a code copy is removed only when its work is on the live branch, nothing is unsaved, no program is in it and it has been idle.
What was removed is noted with branch and commit, so `git worktree add` brings it back. With `tidyBuilds` or `tidyTemp` named in the settings too, it also removes packages, build output and what tests left. `workDisk` moves folders of agents to a volume of their own, only when you name it and say so.

## Sharing a copy of your own

Your settings are outside the repository. Put words that must never get into it, such as names of customers, into
`~/.config/huskyline/private-words.txt`, one per line. `npm test` fails when one turns up. It cannot know a word that is not on the list.
