import {spawn} from 'node:child_process';
import {askModel} from './claude.mjs';
import {program} from './util.mjs';

/**
 * What a model sees on the printer's pictures. It only ever answers a question about a picture: it holds no tools, and
 * whatever cannot be read as a clear answer counts as "unsure", which never lets a print start.
 */

/** As good as the dearest model on 99 test pictures, at half its price. The cheapest one never says that a plate is empty. */
const PLATE_MODEL = 'sonnet';
/** Looks every few minutes, so it must cost next to nothing. A stronger one checks what it finds. */
const WATCH_MODEL = 'haiku';
const SECOND_MODEL = 'opus';
const PATIENCE = 120_000;

/** Runs ffmpeg on bytes from memory. Nothing secret is ever among its arguments. */
export const ffmpeg = (args, input, {timeout = 60_000} = {}) => new Promise((done, fail) => {
  const child = spawn(program('ffmpeg'), ['-hide_banner', '-loglevel', 'error', ...args], {stdio: ['pipe', 'pipe', 'pipe'], timeout});
  const out = [];
  let said = '';
  child.stdout.on('data', d => out.push(d));
  child.stderr.on('data', d => (said += d));
  child.stdin.on('error', () => {});
  child.on('error', () => fail(new Error('ffmpeg is not installed: brew install ffmpeg')));
  child.on('close', code => (code === 0 ? done(Buffer.concat(out)) : fail(new Error(`The picture could not be read (${said.trim().split('\n').at(-1)?.slice(0, 160) || 'ffmpeg stopped'})`))));
  child.stdin.end(input);
});

