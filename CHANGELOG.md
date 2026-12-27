# What is new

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
