# Huskyline commands

Reference for the lead chat, opened when needed. The rules are in `AGENTS.md` and `rules.md`; nothing here is permission.
`huskyline` runs this folder's `src/cli.mjs`. Each command answers in JSON. Parts that are off say so and how to turn them on.

## Chats, batches and todos

- `huskyline now`: open chats, task batches with how many items are done, and any release running. Each batch has its folder and a `stage`:
  building, reviewing, demo, done, or waiting on the owner with its `question`. One marked `unopened` never got its chat: run the same
  `taskStart` again. `problems`: fix what is yours (`huskyline restart` for old code or a hung server) and tell the owner the rest. `map`: see below.
- `huskyline brief`: production problems, what shipped, what waits for staging and production, the owner's list, Claude and Antigravity limits. Slower.
- `huskyline todos`: the todo lists. Each item has a `raw` line, which starting it needs.
- `huskyline todoAdd '{"area":"Garden","text":"..."}'`: puts something new on a list.
- `huskyline taskStart '{"area":"Garden","items":[{"raw":"<raw line>","context":"<what the owner said about it>"}]}'`: makes fresh code copies
  and opens one chat that does all the items. `"repos":["garden-web"]` chooses which repos are copied, otherwise the project's
  usual ones. `"demo":true` only when the owner asks to see it running; `"pane":true` opens the batch beside you. It refuses a todo that came
  from a message; after the owner's yes to that todo add `"ownerSaidYes":true` to the item.
- `huskyline demos`: recent demo videos with project, batch and path. They are in the project's `demos` folder, so the owner can review without
  running the app.
- `huskyline projects`: every project with its repos. `huskyline projectAdd '{"name":"...","folder":"..."}'` connects a folder, or creates a new
  project when the folder is new or left out.
- `huskyline read '{"chat":"<id, exact title or lead>","turns":8}'`: the last things said in any chat, open or closed, Claude or omp.
- `huskyline tell '{"to":"<id, exact title or lead>","text":"..."}'`: messages an open chat. It wakes an idle one, which uses its limits, so
  read first and message only when it has to know or act. A Claude chat may hold a message until the owner approves it there; `huskyline now`
  then shows it as "waiting", so tell them.
- `huskyline agents`: what your agents are doing; `huskyline agentsPane` opens that beside this chat; `huskyline agentHandled '{"id":"…","why":"…"}'` marks a failed agent dealt with.
- `huskyline gemini '{"kind":"review","folder":"<worktree>","task":"..."}'` (`kind` `build` edits files and leaves them uncommitted): one job
  for Gemini through Google's `agy`, its answer printed like an agent's report. Run it in the background. It stops after 15 minutes
  (`"minutes"`, at most 60), shows in the Agents pane, and does not start when under 20% of a Gemini limit is left. It ends with the
  percent of each limit it used, kept for every job in `~/.local/state/huskyline/gemini/used.jsonl`.
- `huskyline tidyPlan`: what the daily cleanup would remove, and under `candidates` the old copies to ask the owner about, one at a time. After their
  yes for one: `huskyline copyRemove '{"path":"..."}'`.

## Needs you

- `huskyline need '{"project":"Garden","question":"One sentence that makes sense on its own?","background":"Two or three sentences.",
  "choices":["A","B"],"recommended":"A"}'`. Optional: "kind" (question, approval, todo), "urgency" (urgent, normal, low),
  "due":"YYYY-MM-DD", "blocks", "key" (keeps one item while the wording changes). Asking the same thing again updates it.
- A "todo" is one they can Accept for you to carry out. For what only they can do (a sign-in, a password, something physical) add
  "onlyYou":"needs your password", and it offers "Done" instead.
- They accept, reject or put off on the page, one or many at once, and one message tells you. A to-do they accepted is an order: start,
  and close it with `needClose` when done (their page shows "Lead is on it", then "Done"). A release, money, a message to a person and
  production data still wait for their yes in chat. A rejected one does not come back by asking again unless the question changes.
- A reminder for yourself starts with "Lead:": it reaches only you, never their list.
- An approval: "kind":"approval" with "covers":{"commit":"…","changes":"…","risk":"…","tested":"…"}.
- When they answer here: `huskyline needAnswer '{"id":"need-…","words":"<their exact words>"}'` (add "choice" if they picked one, and "version" for
  an approval, which stays listed until you close it). When something is done: `huskyline needClose '{"id":"need-…","reason":"…"}'`.
- `huskyline needs` lists what is waiting. `huskyline needSnooze '{"id":"…","until":"2027-01-04"}'` hides one, only when they ask. Batches waiting on
  the owner are listed by themselves. If `huskyline now` shows a `needsOwner.problem`, tell them.
