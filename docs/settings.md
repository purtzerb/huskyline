# Settings

`~/.config/huskyline/config.json`. Projects are read again each time. After any other change: `huskyline restart`.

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

What may go live without asking is not here but on the page **Permissions**, and what may be read is on **Connections**.

## A project (`areas`)

Only `name`, `folders` and `repos` are needed. `huskyline projectAdd '{"name":"…","folder":"…"}'` writes one.

| Name | Meaning |
|---|---|
| `folders` | A chat in one of these belongs to the project |
| `repos`, `extraRepos` | Copied for each batch; the extra ones only when picked |
| `todo`, `addTo` | The todo file, and the section new items go into |
| `about` | A few words on what it is, for sorting messages |
| `workDays` | `"weekdays"`, or a list like `["tue","wed","thu"]`: the days you work on it. Its questions on **Decide** can then wait until your next working week with one tap, one by one or all at once |
| `guide`, `note` | A file and a sentence every task chat gets |
| `branches` | `[{"name","repo","live","next"}]`: which branch is live and which is staging. Without it nothing is said about releases |
| `switches` | `{"repo":"garden-api","file":"src/switches.ts"}`: the file that lists the feature switches as `key: "what it does",`. Whether each is on is read from the MongoDB collection `featureflags` (`collection` for another one, with `key`, `enabled`, `updatedAt`), and `onWithout` names those that are on without an entry. A request then only counts as live when its switch is on. Needs the login under `data` below |
| `stores` | `{"apple":"<number>","play":"com.example.app"}`: the app, which is the first of `branches`. How far it is in both stores is read from their public pages |
| `people` | `{"versions":{"collection":"users","platform":"app.os","version":"app.version","active":"lastSeen","not":{"test":true}}}`: how many active people run which version, counts only. Needs the login under `data` below. `"mine":{"username":"kim"}` in it names your own account, so that Out can say whether your phone has a release: only the kind of phone and its version are read |
| `minimum` | `{"command":["node","tool.mjs"],"tool":"app_minimum","arguments":{}}`: a program (MCP) that answers `{"ios":"1.2.0","android":"1.2.0","js":0}`, the oldest versions your server lets in |
| `liveUnknown` | Repos whose copies are never removed without asking |
| `tidy` | `{"copies": true}` lets the daily cleanup remove merged, idle copies (needs `features.cleanup`) |
| `offers` | `{"pages":["https://example.com/prices"],"files":{"garden-api":["src/prices.ts"]}}`: where prices and terms of what you sell are kept, for `huskyline offers`. A Claude model reads them, at most $6 a run and $12 a day. Without it nothing is read |
| `sentry` | `{"org","projects"}`, read with Sentry's own command line tool |
| `watch` | `slack`, `vercel` and `posthog` for production problems, `ignore` for known noise |

## Parts that are on from the start (`features`)

A new setup turns these two on. They cost nothing by themselves and send nothing new to anybody. If you had Huskyline before, add them yourself: `"features": {"chatWindow": true, "things": true}`, then `huskyline restart`, which loads the pane anew as well.

| Name | What it does |
|---|---|
| `chatWindow` | Shows the lead chat on the page **Chat**, and what you write there goes to it. Without it, Chat opens the lead chat in Tern |
| `things` | Puts what you decided about each idea, request or question before your lead chat again when it matters. The record is on this Mac |

## Parts that are off (`features`)

| Name | What it does when on |
|---|---|
| `map` | Checks the project map every night with a small Claude model, at most $0.60 a night |
| `cleanup` | Once a day removes merged, idle code copies and archives Claude chats whose folder is gone |
| `watchman` | Drops folders Watchman no longer needs, and shuts it down when it has grown too big |
| `daemons` | Ends what agents left running: idle Gradle and Kotlin daemons, test databases and test workers, a dev server that a chat started and nobody was connected to for 20 minutes, and simulators and emulators that agents started, after 20 minutes without use |
| `queue` | Refuses whole test suites and builds that an agent starts outside the queue, and says how to add them to the queue |
| `fsevents` | Restarts macOS's `fseventsd` when it holds more than 8 GB and nothing heavy runs. It needs a `sudo` rule and has a cost: [read this first](findings/fseventsd.md) |
| `simulators` | Shows booted iOS simulators on the Machine page (needs Xcode) |
| `gemini` | Hands reviews and builds to Google's `agy` |
| `printer` | Prepares and watches prints on a Bambu Lab H2D |
| `memory` | Keeps what it reads in mail, Slack, calendars, meeting notes and your chats as facts on this Mac, sorted by Claude, at most $1 after each sync and $2 a day: [memory](memory.md) |
| `releaseNotes` | Has a small Claude model say in one sentence what each commit changes for people, on the page Out, at most $0.80 a day. Without it you see the commit's own words |
| `data` | Plans, applies and undoes changes to a MongoDB database, with Touch ID for production |

Reading messages is off as long as `sync.sources` is empty: [messages](messages.md).

## The rest

