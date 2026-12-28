# Changing a Huskyline pane

Say what you want in any chat about Huskyline, for example "on the Decide page, put Snooze before Reject" or "add a
tab that shows my print". Nothing of Tern has to be changed or built for it. The rest is for the chat that does it.

## Where things are

One pane holds everything. Its bar has five tabs: Today, Decide, Chat in the middle, Ideas and Work. System is the gear on top of every
page, with a dot when something there needs the owner; it begins with a plain list of its pages (`system.luau`). The three dots beside
it say what a page is for and read it anew, so `h.head` has no buttons for that. The views of a tab stand in one row on top of it, four at most on a phone; its
parts, like the lists of the todos, in a row below. What is `behind` a view has no word there: that view leads to it. Files are in
`tern/panes/`:

| You want to change | File |
| --- | --- |
| Which tabs there are, what is below them, their order | `views.luau` |
| Today: one screen, and the meetings of the day | `today.luau`, `ready.luau`, `src/ready.mjs` |
| Decide: what stands on it and in which order | `decide.luau` |
| Reviews, films and pictures made for you, on Decide and at a request | `look.luau`, `src/asks.mjs`, `src/shows.mjs` |
| Questions and approvals, and "Being done" on Work | `needs.luau` |
| Ideas: what nobody has decided yet, with its drawings and its talk | `ideas.luau`, `../ideas.css` |
| Work, Now: what is under way and what comes next, by project and in your order | `requests.luau` |
| Work, Done: what is finished | `done.luau` |
| Work, Out: what went out, day by day | `releases.luau`, `src/train.mjs`, `src/release-plans.mjs` |
| What lies behind them: what runs and was done today, agents, chats | `jobs.luau`, `agents.luau`, `chats.luau` |
| Todos, the next batch, a new project | `todos.luau`, `project.luau` |
| Memory: people, goals, topics, decisions | `memory.luau`, `decisions.luau` |
| The magnifying glass: finding, telling the lead, and what came back | `line.luau` |
| System: the Mac, routines, AI plans, permissions, and Memory | `machine.luau`, `routines.luau`, `plans.luau`, `permissions.luau` |
| What a tab without content offers | `starts.luau` |
| The first hour of somebody new, and what may be read | `connections.luau` |
| What lists have in common: a line, a heading, finding, "All fine" | `rows.luau` |
| Tabs, Undo, fields, how often panes read | `shell.luau` |
| What each page is for: its sentence and what "?" says | `../about.json`, drawn by `about.luau` |
| Subjects, and the blocks above the talk of one | `subjects.luau`, `blocks.luau`, `src/subject-blocks.mjs`; which blocks one has is written with `huskyline subject`, not here |
| "Chat" in the bar, while it opens the lead chat in Tern | `leads.luau` |
| What opens over a page, and the small card of a thing | `sheet.luau`, `thing.luau` |
| How a time, a size or a count is written | `words.luau` |

The frame gives every page the same: it scrolls by itself below the line on top and keeps its place while they are elsewhere,
and after two screens a button "To the top" stands at the bottom right. A tap on the tab they are on does the same. On a phone the
tabs are a bar at the bottom, on the Mac they stand on top, at the same time: `../pane.css` decides it for each screen. What is
opened over a list says so with `inner(state)`, its id or nil, and is a page of its own; `private = true` keeps nothing of a page
unseen. A row with `role = "huskyline.stay"` stays in reach while the page scrolls, like Back or a field that looks for a name.

Commands and the "waiting on you" widget are in `tern/window.luau`, the + menu in `tern/plugin.toml`. What the numbers and
rules are comes from the server in `src/`, never from a pane.

## A view

A file that returns a table, its name in `views.luau`, and its words in `tern/about.json`. That is all; for a command of its own add a line in
`tern/window.luau`.

- `id`, `label` (its sub-tab), `title` (of the pane while it shows), `every` (milliseconds between two readings, else ten seconds)
- `new(saved)` gives its state, `save(state)` what outlives a restart
- `load(state, h, done, asked)` puts the server's answer in `state.data` and calls `done(problem)`; `asked` when it was asked for just now
- `view(state, h)` gives the nodes, first `h.head(title, more)`; `dock(state, h)` those at the bottom
- `tap(state, h, verb, arg)` for what decides something: `ui.button("Stop", { actions = { click = h.tap("stop", id) } })`
- `act(state, h, verb, arg)` for what only changes the view: `actions = { click = "open=" .. id }`
- `count(state)`, the number on the tab: only things that wait for the owner
- `parts(state)` when one view stands as several sub-tabs, `{ { id, label } }`; the chosen one is in `state.part`
- `leave(state)` when he goes to another view: nothing private stays behind
- `change(state, h, id, value)` for the `change` events of an `image` or `carousel`. Any program could send one, so it only
  fills in what a button with `h.tap` then sends
- `foot(state, h)` a line between the page and what stands at the bottom. Leave its right end free: the way to the top stands there,
  on every page, by itself
- `scrolled(state, top, at)` when the page came to rest after scrolling; `at` also has `view.h` and `content.h`. `h.to_top()` and
  `h.to_newest()` glide there
- `pop(state, h)` draws a window of its own with `h.pop`, after `h.show_pop("view")`; `h.close_pop()` closes it
- `known(state, id)` is `{ title, line, new, tone }` of one thing, for `h.card("request:r-000002")`: the small card that names a thing
  anywhere, the same on every page (`thing.luau` has the kinds). A tap on it leads to `pick`. Nil when the thing is gone
- `pick(state, h, id)` for a tap elsewhere that leads to one thing in it: `h.go("needs", id)`