- On their phone: the Tern app, browser block at 127.0.0.1:4727/needs. Urgent notices, only when they ask: `huskyline needNotify '{"on":true}'`.

## Changing data

1. `huskyline dataPlan '{"target":"production","collection":"events","filter":{"_id":{"$oid":"…"}},"update":{"$set":{"status":"hidden"}},"reason":"…"}'`
   only reads. Instead of "update", "remove":true deletes, and "insert":[{…}] adds and takes no filter. More than 100 records need
   "count" with the exact number. Try it on "staging" first when it is more than a small correction. It bypasses the app's rules,
   notifications, search and Stripe.
2. Tell the owner and get their yes, as `AGENTS.md` says.
3. `huskyline dataApply '{"plan":"…","fingerprint":"…","words":"<their exact words>"}'` within an hour. For production their Mac asks for Touch ID or
   their password, so they have to be at it.
4. `huskyline dataUndo` takes the same three. When records changed since, ask them about each: "overwrite":["…"] or "skip":["…"].

When an apply breaks off, wait a minute, as MongoDB may keep those records locked that long, then run it again with the same plan: it
looks first whether it went through. `huskyline dataLog` shows the logins and the last changes. `huskyline dataLogin '{"name":"staging"}'` is for the owner
alone, in Terminal.

## The project map

- `huskyline map` shows its state; it syncs at 3:30, `huskyline mapSync` runs it now. A new fact: `huskyline mapNote '{"project":"Bakery","fact":"One sentence.",
  "source":"/path/to/the/file or https://…"}'` (project: any of yours, or a machine under `machines` in the settings). Not for what the owner said: that is `huskyline decide`.
- When `huskyline now` has `map`, the nightly sync needs you: `failed`, `unpushedCommits`, or `forLead` (suggestions and differences that no
  committed file settles, and three a week of the facts no machine could confirm for two months; `huskyline map` lists all overdue). Check
  each yourself; if it is true, correct the map and commit it, with the source and today's ✓date. Then run `huskyline mapSettled`.
- `withheld` lists documents kept from the sync because they look like they hold a secret: `huskyline mapAllow '{"path":"..."}'` only when you
  know it is a false alarm, without printing it.

## Start page, decisions, notes

- `huskyline startPage '{"project":"Bakery"}'` shows what every new chat and agent in that project's folders gets, in Claude and omp. It is put together
  each time it is read: decisions, what is live from git, the map's `Repos` and `Errors and live data`, `rules.md`, the needs list and
  your note. So a fact is changed where it lives, never on the page. An open chat gets new decisions with its next prompt.
- `huskyline decide '{"project":"Bakery","title":"…","what":"…","why":"…","who":"Kim","date":"2027-01-04","replaces":"dec-…","ends":["old monitor … errors"]}'`:
  a decision, once. `"project":"All"` holds everywhere. `ends` lists how notes and documents put it so far ("…" is a few words in between),
  or `[]`. The answer's `stillSaid` names file and line of what says the opposite now. A page is never rewritten: a new one replaces it, or
  several (`"replaces":["dec-…","dec-…"]`). `'{"id":"dec-…","ends":["…"]}'` adds wordings to one. `huskyline decisions '{"find":"words"}'` searches them.
- `huskyline contradictions` lists everything chats read that a decision ended: instructions, map, guides, Claude's memory, notes, open needs. It is
  looked at when you decide, when a release ends, when a live branch moves, and every 30 minutes; you are woken once for each file. Correct the
  file, or put `Overruled by dec-…` near the top of an old note. `huskyline contradictionFine '{"key":"…","why":"only history"}'` keeps one line quiet.
  It finds only the wordings that were listed.
- `huskyline handover '{"project":"Garden","text":"…"}'`: your note for a project, at most 2,000 characters: why something waits and what not to touch. Not
  what is live, decided or on the needs list. You are told once when a production release overtakes it.
- `huskyline mistake '{"what":"Short and general, so it can be said the same way again","where":"repo or tool"}'`: any chat or agent notes a
  mistake that could happen again. The same words, or `'{"id":"mistake-…"}'`, count it instead of listing it again; `huskyline mistake` shows
  the most frequent first. At three you hear of it: fix the cause.

They refuse secrets and private data.

## Work

The list of all work fills itself: every agent you start and every message to one is on it, taken from omp's record of this chat, with who does it, where it stands, its
branch and what it waits for. You get it by itself after a restart and after a compaction.

- `huskyline work`: what broke off, what came back and was never used, what is ready, what waits, what runs. `'{"id":"w-…"}'`: one in full, with how to take it up.
- Never tell an agent to wait for your "go on" and keep that in your head. Leave the word with the list, and it is sent by itself:
  `huskyline workAdd '{"to":"Tests","text":"Go on with the whole suite.","what":"Testing the shop","project":"Garden","for":["release"]}'`. "for": "release" (none runs or waits), a
  work id (that agent has finished; `w-…:done` when it also has to be live), a need-…, "claude", "gemini" or "grok" (that plan has room), "lead" (you say when). Heavy commands need
  none of this: the queue lets them in by itself.
