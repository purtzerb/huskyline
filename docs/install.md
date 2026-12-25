# Install, update, take off

## Before

macOS, git and Node 22 or newer (`brew install node`). For the lead chat also omp; for panes and starting at login also Tern.

## Install

```sh
git clone https://github.com/purtzerb/huskyline ~/huskyline
~/huskyline/install.sh
```

It asks four things: what chats should call you, which folder holds your projects, the projects themselves, and which programs to connect.
Without questions: `install.sh --yes --name Kim --project "Garden=~/Projects/garden" --hooks omp,claude,tern`.

![The code is public; your settings, data, sign-ins and code copies are in four places of your own](diagrams/folders.svg)

What it changes:

| What | When |
|---|---|
| `~/.config/huskyline`: settings, rules, map, todo lists, as a git repository without a remote | always |
| `~/.local/bin/huskyline`: the command | always |
| `~/.local/bin/hl`: the same, shorter | no other program is called `hl` (a log viewer from Homebrew is) |
| `~/.omp/agent/extensions/huskyline-*.ts`: one line each, pointing here | you connect omp |
| Three entries under `hooks` in `~/.claude/settings.json` | you connect Claude Code |
| Two plugins linked in Tern | you connect Tern |

It uses no `sudo`, installs no package and starts nothing at login, except through Tern when you connect it. A file of the same name that is
not from here is left alone, and the setup says so.

Then:

```sh
huskyline up          # starts the server and prints its address
huskyline leadOpen    # opens the lead chat in Tern
huskyline health      # says what is wrong, if anything
```

On the phone: Tern's app, a browser block at `127.0.0.1:4727/needs`. Tern carries it to your Mac; nothing is opened to the network.

## Update

```sh
git -C ~/huskyline pull && huskyline restart
```

Your folder is never touched by it.

## Take it off

```sh
~/huskyline/install.sh uninstall          # the command, extensions, hooks, plugins and server
~/huskyline/install.sh uninstall --data   # settings, data and the sign-ins in the Keychain as well
```

Settings and data go to the Trash, so a mistake can be undone. A file you changed since stays and is named. Code copies of batches
(`~/.cache/huskyline-tasks`) stay too, as they can hold work that is nowhere else. Delete the folder of the repository last.
