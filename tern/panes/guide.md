# Changing a Huskyline pane

Say what you want in any chat about Huskyline, for example "in the Needs pane, put Snooze before Reject" or "add a
tab that shows my print". Nothing of Tern has to be changed or built for it. The rest is for the chat that does it.

## Where things are

| You want to change | File in `tern/panes/` |
| --- | --- |
| What waits for you | `needs.luau` |
| All work: now, waiting, done today | `jobs.luau` |
| Todos and the next batch | `todos.luau` |
| Routines, reminders, the project map | `routines.luau` |
| The Mac | `machine.luau` |
| Today, chats, code copies, new project | `start.luau` |
| Tabs, their order, Undo, fields, how often panes read | `shell.luau` |
| How a time, a size or a count is written | `words.luau` |

The Agents pane is in `tern/host.luau`, commands and the "waiting on you" widget in `tern/window.luau`, the names in the
+ menu in `tern/plugin.toml`. What the numbers and rules are comes from the server in `src/`, never from a pane.

## Doing it

1. Work in a worktree. The Tern in use takes `tern/` of the main checkout and reloads the moment a file there changes.
2. Change the view. Draw with Tern's own kinds and tones, no colors or styles of our own: `tern docs guides/design`.
3. Run `node --test test/tern-needs.test.mjs test/tern-panes.test.mjs`. They draw in a Tern without a window, at Mac and
   phone size. For a picture add `await pane.tell('shot name')`; its answer says where the file is.
4. Merge. Open panes change by themselves, and what was typed in them stays. If one does not: `tern plugin reload`.
5. Not good? `git revert` the merge, and the old pane is back.

A new tab is a new file that returns a table like the others, named in `VIEWS` in `shell.luau`, with a `[[blocks]]` entry
in `plugin.toml` and a line in `VIEWS` of `window.luau`:

- `id`, `label` (on the tab), `title` (of the pane)
- `new(saved)` gives its state, `save(state)` what outlives a restart
- `load(state, h, done, asked)` puts the server's answer in `state.data` and calls `done(problem)`
- `view(state, h)` gives the nodes, `dock` those at the bottom, `count` the number on the tab
- `tap` for what decides something, `act` for what only changes the view, `key` for moving about
- `pick(state, id)` for a tap elsewhere that leads to one thing in it: `h.go("needs", id)`

When the order of a list changed, `h.moved(id)` leaves out a tap that was already on its way.

A part of an answer that a view relies on goes in `PARTS` in `server.luau`, so that a strange answer never breaks a pane.

## What must stay

- A button that decides something for the owner uses `h.tap(…)` and has no key. Its action carries a word only that pane knows, so
  nothing another program types or sends into the pane passes for the owner's tap.
- An accept never permits a release. That rule is the server's, and no pane may say otherwise.
- Other people's words are drawn with `words.plain`, never as Markdown.
- What was typed goes only when it was sent.
