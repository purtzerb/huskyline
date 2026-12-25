![Huskyline. One lead. A whole team pulling. Six huskies on one line pull a sled past a city at night](docs/pictures/huskyline.webp)

# Huskyline

**One lead. A whole team pulling.**

One person, many coding agents, one place to see what they do and what they need from you. It runs on your Mac and nowhere else.

![A lead chat, the agents by project and the Needs page, drawn with made-up data](docs/diagrams/screen.svg)

Think of a sled dog team: the lead chat is the lead dog, and the agents pull on one line behind it. You talk to one **lead chat**. It starts **task chats**, each with its own copies of your code. What only you can decide comes to one
**Needs** page, which also works on your phone. **Routines** look at git, errors and the Mac, and wake the lead when something changed.
**Heavy work** takes turns, so that ten agents do not run ten test suites at once.

```sh
git clone https://github.com/purtzerb/huskyline ~/huskyline
~/huskyline/install.sh
```

The setup asks for your name, your projects and which programs to connect. `~/huskyline/install.sh uninstall` takes it off again.
The command is `huskyline`, and `hl` for short unless you have another program of that name.

## How it fits together

![You answer on the Needs page and talk to the lead; the lead starts task chats, which work in copies of the code and wait for a turn with heavy work; routines wake the lead](docs/diagrams/parts.svg)

A batch of todos goes from your list to your users like this:

![Pick, copy, build, review, approve, release, watch, tidy; findings go from review back to build](docs/diagrams/batch.svg)

More: [how it works](docs/how-it-works.md).

## What you need

| | Needed? | Without it |
|---|---|---|
| macOS | yes | It reads the Keychain, `ps` and `lsof` as macOS has them. |
| Node 22 or newer, git | yes | There are no npm packages to install. |
| [omp](https://omp.sh) | for the lead and task chats | You still get the pages, todo lists, code copies, the queue and your Claude chats. |
| [Tern](https://stencil.so/tern) | to open chats and panes, and to start at login | You open chats yourself and start the server with `huskyline up`. |
| [Claude Code](https://claude.com/claude-code) | no | Its chats are not listed. The map check and reading messages need it too. |

The lead has to be an omp chat today: only omp can take a message while it waits. Claude Code chats are listed, get the start page and
can be messaged.

## What it may do, and what it sends

- The server listens on `127.0.0.1` only and refuses web pages from elsewhere. Any program on your Mac can
  reach it, also one of another user account.
- Huskyline never pushes your code, releases, or writes to anybody. Agents can, with the rights you give them in omp or Claude Code:
  Huskyline adds rules and a few guards, **not a cage**.
- It has no server of its own and collects nothing. What goes out, and to whom, is listed in [safety](docs/safety.md).
- What costs money, needs another program or deletes something is **off** until you turn it on: [settings](docs/settings.md).

## Honest limits

- It was built for one person on one Mac and has been used by one person. Expect rough edges elsewhere.
- Parts of it follow that person's habits: release scripts are recognised as `scripts/release/{ota,deploy,promote,jobs,android}.sh`,
  todo lists have a format of their own, and all words are English.
- The guards catch slips. An agent that wants to get around them can.
- Omp, Tern and Claude Code change often. When one changes how it keeps its chats, the list of chats can be wrong until this is updated.
- The printer part was made for a single model, the Bambu Lab H2D.

## Extras

Six small tools that stand alone, such as a live simulator pane and a skill that records demo videos: [extras](extras/README.md).

## Documentation

New here? [Your first hour](docs/first-hour.md). [docs/index.md](docs/index.md) lists every page with one line on what it answers. Agents working on this repository start with
[AGENTS.md](AGENTS.md).

## Licence

The code is [MIT](LICENSE). There are no bundled packages. omp and Tern are MIT too; Claude Code has its own terms.

The logo and the wide picture are not under that licence. You may use them to refer to this project. They were made with an image generator, and the logo was then redrawn
by hand.
