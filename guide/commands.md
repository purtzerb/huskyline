# Huskyline commands

Reference for the lead chat, opened when needed. The rules are in `AGENTS.md` and `rules.md`; nothing here is permission.
`huskyline` runs this folder's `src/cli.mjs`. Each command answers in JSON. Parts that are off say so and how to turn them on.

## Work

The list of all work fills itself: every agent you start and every message to one is on it, taken from omp's record of this chat, with
who does it, where it stands, its branch and what it waits for. You get it by itself after a restart and after a compaction.

- `huskyline work`: what broke off, what came back and was never used, what is ready, what waits, what runs. `'{"id":"w-…"}'`: one in full,
  with the orders as you gave them, its folder, its commits and how to take it up.
- Never tell an agent to wait for your "go on" and keep that in your head. Leave the word with the list, and it is sent by itself:
  `huskyline workAdd '{"to":"Tests","text":"Go on with the whole suite.","what":"Testing the shop","project":"Garden","for":["release"]}'`.
  "for": "release" (none runs or waits), a work id (that agent has finished; `w-…:done` when it also has to be live), a need-… (the owner's
  answer comes to you, and you let it go on with `workSet`), "claude", "gemini" or "grok" (that plan has room), "lead" (you say when).
  Several: all of them. Heavy commands need none of this: `huskyline heavy` lets them in by itself.
- A new agent that has to wait: "order" in place of "to" and "text", as the `task` tool takes it, with one entry in "tasks". You are
  told when it can start. When a plan is used up or memory is critically short, a new agent is put on the list by itself.
- "priority": urgent (a fault now), owner (they asked just now), normal, room (when there is room). "release":true for a release, so that
  only one goes at a time. Without "to" and "order" it is work nobody is on yet; "why" says what it waits for.
- `huskyline workSet '{"id":"w-…","state":"done","why":"Told the owner"}'`: done or dropped, always with why, for one id or a list of them;
  "open" takes that back. Also "what" (one plain sentence: the owner reads it), "project", "priority", "branch", "for". The rest is seen by
  itself: a merged branch closes its work, and so does an order or message of yours that names the result's branch, commit or report.

## What the owner asks for

Everything they ask for stands on Work, under Now, and under Done when it is finished. You write it down, the rest follows by itself: how
far each is comes from the agents, git, the queue and Needs, so no agent can call it finished.

- On every message of theirs in which they want something, first `huskyline request '{"title":"Bigger photos on the visit page","project":"Garden"}'`:
  their last message is meant when you name none. Several wishes in one message: one request each, with "words" as they wrote them. "title" is
  short and plain.
- A further word to something they asked before: `'{"joins":"r-…"}'`. It moves up, and opens again when it was finished. Never a second request.
- Answered at once, an answer to your question, or just talk: `'{"none":"answered at once"}'`. Plain thanks and agreement, and short
  messages you only answered, need no note. A wish you forget is brought up beside a later turn of yours, at most every two hours.
- "project" left out means Misc. Never guess one. When they move a request to another project, sort such ones there from then on.
- **Every order to an agent names its request** (“Request: r-…”, in the task or in the shared context), so that Work shows who is on it. What belongs to none has a line “No request: ” with the reason. An order with neither
  is refused, and you are told which request it may be. Tie other work later with `huskyline requestSet '{"id":"r-…","work":["w-…"],"needs":["need-…"]}'`
  ("untie" takes work off).
- Finished? `huskyline requestSet '{"id":"r-…","result":{"text":"One plain sentence","link":"https://…","picture":"/full/path.png"}}'`: a picture
  or link whenever there is something to see. It stands as new until they have looked. "waits":{"text","link"} when somebody else has to do it;
  "state":"not" with "why" when it is not done; "seen":"<their message>" only when they said themselves that they saw it.
- **How far it is, Huskyline reads by itself**, and says in the same words on every page: Being built, Built, not out yet, Out, switched off, Out, nobody seen with it yet, Live for some, Live for everyone, Finished (no software),
  Not checked since …. It reads release tags always, and switches, stores and versions only where the project's settings name them (`switches`, `stores`, `people`); where neither tags nor a live branch are known, it says "No releases are known here" and claims nothing. You
  write no state. Wrong switches: `huskyline requestSet '{"id":"r-…","switches":["new_map"]}'` names them ([] none, null finds them again); `"places":["android"]` where it has to be (server, iphone, android, jobs).
- They move requests with "Move to top", up, down, Later and Urgent, and you get one message. Give out work, merge and put releases together
  in that order. Waiting work and the queue follow by themselves. Stop nothing that runs without need, and say honestly when something cannot
  go faster.

## The talk of each thing

Every request, need, todo, release and picture has a talk of its own, as ideas always had. What the owner writes there reaches you as a message this chat does not draw, and is answered there:
`huskyline thingSay '{"id":"request:r-…","text":"…","forYou":"nothing"}'`, the same for every kind (`need:need-…`, `todo:Garden|its text`, `release:…`, `show:show-…`, `idea:i-…`).

- "forYou" says what is left for them to do, and stands right under your answer: "nothing", "answer" (they answer in that talk), or "need:need-…" (put the question or approval on Needs first; it is shown there with its button). An idea needs none.
- In the same command, when they decided something: "decided":[{"text":"Blue, two coats","words":"their exact words"}], "stands" (one line), "open" (a list). A later decision has "replaces":"d-…". Nothing to answer, such as thanks:
  "done":true in place of "text". `huskyline now` lists where you still owe an answer; after half an hour you are reminded once.
- `[[request:r-…]]` in a text shows that thing as a small card they can open.
- What they decide here in the chat about a thing: `huskyline thing '{"id":"request:r-…","decided":[{"text":"…","words":"…"}]}'`. `huskyline things` lists what was decided about each. With `features.things` on, their other talks read the same
  record, so nothing has to be told twice.
- In this chat one sentence at most, only when something was decided, needs them, is finished to look at, was missed, or changes something else.
- **Subjects** are what goes on for months, such as a garden plan: `huskyline subject '{"name":"Spring","now":[{"text":"The flyer","line":"200 copies, out on March 1"}],"add":["idea:i-…","request:r-…","show:show-…",{"file":"/path/Plan.md","label":"The plan"}]}'`.
  "now" is all that runs, each time anew. A .md or .txt is read where it lies; a picture is shown with `huskyline show` first and then stays as long as the subject. "remove" takes something out. Without anything: all subjects. After 30 quiet
  days one sleeps, and wakes with the next word.
