import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile} from './files.mjs';
import {takePicture} from './printer-camera.mjs';
import {judgePrint} from './printer-eye.mjs';
import {createPrinter, PRINTER_DIR} from './printer.mjs';
import {openLine} from './printer-net.mjs';
import {readState} from './printer-state.mjs';
import {OWNER} from './util.mjs';

/**
 * Watches a print from the server, whoever started it. It can only look and pause: going on is the owner's. The printer has its
 * own look every few seconds; this one is a second pair of eyes, and the one that tells the owner.
 */

const MINUTE = 60_000;
/** The first layers fail most, so they are looked at more often. */
const OFTEN = 3 * MINUTE;
const LATER = 10 * MINUTE;
const EARLY_LAYERS = 10;
/** So long without a word from the printer during a print is worth telling. */
const SILENT = 5 * MINUTE;
/** So many pictures in a row that could not be taken or judged. */
const BLIND = 3;
const TICK = 5000;
/** So often a failed print is told to pause when the printer does not confirm it. */
const MOST_TRIES = 6;

export const createWatch = ({folder = PRINTER_DIR, printer = createPrinter({folder}), tell, ask, now = Date.now, every = {often: OFTEN, later: LATER, silent: SILENT}, look = takePicture, judge = judgePrint} = {}) => {
  let line = null;
  let connecting = false;
  let timer = null;
  let next = 0;
  let retryAt = 0;
  let wait = TICK;
  let busy = false;
  /** The print under way: {name, lastPicture, mark, heardAt, blind, saidSilent, saidPause, mustPause, pausedByUs, sawPause, owesWord, overruled, over}. */
  let job = null;
  let said = null;

  const say = (key, text, more = {}) => tell({key: `printer:${key}`, text, ...more}).catch(error => console.error(`Printer: ${error.message}`));

  const connect = async () => {
    if (connecting || line?.isOpen() || now() < retryAt) return;
    connecting = true;
    try {
      const to = await printer.link();
      // Noted as it is told, as a pause can be over before the next look.
      line = await openLine({...to, onReport: r => job && r.subtask_name === job.name && r.gcode_state === 'PAUSE' && (job.sawPause = true)});
      line.to = to;
      wait = TICK;
    } catch (error) {
      line = null;
      wait = Math.min(wait * 2, MINUTE);
      retryAt = now() + wait;
      if (said !== error.message && job) console.error(`Printer: ${error.message}`);
      said = error.message;
    } finally {
      connecting = false;
    }
  };

  /** A picture that could not be had or read. It stops nothing, but it is not the same as "fine". */
  const blind = why => {
    job.blind = (job.blind ?? 0) + 1;
    if (job.blind === BLIND) say(`blind:${job.name}`, `I cannot see the print "${job.name}": ${why}. It goes on, and only the printer watches it now.`);
  };

  const inspect = async state => {
    const shot = await look(line.to);
    if (shot.mark === job.mark) throw new Error('the camera gives the same picture again');
    const saw = await judge({picture: shot.jpeg, before: job.lastPicture, job: {layer: state.layer, layers: state.layers}, again: async () => (await look(line.to)).jpeg}, ask && {ask});
    job.mark = shot.mark;
    job.lastPicture = shot.jpeg;
    await printer.note({what: 'look', job: job.name, layer: state.layer, verdict: saw.verdict, why: saw.why, looks: saw.looks, dollars: saw.usage?.dollars});
    if (saw.verdict === 'unsure') return blind(saw.why);
    job.blind = 0;
    if (saw.verdict !== 'failed') return;
    const picture = join(folder, 'trouble.jpg');
    await writeFile(picture, saw.picture ?? shot.jpeg, {mode: 0o600});
    if (job.overruled) return say(`trouble:${job.name}:${state.layer}`, `The print "${job.name}" still looks failed at layer ${state.layer}: ${saw.why} It goes on, as ${OWNER} let it. The picture is ${picture}.`, {urgent: true});
    const paused = await pause(MOST_TRIES);
    job.owesWord = !paused.done;
    await say(`trouble:${job.name}:${state.layer}`, `${paused.done ? `I paused the print "${job.name}"` : `The print "${job.name}" looks failed, and pausing it did not work (${paused.note})`} at layer ${state.layer}: ${saw.why} The picture is ${picture}. ${OWNER} decides: go on, or stop.`, {urgent: true});
  };

  /** Asked for until the printer is seen to pause, or the owner was told that it does not. */
  const pause = async tries => {
    job.sawPause = false;
    job.pausedByUs = true;
    const paused = await printer.run({do: 'pause'}).catch(error => ({done: false, note: error.message}));
    job.mustPause = paused.done ? 0 : tries - 1;
    // Given up: should it pause later, that was not us.
    if (!paused.done && !job.mustPause) job.pausedByUs = false;
    return paused;
  };

  /** A finished print still lies on the plate, which shows whether the camera sees what must not be called empty. */
  const learn = async plate => {
    const saw = await printer.checkPlate(line, line.to, plate);
    if (saw.verdict !== 'unsure') await printer.note({what: 'plate', truth: 'full', verdict: saw.verdict, why: saw.why});
  };

  const step = async () => {
    const known = await printer.settings();
    if (!known) return;
    await connect();
    if (!line?.isOpen()) {
      if (job && !job.over && !job.saidSilent && now() - job.heardAt > every.silent) {
        job.saidSilent = true;
        if (job.sawPause) return void say(`silent:${job.name}`, `The printer has not answered for ${Math.round((now() - job.heardAt) / MINUTE)} minutes. Its print "${job.name}" was paused then.`);
        say(`silent:${job.name}`, `The printer has not answered for ${Math.round((now() - job.heardAt) / MINUTE)} minutes, during the print "${job.name}". The print itself goes on without this Mac, but I cannot see or pause it.`, {urgent: true});
      }
      return;
    }
    const state = readState(line.report(), line.info());
    // Heating and leveling belong to the print: a lost connection or a pause then is told as well.
    if (state.state === 'RUNNING' || state.state === 'PREPARE') {
      if (job?.name !== state.job || job.over) job = {name: state.job};
      job.heardAt = line.heardAt();
      // Connected, but not a word: the printer tells something every few seconds while it prints.
      if (now() - job.heardAt > every.silent) return line.close();
      job.saidSilent = false;
      job.saidPause = false;
      // The owner looked and let it go on, so for this print their judgement stands.
      // Only once this line saw the pause: right after asking for it, it still tells of a running print.
      if (job.pausedByUs && job.sawPause) {
        job.overruled = true;
        job.pausedByUs = false;
        job.mustPause = 0;
      }
      job.sawPause = false;
      if (job.mustPause > 0) return void (await pause(job.mustPause));
      // Heating, leveling and cleaning come first, with nothing to judge.
      if (state.state !== 'RUNNING' || !(state.layer > 0) || now() < next) return;
      next = now() + (state.layer <= EARLY_LAYERS ? every.often : every.later);
      await inspect(state).catch(error => blind(error.message));
    } else if (job && !job.over && ['PAUSE', 'FINISH', 'FAILED', 'IDLE'].includes(state.state)) {
      if (state.state === 'PAUSE') {
        job.heardAt = line.heardAt();
        job.saidSilent = false;
        job.sawPause = true;
        job.mustPause = 0;
        // The owner was told that pausing did not work, so they hear that it did after all.
        if (job.owesWord || (!job.pausedByUs && !job.saidPause)) {
          job.saidPause = true;
          job.owesWord = false;
          say(`paused:${job.name}:${state.layer}`, `The print "${job.name}" is paused at layer ${state.layer}${state.faults.length ? `: ${state.faults.map(f => f.meaning).join(' ')}` : job.pausedByUs ? ' after all' : ', by the printer or by somebody at it'}.`, {urgent: true});
        }
        return;
      }
      job.over = true;
      const mine = await readJsonFile(join(folder, 'job.json'), null);
      say(`over:${job.name}`, state.state === 'FINISH' ? `The print "${job.name}" is finished. Take it off before the next one.` : `The print "${job.name}" ended without finishing.`);
      if (state.state === 'FINISH') await learn(mine?.name === job.name ? mine.plate : known.plate);
    }
  };

  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await step();
    } catch (error) {
      console.error(`Printer: ${error.message}`);
    } finally {
      busy = false;
    }
  };
  return {
    tick,
    start: () => {
      timer = setInterval(tick, TICK);
      return tick();
    },
    stop: () => {
      clearInterval(timer);
      line?.close();
    },
  };
};