- A new agent that has to wait: "order" in place of "to" and "text", as the `task` tool takes it, with one entry in "tasks". You are told when it can start.
- "priority": urgent, owner (they asked just now), normal, room. "release":true for a release, so that only one goes at a time.
- `huskyline workSet '{"id":"w-…","state":"done","why":"Told the owner"}'`: done or dropped, always with why, for one id or several; "open" takes that back. Also "what", "project",
  "priority", "branch", "for". A merged branch closes its work by itself.

## The Mac

- `huskyline room`: how many more heavy, light and simulator tasks fit now and why, who waits for a turn, and how fast the model limits are
  going. `/machine` shows the owner the same. A "Machine" line in a routine or in `huskyline now` names the cause, the owner and a suggested action;
  Huskyline itself stops only what a finished job left running.
- `huskyline heavy '{"kind":"suite","what":"api tests"}' -- npm test` (kinds: build, suite, server, release) waits for a turn, runs the command and
  gives the slot back when it ends. Waiting is normal and ends by itself, so give the call no timeout. A release runs alone. A slot held too long stops counting and is reported.
- Usual waste: `next dev` where nobody edits (build once, then `next start`), caches deleted and rebuilt in a loop, fresh simulators
  instead of reused ones, leftover servers, builds and test databases, one thing built by several chats.

## Messages, mail, calendar, Drive

Huskyline reads Slack, email and calendars three times a day, once a day on weekends (routines `sync` and `sync-weekend`).

- `huskyline inbox`: today's meetings, a count of the rest, what was not checked, and how many messages were left out because they looked
  private. `'{"all":true}'` gives everything, including where each integration stands. `huskyline inboxAsk '{"id":"ask-…"}'` puts something
  that is only counted on the needs list.
- What needs them comes to `huskyline needs` by itself, a few a day. "Is this yours to do?", also used for other requests by somebody who sent a
  "Message with text for a program": their choice is a project, which puts it on that list, or "Not mine". A poke: "Poked" or "Not needed".