| Name | Meaning |
|---|---|
| `me.name` | What chats and pages call you |
| `appName` | What the pages and panes call Huskyline, if you want another name |
| `numbersFrom` | `["posthog"]`: which of omp's connectors a subject may show numbers from. Only what reads is asked, by the clock, without a model. Without it, numbers come from files alone |
| `yesOnPage` | `"counts"`: a Yes tapped in Tern counts by itself. Off without it: [a Yes on the page](#a-yes-on-the-page) |
| `models` | Which models fit which kind of work, for `planFor`: `approved` (a list), `fits` (`{"build": [...], "review": [...], "critical": [...]}`, best first), `bars`, `tiers`, `free`. Without it `planFor` has no advice |
| `modelBench` | A folder with the results of your own comparison of models, read by `planFor` |
| `modelBenchRooms` | The folder your comparison runs its tries in. How a try ended is not told to the lead |
| `topics` | Groups for the Memory page: `[{"name":"Garden","groups":["Customers","Website"],"about":"a shop for plants"}]` |
| `machines` | Other computers with a page in the map |
| `map.short` | Short forms for paths in the map: `folders` like `{"G": "~/Projects/garden"}`, `memory` for Claude's notes |
| `claude.ignoreFolders` | Folders whose Claude chats are not listed |
| `sentry` | `topics` that always wake the lead, like `{"backups": "backup\|dump"}`, and `watchdog`, the logger of a program that watches containers |
| `data` | `name`, `production` and `staging` (database names), `readLogin` (a file with a read-only login), `driverIn` (a repo that has the `mongodb` package) |
| `nightTests` | A script that runs once a night on a branch: [heavy work](heavy-work.md) |
| `heavyScripts` | Your own scripts that run a whole suite or a build, like `["scripts/e2e.sh"]`, for `queue`. `scripts/gate.sh` is known |
| `tidyTemp` | `true` lets the daily cleanup also clear the Mac's temporary folder of what tests, phone runs and Jest leave there, once it is two days old (Jest's caches: half a day) and open in no program (needs `features.cleanup`) |
| `tidyBuilds` | Folders that hold one folder for each job, like `["~/.cache/tasks"]`. The daily cleanup takes installed packages, build output and test caches out of a job's folder once nothing else in it changed for two days and no program uses it. The work itself stays, also when it is not committed. Of an agent that has ended, packages and builds go within the hour, unless anybody at work has named its folder. Name a job in a file `.keep` beside it to leave it whole (needs `features.cleanup`) |
| `limits` | How much of the disk agents may take, in GB: `agents` (their folders), `phones` (simulators and emulators whose names match one of `devices`), `caches` (Gradle, npm and others), and `free`, what they leave free. Over a limit your lead hears what is largest; nothing is deleted |
| `workDisk` | A volume of its own for what agents make and throw away, like `{"name": "Agents", "folders": ["~/.cache/tasks"]}`, so that Time Machine's hourly snapshots do not keep it for a day. Without this nothing is made or moved. With it, `huskyline workDisk '{"do":"make"}'` makes the volume, encrypted and opened at login. Leave it out of Time Machine by hand, then `{"do":"switch"}` turns the folders into links to it |
| `notPasswords` | Names that look like a password and are none, such as a town called "Otter Pass": `["Otter Pass"]`. Messages with them are then read as usual |
| `farTests` | `{"host":"workshop","cpus":"8-15"}`: another machine for tests, reached with `ssh` and with Docker on it, and which of its cores may be used. `huskyline far` sends one commit there, never a folder: no `.env`, and nothing that looks like a password. The container has no network, except while packages are fetched. Also `keepFree` and `most` (GB of memory), `minutes`, and `fine`, prints of made-up logins that may go along. Off without it |
| `testDatabases` | What the paths of your test databases begin with, so `daemons` can recognize them |
| `healthWords` | More words, as regular expressions, that mark a message as being about somebody's health. Such messages are left out |
| `googleAdmin.account` | The one Google account whose domain's groups the lead may look after. Without it that part is off |
| `memory` | Chats count as a project's when they took place in its folders. `chats`: words in the name of a chat folder that make it count as well. `alsoSearch`: the same, but only for `recall`. `notChats`: words that rule one out. `searchAll`: `recall` looks through all omp chats. `workWords`: words that mark talk of illness as work, such as the name of a vet app |
| `printer.makerCertificates` | Where Bambu Lab's certificates are. They come with Bambu Studio and are not part of this repository |

`HUSKYLINE_HOME`, `HUSKYLINE_DATA`, `HUSKYLINE_TASKS` and `HUSKYLINE_PORT` move the folders and the port. With one of them set, routines run
only when `HUSKYLINE_ROUTINES=on`.

## A Yes on the page

When an agent asks whether something may go live, a Yes on **Decide** only says that you are ready. Your lead then asks for your word in the chat, and nothing goes out before. That is how it starts.

To let the tap itself count, add this at the top level of `config.json` and run `huskyline restart`:

```json
"yesOnPage": "counts"
```

What it means:

- A Yes tapped on your phone, connected to this Mac through Tern, counts one minute after the tap. On the Mac it asks for your finger or your password first, as a program could press the button there. Until then **Undo** takes it back. It covers exactly what the card names, such as one commit, and ends when the card changes.
- These still ask for your word in the chat: spending, deleting data or unsaved work, messages to people outside, passwords and keys. Your lead marks them, and a list of plain English words catches some it forgets to mark. That net has holes.
- To keep asking in the chat for the releases of one project, give it `"releases": "chat"`.
- A Yes in a browser, or from a program, never counts by itself. **It is no wall:** a program that runs as you could still get around it. Leave it off if somebody else uses your Mac or your phone.

To switch it off again, take the line out and run `huskyline restart`.
