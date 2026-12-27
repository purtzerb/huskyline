![Huskyline. One lead. A whole team pulling. Six huskies on one line pull a sled past a city at night](docs/pictures/huskyline.webp)

# Huskyline

**One lead. A whole team pulling.**

**For a Mac.** Windows and Linux: not yet. A trial version for Windows 11, inside Ubuntu (WSL2), is being made. Until then omp and Tern run on Windows without Huskyline.

One person, many coding agents, one place to see what they do and what they need from you. It runs on your Mac and nowhere else.

![A lead chat, the agents by project and the Needs page, drawn with made-up data](docs/diagrams/screen.svg)

Think of a sled dog team: the lead chat is the lead dog, and the agents pull on one line behind it. You talk to one **lead chat**. It starts **task chats**, each with its own copies of your code. What only you can decide comes to one
**Needs** page, which also works on your phone.

- **Chat:** the lead chat inside Huskyline, on the Mac and the phone, with photos and files.
- **Requests:** everything you asked for, in your order, with how far along each one is and its result.
- **Ideas:** what nobody has decided yet, yours and the lead's, each a small document with drawings and doubts. Nothing is built before you say "Go".
- **Subjects:** what goes on for months, each with a talk of its own. Requests, questions, releases and pictures have one too.
- **Work and Agents:** who is working on what right now, what waits, and what got finished today.
- **Releases:** what your users already have, what is on its way, and what changed.
- **Permissions:** for each project, what may go live without asking you. It starts at "ask first". One command, `huskyline trustSetup`, puts a check in front of every push that holds agents to it.
- **Heavy work takes turns**, so that ten agents do not run ten test suites at once.
- **Routines** look at git, errors and the Mac, and wake the lead when something changed.
- **Memory**, if you want one: who people are, what was decided and promised, each fact with its source.
- **Connections:** mail, calendar, Slack and your chats, one at a time. Nothing is read until you switch it on.

![The Ideas, Requests and Releases pages on a phone, with made-up projects](docs/pictures/pages.webp)

```sh
git clone https://github.com/purtzerb/huskyline ~/huskyline
~/huskyline/install.sh
```

**Or let your agent do it all**, from Tern and omp to the first talk about how you want to work: [setup](setup/README.md) has one line to paste.

The setup asks what to call you, where your projects are and which programs to connect. `~/huskyline/install.sh uninstall` removes it again.
The command is `huskyline`, and `hl` for short unless you have another program of that name.

## How it fits together

![You answer on the Needs page and talk to the lead; the lead starts task chats, which work in copies of the code and wait for a turn with heavy work; routines wake the lead](docs/diagrams/parts.svg)

A batch of todos goes from your list to your users like this:

![Pick, copy, build, review, approve, release, watch, tidy; findings go from review back to build](docs/diagrams/batch.svg)

More: [how it works](docs/how-it-works.md).

## What you need

| | Needed? | Without it |
|---|---|---|
| A Mac with macOS 13 or newer | yes | It does not run on Windows or Linux: it reads the Keychain, `ps` and `lsof` as macOS provides them, and the setup stops there. |
| Node 22.13 or newer, git | yes | There are no npm packages to install. |
| [omp](https://omp.sh) | for the lead and task chats | You still get the pages, todo lists, code copies, the queue and your Claude chats. |
| [Tern](https://stencil.so/tern) | to open chats and panes, and to start at login | You open chats yourself and start the server with `huskyline up`. |
| A plan or key for one AI model, signed in to omp | for the lead and task chats | [What it costs](setup/README.md#what-it-costs): one is enough to begin. |
| [Claude Code](https://claude.com/claude-code) | no | Its chats are not listed. The map check and reading messages need it too. |

**How long it takes.** Measured on December 27, 2026, on one fast Mac (M5 Max) with a fast line: loading omp and Tern took under half a minute, installing and starting Huskyline 2 seconds, the lead's first answer 10 seconds.
Not measured is what a new Mac needs before: Apple's command line tools, Homebrew, Node, and your own sign-ins. Those take most of the time.

The lead has to be an omp chat today: only omp can take a message while it waits. Claude Code chats are listed, get the start page and
can be messaged.

## What it may do, and what it sends

- The server listens on `127.0.0.1` only and refuses web pages from elsewhere. Any program on your Mac can
  reach it, even one from another user account.
- Huskyline never pushes your code, releases, or messages anybody. Agents can, with the rights you give them in omp or Claude Code:
  Huskyline adds rules and a few guards, **not a cage**.
- It has no server of its own and collects nothing. What goes out, and to whom, is listed in [safety](docs/safety.md).
- What costs money, needs another program, or deletes or moves something is **off** until you turn it on: [settings](docs/settings.md).

## Honest limits

- It was built for one person on one Mac and has been used by one person. Expect rough edges elsewhere.
- Parts of it follow that person's habits: release scripts are recognized as `scripts/release/{ota,deploy,promote,jobs,android}.sh`,
  todo lists have a format of their own, and all text is in English.
- The guards catch slips. An agent that wants to get around them can.
- Omp, Tern and Claude Code change often. When one changes how it keeps its chats, the list of chats can be wrong until Huskyline is updated.
- The printer part was made for a single model, the Bambu Lab H2D.

## Try it and tell us

- Want to try it without touching the setup you already have? [Use a second user account on your Mac](docs/install.md#try-it-beside-what-you-have).
- Something broke, or was hard to understand? [Report it](https://github.com/purtzerb/huskyline/issues/new/choose). You need a free GitHub account for it. The form is short, and it is public: leave out names, messages, keys and logs of your chats.
- What changed lately: [What is new](CHANGELOG.md).

## Extras

Six small tools that stand alone, such as a live simulator pane and a skill that records demo videos: [extras](extras/README.md).

## Documentation

New here? [Your first hour](docs/first-hour.md). [docs/index.md](docs/index.md) lists every page with one line on what it answers. Agents working on this repository start with
[AGENTS.md](AGENTS.md).

## License

The code is [MIT](LICENSE). There are no bundled packages. omp and Tern are MIT too; Claude Code has its own terms.

The logo (also as `tern/icons/husky.svg`) and the wide picture are not under that license. You may use them to refer to this project. They were made with an image generator, and the logo was then redrawn
by hand.
