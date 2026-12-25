# Settings

`~/.config/huskyline/config.json`. Projects are read again each time. After another change: `huskyline restart`.

```json
{
  "me": {"name": "Kim"},
  "codeFolder": "~/Projects",
  "features": {"map": false, "cleanup": false},
  "areas": [
    {
      "name": "Garden",
      "folders": ["~/Projects/garden"],
      "repos": ["~/Projects/garden/app"],
      "todo": "~/.config/huskyline/todos/garden.txt",
      "addTo": "TODO"
    }
  ]
}
```

## A project (`areas`)

Only `name`, `folders` and `repos` are needed. `huskyline projectAdd '{"name":"…","folder":"…"}'` writes one.

| Name | Meaning |
|---|---|
| `folders` | A chat in one of these belongs to the project |
| `repos`, `extraRepos` | Copied for each batch; the extra ones only when picked |
| `todo`, `addTo` | The todo file, and the section new items go into |
| `about` | A few words on what it is, for sorting messages |
| `guide`, `note` | A file and a sentence every task chat gets |
| `branches` | `[{"name","repo","live","next"}]`: which branch is live and which is staging. Without it nothing is said about releases |
| `liveUnknown` | Repos whose copies are never removed without asking |
| `tidy` | `{"copies": true}` lets the daily cleanup take merged, idle copies (needs `features.cleanup`) |
| `sentry` | `{"org","projects"}`, read with Sentry's own command line tool |
| `watch` | `slack`, `vercel` and `posthog` for production problems, `ignore` for known noise |

## Parts that are off (`features`)

| Name | What it does when on |
|---|---|
| `map` | Checks the project map every night with a small Claude model, at most $0.60 a night |
| `cleanup` | Once a day removes merged, idle code copies and archives Claude chats whose folder is gone |
| `watchman` | Drops folders Watchman no longer needs, and shuts it down when it has grown |
| `daemons` | Ends idle Gradle and Kotlin daemons that agents left behind |
| `queue` | Refuses whole test suites and builds that an agent starts outside the queue, and says how to put them in |
| `fsevents` | Restarts macOS's `fseventsd` when it holds more than 8 GB and nothing heavy runs. It needs a `sudo` rule and has a cost: [read this first](findings/fseventsd.md) |
| `simulators` | Shows booted iOS simulators on the Machine page (needs Xcode) |
| `gemini` | Hands reviews and builds to Google's `agy` |
| `printer` | Prepares and watches prints on a Bambu Lab H2D |
| `memory` | Keeps what it reads in mail, Slack, calendars, meeting notes and your chats as facts on this Mac, sorted by a small Claude model, at most $0.30 after each sync: [memory](memory.md) |
| `data` | Plans, applies and undoes changes to a MongoDB database, with Touch ID for production |

Reading messages is off as long as `sync.sources` is empty: [messages](messages.md).

## The rest

| Name | Meaning |
|---|---|
| `me.name` | What chats and pages call you |
| `machines` | Other computers with a page in the map |
| `map.short` | Short forms for paths in the map: `folders` like `{"G": "~/Projects/garden"}`, `memory` for Claude's notes |
| `claude.ignoreFolders` | Folders whose Claude chats are not listed |
| `sentry` | `topics` that always wake the lead, like `{"backups": "backup\|dump"}`, and `watchdog`, the logger of a program that watches containers |
| `data` | `name`, `production` and `staging` (database names), `readLogin` (a file with a read-only login), `driverIn` (a repo that has the `mongodb` package) |
| `nightTests` | A script that runs once a night on a branch: [heavy work](heavy-work.md) |
| `heavyScripts` | Your own scripts that run a whole suite or a build, like `["scripts/e2e.sh"]`, for `queue`. `scripts/gate.sh` is known |
| `testDatabases` | What the paths of your test databases begin with, for `daemons` to know them |
| `healthWords` | More words, as regular expressions, that mark a message as being about somebody's health. Such messages are left out |
| `googleAdmin.account` | The one Google account whose domain's groups the lead may look after. Without it that part is off |
| `memory` | Chats count as a project's when they were held in its folders. `chats`: words in the name of a chat folder that make it count as well. `alsoSearch`: the same, only for `recall`. `notChats`: words that rule one out. `searchAll`: `recall` looks through all omp chats. `workWords`: words that mark talk of illness as work, such as the name of a vet app |
| `printer.makerCertificates` | Where Bambu Lab's certificates are. They come with Bambu Studio and are not part of this repository |

`HUSKYLINE_HOME`, `HUSKYLINE_DATA`, `HUSKYLINE_TASKS` and `HUSKYLINE_PORT` move the folders and the port. With one of them set, routines run
only when `HUSKYLINE_ROUTINES=on`.
