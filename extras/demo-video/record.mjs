#!/usr/bin/env node
import {execFileSync} from 'node:child_process';
import {linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

/**
 * Records a walkthrough of a web app as a video with captions, rings around what is shown, and a visible pointer.
 *
 *   node record.mjs <walkthrough.mjs> <folder for the result>
 *
 * The walkthrough says what happens: see example.mjs. The method is in SKILL.md.
 */

const FPS = 30;
const GOLD = '#ffcf4d';
/** What is ringed or clicked stays this far above the lower edge of the picture: a ring on the edge looks cut off. */
const MARGIN = 60;

const [script, folder] = process.argv.slice(2);
if (!folder) throw new Error('Say which walkthrough and where to: node record.mjs <walkthrough.mjs> <folder>');
const {config, default: walk} = await import(pathToFileURL(resolve(script)));
const {base, project = process.cwd(), warm = ['/'], signIn, hide = [], viewport = {width: 1440, height: 900}, colorScheme = 'light', name = basename(script).replace(/\.\w+$/, '')} = config;
const isHere = url => {
  const {hostname, protocol} = new URL(url);
  return protocol === 'about:' || ['localhost', '127.0.0.1', '[::1]'].includes(hostname) || hostname.endsWith('.localhost');
};
// Chrome's window is never narrower than this, and shrinks the picture of a narrower page.
if (viewport.width < 500) throw new Error(`The page has to be at least 500 wide, not ${viewport.width}`);
if (!isHere(base)) throw new Error(`Only a server on this computer is recorded, not ${base}`);

const need = createRequire(join(resolve(project), 'package.json'));
const found = ['@playwright/test', 'playwright', 'playwright-core'].find(p => {
  try {
    return need.resolve(p);
  } catch {
    return false;
  }
});
if (!found) throw new Error(`Playwright is not installed in ${resolve(project)}: npm install --no-save playwright-core`);
execFileSync('ffmpeg', ['-version'], {stdio: 'ignore'});

const out = resolve(folder);
mkdirSync(out, {recursive: true});
const scratch = mkdtempSync(join(tmpdir(), 'demo-video-'));
process.on('exit', () => rmSync(scratch, {recursive: true, force: true}));
const FRAMES = join(scratch, 'frames');
const STEADY = join(scratch, 'steady');
for (const dir of [FRAMES, STEADY]) mkdirSync(dir);

const {BROWSER_CHANNEL: channel = 'chrome'} = process.env;
const browser = await need(found).chromium.launch({...(channel && {channel}), headless: true});

// Every page is loaded once before, so that the video shows real loading times and not a dev server compiling.
const session = await browser.newContext({viewport, colorScheme});
await signIn?.(session, {base});

/**
 * Keeps a page on this computer. Playwright does not show redirects to its own `route`, but Chrome stops at each one here.
 * Only the page itself is held: what it loads or sends from inside, such as fonts or calls to an API, goes on as always.
 */
let strayed;
let secondTab = false;
const keepHere = async page => {
  const cdp = await session.newCDPSession(page);
  const {frameTree} = await cdp.send('Page.getFrameTree');
  cdp.on('Fetch.requestPaused', ({requestId, frameId, request}) => {
    const stays = frameId !== frameTree.frame.id || isHere(request.url);
    if (!stays) strayed ??= new URL(request.url).host;
    cdp.send(stays ? 'Fetch.continueRequest' : 'Fetch.failRequest', {requestId, ...(!stays && {errorReason: 'BlockedByClient'})}).catch(() => {});
  });
  await cdp.send('Fetch.enable', {patterns: [{resourceType: 'Document'}]});
  return cdp;
};
const checkHere = () => {
  if (secondTab) throw new Error('The page opened a second tab, which cannot be in the picture. Show that page with go() instead.');
  if (strayed) throw new Error(`The page wanted to go to ${strayed}. Only this computer is recorded, so it was stopped before it got there.`);
};

{
  const page = await session.newPage();
  await keepHere(page);
  for (const path of warm) await page.goto(base + path, {waitUntil: 'load', timeout: 180_000});
  await page.close();
}

// Headless Chrome draws no pointer. This one follows the real mouse events, spreads a ring on each press, and hides where
// the page itself hides the pointer.
await session.addInitScript(([gold, hide]) => {
  const sheet = new CSSStyleSheet();
  for (const selector of hide) sheet.insertRule(`${selector} {display: none !important}`);
  document.adoptedStyleSheets = [sheet];
  const install = () => {
    const pointer = document.createElement('div');
    pointer.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24"><path d="M4 2l15.5 9.2-6.6 1.4 3.4 7.1-2.9 1.4-3.4-7.2L4.6 18.6z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>';
    Object.assign(pointer.style, {position: 'fixed', left: 0, top: 0, zIndex: 2147483647, pointerEvents: 'none', transform: 'translate(-200px, -200px)', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.6))'});
    document.documentElement.append(pointer);
    addEventListener('pointermove', event => {
      pointer.style.transform = `translate(${event.clientX - 4}px, ${event.clientY - 2}px)`;
      pointer.style.visibility = event.target instanceof Element && getComputedStyle(event.target).cursor === 'none' ? 'hidden' : 'visible';
    }, true);
    addEventListener('pointerdown', event => {
      const ring = document.createElement('div');
      Object.assign(ring.style, {position: 'fixed', left: `${event.clientX - 18}px`, top: `${event.clientY - 18}px`, width: '36px', height: '36px', boxSizing: 'border-box', borderRadius: '50%', border: `3px solid ${gold}`, zIndex: 2147483646, pointerEvents: 'none'});
      document.documentElement.append(ring);
      ring.animate([{transform: 'scale(.4)', opacity: 1}, {transform: 'scale(1.6)', opacity: 0}], {duration: 500, easing: 'ease-out'}).onfinish = () => ring.remove();
    }, true);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
}, [GOLD, hide]);

const page = await session.newPage();
const cdp = await keepHere(page);
// A second tab would not be in the picture, and nothing would hold it here. Closing it comes after its first request has gone
// out, so only this page may ask for anything.
await session.route('**/*', route => {
  let mine = false;
  try {
    mine = route.request().frame().page() === page;
  } catch {
    // A tab that is only just opening has no frame yet.
  }
  return mine ? route.continue() : route.abort();
});
session.on('page', other => {
  secondTab = true;
  other.close().catch(() => {});
});
let frames = [];
cdp.on('Page.screencastFrame', async ({data, metadata, sessionId}) => {
  const file = join(FRAMES, `${String(frames.length).padStart(6, '0')}.jpg`);
  const picture = Buffer.from(data, 'base64');
  writeFileSync(file, picture);
  frames.push({file, at: metadata.timestamp, missing: viewport.height - heightOf(picture)});
  await cdp.send('Page.screencastFrameAck', {sessionId}).catch(() => {});
});

const cues = [];
const lines = [];
const now = () => Date.now() / 1000;
/** Lines hold their moment and become `[mm:ss]` at the end, when the time of the first frame is known. */
const say = (text, cue) => {
  const at = now();
  lines.push({at, text});
  if (cue) cues.push({at, text: cue});
};

/**
 * Runs in the page. Brings all targets together into the free part of the picture, which is below the caption. What cannot
 * get there, such as a menu at the top, has the caption move down instead. Says what is wrong when neither helps.
 */
const intoView = ([targets, margin]) => {
  const seen = targets.filter(el => el.getClientRects().length && el.getBoundingClientRect().height > 0);
  if (!seen.length) return 'it is hidden';
  const caption = document.getElementById('__caption');
  const around = () => {
    const boxes = seen.map(el => el.getBoundingClientRect());
    return {top: Math.min(...boxes.map(b => b.top)), bottom: Math.max(...boxes.map(b => b.bottom))};
  };
  const tryHere = () => {
    const box = caption?.checkVisibility() && caption.getBoundingClientRect();
    const below = box && caption.style.top === 'auto';
    const top = box && !below ? box.bottom + 16 : 16;
    const low = below ? box.top - 16 : innerHeight - margin;
    const inside = b => b.top >= top - 1 && b.bottom <= low + 1;
    const first = around();
    const fits = first.bottom - first.top <= low - top;
    if (!fits && seen.length > 1) return 'its targets are too far apart for one picture, so split the step';
    if (inside(first)) return null;
    let left = fits ? (first.top + first.bottom) / 2 - (top + low) / 2 : first.top - top;
    for (let el = seen[0].parentElement; el && Math.abs(left) > 1; el = el.parentElement) {
      if (el !== document.scrollingElement && !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
      const before = el.scrollTop;
      el.scrollTo({top: before + left, behavior: 'instant'});
      left -= el.scrollTop - before;
    }
    const last = around();
    // At the end of a page there is nothing left to scroll, so all of it being in the picture has to do.
    if (fits && !below && last.top >= top - 1 && last.bottom <= innerHeight) return null;
    return (fits ? inside(last) : Math.abs(last.top - top) <= 2) ? null : 'it cannot be scrolled into the picture, so ring something smaller';
  };
  const wrong = tryHere();
  if (!wrong || !caption?.checkVisibility() || caption.style.top === 'auto') return wrong;
  Object.assign(caption.style, {top: 'auto', bottom: '16px'});
  return tryHere();
};
const place = async (locators, what) => {
  const targets = (await Promise.all(locators.map(l => l.elementHandles()))).flat();
  const look = () => page.evaluate(intoView, [targets, MARGIN]);
  await look();
  // Pictures and fonts may still move things, so what counts is where they are a moment later.
  await page.waitForTimeout(300);
  const wrong = await look();
  if (wrong) throw new Error(`"${what}": ${wrong}`);
};

const unring = () =>
  page.evaluate(() => {
    for (const el of document.querySelectorAll('[data-ringed]')) {
      Object.assign(el.style, JSON.parse(el.dataset.ringed));
      delete el.dataset.ringed;
    }
  });

/** The rings are styles of the elements themselves, so they move along when the page scrolls. */
const ring = async (locators, what) => {
  // Something that is not there means another server, other data or a wrong locator: better no video than one that rings nothing.
  for (const l of locators) if (!(await l.count())) throw new Error(`"${what}": nothing matches ${l}`);
  for (const l of locators)
    await l.evaluateAll((all, gold) => {
      for (const el of all) {
        const {outline, outlineOffset, boxShadow} = el.style;
        el.dataset.ringed = JSON.stringify({outline, outlineOffset, boxShadow});
        Object.assign(el.style, {outline: `3px solid ${gold}`, outlineOffset: '4px', boxShadow: `0 0 0 8px ${gold}47, 0 0 24px 6px ${gold}73`});
      }
    }, GOLD);
  if (locators.length) await place(locators, what);
};

const caption = text =>
  page.evaluate(words => {
    let el = document.getElementById('__caption');
    if (!el) {
      el = Object.assign(document.createElement('div'), {id: '__caption'});
      Object.assign(el.style, {position: 'fixed', left: '50%', top: '10px', transform: 'translateX(-50%)', zIndex: 2147483646, background: 'rgba(0,0,0,.85)', color: '#fff', font: '600 17px/1.4 system-ui, sans-serif', padding: '10px 18px', borderRadius: '10px', border: '1px solid #c9a24a', maxWidth: '80%', width: 'max-content', textAlign: 'center', pointerEvents: 'none'});
      document.body.append(el);
    }
    Object.assign(el.style, {top: '10px', bottom: 'auto', display: words ? 'block' : 'none'});
    el.textContent = words;
  }, text);

const readingTime = text => Math.min(7000, Math.max(2500, 1200 + text.length * 55));
const pause = async ms => {
  await page.waitForTimeout(ms);
  checkHere();
};
const mouse = {x: viewport.width / 2, y: viewport.height / 2};

const glideTo = async (target, steps = 25) => {
  let point = target;
  if (typeof target.boundingBox === 'function') {
    await place([target], `Click on ${target}`);
    const box = await target.boundingBox();
    point = {x: box.x + box.width / 2, y: box.y + box.height / 2};
  }
  await page.mouse.move(point.x, point.y, {steps});
  Object.assign(mouse, point);
};

const clickOn = async target => {
  await glideTo(target);
  await page.mouse.down();
  await page.mouse.up();
};

const typeInto = async (target, text, delay = 70) => {
  await clickOn(target);
  await target.pressSequentially(text, {delay});
};

/** After each page change: waits until it is quiet, and shows the pointer again. */
const settle = async () => {
  await page.waitForLoadState('load');
  // A page that always talks to its server never gets quiet.
  await page.waitForLoadState('networkidle', {timeout: 5000}).catch(() => {});
  await page.mouse.move(mouse.x, mouse.y);
  await pause(600);
};

const go = async path => {
  await page.goto(base + path, {waitUntil: 'load'});
  await settle();
};

/**
 * One caption, with what it is about in a ring. `during` runs while it can be read: typing, a drag. `then` runs after that: a
 * click that opens another page, which would take the caption along.
 */
const step = async (text, targets = [], {ms = readingTime(text), during, then} = {}) => {
  await unring();
  await caption(text);
  await ring(targets, text);
  say(text, text);
  const since = Date.now();
  await during?.();
  await pause(Math.max(during ? 600 : 0, ms - (Date.now() - since)));
  if (!then) return;
  await then();
  await settle();
};

/** A title over the whole picture. It opens the video, each part and the summary, and is a heading in the transcript. */
const chapter = async (title, points = [], {ms = 2600 + points.length * 1100} = {}) => {
  await unring();
  await caption('');
  lines.push({text: ''}, {at: now(), title}, ...points.map(p => ({text: `- ${p}`})));
  cues.push({at: now(), text: [title, ...points].join(' · ')});
  await page.evaluate(({title, points, gold}) => {
    const card = Object.assign(document.createElement('div'), {id: '__chapter'});
    Object.assign(card.style, {position: 'fixed', inset: 0, zIndex: 2147483647, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', gap: '18px', background: 'rgba(10,10,12,.94)', color: '#fff', font: '500 22px/1.5 system-ui, sans-serif', padding: '0 12%', pointerEvents: 'none'});
    const heading = Object.assign(document.createElement('div'), {textContent: title});
    Object.assign(heading.style, {font: '700 38px/1.25 system-ui, sans-serif', color: gold, textAlign: 'center'});
    const list = document.createElement('ul');
    Object.assign(list.style, {margin: 0, paddingLeft: '1.2em', maxWidth: '900px', listStyle: 'disc'});
    list.append(...points.map(p => Object.assign(document.createElement('li'), {textContent: p})));
    card.append(heading, ...(points.length ? [list] : []));
    document.documentElement.append(card);
  }, {title, points, gold: GOLD});
  await pause(ms);
  await page.evaluate(() => document.getElementById('__chapter')?.remove());
};

const startCast = () => cdp.send('Page.startScreencast', {format: 'jpeg', quality: 90, maxWidth: viewport.width, maxHeight: viewport.height});
/** The height a JPEG states about itself. */
const heightOf = jpeg => {
  let at = 2;
  while (jpeg[at + 1] < 0xc0 || jpeg[at + 1] > 0xc3) at += 2 + jpeg.readUInt16BE(at + 2);
  return jpeg.readUInt16BE(at + 5);
};

/** Some versions of Chrome count their own bars as part of the page and leave out its lowest strip. A higher window brings it back. */
const fitWindow = async () => {
  for (let tries = 0; ; tries++) {
    frames = [];
    await startCast();
    for (let i = 0; i < 50 && !frames.length; i++) await pause(100);
    await cdp.send('Page.stopScreencast');
    if (!frames.length) throw new Error('Chrome gives no picture');
    const {missing} = frames.at(-1);
    if (missing < 2) return;
    if (tries === 3) throw new Error(`Chrome leaves out the lowest ${missing} pixels of the page, also in a higher window`);
    const {windowId, bounds} = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', {windowId, bounds: {height: bounds.height + missing}});
    await page.setViewportSize(viewport);
    await pause(300);
  }
};

let end;
try {
  // The first page is there before the recording starts, so that the video does not open on white.
  await page.goto(base + warm[0], {waitUntil: 'load'});
  await settle();
  await fitWindow();
  frames = [];
  await startCast();
  await walk({page, base, go, settle, chapter, step, clickOn, typeInto, glideTo, pause});
  checkHere();
  end = now();
  await cdp.send('Page.stopScreencast');
} finally {
  await browser.close();
}
if (!frames.length) throw new Error('Nothing was recorded');
const cut = Math.max(...frames.map(f => f.missing));
if (cut > 1) throw new Error(`Chrome left out the lowest ${cut} pixels of the page in a part of the recording, so there is no video`);

// Frames come only when something changes. Each thirtieth of a second gets the newest one, so that the video, its subtitles
// and the transcript share one clock. ffmpeg's own way of giving each frame a length was seconds off in the end.
const start = frames[0].at;
const length = end - start;
for (let n = 0, j = 0; n < Math.ceil(length * FPS); n++) {
  while (frames[j + 1]?.at <= start + n / FPS) j++;
  linkSync(frames[j].file, join(STEADY, `${String(n).padStart(6, '0')}.jpg`));
}

const two = n => String(Math.floor(n)).padStart(2, '0');
const clock = at => `${two((at - start) / 60)}:${two(Math.max(0, at - start) % 60)}`;
const srtTime = at => {
  const s = Math.max(0, at - start);
  return `${two(s / 3600)}:${two((s / 60) % 60)}:${two(s % 60)},${String(Math.floor((s % 1) * 1000)).padStart(3, '0')}`;
};
const transcript = lines.map(({at, title, text}) => (title ? `## ${title}  [${clock(at)}]` : at ? `[${clock(at)}] ${text}` : text)).join('\n').trim();
writeFileSync(join(out, `${name}.txt`), `${transcript}\n`);
writeFileSync(join(out, `${name}.srt`), cues.map((c, i) => `${i + 1}\n${srtTime(c.at)} --> ${srtTime(cues[i + 1]?.at ?? end)}\n${c.text}\n`).join('\n'));

const video = join(out, `${name}.mp4`);
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(STEADY, '%06d.jpg'), '-i', join(out, `${name}.srt`), '-map', '0:v', '-map', '1:s',
  // H.264 as every player takes it needs an even width and height.
  '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng', '-movflags', '+faststart', video,
], {stdio: 'inherit'});
// One picture from each caption and title, to look the whole video over at a glance.
const every = cues.map((c, i) => Math.floor((((c.at + (cues[i + 1]?.at ?? end)) / 2) - start) * FPS));
const rows = Math.ceil(every.length / 3);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', video, '-vf', `select='${every.map(n => `eq(n,${n})`).join('+')}',scale=640:-2,tile=3x${rows}`, '-frames:v', '1', '-fps_mode', 'passthrough', join(out, `${name}-overview.jpg`)], {stdio: 'inherit'});
console.log(`${transcript}\n\n${Math.round(length)} s: ${video}\nLook at ${name}-overview.jpg before you hand it over.`);