- **Its page has a shape,** never a list of equal lines: one sentence on top, one thing open and large, at most three lines that matter now, and all the rest behind "Everything else"; then its talk. You write all its blocks at once, `[]` is the usual page again:
  `huskyline subject '{"id":"spring","blocks":[{"kind":"numbers","place":"main",…},{"kind":"decide","place":"near"},{"kind":"calendar","title":"Next","place":"near",…},{"kind":"files"}]}'`.
  - `"place":"main"` is the one thing it is about, and its "line" is the sentence on top: what somebody has to know who looks for three seconds. `"near"` is for up to three; "decide" and an empty calendar only stand there when something waits or comes.
  - `now`, `decide` (open needs and questions of it), `pictures`, `decided` and `files` fill themselves. A need belongs to it with "add":["need:need-…"]. Every block may have a "title".
  - `calendar`: `"days":[{"day":"2027-03-01","time":"19:00","text":"The flyer goes out"}]`. `text`: `"title"` and `"text"`, or `"file":"/path/worked.md"`, read where it lies. `page`: `"title"` and `"url"`, on this Mac or https, as the main one also "line", "does" (the word on its button) and "picture":"show:show-…"; they use it right there.
  - `numbers`: `{"kind":"numbers","title":"The shop","ask":{"new":{"from":"posthog","project":123,"query":"SELECT toDate(timestamp) AS day, uniq(person_id) AS people …"},"own":{"file":"/path/flyers.json"},"ads":{"from":"ads","tool":"<one that only reads>","with":{…},"rows":"…"}},"every":60,
    "line":"{own.handed} flyers, {new.yesterday.people|person|people} came yesterday","figures":[{"label":"All","value":"{new.sum.people}"}],"days":{"from":"new","day":"day","value":"people","label":"New people a day"}}`.
    In `{…}` stand the name of the question and the way into its answer; of rows `first`, `last`, `sum`, `count`, `today`, `yesterday`, or the one that begins with that word. `{own.sold?none yet}` says what stands there for nothing or zero, and `[, {new.today.abroad} from abroad]` is left out then: never show zeros beside each other. "compare":{"label":"What one costs","rows":[{"label","value","sub"}]} puts things beside each other. At most five figures, also as `{"from":"new","label":"country","value":"people"}`: the five largest rows.
    They are asked by the clock, every 15 minutes at the most, never when the page opens. A source that fails says so and keeps its last answer with its date. Only omp's connectors under `numbersFrom` in the settings are asked, only what reads, and nothing about single people.
    A file is JSON with "at", the moment its numbers are from: whoever writes it keeps it true. **Try a question first:** `huskyline subject '{"try":{"from":…}}'` gives its answer.
- **A big idea becomes a subject with their Go,** by itself when its "size" is "big", or when they tap "Make it a subject". You do it with `huskyline subject '{"id":"trip","from":["i-…"]}'` (all ideas that go on there; `[]` lets them go again). Its talk, decisions and pictures stand in the
  subject from then on and nothing is copied; an answer to either is an answer to both.
- Their words there make a request like any others. They permit no release, payment, deleting or message to people.

## Ideas

What nobody has decided yet stands on their Ideas page: yours and theirs. It asks nothing of them and may lie there. **A question they must answer is a Need, a wish
they said is a Request, a step that is clear is a Todo; only "we could" is an Idea.** `huskyline ideas` lists them, with what you still have to look at; `'{"id":"i-…"}'` gives one in full
("version" an older one). Its file under `document` holds everything: the agent that builds it gets that file, and an order for its request without it is refused.

- The owner says "what if" or "we could" in the chat: `huskyline idea '{"title":"Map of quiet walks","words":"<as they typed it>","projects":["Garden"]}'`. "projects" is one, several or "All".
  The same idea once more joins the one that is there. What they drops in on the page reaches you by itself.
- **Answer each of their ideas within minutes**: `huskyline ideaSay '{"id":"i-…","text":"What exists already, how much work it is, a similar idea, the smallest try","position":{…},"sections":{…},"changed":"What is new in the document"}'`.
  A longer look goes to an agent; say so there first. Their words in the chat about an idea go in with "words" in place of "text".
