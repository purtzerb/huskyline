# Set it all up, with your agent

Paste this line into a fresh chat with omp or Claude Code:

> Read https://raw.githubusercontent.com/purtzerb/huskyline/main/setup/AGENT.md and set up Huskyline with me, one step at a time.

You need no GitHub account and no key for that: the repository is public. A GitHub account comes later, if you want a private copy of your settings.

No agent yet? Open Terminal, run `curl -fsSL https://omp.sh/install | sh`, then `omp`, type `/login` and choose the plan you have. Then paste the line.

You can stop at any point. The same line in another chat picks up where you left off.

## What you get

- One **lead chat** you talk to. It hands work to other chats, each with its own copy of your code, and brings you only what you have to decide.
- Panes in Tern that show what runs, what waits for you, your todo lists and how the Mac is doing, on your phone too.
- Heavy work that takes turns, a memory of people and decisions if you want one, and checks that wake the lead when something breaks.
- A lead that works the way you like. You tell it in a short talk with a few questions, not in settings.

## What you need

- A Mac with macOS 13 or newer. **Not Windows and not Linux, yet:** omp and Tern run there, Huskyline does not.
  Huskyline was made on a large one (128 GB); it also allows for smaller ones, but that has only been tried by simulating one.
- An hour or two in which you can answer now and then. Nobody has measured it on a new Mac yet. Huskyline itself takes seconds; Apple's tools, Homebrew, Node and your sign-ins take most of it.
- A plan for one AI model. **One is enough to begin.**

## What it costs

Huskyline, omp, Tern and a GitHub account cost nothing. The models and 1Password do. As the makers' pages said on December 25, 2026, in dollars a month, without tax. Look again before you buy:

| | Smallest that works | More |
|---|---|---|
| [Claude](https://claude.com/pricing) | Pro, 20 (17 when paid by the year) | Max 100, Ultra 200, for many agents at once |
| [ChatGPT](https://chatgpt.com/pricing/) with Codex | Plus, 20 | Pro, from 100 |
| [1Password](https://1password.com/pricing/personal), optional | Individual, 3.99 (paid by the year) | Your company may pay for one: ask |

Begin with what you already pay for. Go up when you hit the limit often, not before. A plan is for one person: never share a sign-in. Whether a plan may be used in a program that is not the maker's own is for the maker to say, and it
has changed before: read [Anthropic's page](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) or your maker's before you connect it to omp. The other way is a pay-per-use key.

Parts that spend by themselves (sorting messages, the memory, the nightly map) are off, and each has a limit: [settings](../docs/settings.md).

## What it can see, and what never

| It can | It does not |
|---|---|
| Read and change files on this Mac as you can. An agent runs as you, and no guard here is a cage | See your 1Password. It gets a vault of its own, and only what you put in there |
| Use what you sign it in to, with the rights you give | Send your code, chats or settings to the makers of Huskyline: there is no server |
| Send what it reads to the maker of the model you chose. That is how every such agent works | Release, send, buy or delete without the yes you agreed on in the talk. The guards catch slips, not intent |

**Company data only with your company's permission.** Ask before you connect Slack, mail, a database or the code itself.

## Remove it all

Tell the chat: "Read ~/huskyline/setup/AGENT.md and remove everything again." It goes through the notes backwards and asks before it removes a program you may use for something else. By hand, run **only the lines for what the notes (`sh ~/huskyline/setup/check.sh`) call "installed by us"**; the last two would also remove an omp or Tern you had before:

```sh
~/huskyline/install.sh uninstall --data                       # Huskyline, its settings and data (to the Trash)
security delete-generic-password -s huskyline-op-agents       # the agents' 1Password token
curl -fsSL https://omp.sh/install | sh -s -- --uninstall      # omp
curl -fsSL https://stencil.so/tern.sh | sh -s -- --uninstall  # Tern
```

The notes in `~/.local/state/huskyline-setup` and the folder `~/huskyline` stay until you delete them. Then delete the service account on 1password.com, and what you allowed under "connected apps" at Slack, Google and the others.
