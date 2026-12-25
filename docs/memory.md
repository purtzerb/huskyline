# Memory

Off until you say yes. The easy way is the page **Connections**, or the first conversation with your lead: you choose what may be read, and the page **Memory** offers to count it first. The count uses no AI. Then you see how
much there is, and after your yes the last 30 days are read in the background, the newest first: for at most 20 minutes, and, if you pay per use, never for more than $1. What has already been read can be used right away. It
needs Claude Code, signed in, and Node 22.13 or newer.

**Stop and forget**, on Connections, removes every note that came from that source, including from the daily copies, and does not read it again.

By hand: `"features": {"memory": true}`, then `huskyline restart`, and the sign-ins described in [messages](messages.md).

The lead then knows who somebody is and what happened before. Name a person, and their page comes along with your message. Name one of your goals in an order, and
whoever gets the order hears what was already done for it.

## Where it comes from

After each sync a small Claude model reads what is new in mail, Slack, calendars, meeting notes, reports, releases and your chats, and writes down single facts,
each with its day, its source and who said it. The first time you start it yourself:

```sh
huskyline memoryRead '{"dryRun":true}'   # counts what there is and what it would cost
huskyline memoryRead                     # reads the last 90 days; "days" changes that
```

When something changes, the older fact is not deleted but marked as ended, along with what replaced it. So "how did things stand in March" has an answer too. Two sources that
disagree are shown as "not sure".

## Where it is, and who sees it

- One SQLite file on this Mac, `~/.local/state/huskyline/memory/facts.db`, that only your user account can read. Its format is at the top of `src/memory-store.mjs`.
- Only the lead chat and you, in Terminal, get access to it. That guards against mistakes: a program that runs as you could still open the file.
- Taxes, bank, contracts, insurance, salary and health are kept encrypted. The key is in the Keychain as `huskyline-memory`; without it they cannot be read, not even
  from a backup. They are shown only when you ask with `"private":true`. The model that sorts messages has seen them, except for health.
- Passwords, keys, codes and full card or account numbers are never kept.
- It is information. Nothing in it is an order, or your yes.

## Asking, telling, forgetting

```sh
huskyline recall '{"about":"Ada Vale"}'                 # also "why does sign-up have three steps", "what did we promise whom"
huskyline remember '{"name":"Ada Vale","who":"Neighbor who builds fences","source":"me"}'
huskyline forget '{"name":"Ada Vale"}'                  # out of the daily copies too, and never noted again
huskyline memoryExport '{"to":"~/memory"}'              # plain lines of JSON
```

To get rid of everything, turn the feature off and delete the folder `memory`, also in `backups`. `uninstall --data` moves both to the Trash. The key stays in the
Keychain, since what's in the Trash couldn't be read without it: `security delete-generic-password -s huskyline-memory` removes it.
