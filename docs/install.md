# Install, update, remove

## Before

macOS, git (`xcode-select --install`) and Node 22.13 or newer (`brew install node`; [Homebrew](https://brew.sh) first, if you have no `brew`). Not Windows, not Linux. For the lead chat, also omp; for panes and starting at login, also Tern.

## Install

```sh
git clone https://github.com/purtzerb/huskyline ~/huskyline
~/huskyline/install.sh
```

It asks four things: what chats should call you, which folder holds your projects, the projects themselves, and which programs to connect.
Without questions, for a project whose folder is there: `~/huskyline/install.sh --yes --name Kim --project "Garden=~/Projects/garden" --hooks omp,claude,tern`.

![The code is public; your settings, data, sign-ins and code copies are in four places of your own](diagrams/folders.svg)

What it changes:

| What | When |
|---|---|
| `~/.config/huskyline`: settings, rules, map, todo lists, as a git repository without a remote | always |
| `~/.local/bin/huskyline`: the command | always |
| `~/.local/bin/hl`: the same, shorter | no other program is called `hl` (a log viewer from Homebrew uses that name) |
| `~/.omp/agent/extensions/huskyline-*.ts`: one line each, pointing here | you connect omp |
| Three entries under `hooks` in `~/.claude/settings.json` | you connect Claude Code |
| Two plugins linked in Tern | you connect Tern |

It uses no `sudo`, installs no package and starts nothing at login, except through Tern when you connect it. A file of the same name that is
not from here is left alone, and the setup says so.

`command not found: huskyline`? Your Terminal does not look in `~/.local/bin` yet. Run this once, then open a new window: `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`

Then, with Tern open:

```sh
huskyline up          # starts the server and prints its address
huskyline leadOpen    # opens the lead chat in Tern
huskyline health      # says what is wrong, if anything
```

The pages: in Tern press ⌘K, type Huskyline and press Return.

Nothing of your own there yet? `huskyline sample` fills them with two made-up projects, from a folder of their own (`~/.local/state/huskyline/sample`). `huskyline sample '{"off":true}'` deletes it and brings yours back. It works only while you have nothing on your lists.

On the phone: pair Tern's app with **Connect from mobile…** in Tern on the Mac, then open the tab with the Huskyline pane. A browser block at `127.0.0.1:4737/needs` shows your questions alone. Tern carries both to your Mac.

## Try it beside what you have

A second user account keeps everything apart: macOS does not let one user change the files of another. Huskyline then has its own settings, chats, Keychain and Tern, and you try it the way a new person would.

1. System Settings, Users & Groups, Add User: a **Standard** account, such as "Huskyline test". Switch to it from the menu bar; your own account keeps running.
2. In the new account, open Terminal and follow [setup](../setup/README.md).
3. Done? Switch back and delete the account in Users & Groups, with its home folder.

Programs in one account can still reach a server that runs in another, because both are on the same Mac ([safety](safety.md)). So only one account can run Huskyline at a time; `huskyline up` in a
second one says so and starts nothing. If your own account runs Huskyline already, stop it there first (`huskyline serviceOff`, then `~/huskyline/install.sh uninstall`; settings and data stay).

## Update

```sh
git -C ~/huskyline pull && huskyline restart
```

In a fork: [your own version, and updates](../README.md#your-own-version-and-updates). Your settings, lists and chats are not touched by it. `restart` tries the new version first and keeps the old one running when something is wrong; it also connects what is new for omp and Claude Code, if you connected them. **From the first version (December 25, 2026):** the port has changed, so follow the order in [What is new](../CHANGELOG.md) this one time.

## Remove it

```sh
~/huskyline/install.sh uninstall          # the command, extensions, hooks, plugins and server
~/huskyline/install.sh uninstall --data   # settings, data and the sign-ins in the Keychain as well
```

Settings and data go to the Trash, so a mistake can be undone. A file you changed since then stays and is listed. Code copies of batches
(`~/.cache/huskyline-tasks`) stay too, as they can hold work that is nowhere else. Delete the repository folder last.
