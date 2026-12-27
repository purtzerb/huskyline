# What is new

## December 27, 2026: talk with your lead inside Huskyline

- **Chat**, in the middle of the bar, is the lead chat itself, on the Mac and on the phone. **+** takes photos, camera pictures and files; on the Mac you can drop or paste them too. **Stop** ends the answer that is being written, and the button for the model changes which one answers and how long it thinks. You can take back what the lead has not read yet, copy an answer, and **find a word** anywhere in the talk. When the connection is gone, the page keeps the talk, says "Reconnecting…", and goes on by itself. A yes to a release still has to be typed in omp.
- **Who works for you** stands beside the talk on the Mac, and as one short word on top of the page on the phone. A tap says what each one does.
- **Every thing has its own talk:** a request, a question, a todo, a release, a picture. Write there, and the answer comes there, so your main chat stays short. What you decided is kept with your own words.
- **Subjects** are for what goes on for months: what runs now, what was decided, and what belongs to it, with a talk of its own.
- **Look:** say "Looks good", ask for a change, or put it away, with ten seconds to take it back. Nothing stands there forever: it goes when it is two days old and you opened it, or after seven days if you never did. Pictures, films, PDFs, tables and small pages open over the page, and several can be swiped through.
- **States that are true:** how far a request is, is read from your release tags, and from your switches, stores and versions if you name them in the [settings](docs/settings.md). "Live" stands there only when people can use it. Where nothing is known, it says so.
- **Five tabs instead of seven:** Today, Needs, Chat, Ideas and Work. The rest (your Mac, routines, AI plans, permissions, connections, memory) is behind the gear.
- **On the phone**, a page scrolls while the keyboard is open, wherever your finger lands.
- **A page with a fault** says so and offers "Try again". The other pages go on, and your lead is told.
- **Heavy work** now counts the disk space macOS can free, not only what is free this second, so jobs no longer wait for nothing.
- **Cleaning up, off until you turn it on:** the daily clean-up can now also take away packages and build output in folders agents have left alone for two days (`tidyBuilds`) and what tests leave in the temporary folder (`tidyTemp`). A disk volume of its own for agents' work (`workDisk`) is possible too; few people need it. None of the three does anything before you name it in the [settings](docs/settings.md).
- `huskyline restart` now also connects what an update brought for omp and Claude Code.
- The memory's limit was written too low: it is at most $1 after each sync and $2 a day. `uninstall` now takes the check of every push (`trustSetup`) off as well.
- **Mended:** a Mac with an old Node beside the new one opened no pane ("fetch is not defined"). `leadOpen` works when Tern has no window open. `restart` was refused while a lead chat with the Chat page was open.

**Do you have it already?** `git -C ~/huskyline pull`, then `huskyline restart`. The Chat page is off in a setup that is older than this: add `"chatWindow": true` and `"things": true` under `features` in `~/.config/huskyline/config.json`, restart once more, and open your lead chat in omp anew (`/exit`, then `huskyline leadOpen`), so that it learns the new buttons. Your settings, lists and chats stay as they are.

## December 26, 2026, evening: restart works in an installed copy

- `huskyline restart` stopped with "no such file" when your settings were in their own folder, which is where the setup puts them. It is corrected, and each new version is now tried with it.

**Do you have it already?** `git -C ~/huskyline pull`, then `huskyline restart`.

## December 26, 2026: a place for ideas, and one tap that answers

- **Ideas**, a new page: drop in half a sentence, and your lead makes a small document of it, with drawings, what exists already, the smallest try and what speaks against it. It says honestly where it stands, also when it is against it.
- All of them stand on one wall. Like one, say something on its card, find one, or swipe through them; comment on any part, open older versions. "This gives me another idea" makes one out of what was said, and the old one stays as it is.
- One word starts work: "Go", or "Go, and …" with what you typed. It permits building and trying, nothing more. The page then says since when, what you see first and when, and has "Stop". A no holds.
- **One tap answers.** What you answered leaves Needs at once and stands under **Being done** on Today and Requests, with how it goes and who is on it, until it is done. What starts work can be undone there for a minute; only then does your lead hear of it.
- **A Yes to a release, money or data still needs your word in the chat**, as before. If you want a Yes tapped in Tern to count by itself, a minute after the tap: `"yesOnPage": "counts"` in the [settings](docs/settings.md#a-yes-on-the-page), where it says what that means.
- **Put work off until Monday:** give a project its `workDays` in the [settings](docs/settings.md), and Needs offers "Monday" first, and "All … until Monday" for everything of it, also what comes in meanwhile. A quiet line opens what waits.
- What you snooze on Needs stays away until its time. A due day, a reminder about the same thing or a small change no longer brings it back; when something else is asked of you, the card says why it is back.
- **On the phone** the tabs are a bar at the bottom, every page keeps its place, and one tap goes to the top, on every long page and in the same place.
- **One field to write in, everywhere:** it grows with the text, keeps a draft, says when something was not sent, and the page scrolls while you write.
- A phone that connects again after an update gets the new look at once, not the old one.

- **Setting it up is easier for beginners:** no git and no GitHub account needed to begin. If you want one, your agent signs you in through the browser, without an SSH key, and keeps a private copy of your settings there: [steps](setup/steps.md#github). On Windows and Linux it says at once that Huskyline does not run there yet, and what does.

**Do you have it already?** `git -C ~/huskyline pull`, then `huskyline restart`.

## December 25, 2026, evening: the report form opens

- The form to [report something](https://github.com/purtzerb/huskyline/issues/new/choose) had a mistake, and GitHub did not offer it. It is corrected. You need a free GitHub account to send it.

## December 25, 2026, afternoon: your requests, your permissions, and an easy start

- **Requests**, a new page: everything you asked for, in your order, with how far along it is and the result. Move one to the top, and the work follows.
- **Permissions**, a new page: say for each project what may go live without asking you, in your own words. "Ask first" is where it starts. A yes covers exactly one commit. `huskyline trustSetup` holds agents to it.
- **Releases** is one timeline across all projects: what your users have, what comes next, and what changed since you last looked.
- **Look:** agents show you pictures, films and pages on Today; one tap opens them, on the phone too.
- **Several leads:** a second lead chat can look after one project. **Lessons:** when you correct one agent, the others learn it too.
- **Memory** answers faster, says how sure it is, and says so when it knows nothing.
- What spends on its own is off: the sentences on the Releases page now have a switch too, `releaseNotes` in the [settings](docs/settings.md).
- Huskyline has a **new port, 4737**.
- Something is wrong or hard to follow? There is now a short form to [report it](https://github.com/purtzerb/huskyline/issues/new/choose).

**Do you have it already?** Because of the new port, do it in this order: `~/huskyline/install.sh uninstall` (your settings and data stay), `git -C ~/huskyline pull`, `~/huskyline/install.sh`, `huskyline up`.

Setting it up:

- [setup](setup/README.md): one line to paste, and an agent sets up Tern, omp, 1Password for agents, Huskyline and the connections you want, one step at a time. Everything can be removed again.
- **Connections**, a new page: Huskyline looks around with your permission, shows what it found, and reads nothing until you switch it on. Then it proposes your projects, the people who matter, quiet hours and first todos, one question at a time, each with its reason.
- **[Memory](docs/memory.md) for beginners:** counted first, 30 days, newest first, with a limit, and every source can be stopped and forgotten.
- Mail and calendar can come from what your Mac already has, without a Google client of your own.
- Empty tabs say what would fill them, with one button.
- [The first talk](guide/first-talk.md): your lead asks how you want to work instead of giving you a settings file. Say "let's go over how you work" at any time.

## December 25, 2026: the first version
