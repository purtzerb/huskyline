# Your first hour

For somebody who works on the same projects as a person who already uses Huskyline. You set up your own; nothing of theirs comes along, and nothing of yours goes to them.

**The easy way:** let your agent do it. [setup](../setup/README.md) has one line to paste. This page is for doing it by hand.

## What you need (15 minutes)

| | Why |
|---|---|
| A Mac, git, Node 22.13 or newer | `brew install node` |
| [omp](https://omp.sh) or [Claude Code](https://claude.com/claude-code) | The lead chat needs omp. With Claude Code alone you get the pages, todo lists, code copies and the queue |
| [Tern](https://stencil.so/tern) | Panes, chats that open by themselves, the server at login, and your phone |
| **A plan of your own** for the model you use | Plans are for one person. Do not share a sign-in |
| **Keys and sign-ins of your own** for GitHub, databases, Slack and the rest | So that everybody sees who did what, and one person's access can be removed without affecting anyone else's. Never copy an `.env` file, a token or a Keychain entry from a colleague: ask for access of your own |

Sign in to omp or Claude Code once and say hello to it before you go on.

## Install it (10 minutes)

Clone the project's repositories first, with your own GitHub account. Then:

```sh
git clone https://github.com/purtzerb/huskyline ~/huskyline
~/huskyline/install.sh
```

Give each project a short name and the folder its repositories are in. Say yes to the programs you use. Everything it changes is listed in [install](install.md).

```sh
huskyline up          # starts it and prints the address
huskyline health      # says what is missing
huskyline leadOpen    # opens the lead chat (omp and Tern)
```

## Try it (20 minutes)

1. Tell the lead: "Put on the list: …", with something small and real, such as a wrong word on a page.
2. "Start it." It makes a copy of the code with a branch of its own and opens a task chat there. Your own folder stays as it is.
3. Look at the Needs page or pane. Anything only you can decide shows up there.
4. When it is ready, look at the change, and bring it in the way your team always does. **Huskyline pushes and merges nothing.**

Something odd? `huskyline health`, then [how it works](how-it-works.md).

## Make it yours (15 minutes)

In `~/.config/huskyline`:

- `lead/rules.md`: your team's rules in a few lines. Which branch is live? Who may release? What must an agent never touch? Ask your colleague for the rules, not for their folder.
- `config.json`, `branches`: which branch is live and which is staging, so that the lead can say what is where. [Settings](settings.md) has the form.
- Leave the parts under `features` off for the first week. Turn one on when you miss it.

## With several people on one project

- Each person has their own Huskyline. They do not talk to each other: what you share is the repository, the issues and your usual channel.
- Rules that hold for everybody belong in the project's repository, in its `AGENTS.md` or `CLAUDE.md`. Then every agent reads them, whoever started it.
- Two people can start the same thing. Say in your channel or issue what you're taking, as you do without agents.
- A release is announced to people as always. Huskyline only knows about those on your own Mac.
- Your settings folder can hold names of customers and colleagues. Keep it to yourself.