const filtered = (jpeg, filter) => ffmpeg(['-f', 'image2pipe', '-c:v', 'mjpeg', '-i', 'pipe:0', '-vf', filter, '-frames:v', '1', '-q:v', '3', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'], jpeg);

/** The plate again in two halves, larger and with more contrast: one printed line is only a pixel or two wide. */
const closeUps = async jpeg => {
  const half = x => filtered(jpeg, `crop=iw*0.56:ih*0.78:iw*${x}:ih*0.22,scale=1400:-2:flags=lanczos,unsharp=9:9:1.6,eq=contrast=1.25`);
  const [left, right] = await Promise.all([half(0), half(0.44)]);
  return [{name: 'The left half of the plate, enlarged and sharpened:', jpeg: left}, {name: 'The right half of the plate, enlarged and sharpened:', jpeg: right}];
};

/** The last JSON object of an answer, or null. */
const readAnswer = text => {
  try {
    return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  } catch {
    return null;
  }
};

const PLATE = `You check a picture from the camera inside a Bambu Lab H2D 3D printer before a print starts. If anything is still on the build plate, the nozzle crashes into it. A wrong "empty" breaks the machine; a wrong "not_empty" only costs somebody a look.

The camera sits at the front left, low above the plate. Normal, and not a leftover: the plate's printed name along its left edge, the label and cut-outs at its front right corner, its even grain, broad soft reflections and shadows of the lamp, the print head and rails above and behind it, orange clips behind it.

Look slowly for what does not belong: a print, a thin first layer, a skirt or brim, a single printed line or loop, a purge line, loose strands, blobs, a clear film (a patch where the grain is smoother or a little brighter, with straight edges), black plastic on the dark plate (a patch or line that is too dark or too matt), a tool, a scraper, a cloth, scratches or damage to the sheet. Regular shapes, straight thin lines and closed curves are never grain or light.

Also say whether a build plate lies there at all and which: "textured" (golden brown grain), "smooth" (even dark grey sheet), "other" (another colour or kind), or "none" (a black bed with white crosses or marks, or ribs, is not a build plate).

Answer with only this JSON: {"plate":"textured|smooth|other|none","found":["each thing that does not belong, and where; leave out what is normal and what is also in the earlier picture"],"verdict":"empty|not_empty|unsure","why":"one short sentence"}
"empty" only when the plate can be seen well and "found" is an empty list. Too dark, blurred, covered, or any doubt: "unsure".`;

const PLATES = {textured: 'Textured PEI Plate', smooth: 'Smooth PEI Plate'};

/** So dark on the plate that black plastic would not show: the darkest quarter of it, from 0 to 255. Lit H2D pictures have 64 and more. */
const DARK = 60;
const darkness = async jpeg => {
  const dots = await ffmpeg(['-f', 'image2pipe', '-c:v', 'mjpeg', '-i', 'pipe:0', '-vf', 'crop=iw*0.62:ih*0.5:iw*0.18:ih*0.42,scale=160:-2,format=gray', '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'], jpeg);
  return dots.toSorted()[Math.floor(dots.length / 4)];
};

/**
 * Is the plate empty? `reference` is a picture from when the owner said that it was. Without one the answer is never yes: on their
 * own, marks in the sheet and parts of the printer cannot be told from leftovers. `wanted` is the plate the print needs.
 * The answer is "empty", "not_empty" or "unsure", and only the first is a yes.
 */
export const judgePlate = async ({picture, reference, wanted}, {ask = askModel, model = PLATE_MODEL} = {}) => {
  const unsure = why => ({verdict: 'unsure', why, found: []});
  if (!reference) return unsure('There is no picture yet of this plate when it was empty');
  if ((await darkness(picture)) < DARK) return unsure('The picture is too dark to see black plastic on the plate');
  const pictures = [
    {name: 'For comparison, the same plate on an earlier day when it was certainly empty:', jpeg: reference},
    {name: 'The picture to judge, taken just now:', jpeg: picture},
    ...(await closeUps(picture)),
  ];
  const {text, usage} = await ask({system: PLATE, prompt: 'Judge the picture taken just now. The light, the print head and the plate may have moved a little since the earlier one. A mark that is also in the earlier picture belongs to the plate; anything new does not.', pictures, model, timeout: PATIENCE});
  const answer = readAnswer(text);
  if (!answer || !Array.isArray(answer.found)) return {...unsure('The answer about the picture could not be read'), usage};
  const found = answer.found.map(s => String(s).slice(0, 200));
  const result = {why: String(answer.why ?? '').slice(0, 300), found, plate: answer.plate, usage};
  if (wanted && PLATES[answer.plate] !== wanted) return {...result, verdict: 'not_empty', why: `The print is for the ${wanted}, and the picture shows ${PLATES[answer.plate] ?? 'another plate or none'}`};
  if (answer.verdict === 'empty' && !found.length) return {...result, verdict: 'empty'};
  return {...result, verdict: answer.verdict === 'not_empty' ? 'not_empty' : 'unsure'};
};

const WATCH = `You watch a 3D print through the camera inside the printer (a Bambu Lab H2D). Say whether the print has clearly failed.

"failed": loose tangled strands of plastic (spaghetti), a part that came loose, tipped over or was dragged away, a part stuck to the print head, printing in the air.
"fine": everything else you can see, also an odd looking but intact part, supports, a prime tower, an infill pattern, a few hairs of stringing, small waste at the back left where the head cleans itself, the head covering a part.
"unsure": you cannot see the print, the picture is dark or blurred, or something may be going wrong.

Answer with only this JSON: {"verdict":"fine|failed|unsure","why":"one short sentence"}`;

const look = async (picture, before, job, model, ask) => {
  const pictures = [...(before ? [{name: 'A few minutes earlier:', jpeg: before}] : []), {name: 'Now:', jpeg: picture}];
  const {text, usage} = await ask({system: WATCH, prompt: `Layer ${job.layer ?? '?'} of ${job.layers ?? '?'}. Judge the picture called "Now".`, pictures, model, timeout: PATIENCE});
  const answer = readAnswer(text);
  return {verdict: ['fine', 'failed'].includes(answer?.verdict) ? answer.verdict : 'unsure', why: String(answer?.why ?? 'The answer could not be read').slice(0, 300), usage};
};

/** Small enough for a cheap look, large enough to see strands. */
export const smaller = jpeg => filtered(jpeg, 'scale=1120:-2');

/**
 * Has the print failed? The cheap model looks each time. What it does not call fine is looked at again by the strong one on a
 * second, newer picture, so one odd picture never pauses a print. `again` takes that picture.
 */
export const judgePrint = async ({picture, before, job, again}, {ask = askModel} = {}) => {
  const first = await look(await smaller(picture), before && (await smaller(before)), job, WATCH_MODEL, ask);
  if (first.verdict === 'fine') return {...first, looks: 1};
  const fresh = await again();
  const second = await look(fresh, await smaller(picture), job, SECOND_MODEL, ask);
  return {...second, looks: 2, picture: fresh, first: first.verdict};
};
