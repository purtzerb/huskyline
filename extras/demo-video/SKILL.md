---
name: demo-video
description: Records a web app on this computer as a short video that shows what is new, with captions, rings around the changed parts, a visible pointer, subtitles and a transcript. It uses a browser nobody sees. Use when asked for a demo, walkthrough, screen recording or how-to video of a change or feature.
---

# Demo video

For the people who use the screens. The video tells them what changed, where it is and how to use it. Write for somebody who has never
seen the ticket.

You get three files to hand over and one to check:

- `<name>.mp4`: the video, with the captions as subtitles too.
- `<name>.txt`: the same as release notes, with a time for each part, for those who do not watch.
- `<name>.srt`: the subtitles alone.
- `<name>-overview.jpg`: one picture from each step. **Look at it before you hand anything over.**

## Once on this computer

`brew install ffmpeg`, and Google Chrome. The app needs Playwright: `npm install --no-save playwright-core` in its folder when it has none. Without
Chrome: `npx playwright-core install chromium`, and `BROWSER_CHANNEL=` in front of the command.

## Steps

1. **List what to show.** For each change: what is different, how to get there from a page people know, who it is for, and what moved. Each gets
   a chapter. Do not make up features, and do not explain code.
2. **Start the app from the folder with the change**, on this computer. Open one page first and check that it shows the new version: another
   server may have the port. While it records, the page can go to no other computer, also not by a redirect or a second
   tab. Pages that `signIn` opens are not held. **But an app on this computer can still call a live
   API or database of its own.** Look at its settings first: what you click on Save in a video is saved there.
3. **Copy `example.mjs` to a scratch folder** and change it:
   - `config`: the address, the pages it visits, how to sign in, what to hide.
   - The walk: `chapter("What's new")`, then for each change a chapter, the way there, the change in a ring, and its use, then `chapter('Summary')`.
4. **Record:** `node <this folder>/record.mjs <copy> <folder for the result>`. It stops when something to ring or click is not there or does not fit. That
   means another server, other data, or a wrong locator. Correct it and run it again.
5. **Look at the overview.** Can the captions be read? Is the right thing in the ring? Is a page still loading, or an error of the dev server in the
   picture? For anything thin or small, take one picture in full size: `ffmpeg -ss 12 -i <name>.mp4 -frames:v 1 one.png`.
6. **Hand over** the video and the transcript, with one line on what it shows and how long it is.

## What the walk can use

| | |
|---|---|
| `chapter(title, [lines])` | A title over the whole picture |
| `step(caption, [locators], {during, then, ms})` | A caption with rings. `during` runs while it can be read (typing, a drag). `then` runs after it: a click that opens another page. The time to read it is worked out |
| `clickOn(locator)`, `typeInto(locator, text)`, `glideTo(locator or {x, y})` | With a pointer people can follow. `locator.click()` jumps |
| `go(path)`, `settle()`, `pause(ms)` | Another page; wait until the page is quiet after a change you made yourself |
| `page`, `base` | Playwright's page, and the address |

Find things as people do: `getByRole`, `getByLabel`, `getByText`.

## Captions

- Plain words, in the present, one thought each. Name the place and the action: "Orders: type part of a name".
- Begin with "New:", "Moved:" or "Changed:" when it is.
- Show the way with clicks, not only the page at its end.
- Show what people will run into: an error, a button that is off and why.

## Rules

- **Do not save or send anything real** unless asked. Say "not saved in this demo" in the caption.
- When the data on this computer does not show the change, make some up, and put back what you changed. No real customers in a video.
- Never print the password or session that `signIn` uses. Take it from the environment.
- Rings are styles of the elements and move along with them. Do not lay boxes over the page: they stay behind when it scrolls.
- What is ringed or clicked is scrolled into the free part of the picture by itself, and the caption moves down when it is in the way. Do not add your own
  scrolling. If a step says that it does not fit, ring something smaller, or make two steps.
- Leave the way of recording as it is. Playwright's own video cut off the lower edge, and joining frames of different length in ffmpeg was seconds off in the end.