`h.about(project)` is the sentence of a project (`about` in `config.json`), to stand under its name. `h.pop(key, title, nodes)`
draws a window over the pane.

`h` also has `ask(method, body, done)`, `as_owner` (the same with their key), `field` and `typed`, `fold`, `confirm`,
`offer_undo`, `toast`, `reload`, `open(url)`, `visible()`, `blob(bytes, mime)` for a picture, and `moved(id)`: call it when
the order of a list changed, and a tap that was already on its way is left out. What only the owner may see or do is in
`src/owner-server.mjs`. `h.ask("todos", {}, done)`, without words of its
own, is for a view of the server: it is answered at once with what was read last, and a newer one follows by itself. Name it in
`src/pane-views.mjs`, with how fresh it is kept and what of it the pane draws. `h.anew(method, done)` waits for a new reading.

A card on Today or Decide is the same table with `card(state, h)` in place of `view`: one node, or nil when there is nothing to say. Its
name goes in `cards.luau`. It writes view-only clicks as `h.act(verb, arg)`.

A part of an answer that a view relies on goes in `PARTS` in `server.luau`, so that a strange answer never breaks a pane.
`huskyline smoke '{"folder":"<your worktree>"}'` starts its server beside the real one, with a copy of the real data, and asks for each.

## How it looks

What is taken care of needs nobody's eye. So on top stands what needs the owner, with a button, or one
calm line: `rows.calm(h, rows.fine(n), { { text, who } })`, which opens to what is being handled and who is on it. Yellow and red
only for what he must act on. A tap on a thing opens it in its place, with all of it and all he can do with it, and does nothing else:
nothing moves, disappears or changes its state by being opened. What is new loses its mark in place and moves at the earliest at the next
visit; moving something is a button of its own, with Undo. Draw with Tern's
own kinds and tones, no colors or styles of our own: `tern docs guides/design`.

Three questions for every page before it goes live. Does he know after three seconds whether all is well? Is there something he
can do, with a button? Is every word one they would use themselves, and no address, id, branch or unit they do
not know? What is empty is not there at all, and a view that is not good yet is not in `views.luau`.

**Opening something.** `h.sheet({ id = "request:r-000002", title, files = { { kind, file or blob, label } }, at })` lays it over the
page: pictures, films, sound, PDFs, models, texts and pages, several to swipe through. Closing leads back to the same place, so
nothing of ours opens a browser or a page of its own. The kinds and what each needs stand in `sheet.luau`; what `huskyline show` made is
opened by `look.luau`.

**Talking about it.** In the sheet every thing has its talk (`talk.luau`, `src/talks.mjs`). A page only offers the way there:
`h.talk_button("request:r-000002")`, or `h.card(id)`, which opens the same. What the lead answers stands on Today until it is read,
and what was talked about in the last days is found there again. `forYou` of an answer says what is left for them to do.

**What the lead wrote** is drawn with `h.said(text)`, or `h.said(text, true)` where it is no Markdown: a thing it names as `[[request:r-000002]]` stands there by its
title, with its card below. Never use it for other people's words.

**Writing something.** There is one field for it: `h.write(name, { verb, arg, placeholder, title })` draws it with its round button, and
your `tap` answers with `h.post(name, where, function(text) return body end, done)`. That is all: it grows to six lines, keeps
the draft (also when the pane is closed), says "Sending…", and puts the words back with "Try again" when they did not arrive.
On the Mac Return sends; on a phone it is a new line. What decides something, like the answer to a need, gets `tap = true`: any
program can press keys, only the owner can tap. In a talk also `talk = true`, and `h.posted(name, there)` at its end.
With `along = true` it has the + for photos and files (`along.luau`, `src/along.mjs`): they reach your tap on the server below the
words in `text` or `words`, and `h.mine(text)` draws both. While they write on a phone, dragging the page scrolls it and a tap on it puts the keyboard away.

On a phone nothing may stand out to the right, at 360 points and with large text: let rows of buttons wrap, give text
beside a button `grow = 1, basis = 0`, and put a field that shares a row into such a column. A test measures every page.
The same block may be open on a Mac and a phone at once, and has one width for both. So the top looks the same at every width, and
only `h.wide` and `h.broad`, which change slowly, may turn one column into two.

## Doing it

1. Work in a worktree. The Tern in use takes `tern/` of the main checkout and reloads the moment a file there changes.
2. Change the view. Made-up answers for tests and pictures are in `test/fixtures/pane-answers.mjs`.
3. Test it in `test/tern-panes.test.mjs`, in a Tern without a window: `openPane(t, 'machine', {phone: true})` opens what the
   command of that name opens, `pane.shows(text)` waits for it, `pane.press(key)` taps, `pane.asked(method)` says what reached
   the server. Run `node --test test/tern-needs.test.mjs test/tern-panes.test.mjs`.
4. Look at it: `node test/helpers/pane-picture.mjs machine` puts a picture for the phone and one for the Mac in a folder and says
   where. `--dark`, and `--tap "Running"` to go on from there.
   `--real` shows his own things as they are, from a copy; those pictures stay on this Mac.
5. Merge. Open panes change by themselves, and what was typed in them stays. If one does not: `tern plugin reload`.
6. Not good? `git revert` the merge, and the old pane is back.

## What must stay

- A button that decides something for the owner uses `h.tap(…)` and has no key. Its action carries a word only that pane knows, so
  nothing another program types or sends into the pane passes for the owner's tap.
- An accept never permits a release. That rule is the server's, and no pane may say otherwise.
- Other people's words are drawn with `words.plain`, never as Markdown.
- What was typed goes only when it was sent.
