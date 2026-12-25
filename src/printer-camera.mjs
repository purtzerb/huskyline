import {createHash} from 'node:crypto';
import {ffmpeg} from './printer-eye.mjs';
import {openCamera, PrinterError} from './printer-net.mjs';
import {readState} from './printer-state.mjs';

/**
 * Pictures that are certainly from now. A camera can hand out an old picture and look perfectly alive, so before a print the
 * light is switched off and on again at a moment nobody could have known, and the picture has to follow.
 */

const LIGHTS = ['chamber_light', 'chamber_light2'];
/** The camera sets its brightness anew after the light changed. */
const SETTLE = 6000;
const rest = ms => new Promise(done => setTimeout(done, ms));
const mean = list => list.reduce((sum, n) => sum + n, 0) / list.length;

export const setLight = async (line, on) => {
  const answers = [];
  for (const led_node of LIGHTS) answers.push(await line.send('system', {command: 'ledctrl', led_node, led_mode: on ? 'on' : 'off', led_on_time: 500, led_off_time: 500, loop_times: 0, interval_time: 0}, {wait: 4000}));
  return answers;
};

const H264 = ['-f', 'h264', '-i', 'pipe:0', '-fps_mode', 'passthrough'];
/** How bright each picture is. */
const brightness = async video => {
  const [wide, high] = [32, 20];
  const dots = await ffmpeg([...H264, '-vf', `scale=${wide}:${high},format=gray`, '-f', 'rawvideo', 'pipe:1'], video);
  return Array.from({length: dots.length / (wide * high)}, (_, i) => mean(dots.subarray(i * wide * high, (i + 1) * wide * high)));
};
const lastPicture = async (video, count) => ffmpeg([...H264, '-vf', `select=gte(n\\,${count - 1})`, '-frames:v', '1', '-q:v', '2', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'], video);

/** Did the picture get darker after the light went off and lighter after it came back? */
export const followed = (levels, times, off, on) => {
  const during = (from, to) => levels.filter((_, i) => times[i] >= from && times[i] < to);
  const [before, dark, after] = [during(0, off), during(off + 300, on + 300), during(on + 2000, Infinity)];
  if (before.length < 3 || dark.length < 3 || after.length < 3) return false;
  // Steady before it, so that somebody walking past or a print head in motion does not pass for the light.
  const steady = Math.max(...before) - Math.min(...before) < mean(before) * 0.08;
  return steady && Math.min(...dark) < mean(before) * 0.8 && mean(after.slice(-5)) > Math.min(...dark) * 1.15;
};

/**
 * Do pictures come in as they are taken? What a dead camera kept comes all at once, or stops, or repeats itself. `shots` are
 * [{at, stamp, mark}]: when each came, the camera's own clock (90,000 a second), and its content. The first second does not
 * count, as cameras begin with what they have at hand.
 */
export const live = (shots, end) => {
  // A stream that stalled and then hands over what piled up has a hole in it.
  if ([...shots.slice(1).map(s => s.at), end].some((at, i) => at - shots[i].at > 1000)) return false;
  const recent = shots.filter(s => s.at >= shots[0].at + 1000);
  const last = recent.filter(s => s.at > end - 1000);
  if (last.length < 2 || end - last.at(-1).at > 700 || new Set(last.map(s => s.mark)).size < 2) return false;
  const passed = ((last.at(-1).stamp - recent[0].stamp) >>> 0) / 90;
  return Math.abs(passed - (last.at(-1).at - recent[0].at)) < 700;
};

/**
 * One picture from the camera as {jpeg, at, mark, proof}. With `line` it proves that it is from now, by the light. Without, as
 * during a print, when dark would blind the printer's own watch, it only shows that the camera is sending new pictures. `mark`
 * tells two pictures apart that are the same to the last dot.
 */
export const takePicture = async (link, {line, settle = SETTLE} = {}) => {
  // It turns its light off by itself when idle, and then switching it off would show nothing.
  if (line && readState(line.report()).light === false) {
    await setLight(line, true);
    await rest(settle);
  }
  const got = [];
  const camera = await openCamera(link, frame => got.push(frame));
  let off;
  let on;
  let end;
  try {
    const last = Date.now() + 10_000;
    while (!got.length && camera.isOpen() && Date.now() < last) await rest(50);
    if (!got.length) throw new PrinterError('The camera sent no picture');
    if (line) {
      await rest(1200);
      off = Date.now();
      try {
        await setLight(line, false);
        await rest(1200 + Math.random() * 1500);
      } finally {
        on = Date.now();
        await setLight(line, true);
      }
      await rest(settle);
    } else await rest(3000);
    end = Date.now();
    if (!camera.isOpen() || end - got.at(-1).at > 2000) throw new PrinterError('The camera stopped in the middle');
  } finally {
    camera.close();
  }
  const video = Buffer.concat(got.map(f => f.data));
  const levels = await brightness(video);
  // The clock belongs to a picture only when each one that arrived was also read.
  if (Math.abs(levels.length - got.length) > 2) throw new PrinterError('The camera\'s pictures could not be read');
  if (line && !followed(levels, got.slice(-levels.length).map(f => f.at), off, on)) throw new PrinterError('The picture did not follow the light, so it may be an old one');
  const jpeg = await lastPicture(video, levels.length);
  if (!line) {
    const all = await ffmpeg([...H264, '-f', 'framemd5', 'pipe:1'], video);
    const marks = all.toString().split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split(',').at(-1).trim());
    if (!live(got.slice(-marks.length).map(({at, stamp}, i) => ({at, stamp, mark: marks[i]})), end)) throw new PrinterError('The camera\'s picture stands still or is not live, so it may be an old one');
  }
  return {jpeg, at: got.at(-1).at, mark: createHash('sha256').update(jpeg).digest('hex'), proof: line ? 'light' : 'live'};
};