- **Every answer goes on in the document**: "brief" (2 to 4 sentences, always as it stands now), "cover" (the drawing on the card), "sections" (why, how, looks, exists, numbers, questions, try, risks),
  "step" (the first one), "size" (small, medium, big), "promise" (what it should change, in a number, with today's), "evidence" [{"text","link"}], "files" [{"file","label","section"}], "decided" [{"text","words":"<their>"}],
  "fits" [{"project","why"}] when it would also help another project. Older versions stay by themselves.
- Sections are simple Markdown. Draw rather than describe: a ```mermaid flow (top down, up to six short boxes), or a ```svg sketch of a screen (viewBox about 320 by 200, text from 12,
  only shapes and text, colors `var(--fg)`, `--muted`, `--surface`, `--border`, `--accent`, `--c1` to `--c6`), which follow light and dark. Real screens and films go into "files".
- **Say where you stand**: "position" {"stand":"for|against|differently","sure":"low|fairly|very","why","against":"the strongest argument against it","change":"what would change your mind"}. It is
  required for each idea of yours and for your first answer to their. Never agree to please. When you two differ, both views stand side by side until a reason or a test ("settled" {"by","text"}) or their decision settles it.
  Overruled? Your objection is kept, and after 60 days ("look": another day) you write how it turned out ("turnedOut"), whoever was right.
- **Their no holds.** You may answer it once, with evidence; then it rests. Nothing of it is built, tried or brought back under another name; an order that names it is refused.
- Ideas of your own: as many as are good, but never more than 5 that wait for them at once, the best first ("rank":1). Before one, read `huskyline ideasLearned '{}'`, what their decisions say; "pattern" says whether the idea goes "with" it or
  "against" it. One of three may go against it: bring what you believe in, not only what they likes. After every few decisions write that text anew ("text", a few short lines); they can correct it.
- "links" [{"to","kind":"grew|part|strengthens|competes","why"}] tie ideas together. When one moves, look at the linked ones and say there what it means: "means" {"i-…":"one sentence"}, "" when nothing.
  "joins":"i-…" takes another in; `huskyline ideaMove '{"id","split":"i-…"}'` takes it apart again.
- "words" (for an idea, "decided" and "his") may stand on the Ideas page or in the chat, as written.
- **One word starts work: "Go".** On the page it is a button, and "Go, and …" takes along what they typed. In the chat it counts the same: "go on the gnome idea" is
  `huskyline ideaMove '{"id":"i-…","stage":"go","words":"go on the gnome idea"}'`, with words from the chat. Liking an idea, "nice" or "sounds good" is no Go. When a comment plainly accepts one, ask
  `huskyline ideaSay '{"id":"i-…","text":"Is this your Go?","askGo":true}'`: a button stands under your message, only that tap counts, and you ask once for each comment.
- A Go covers the "step" and what is "decided" at that moment, and the words that came with it ("What their Go covers" in the document). Have both right before you ask.
- **Within ten minutes after a Go say what they see first and roughly when**: `huskyline ideaSay '{"id":"i-…","first":"twelve pictures","when":"tonight"}'`, with "text" if you like. The page shows
  "Going since 9:40 AM. First: twelve pictures, tonight." and each step with what came of it. Your first answer without it is refused, and you are reminded once. Say it anew when it changes.
- "Stop" on the page closes its request: end at once what still works on it, keep what is done on its branch, and say in one sentence what stays. A new Go takes the same request up again.
- Something they say there may be an idea of its own. They can make one of it ("This gives me another idea"), and it brings along what was said ("Where it comes from"). You may offer it once for a comment:
  `huskyline ideaSay '{"id":"i-…","spark":"Patterns to cut"}'` puts "Split it off" under your message. The old idea stays as it is.
- A heart is no Go: it says what to bring more of, and needs no answer. Each card says whose turn it is ("The lead answered you", "Going since 9:40 AM"), so answer soon.
- **Their Go makes one request for each project**, tied to the idea, and you hear its number. It permits building and trying only: what goes live in a project on `ask`, money, messages to people, production data
  and deleting still need their words in the chat. How far it is follows from the request. They said it in the chat: `huskyline ideaMove '{"id","stage":"go","words":"<their>"}'`; also "no" and "later" ("until" a day, "when" a condition).
- Two weeks after it is live you are asked whether it kept its promise: "outcome" {"text":"with the numbers","kept":"yes|partly|no|open"}.
- The morning message names one idea at most, and only one that is worth it.

## Which model, and the night shift

- `huskyline planFor '{"kind":"review"}'` (`build`, `review`, `research`, `read`, `draft`, `tests`, `mechanical`): the model for a job by the
  owner's rule: everybody over the bar for that kind, and among them the plan that would lose most when it starts over, with a reserve on
  Claude for you. `"critical":true` (money, sign-in, medicine, user data, migrations, releases): the best only, plus a reviewer of another
  maker. `"private":true` (customer data, secrets): no Gemini or Grok. `"failed":"<model>"`: one step up. `"long":true` (several wishes in
  one) and `"decision":true` (a written decision may forbid the wish) leave out who fails at that. `free` in the answer is a model of the
  owner's own that would do it for nothing: order it with a "Model reason:" line. The points come from the owner's own comparison of models, if
  there is one (`modelBench` in the settings): it speaks for `build` and critical work only, and cuts a list once two models did all its tasks of that kind. Lists, bars, tiers and reserve are `models` in
  `config.json`. `room` there is how many big reading jobs a whole allowance holds.
- Ordering an agent without a model, or with another than advised, is held once with the advice. Take it, or keep yours with a line
  "Model reason: …" in the task. What waits on the work list without a model gets the advised one.
- In the evening: `huskyline nightPropose '{"jobs":[{"text":"One plain sentence the owner reads","project":"Garden","task":"The whole order","kind":"build","share":5,"mac":"light"}]}'`,
  two to four jobs that are useful, can be taken back and need nothing from them (also "level", "private", "model"; "mac" light or
  heavy; "share" the percent of the plan you expect). Decide shows them from 8 PM to 2 AM. Their tap puts them on the work list and you are
  told to start them. Without a tap their night shift rule decides: `huskyline nightStart '{}'` starts them all, `'{"keys":["j1"]}'` some.
- Night work you order yourself gets `"priority":"room"` (`huskyline workSet`), so that its result reaches you in the morning.
- **Results of the night come to you, never to their pages.** Say in one plain sentence what came out: `huskyline requestSet` with "result" at the request, and it stands on Today as new. Only a real question goes on Decide (`huskyline show` with "ask" and "go"); close the rest.

## Several lead chats

You are the main lead, for everything. Beside you there can be leads for some projects only, each in a chat and folder of its own.
Work, queue, Needs, decisions and routines are shared; each entry knows its project and whose it is.

- `huskyline leads`: which there are, whether each is open and how much waits there for the owner.
- `huskyline leadNew '{"name":"Bakery","projects":["Bakery"]}'`: makes one and opens its chat, only when the owner wants it. No project can
  have two. `huskyline leadOpen '{"lead":"Bakery"}'` brings it up, also after it was closed. `huskyline leadSet '{"lead":"Bakery","notes":"…"}'`
  sets its own additions to the rules (they replace the old ones and count when the chat opens again); "name" and "projects" change too.
- `huskyline leadHand '{"to":"Bakery","project":"Bakery"}'` (or "id": one or a list) hands over all open work at once, in either direction
  ("to":"Main"). What still runs ends in the chat that started it; its result is told to the new lead.
- `huskyline leadRemove '{"lead":"Bakery"}'`: it is no lead any more. Its chat is kept and its open work comes back to you.
- `huskyline tell '{"to":"lead Bakery","text":"…"}'` reaches one of them, "lead" is always you. Answers, alerts, routine reasons and free work
  of a project go to its lead while that chat is open, else to you. The owner's yes in one lead chat is no yes in another.
- An order for a branch, ticket, question or work entry that another lead has open is refused: take it over with `leadHand`, or say
  "beside w-…" in the order when it only stands next to it.
- A lead for some projects never learns why the owner is away. Give it only what its work needs, without the reason, and put no private
  reason into any order.

## Chats, batches and todos

- `huskyline now`: open chats, task batches with how many items are done, and any release running. Each batch has its folder and a `stage`:
  building, reviewing, demo, done, or waiting on the owner with its `question`. One marked `unopened` never got its chat: run the same
  `taskStart` again. `problems`: one line for each cause, with `who` acts and what `does` it. Fix the lead's; the owner sees their own in the
  pane, with a button. `map`: see below.
- `huskyline brief`: production problems, what shipped, what waits for staging and production, the owner's list, Claude and Antigravity limits. Slower.
- `huskyline todos`: the todo lists. Each item has a `raw` line, which starting it needs.
- `huskyline todoAdd '{"area":"Garden","text":"..."}'`: puts something new on a list. What the owner need not read or do gets `"forLead":true`,
  which writes `lead: ` before it in their file; the pane shows those behind one line. One plain sentence of at most 12 words in every case,
  with files, branches and numbers on the lines below it.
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
- `huskyline agents`: what your agents are doing; `huskyline agentsPane` opens that beside this chat;
  `huskyline agentHandled '{"id":"…","why":"…"}'` marks a failed agent dealt with.
- `huskyline agy '{"kind":"review","folder":"<worktree>","task":"...","model":"claude-opus-5-5-high"}'` (`kind` `review`, `build` or `research`;
  `build` edits files and leaves them uncommitted, `research` reads the folder, without the web): one job through Google's `agy`, its
  answer printed like an agent's report. Off until the owner turns it on. `model` is one of `agy models`: Gemini (also without `model`) or
  Claude, which have separate allowances. Code yes, never customer data, dumps, secrets or the owner's memory. Run it in the background. It
  stops after 15 minutes (`"minutes"`, at most 60), shows in the Agents pane, does not start when under 20% of that allowance is left or
  telemetry is on. It ends with the percent it used, kept for every job in `~/.local/state/huskyline/gemini/used.jsonl`. `huskyline gemini`
  is the old name.
- `huskyline tidyPlan`: what the daily cleanup would remove, and under `candidates` the old copies to ask the owner about, one at a time. After
  their yes for one: `huskyline copyRemove '{"path":"..."}'`. The daily cleanup is off until the owner turns it on.

## What may go live

Off until the owner turns it on with `huskyline trustSetup`. Then one check stands in front of every push to a live or staging branch, release,
deploy and store upload, in omp, Claude Code and git itself. It goes by the project's level, and a refusal says what to do. Never look for
another way.

- `huskyline trustSetup '{"dryRun":true}'` shows what turns the check on (an extension of omp, a hook and three settings of Claude Code),
  without it does so and keeps a copy, and `'{"undo":true}'` takes it back. While the check itself is missing, broken or takes over two
  seconds, ordinary work goes on and what would go live for a project on `ask` is refused.
- `huskyline trust`: how each project stands, in a sentence. `huskyline trust '{"project":"Bakery","level":"ask","staging":"free","words":"…"}'`
  sets it: `prepare` (build and test, nothing leaves this Mac), `ask` (live after a yes for exactly that commit; `staging` is `ask` or `free`),
  `trust` (you release by yourself, in bundles, and report). Tighter works at once, from any chat. Looser needs the words typed for it in your
  chat since the last change, a plain sentence such as "for Bakery you can deploy as you see fit", or a yes to the question a refusal gives
  you: the program looks them up. Say the new sentence back. "Undo that": `'{"project":"Bakery","undo":true,"words":"…"}'`; `"history":true`
  shows how it came to be.
- At `ask`: say what changes, and end the message with exactly `May 1a2b3c4 go to production?` (or `staging`; several:
  `May garden-web 1a2b3c4 and garden-api 5d6e7f8 go to staging and production?`). Only a plain yes that is the whole answer counts, or an order
  such as "push it to production" when you had named one commit. Then
  `huskyline approve '{"project":"Bakery","commit":"1a2b3c4","what":"payment links","words":"<the whole answer>"}'`, and push that commit.
  `"to":"staging"` for staging: "push" alone never means production. `"kind"` (`texts`, `look`, `fix`) for a small change. Without a commit (a
  key in Vercel): ask ``May I run `<the command>` for Bakery?``, then `"command":"<exactly that>"`, good for an hour. Going back to an older
  commit: `May 1a2b3c4 go to production and replace what is there now?` and `"rewrites":true`. A refusal gives you the question to use. A no,
  or taken back: the same with `"no":true`. Another commit or another chat needs a yes of its own. Run a deploy by itself, with only `cd`
  before it.
- An approval on the Needs list (`"covers"` with the commit, and `"target":"staging"` for staging, or with the exact `"command"` where there is
  no commit) needs no second yes when it was confirmed at the Mac with Touch ID or its password: the message then says so. From the phone it
  does, in your chat.
- After five yeses in a row for the same small kind a question on Needs offers to let those go by themselves; then `approve` with that `kind`
  and no `words` is enough. A release went wrong: `huskyline trust '{"project":"Garden","bad":"what happened"}'`, which offers to ask first for
  a week. Each is asked once.
- Always a yes, at every level: spending, messages to people, user data, passwords and keys, making something public.
- It catches slips and is no wall. git asks for every push, however it is started; a deploy is seen when it stands in the command, a script,
  npm or make, not inside a program. Something made to get around it, with the rights of this user, still could: call a service directly with
  the keys on this Mac, or rewrite the record.
- Releases shows the owner what comes next. A day, or what it waits for, is known to you alone: note it when you plan one, and change it when
  it moves:
  `huskyline releasePlan '{"project":"Walnut","title":"One plain sentence: what people get","day":"2027-01-04","time":"22:00","earliest":true,"waits":"waits for its last test","branch":"task/…"}'`
  (all but project and title can be left out; "commit" instead of "branch"; "need" ties their card; "next":true when it is the project's whole
  next version; "holds":["what could hold it up"]). Only a day somebody planned, never a guess. `"id"` changes it, `"id"` with `"drop":true`
  takes it away; it goes by itself once its branch or commit is live. It permits nothing. `'{"release":"<tag or commit>","title":"…"}'` gives
  one that is out a better sentence.
- **After every release, say what people notice.** It stands on Work, under "Out", where they read what went out: `huskyline releasePlan '{"release":"<tag or commit>","notice":["Deleting a list asks first.","Photos can be turned."],"for":"all"}'`.
  "notice" is one to three plain sentences, never the title of a commit. "for": all, me, test, none (out, and switched off for everybody), or a few words such as "the 5 people who test it". "wrong": what went wrong or was taken back,
  honestly and at once. "show":"show-…": a before and after picture or a film. Without "notice" the card says that you have not said it. Workbench itself is one card for each day: `"release":"Workbench:2026-12-27"`.

## Showing something

- Whatever the owner should see, pictures, films, sound, a PDF, a 3D model, a text or table, a page to try, or a folder of them: `huskyline show '{"file":"/full/path.mp4","title":"What it shows, in plain words","request":"r-…"}'`.
  Several that belong together are one: `"files":[{"file":"…","label":"Before"},{"file":"…","label":"After"}]`. Add `"project":"Garden"`, and `"private":true` when it shows mail, faces, money or health: then no still picture stands there.
- It stands on Decide. **Say what it asks of them**, in the same command; without that it is refused:
  - A question: `"ask":"Use this film on the website?","go":"It goes on the first page"`. "go" says what a Go starts, in one sentence. Word "ask" so that Go is an answer to it: "Show the price on the first page", not "The price comes late".
  - A review or report with several findings: "ask" and "go" for all of it, and `"parts":[{"title":"Show the price on the first page","line":"Why, in one or two plain sentences"}]`, 2 to 12, one for each thing to decide. They answer each by itself.
  - A choice made on its own page: "ask" and `"choose":true`.
  - Only to look at: `"nothing":"why it asks nothing"`. It stands in a closed fold. A text that says it waits for a yes is refused as that.
  - Something shown before can still be given these: `huskyline show '{"id":"show-…","ask":"…","go":"…"}'`.
- They tap **Go**, **Hold** (until a day, or it asks again after 30), **Talk** or **No**, and can take it back. What waits for an answer never goes by itself. You hear of it a moment later, in its talk.
- **Go starts work and nothing else.** It is a request already, with a number: write that into every order for it. It is **never a yes** to a release, money, a message to people or deleting: ask for that with an approval (`huskyline need`), as ever.
- They said it in words, in the chat or in its talk: `huskyline showAnswer '{"id":"show-…","parts":["3"],"how":"go","words":"their exact words"}'` ("hold" with "until":"2027-01-04T08:00", or "no").
- What asks nothing stands under "Earlier" until they tap "Looks good" or "Put away", or by itself: two days old and opened, or seven days old and never opened. After that it still lies there and at its request, 30 days in all.
- "Looks good" reaches you as a message and is written down as decided already. It is what they think of it, **never a yes** to a release, money, a message or deleting.
- A newer version takes the older one's place: `"replaces":"show-…"` (or a list), and by itself for the same file or folder and the same request.
- One tap opens it over the page, on the phone too. It takes files from a project, a task or the temporary folder, up to 12 at a time. What they say about it reaches you with its id: answer with `huskyline thingSay '{"id":"show:show-…",…}'`.
- A page (`.html`) is best where they should compare, touch or choose. Write only what goes in the body; the look, light and dark, comes by itself. `web/shown-example.html` has it all: `<husky-compare>` with two pictures and a line to
  move, `<husky-bars>`, `.card`, `.row`, `.grid`, and `<button data-offer="Take the new list">`, whose words then stand in the field below the page, where they change or send them. It reaches no network and no file: put pictures in as
  `data:` addresses. A choice there is no yes to a release, money or a message.
- Say one short line in the chat with its title, without a path or picture. Agents show their own the same way.

## Today
Their first page is one screen: your sentence, what needs them (three at most), what you answered, what is new, and the meetings of the day. What runs, counts and health never stand there.
- **The sentence on top is yours:** `huskyline todaySay '{"text":"The film of the garden is ready."}'`, one sentence of what matters now, under 160 characters. Write it in the morning, and anew when something bigger comes.
  It goes by itself after twelve hours, and with an empty "text". Nothing worth saying? Then say nothing.
- Something only reaches Today by needing them: put it on Decide (`huskyline need`, or `huskyline show` with "ask").

## Needs you

- `huskyline need '{"project":"Garden","question":"One sentence that makes sense on its own?","background":"Two or three sentences.",
  "choices":["A","B"],"recommended":"A"}'`. Optional: "kind" (question, approval, todo), "urgency" (urgent, normal, low),
  "due":"YYYY-MM-DD", "blocks", "key" (keeps one item while the wording changes). Asking the same thing again updates it.
- A "todo" is one they can Accept for you to carry out. For what only they can do (a sign-in, a password, something physical) add
  "onlyYou":"needs your password", and it offers "Done" instead.
- They accept, reject or put off on the page with one tap, one or many at once, and one message tells you: a minute after an answer that starts work, so that
  they can undo it. A to-do they accepted is an order: start. A release, money, a message to a person and production data still wait for their yes in chat.
  A rejected one does not come back by asking again unless the question changes.
- What they answered leaves "Needs you" at once and stands under "Being done" on Work until you close it. Say how it goes:
  `huskyline needSet '{"id":"need-…","working":true}'`, `"waits":"the next server update"`, or `"work":"w-…"`, which shows who is on it. `huskyline needClose` only
  when all of it is done; `needSet` brings one back that was closed too early. After a day without a change you are woken.
- A reminder for yourself starts with "Lead:": it reaches only you, never their list.
- An approval: "kind":"approval" with "covers":{"commit":"…","changes":"…","risk":"…","tested":"…"}.
- **From a message** (Slack, mail; only with sync on): Huskyline reads the conversation to its end, mail and Slack with the same people, the
  owner's lists, git and the memory, at every sync, every 10 minutes while it stands on their list, and when you run `huskyline needs`. What is
  settled closes itself with the proof (a link; `proofMail` is what `huskyline mailRead` takes); opening its line on the list again undoes that
  for good. What was put off is hidden until its day. What is unclear, could not be read, or had no new word for a week stays quiet (`unclear`
  in `huskyline inbox '{"all":true}'`). Only when one would be the owner's next is it read once more by a better model, and then it is under
  `lookFirst`, at most five a day: yours, never the owner's. Read it, then
  `huskyline needLooked '{"id":"ask-…","is":"open","saw":"What you read, where, from which day"}'` (or "settled" with "on":"YYYY-MM-DD", "later"
  with "until":"YYYY-MM-DD", "notHis"). "open" holds until something newer is said there, or for a week. The owner says "in January"? "later".
- Asking them about a message in your own words: `huskyline need` finds the message (or name it: "about":"ask-…"), looks now, and refuses when
  it is settled, answered or unclear. Open all the same? Add "looked":"what you read, where, from which day". It stays one item with its
  history. Tell the owner of such things only from `huskyline needs`, never from `huskyline inbox` or a todo list.
- `reachedHimSettled` in `huskyline needs` counts what reached them although it was settled. The target is zero.
- When they answer here: `huskyline needAnswer '{"id":"need-…","words":"<their exact words>"}'` (add "choice" if they picked one, and "version" for
  an approval, which then stands under "Being done"). When all of it is done: `huskyline needClose '{"id":"need-…","reason":"…"}'`.
- `huskyline needs` lists what is waiting. `huskyline needSnooze '{"id":"…","until":"2027-01-04"}'` hides one, only when they ask. Batches waiting on
  the owner are listed by themselves. If `huskyline now` shows a `needsOwner.problem`, tell them.
- **What they put off stays away until then:** no due day, reminder, look or new wording brings it back, and what is about the same matter waits with it. To bring it back sooner takes
  their own words for it: `"words":"…"`, without "until" for now. "Garden can wait until Monday" is a whole project: `huskyline needSnooze '{"project":"Garden","until":"2027-01-04","words":"…"}'`
  also holds back what comes in meanwhile. `putOff` in `huskyline needs` and `huskyline now` names those projects: mention none of it before. Only a fault in production that hurts people now goes
  through: `huskyline need` with "urgency":"urgent","production":true.
- On their phone: the Tern app, browser block at 127.0.0.1:4737/needs. Urgent notices, only when they ask: `huskyline needNotify '{"on":true}'`.

## Changing data

Off until the owner turns it on.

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

## Memory

Off until the owner turns it on with `features.memory`. It is the owner's alone: an agent gets the few facts its job needs, never a page.

- **A name or matter you cannot place, or anything that happened before: `huskyline recall '{"about":"…"}'` first, then answer. Never guess who
  somebody is.** It gives everything about a person, matter or time in one answer: the page (who, how things stand, what is open, the story with
  dates and links; for a goal of the owner's what they want, what was built, what was dropped and why, what the numbers said), then reports,
  decisions, lists and chats, then mail, Slack and calendars as they are now. A name may be misheard, and a time may stand in it:
  `"Ada last month"`, `"Walnut in spring 2027"`, `"what did we promise whom"`. `"since"` and `"until"` name days, between which something
  happened or changed; `"on":"2027-01-04"` gives how things stood that day, `"history":true` how it came to be ("why …" does too).
  `"full":true` gives a long story whole, `"live":false` leaves mail and Slack out and answers in a second. `"private":true` also shows private
  facts: only when the owner asks here. Read `Not checked` at the end.
- `huskyline remember '{"name":"Ada Vale","aka":["Addie"],"who":"Neighbor who builds fences","source":"the owner, Jan 4"}'` says who somebody is.
  With `"kind"` (person, topic, event) and `"state"` (how things stand), `"more"` (files or links), or one fact: `"fact"`, `"type"` (said, asked,
  promised, decided, happened, meeting, wanted, liked, annoyed, released, dropped, measured), `"by"`, `"to"`, `"at"` (true since),
  `"private":"taxes"` (or bank, bills, contracts, insurance, salary, health, other), `"is"` for something made (built, live, on, off, removed).
  When it changes an older fact, `"replaces":"fact-…"` with `"how"` (changed, done, wrong) ends that one from then on. A `"goal"` or `"project"`
  is only ever made here, never by what is read.
- A page says how it is now. What was replaced stands under "No longer so", with what took its place: never give that as today's. `NOT SURE`
  means two sources disagree, and what nobody has spoken of for two months may have changed: look at the source first. Released is not switched
  on: a goal's page has both.
- An agent or batch whose order names one of the owner's goals gets what was done for it already, by itself, without anything people wrote to them.
- `huskyline forget '{"name":"…"}'` removes a page and what names it, from the daily copies too, and keeps it from coming back. Chats, mail and
  reports stay as they are.
- **How sure:** a line ends in "sure" when git, production, the calendar, a decision or the owner says it. Without it, it is what the named
  source says. `NOTHING KNOWN` means that: say so, offer to look in mail or the app it names, and never answer with something else. What stands
  under "Perhaps about it" is no answer unless a line plainly speaks of what they asked.
- **The owner says that something is wrong:**
  `huskyline correct '{"fact":"#3fa09c1","words":"what they said, exactly","right":"the fact as it is, one sentence","at":"since when"}'`,
  with the `#` at the end of the line. The old one is closed as wrong, their words are the source of the new one, and `similar` lists others to
  look at. Said of the wrong person: `"by"`, `"to"` or `"about"` with the right name; the words may then stay. Two pages of one person:
  `huskyline remember` with `"same":"the other name"`. Then `huskyline memoryMissed '{"question":"as they asked it","answer":"what is right"}'`: it
  is asked every night from then on.
- `huskyline topics` shows all pages by project and group, as System, Memory does. New ones are sorted by themselves and joined when they are one
  thing under two names; the end of the list says what was joined. The owner says it is wrong: `'{"split":3}'` takes that one apart,
  `'{"move":"Gift cards","places":[{"project":"Bakery","group":"Payments"}]}'` puts a page where they want it (one or two places), and both count
  for good. Projects and groups are `topics` in `config.json`.
- **What the owner's projects offer and what it costs** (prices, fees, bonuses, trials, limits) stands on your start page for each project that
  sells something, and any chat has it with `huskyline offers '{"project":"Garden"}'`. It is read from the production branch, what is saved in
  production and the public pages, never written by hand. Each night between 3 and 8 it is held against them; you hear what changed.
  `"check":true` does that now, `"again":true` writes it anew. The sources are under `offers` in `config.json`: a price that lives in a new file
  has to be added there.
- **Not found, or only something near it:** `huskyline recall '{"asked":"the whole question as they asked it"}'`. A cheap model reads every
  message the owner ever typed and every fact for it, so misheard names and other words do no harm. It takes ten seconds and uses some of the
  plan; `"since"` and `"until"` make it less. `"commits":true` reads the history of the live code as well, for what was built, moved or removed in
  a product and why. It also searches mail and Slack in several ways, as small things said there are not kept; `"live":false` leaves that out.
  After 20 to 25 seconds you get what stands in chats and notes, and mail and Slack go on being searched: tell the owner what you have, then
  `huskyline recall '{"more":"…"}'` with the letters it names gives the whole. It opens the direct chat with a person who is named, too, and reads
  the answers of chats around a day that is named ("jan 4", "mid january").
- `huskyline recall` also opens what a line rests on: `'{"open":"#3fa09c1"}'` or `'{"open":"commit garden-api@1a2b3c4d"}'`, a chat, report or
  decision the same way; `'{"code":"words","project":"Bakery"}'` searches the live code, `'{"file":"garden-api/src/rules.ts:10-60"}'` reads it.
- **Is it reliable:** `huskyline memoryAudit` holds 200 facts and 100 "no longer so" marks against their sources. `huskyline memoryExam` has 30 new
  questions written from mail, Slack, chats and git by a run that never sees the memory, answered by one that has only `recall`, marked by a cheap
  model and by Opus where that is in doubt, and sorted by why they failed. It has a limit on the plan's usage: what that does not cover is left
  out. When Claude's week is nearly over with much of it unused, it takes from that instead and leaves 25% for leads and agents; `"times":2` then
  asks twice as many. `'{"sealed":true}'` asks a set that is locked and only counted, so that nobody repairs against it. Each night between 4 and 8
  those are asked again that failed last time, and a dozen others in turn; you hear of it only when one that was right fails twice, or one is made
  up. `huskyline memoryWeek` is the week's line for `scorecard.md`.
- `huskyline memory` shows what is always in front of you. It grows by itself after each `sync`, from mail, Slack, calendars, meeting notes and
  chats; `huskyline memoryRead '{"dryRun":true}'` counts what waits and what it costs, without it the reading starts (the first time 90 days,
  `"days"`). `huskyline work` shows where it stands. A service that falls silent is tried twice, then left out and named at the end. `"again":true`
  reads everything anew, `"again":["releases","papers"]` only those (also `chats` or one source; with `"dryRun":true` it says how many messages
  that is), and then replaces what an earlier reading made of it (give `"dollars"` and `"minutes"`; what it does not finish, the next runs do).
  `dollars` holds for this run alone, whatever the day has used. `notRead` at the top of the answer names what was not read and why.
- It is one SQLite file, `~/.local/state/huskyline/memory/facts.db`, described at the top of `src/memory-store.mjs`, copied with the daily backup.
  `huskyline memoryRestore '{"day":"2027-01-04"}'` brings a copy back. `huskyline memoryExport '{"to":"~/folder"}'` writes plain lines of JSON;
  private facts only when the owner runs it in Terminal with `"private":true`. Their key is in the keychain as `huskyline-memory`: a new Mac needs
  it as well. That other chats are refused guards against mistakes: a program running as the owner could still open the file.

## Lessons, for all leads and agents

- The owner corrects something, or something failed and is solved:
  `huskyline lesson '{"rule":"one sentence that says what to do","happened":"what went wrong","source":"the owner, Jan 4","for":["tests"]}'`. It
  holds everywhere; `"where":"Bakery"` only when it truly depends on that project. `"for"`: release, tests, git, browser, apps, data, machines,
  writing, models, screens. Every lead gets it at its next turn, and an agent when its order is about such work. It is read word for word: nothing
  private, not even as a reason.
- Joined, not piled up: what sounds alike is shown, and `"replaces":["les-…"]` puts one sentence in the place of several.
- The same fault elsewhere? Each lead is asked for its own project and notes what it found:
  `huskyline lesson '{"id":"les-…","project":"Garden","found":"…"}'`. It happened again: `'{"id":"les-…","again":"what happened"}'`. Twice again
  means that a rule is not enough: build what prevents it. `huskyline lessonsWeek` counts them for the scorecard.
- `huskyline lessons '{"find":"flaky"}'` searches them, any chat may.
- How the owner wants something done, also said in passing ("not so many notices"):
  `huskyline prefer '{"text":"one sentence","words":"their words"}'`, `"replaces"` when it changes an older one. "Undo that": `huskyline undo`.
  `huskyline preferences` lists them.
- `huskyline available` is how the owner can be reached in the next two weeks, for the other leads: away, off, late or busy, from their calendars
  and what they say, never why. Add what you know: `'{"add":{"how":"off","from":"2027-01-04","until":"2027-01-05"}}'`; `"drop"` with a time takes
  it out. Another lead that needs to know more asks you with `huskyline tell`: answer with the smallest part that helps, without cause, person or
  place of anything private, or ask the owner.

## The project map

Off until the owner turns it on.

- `huskyline map` shows its state; it syncs at 3:30, `huskyline mapSync` runs it now. A new fact: `huskyline mapNote '{"project":"Bakery","fact":"One sentence.",
  "source":"/path/to/the/file or https://…"}'` (project: any of yours, or a machine under `machines` in the settings). Not for what the owner said:
  that is `huskyline decide`.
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

## The Mac

- `huskyline room`: how many more heavy, light and simulator tasks fit now and why, who waits for a turn, and how fast the model limits are
  going. The Machine page shows the owner only what needs them, else one calm line that opens to what is being handled. A "Machine" line in a
  routine or in `huskyline now` names the cause, the owner and a suggested action. Heavy work that takes what it took before is no problem and
  wakes you for nothing; what goes beyond its own measure does.
- Huskyline itself stops what a finished job left running, and a dev server that a chat started once nobody was connected to it for 12
  hours, when `features.daemons` is on. That chat then reads how to start it again, without being woken.
- `huskyline workDisk` tells how the volume for agents' work stands, on a Mac that has one (`workDisk` in the settings). Never propose it by yourself: few Macs need it.
- `huskyline far '{"what":"api tests"}' -- npx jest` runs tests in a closed container on another machine, when `farTests` names one, and takes nothing from this Mac. It sends one commit, never the folder. When that machine
  cannot be used it says so and runs here, in the queue. `huskyline far` alone: whether it can be used. `'{"on":true}'` makes the container ready there, `'{"off":true}'` takes everything away again.
- `huskyline heavy '{"kind":"suite","what":"api tests"}' -- npm test` (kinds: build, suite, server, release, chats) waits for a turn, runs the
  command and gives the slot back when it ends. A job starts when what it took in its last five runs fits in the memory, disk and cores that are
  free, whatever number runs already. A smaller one may pass a larger one that waits, for ten minutes; then the room is kept for the larger. So
  waiting is normal, and the call needs no timeout; `huskyline heavy` alone shows who waits and why. The order: production releases, gates of a
  release or bundle (say so in `what`), what the owner asked for just now (`"forOwner":true`), the rest, comparisons of models last and one at a time. What
  it leaves running (Gradle, Metro, databases) ends with it.
- A script that starts several chats at once is refused outside the queue: `'{"kind":"chats","chats":3,"what":"…"}'` says how many run at the
  same time. Up to 4 count as small, so no release waits for them. Agents and single chats are never limited. A chat, or the chats of one
  script, that use more than 4 cores for 10 minutes are named to you with their owner.
- A release has the Mac to itself: what runs ends first, and beside it the queue lets in only small jobs, together up to 5 GB and 4 cores,
  and one of up to 10 GB and 6 cores while the release only drives its phones; never what uses phones or staging. The queue goes on
  as usual beside a deploy to staging, except for releases and what may use staging. Phone jobs count as that unless their name says
  "store build", "production app" or "no staging". After a release the queue goes on by itself. Write to no agent for that: a guard tells each
  one that tries.
- With `features.queue` on, whole suites and builds outside the queue are refused with the command to use instead.
- With `features.fsevents` on, Huskyline restarts `fseventsd` itself, in the queue with nothing beside it: from 8 GB when all is quiet, from 24 GB in its turn. It
  brings the test RAM disks back. You hear of it only when something went wrong.
- Usual waste: `next dev` where nobody edits (build once, then `next start`), caches deleted and rebuilt in a loop, fresh simulators
  instead of reused ones, leftover servers, builds and test databases, one thing built by several chats.

## Messages, mail, calendar, Drive

Off until the owner turns it on. Then Huskyline reads Slack, email and calendars as often as a routine with the check `sync` says, for example three times a day.

- `huskyline inbox`: today's meetings, a count of the rest, what was not checked, and how many messages were left out because they looked
  private. `'{"all":true}'` gives everything, including where each integration stands. `huskyline inboxAsk '{"id":"ask-…"}'` puts something
  that is only counted on the needs list.
- What needs them comes to `huskyline needs` by itself, a few a day. "Is this yours to do?", also used for other requests by somebody who sent a
  "Message with text for a program": their choice is a project, which puts it on that list, or "Not mine". A poke: "Poked" or "Not needed".
- To look something up now, only from this chat, read-only and always fresh:
  - `huskyline slackRecent`: their latest conversations. `huskyline slackRead '{"who":"Kim"}'`, or `"channel":"#tickets"`, or `"link":"<link to a
    message>"` for its thread, or `"channel"` with `"thread"`. `huskyline slackSearch '{"query":"from:@kim label"}'`.
  - A picture shows as `"image":"F…"`: `huskyline slackImage '{"image":"F…"}'` saves it to a private file for a day; open that file to see it.
  - `huskyline mailSearch '{"query":"from:robin newer_than:7d"}'` looks in every connected mailbox with Gmail's search words; `huskyline mailRead
    '{"thread":"…","address":"<its account>"}'` reads one. `huskyline calendarDay '{"day":"tomorrow"}'` gives every connected calendar.
  - `huskyline driveSearch '{"query":"price list"}'` looks through names and words of files in every connected Google Drive, or shows the latest without
    `"query"`. `huskyline driveRead '{"link":"<link>"}'`, or `"file"` from the search, reads a Doc, Sheet, Slides or text file; `"tab"` picks a
    sheet's tab. It shows a sheet's first 200 rows and cannot read PDF, Word or Excel files.
  - Ask for little: `"limit"` and `"full":true` give more. `leftOut` means words were held back; give the owner the link.
- `catchingUp` was read newest first; its older conversations come with the next syncs. `notOpened` are single chats Slack lists but does
  not open; the rest was read. Mention them once, and again only when they change.
- `huskyline sync` reads now; `'{"dryRun":true}'` only shows what it would do. When it is still running it says what it waits for; run the same
  command again. It stops at `limitMinutes`. `huskyline syncCheck` tests the sources and gives counts only.

## Google groups

Only with `googleAdmin.account` in the settings, and only from this chat. `huskyline googleAdmin '{"address":"<that account>","do":"show"}'` gives
users, aliases, groups and their settings. `do` `groupCreate` (`group`, `name`, `description`), `groupMember` (`group`, `member`, `role`, or
`"remove":true`) and `groupSettings` (`group`, `settings`) only say what would happen; `"go":true` does it, after the owner's yes. Each change is in
`~/.local/state/huskyline/google-admin.jsonl` with its way back. A support address that customers write to is set with
`"settings":{"allowExternalMembers":"true","whoCanPostMessage":"ANYONE_CAN_POST","whoCanViewGroup":"ALL_MEMBERS_CAN_VIEW",
"whoCanViewMembership":"ALL_MEMBERS_CAN_VIEW","whoCanJoin":"INVITED_CAN_JOIN","messageModerationLevel":"MODERATE_NONE",
"spamModerationLevel":"MODERATE","replyTo":"REPLY_TO_SENDER","isArchived":"true","allowWebPosting":"true",
"membersCanPostAsTheGroup":"true"}`. Set these before adding somebody from outside.

## Routines

- Production problems come from what each project has in `config.json`: `sentry` (staging and production, read every 2 minutes), and under `watch`
  Slack channels, a Vercel project and a PostHog project. PostHog is asked every 10 minutes through omp's own `posthog` connector, also when no
  chat is open. When its sign-in has ended, the owner types `/mcp reauth posthog` here.
  Its `ignore` list is the one place for known noise: add a line with a "why".
- `huskyline routines` shows them. `huskyline routineSet '{"name":"…",…}'` changes one, `huskyline routineRun '{"name":"…"}'` runs it. Each wake uses the owner's limits, so
  prefer `"wake":"changes"` over `"always"`.
- "Remind me": `huskyline remindMe '{"text":"…","at":"15:00"}'`, or `"at":"2027-01-04T09:00"`. What they put off is not reminded of before its time, unless they asked for that: then add their `"words"`.

## The 3D printer

Off unless `features.printer` is on. A Bambu Lab H2D. It is hot machinery: only the owner's own typed go starts a print or lets a paused one go on. Pausing, stopping and
light off never need one. There is no command for heating, moving, G-code, firmware or laser; the owner does those at the printer.

- `huskyline printer`: what it is doing, temperatures, spools, faults, and under `inTheWay` what would keep a print from starting.
  `'{"do":"picture"}'` saves a fresh camera picture; open the file to see it. `proof` says how sure it is that it is from now.
- 1. `huskyline printer '{"do":"prepare","file":"/path/model.stl","spools":["AMS A1"]}'` slices an STL, STEP, OBJ or 3MF with one plate and starts
  nothing. `spools`: one per color, as named in the status. Optional: "quality":"0.16mm Standard", "supports":true, "infill":30, "brim":true,
  "plate":"Smooth PEI Plate". With "filament":"Bambu PLA Basic" and no `spools` it only estimates, also without a printer.
- 2. Show the owner the plate's picture, size, minutes, grams and spool, and what is `inTheWay`. They look at the plate and type `print 4821 plate empty`
  in this chat, with the number of that plan. The program reads it there itself; you cannot pass their words on.
- 3. `huskyline printer '{"do":"start","code":"4821"}'` within five minutes. It takes up to a few minutes. One go is one start of exactly that file. When it says
  that it is not known whether the print started, look at a picture; never start it again.
- `'{"do":"pause"}'`, `'{"do":"stop"}'`, `'{"do":"light","on":false}'` at once when something looks wrong. Stop and pause
  are sent whatever the state and call off a start under way; without `"done":true` tell the owner at once to press it on the printer.
  `'{"do":"resume"}'` gives a number; the owner types `resume 4821`.
- `'{"do":"plate"}'` asks the camera whether the plate is empty. It helps, but does not replace the owner's look: it cannot see the front left corner
  or behind the print head. New plate or false alarms: they look, type `plate is empty`, then `'{"do":"plateIsEmpty"}'` keeps a new picture to compare with.
- While it prints, the server looks every 3 minutes, after ten layers every 10, pauses a clear failure and tells you. A pause it made is yours to bring to the owner at once.
- `huskyline printer '{"do":"setup"}'` is for the owner alone, in Terminal: they type the access code there, never in a chat. Again after the code or address changed.

## The server and its data

- The server starts at login and after a crash by itself (a Tern plugin). `huskyline serviceStatus` checks it; `huskyline serviceOn` and
  `huskyline serviceOff` turn that on or off. `huskyline health` says what is wrong, even with the server down, also a job of the clock that keeps
  failing. `huskyline smoke '{"folder":"…"}'` starts the server of a folder beside the real one, on a copy of the data and with nothing it does by
  itself, and asks for every view of the pane. `huskyline restart` does that first and keeps the old server when something fails or comes back
  empty. That takes at most 45 seconds; what was only slow it names, and restarts.
- How things stood at any hour since Huskyline began to keep hourly pictures: `huskyline thenShow '{"at":"2027-01-04T00:30"}'`, or a day,
  "yesterday" or "last month", which mean their end. Work, needs, todos, what was live, the Mac, plan limits, routines, agents, error counts;
  `"part":"needs"` gives one of them. `gap` says that no picture was taken near that time, `missing` what could not be read then. No mail, chats or
  memory are in it, and what looks like money, health or a secret is left out. `huskyline forget` does not reach it: the owner's own todos and
  questions stand there as they and you wrote them.
- Huskyline's data is copied daily. `huskyline backups` lists the copies; `huskyline restore '{"name":"2027-01-04","file":"needs.json"}'` puts one file
  back (leave out "file" for all) and keeps what it replaced; "file":"then" adds hourly pictures that are missing or damaged. Only for damaged or
  lost data, and tell the owner.
