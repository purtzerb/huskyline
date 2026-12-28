# How it works

![The parts and what passes between them](diagrams/parts.svg)

## The lead chat

An omp chat in `~/.config/huskyline/lead`. It follows [guide/lead.md](../guide/lead.md), your `rules.md` and your project map. It hands out work
and never writes product code, so it always has time for you. Any other chat can write to it: `huskyline tell '{"to":"lead","text":"…"}'`. The program itself works out who sent a
message instead of trusting its words, and every message says that it is not your approval.

## Batches

![From a todo to your users in eight steps](diagrams/batch.svg)

`huskyline taskStart` takes todos from one project's list and makes a folder for them: a git worktree and a branch in each repo, a brief (`TASK.md`) and
one chat. Your own folder is not touched. The brief says how to build, test and review, and its `Stage:` line says how far along it is.

A copy counts as done only when its commits are on the live branch, nothing in it is unsaved, no program is working in it and it has been idle.
Everything else is listed with the reason why it stays.

## Decide: the list of what needs you

![Open, answered, lead told, closed; an approval becomes ready and still asks for your yes in chat](diagrams/needs.svg)

- The same question asked twice is one item. When it changes after your answer, the answer no longer counts and it is asked again.
- An approval names the commit, changes, risk and tests. **Out of the box, accepting it on the page permits nothing.** It says that you are ready; the lead then asks for
  your yes in chat, for exactly that. [A setting](settings.md#a-yes-on-the-page) lets a tap on your phone count.
- Reviews, films and pictures that ask something stand there too. **Go** on one starts work and is never a yes to a release.
- The page's own key tells its answers from those of a program that merely knows the address. It does not stop one that reads your files.

## Routines

Named times at which plain code looks at things: what waits for you, stuck agents, releases, errors, the Mac, contradictions. No model is asked. When the
routine says so, and for `watch` only when something is new, the lead gets one message with the facts. There is a daily limit on wakes, quiet hours, and
never more than one message on its way. It says what could not be checked.

## The start page

What a new chat is told about its project: what was decided, what is live on which commit, what waits, the rules. Nobody writes it. It is put together
from git and your files each time it is read, so it cannot go out of date. `huskyline startPage` prints it.

A decision (`huskyline decide`) can name the wording it replaces. Huskyline then looks through instructions, memory notes and documents for places that still say
the old thing, and lists them by file and line.

## The project map

`lead/projects.md` and `lead/map/`: facts about your projects, each with the day it was last confirmed. With `features.map` on, a small model checks at
night what changed in the repos, going by committed files. It works in a closed folder with no shell and no network tools, plain code checks what it wrote, and the
change is one commit in your private folder.
