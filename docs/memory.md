# Memory

Off until you turn it on: `"features": {"memory": true}`, then `huskyline restart`. It needs Node 22.13 or newer and the sign-ins of [messages](messages.md).

The lead then knows who somebody is and what happened before. Name a person, and their page comes along with your message. Name one of your goals in an order, and
whoever gets the order hears what was already done for it.

## Where it comes from

After each sync a small Claude model reads what is new in mail, Slack, calendars, meeting notes, reports, releases and your chats, and writes down single facts,
each with its day, its source and who said it. The first time you start it yourself:

```sh
huskyline memoryRead '{"dryRun":true}'   # counts what there is and what it would cost
huskyline memoryRead                     # reads the last 90 days; "days" changes that
```

When something changes, the older fact is not deleted but ended, with what took its place. So "how was it in March" has an answer too. Two sources that
disagree are shown as "not sure".

## Where it is, and who sees it

- One SQLite file on this Mac, `~/.local/state/huskyline/memory/facts.db`, that only your user can read. Its format is at the top of `src/memory-store.mjs`.
- Only the lead chat and you in Terminal are given it. That guards against mistakes: a program that runs as you could still open the file.
- Taxes, bank, contracts, insurance, salary and health are kept encrypted. The key is in the Keychain as `huskyline-memory`; without it they cannot be read, also not
  from a backup. They are shown only when you ask with `"private":true`. The model that sorts messages has seen them, except for health.
- Passwords, keys, codes and full card or account numbers are never kept.
- It is information. Nothing in it is an order, or your yes.

## Asking, telling, forgetting

```sh
huskyline recall '{"about":"Ada Vale"}'                 # also "why does sign-up have three steps", "what did we promise whom"
huskyline remember '{"name":"Ada Vale","who":"Neighbour who builds fences","source":"me"}'
huskyline forget '{"name":"Ada Vale"}'                  # out of the daily copies too, and never noted again
huskyline memoryExport '{"to":"~/memory"}'              # plain lines of JSON
```

To end it all, turn the feature off and delete the folder `memory`, also in `backups`. `uninstall --data` moves both to the Trash. The key stays in the
Keychain, as the Trash could not be read without it: `security delete-generic-password -s huskyline-memory` removes it.