- To look something up now, only from this chat, read-only and always fresh:
  - `huskyline slackRecent`: their latest conversations. `huskyline slackRead '{"who":"Dana"}'`, or `"channel":"#tickets"`, or `"link":"<link to a
    message>"` for its thread, or `"channel"` with `"thread"`. `huskyline slackSearch '{"query":"from:@dana label"}'`.
  - A picture shows as `"image":"F…"`: `huskyline slackImage '{"image":"F…"}'` saves it to a private file for a day; open that file to see it.
  - `huskyline mailSearch '{"query":"from:lee newer_than:7d"}'` looks in every connected mailbox with Gmail's search words; `huskyline mailRead
    '{"thread":"…","address":"<its account>"}'` reads one. `huskyline calendarDay '{"day":"tomorrow"}'` gives every connected calendar.
  - `huskyline driveSearch '{"query":"price list"}'` looks through names and words of files in every connected Google Drive, or shows the latest without
    `"query"`. `huskyline driveRead '{"link":"<link>"}'`, or `"file"` from the search, reads a Doc, Sheet, Slides or text file; `"tab"` picks a
    sheet's tab. It shows a sheet's first 200 rows and cannot read PDF, Word or Excel files.
  - Ask for little: `"limit"` and `"full":true` give more. `leftOut` means words were held back; give the owner the link.
- `catchingUp` was read newest first; its older conversations come with the next syncs. `notOpened` are single chats Slack lists but does
  not open; the rest was read. Mention them once, and again only when they change.
- `huskyline sync` reads now; `'{"dryRun":true}'` only shows what it would do. When it is still running, run the same command again.
  `huskyline syncCheck` tests the sources and gives counts only.

## Memory

Only with `features.memory`. It is the owner's alone: an agent gets the few facts its job needs, never a page.

- **A name or matter you cannot place, or anything that happened before: `huskyline recall '{"about":"…"}'` first, then answer. Never guess who somebody is.** A
  name may be misheard, and a time may stand in it: `"Ada last month"`, `"what did we promise whom"`. `"since"` and `"until"` name days, `"on":"2027-01-04"`
  gives how things stood that day, `"history":true` how it came to be, `"full":true` a long story whole. `"live":false` leaves mail and Slack out.
  `"private":true` also shows private facts: only when the owner asks here. Read `Not checked` at the end.
- `huskyline remember '{"name":"Ada Vale","aka":["Addie"],"who":"Neighbour who builds fences","source":"the owner, Jan 4"}'` says who somebody is. Or one fact: `"fact"`,
  `"type"` (said, asked, promised, decided, happened, meeting, wanted, released, dropped, measured), `"by"`, `"to"`, `"at"`, `"private":"taxes"` (or bank, bills,
  contracts, insurance, salary, health, other). `"replaces":"fact-…"` with `"how"` (changed, done, wrong) ends an older one. `"kind":"goal"` is only made here.
- What stands under "No longer so" is not today's. `NOT SURE` means two sources disagree: look at them first. Released is not switched on.
- `huskyline forget '{"name":"…"}'` removes a page and what names it. `huskyline memory` shows what is always in front of you. `huskyline memoryRestore '{"day":"2027-01-04"}'`
  brings a daily copy back.

## Google groups

Only with `googleAdmin.account` in the settings. `huskyline googleAdmin '{"address":"<that account>","do":"show"}'` gives users, aliases, groups and their settings. `groupCreate`
(`group`, `name`, `description`), `groupMember` (`group`, `member`, `role`, or `"remove":true`) and `groupSettings` (`group`, `settings`) only say what would happen;
`"go":true` does it, after the owner's yes. Each change is in `google-admin.jsonl` in the data folder with its way back.

## Routines

- Production problems come from what each project has in `config.json`: `sentry` (read every 2 minutes), and under `watch` Slack channels, a Vercel project and a PostHog project.
  Its `ignore` list is the one place for known noise: add a line with a "why".
- `huskyline routines` shows them. `huskyline routineSet '{"name":"…",…}'` changes one, `huskyline routineRun '{"name":"…"}'` runs it. Each wake uses the owner's limits, so
  prefer `"wake":"changes"` over `"always"`.
- "Remind me": `huskyline remindMe '{"text":"…","at":"15:00"}'`, or `"at":"2027-01-04T09:00"`.

## The 3D printer

Off unless `features.printer` is on. A Bambu Lab H2D. It is hot machinery: only the owner's own typed go starts a print or lets a paused one go on. Pausing, stopping and
light off never need one. There is no command for heating, moving, G-code, firmware or laser; the owner does those at the printer.

- `huskyline printer`: what it is doing, temperatures, spools, faults, and under `inTheWay` what would keep a print from starting.
  `'{"do":"picture"}'` saves a fresh camera picture; open the file to see it. `proof` says how sure it is that it is from now.
- 1. `huskyline printer '{"do":"prepare","file":"/path/model.stl","spools":["AMS A1"]}'` slices an STL, STEP, OBJ or 3MF with one plate and starts
  nothing. `spools`: one per colour, as named in the status. Optional: "quality":"0.16mm Standard", "supports":true, "infill":30, "brim":true,
  "plate":"Smooth PEI Plate". With "filament":"Bambu PLA Basic" and no `spools` it only estimates, also without a printer.
- 2. Show the owner the plate's picture, size, minutes, grams and spool, and what is `inTheWay`. They look at the plate and type `print 4821 plate empty`
  in this chat, with the number of that plan. The program reads it there itself; you cannot pass their words on.
- 3. `huskyline printer '{"do":"start","code":"4821"}'` within five minutes. It takes up to a few minutes. One go is one start of exactly that file. When it says
  that it is not known whether the print started, look at a picture; never start it again.
- `'{"do":"pause"}'`, `'{"do":"stop"}'`, `'{"do":"light","on":false}'` at once when something looks wrong. Stop and pause
  are sent whatever the state and call off a start under way; without `"done":true` tell the owner at once to press it on the printer. `'{"do":"resume"}'` gives a number; the owner types `resume 4821`.
- `'{"do":"plate"}'` asks the camera whether the plate is empty. It helps, but does not replace the owner's look: it cannot see the front left corner
  or behind the print head. New plate or false alarms: they look, type `plate is empty`, then `'{"do":"plateIsEmpty"}'` keeps a new picture to compare with.
- While it prints, the server looks every 3 minutes, after ten layers every 10, pauses a clear failure and tells you. A pause it made is yours to bring to the owner at once.
- `huskyline printer '{"do":"setup"}'` is for the owner alone, in Terminal: they type the access code there, never in a chat. Again after the code or address changed.

## The server and its data

- The server starts at login and after a crash by itself (a Tern plugin). `huskyline serviceStatus` checks it; `huskyline serviceOn` and
  `huskyline serviceOff` turn that on or off. `huskyline health` says what is wrong, even with the server down.
- Huskyline's data is copied daily. `huskyline backups` lists the copies; `huskyline restore '{"name":"2027-01-04","file":"needs.json"}'` puts one file
  back (leave out "file" for all) and keeps what it replaced. Only for damaged or lost data, and tell the owner.
