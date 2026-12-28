![Huskyline. One lead. A whole team pulling. Six huskies on one line pull a sled past a city at night](docs/pictures/huskyline.webp)

# Huskyline

**One lead. A whole team pulling.**

You talk to one lead chat; it hands the work to many coding agents, each with its own copy of your code. What only you can decide comes to one page, on the Mac and on the phone.
All of it runs on your own Mac, under your own sign-ins, with no server of ours.

**For a Mac.** Windows and Linux: not yet. A trial version for Windows 11, inside Ubuntu (WSL2), is being made. Until then omp and Tern run on Windows without Huskyline.

![The pages Today, Decide and Out on a phone, with made-up projects](docs/pictures/pages.webp)

- **Today:** one screen. What matters now, what needs you, what is new.
- **Decide:** all that waits for your word: questions, approvals, reviews and films. Go, Hold, Talk or No.
- **Chat:** the lead chat itself. Drop or paste a photo, a file or a screenshot.
- **Ideas:** what nobody has decided yet, each a small document with drawings and doubts. Nothing is built before you say "Go".
- **Work:** what is under way (Now), your lists (Todos), what is finished (Done), and what your users got (Out).
- **Subjects:** what goes on for months, each with a page and a talk of its own.

Behind the gear: how the Mac is doing, routines, AI plans, connections, memory, and what each project may do without asking you.

## Install it

You need a Mac with macOS 13 or newer, git (`xcode-select --install`) and Node 22.13 or newer (`brew install node`; [Homebrew](https://brew.sh) first).
[Tern](https://stencil.so/tern) shows the pages, and [omp](https://omp.sh) runs the lead chat and its agents. Install and open both before, if you want more than a look.

```sh
git clone https://github.com/purtzerb/huskyline ~/huskyline
~/huskyline/install.sh
~/.local/bin/huskyline up
```

The setup asks what to call you, where your projects are and which programs to connect. Then **look around with made-up projects**, before there is anything of your own:

```sh
~/.local/bin/huskyline sample                  # two made-up projects take the place of yours
~/.local/bin/huskyline sample '{"off":true}'   # they are gone again
```

To see them, press ⌘K in Tern, type Huskyline and press Return. Without Tern, open the address it prints: that is the plain list of questions in a browser.
Then `~/.local/bin/huskyline leadOpen` opens your own lead chat.

- **Only `huskyline`?** Works once your Terminal looks in `~/.local/bin`. The setup prints the line for that.
- **Let your agent do it all**, from Tern and omp to the first talk about how you want to work: [setup](setup/README.md) has one line to paste.
- **Take it off:** `~/huskyline/install.sh uninstall`. Your settings stay; with `--data` they go to the Trash too. [More](docs/install.md#remove-it).

## Your own version, and updates

Only want to use it? Clone it as above. `git -C ~/huskyline pull && huskyline restart` gets what is new.

Want to change it? Make a fork, and keep it up with this one:

```sh
# once: press Fork on https://github.com/purtzerb/huskyline, then
git clone https://github.com/YOUR-NAME/huskyline ~/huskyline
git -C ~/huskyline remote add original https://github.com/purtzerb/huskyline

# whenever there is something new here
git -C ~/huskyline fetch original
git -C ~/huskyline merge original/main
huskyline restart
git -C ~/huskyline push
```

You have it installed from here already? Then turn that folder into your fork: `git -C ~/huskyline remote rename origin original`, and
`git -C ~/huskyline remote add origin https://github.com/YOUR-NAME/huskyline`, and once `git -C ~/huskyline push -u origin main`.

- Every version here is one commit, with what is new in its message. When the same lines were changed on both sides, git names the files; an agent can help with that.
- Keep changes of your own on small branches. Something others could use? Open a pull request.
- **A fork of a public repository is public.** Your settings, lists and rules are not in it: they are in `~/.config/huskyline`. Keep them there. Put words that must never get out, such as names of customers, into
  `~/.config/huskyline/private-words.txt`; `npm test` fails when one turns up in the code.
- `restart` tries the new version first and keeps the old one running when something is wrong.

## Add your projects

```sh
huskyline projectAdd '{"name":"Garden","folder":"~/Projects/garden"}'
```

The folder is a git repository or holds some. Or tell the lead: "Add my project Garden, it is in ~/Projects/garden." Each project gets a todo list, a sign of its own on every page, and a level: what may go live without asking you. It
starts at "ask first". Which branch is live, its store pages, its errors in Sentry: [settings](docs/settings.md#a-project-areas).

Two people on one project each have their own Huskyline. They share the repository, nothing else: [your first hour](docs/first-hour.md#with-several-people-on-one-project).

## What it needs, and what it costs

| | Needed? | Account | Cost |
|---|---|---|---|
| Huskyline | yes | none | nothing |
| macOS 13, Node 22.13, git | yes | none | nothing. There are no npm packages to install |
| [Tern](https://stencil.so/tern) | for the pages, and to start at login | none | nothing |
| [omp](https://omp.sh) | for the lead and its agents | none | nothing |
| A plan or key for one AI model | for the lead and its agents | with its maker | about 20 dollars a month to begin, 100 to 200 for many agents at once: [prices](setup/README.md#what-it-costs) |
| GitHub | only for a fork, or if your code is there | yours | nothing |
| [Claude Code](https://claude.com/claude-code) | no. Its chats are then not listed, and the map check, the memory and sorting messages do not work | with Anthropic | its plan |
| Slack, Google, Sentry, PostHog, 1Password | no | yours, one at a time | theirs |

**Never share a sign-in.** Each person uses their own plan, keys and accounts. Agents use a plan up faster than you do by hand. The parts that spend by themselves are off, and each has a limit in dollars.

The setup itself takes seconds. A new Mac needs an hour or two for Apple's tools, Homebrew, Node and your sign-ins.

## What it may do on your computer

**In short: it runs as you.** Whatever you can read, change, delete or send on this Mac, its agents could too. There is no cage around them, only rules, questions and a few guards that catch slips.

**From the start, by itself:**

- A small server runs on your Mac, day and night if you connect Tern. It listens on `127.0.0.1` only and has **no password**: every program on this Mac can use it, also one of another user. Web pages cannot.
- It reads the chats of omp and Claude Code on this Mac, all of them, to list them and to see who works on what.
- It reads your projects, fetches from their `origin` and makes copies of the code with branches of their own. Your own folder is left as it is.
- Once a minute it looks at which programs run and how much memory and disk they take.
- It writes to `~/.config/huskyline`, `~/.local/state/huskyline`, `~/.cache/huskyline-tasks` and `~/.local/bin`, and keeps sign-ins in the macOS Keychain.
- If you say yes in the setup: small files in `~/.omp`, three hooks in `~/.claude/settings.json`, two plugins in Tern. Your chats then get a start page and can be written to.

**When you or your lead start work:** agents run commands, change files in their copies, install packages, and use the internet and any sign-in they find on this Mac. What they read goes to the maker of the model they run on.
Whether they ask you before a command is a setting of omp and Claude Code, not of Huskyline. omp asks nothing by default: [turn that on first](setup/steps.md#guards).

**Only after you switch it on:** reading mail, Slack and calendars, a memory of people and decisions, cleaning up old copies and build output, ending programs agents left running, tests on another machine over ssh, changes to a database.

**It does not** use `sudo`, unless you set up the one part that says so. It does not push, release, buy or write to people by itself, and it sends nothing to the people who make Huskyline: there is no counter and no server.
But an agent with your rights can do these things. `huskyline trustSetup` puts a check in front of every push that holds them to what you allowed. Whoever wants to get around it can.

**So:** use accounts and keys that cannot do what must never happen. Have a backup. Do not use it on a Mac you share. Ask your company before you connect its code, mail or data. What is sent where, in full: [safety](docs/safety.md).

## How it fits together

![You answer on the Decide page and talk to the lead; the lead starts task chats, which work in copies of the code and wait for a turn with heavy work; routines wake the lead](docs/diagrams/parts.svg)

A batch of todos goes from your list to your users like this:

![Pick, copy, build, review, approve, release, watch, tidy; findings go from review back to build](docs/diagrams/batch.svg)

More: [how it works](docs/how-it-works.md).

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
