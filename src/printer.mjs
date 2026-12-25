import {createHash} from 'node:crypto';
import {appendFile, mkdir, readdir, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {setLight, takePicture} from './printer-camera.mjs';
import {judgePlate} from './printer-eye.mjs';
import {findGo, GO_LASTS, newCode, readTyped, saidEmpty, tookBack} from './printer-go.mjs';
import {checkAddress, findPrinters, openLine, PrinterError, putFile, readCertificate} from './printer-net.mjs';
import {findStudio, MODEL_ID, openProfiles, PLATES as KINDS, slice} from './printer-slice.mjs';
import {BUSY, readState} from './printer-state.mjs';
import {DATA_DIR, OWNER, WB} from './util.mjs';
import {keychainOf} from './vault.mjs';

/**
 * The owner's H2D. Anyone may look, prepare a print, pause and stop. Starting and going on need the owner's own go for that one print,
 * which printer-go.mjs reads where they typed it. There is no way here to heat, move, send G-code or change the firmware.
 */

export const PRINTER_DIR = join(DATA_DIR, 'printer');
const PLAN_LASTS = 60 * 60_000;
const KEEP = 14 * 86_400_000;
/** So many finished prints and empty plates the camera has to have told right, without one miss, before it may decide. */
const PROVEN = 10;
const PLATES = Object.keys(KINDS);
/** So long the printer gets to answer when it is to stop. */
const URGENT = 4000;
const no = message => {
  throw new PrinterError(message);
};
/** Why the printer refused a command, or false. */
const refusal = answer => (/fail/i.test(answer.result) || Boolean(answer.err_code)) && String(answer.reason || answer.err_code || answer.result).slice(0, 200);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const words = list => list.filter(Boolean).join('; ');

/** What stands in the way of starting a print, in words. `plan` adds what this print needs. */
export const obstacles = (s, plan) => {
  const spool = u => s.spools.find(p => p.tray === u.tray);
  return [
    s.model && !/H2D$/.test(s.model) && `this is a ${s.model}, not an H2D`,
    s.canBeControlled === false && 'Developer Mode is off, so it takes no commands',
    BUSY.includes(s.state) ? `it is busy (${s.state})` : !s.state && 'it does not say what it is doing',
    s.door === 'open' && 'its door or cover is open',
    s.usbStick === false && 'there is no USB stick in it to put the file on',
    s.faults.some(f => f.serious) && `it reports a fault: ${s.faults.filter(f => f.serious).map(f => f.meaning).join(' ')}`,
    s.ownChecks.somethingOnThePlate === false && 'its own look for things on the plate is off (Settings > Print Options)',
    s.ownChecks.kindOfPlate === false && 'its own look at the kind of plate is off (Settings > Print Options)',
    ...(plan?.uses ?? []).flatMap(u => {
      const now = spool(u);
      const fitted = s.nozzles[u.nozzle].diameter;
      return [
        !now ? `the spool in ${u.where} is gone` : (now.id !== u.id || now.colour !== u.colour || now.nozzle !== u.nozzle) && `the spool in ${u.where} is another one now`,
        now?.gramsLeft < u.grams && `${u.where} has ${now.gramsLeft} g left, and the print needs ${u.grams} g`,
        fitted && Number(fitted) !== plan.nozzle && `the ${u.nozzle} nozzle is ${fitted} mm, and the print is for ${plan.nozzle} mm`,
      ];
    }),
  ].filter(Boolean);
};

/** Studio's order for "print this file from the stick". Leveling and the two calibrations are left to the printer: 2 is "when needed". */
const printOrder = (plan, file, md5) => ({
  command: 'project_file', param: 'Metadata/plate_1.gcode', url: `ftp:///${file}`, file, md5, subtask_name: file.replace(/\.gcode\.3mf$/, ''),
  project_id: '0', profile_id: '0', task_id: '0', subtask_id: '0', bed_type: plan.bedType, timelapse: false,
  bed_leveling: true, auto_bed_leveling: 2, flow_cali: false, extrude_cali_flag: 2, vibration_cali: false, layer_inspect: true,
  // Only matters between two nozzles.
  nozzle_offset_cali: new Set(plan.uses.map(u => u.nozzle)).size > 1 ? 2 : 0,
  use_ams: plan.uses.some(u => u.tray < 254),
  ams_mapping: plan.uses.map(u => u.tray),
  ams_mapping2: plan.uses.map(u => ({ams_id: u.unit, slot_id: u.slot})),
});

export const createPrinter = ({folder = PRINTER_DIR, vault = keychainOf('Huskyline printer'), typed = readTyped, judge = judgePlate, slicer = slice, now = Date.now, warn = () => {}, ports, patience, settle, step = () => {}} = {}) => {
  const at = (...names) => join(folder, ...names);
  const settings = () => readJsonFile(at('settings.json'), null);
  const reference = plate => at(`empty-${plate.split(' ')[0].toLowerCase()}.jpg`);
  const note = async entry => {
    await mkdir(folder, {recursive: true, mode: 0o700});
    await appendFile(at('log.jsonl'), `${JSON.stringify({at: new Date(now()).toISOString(), ...entry})}\n`, {mode: 0o600});
  };
  const history = async () => (await readFile(at('log.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));

  const link = async () => {
    const known = (await settings()) ?? no(`The printer is not set up yet. ${OWNER} runs this in Terminal: ${WB} printer '{"do":"setup"}'`);
    const code = (await vault.read(folder)) ?? no('The access code is not in the Keychain. Set the printer up again');
    return {host: checkAddress(known.address), serial: known.serial, certificate: known.certificate, code, ...(ports && {ports}), ...(patience && {patience})};
  };
  /** A line for one job, closed whatever happens. */
  const withLine = async work => {
    const to = await link();
    const line = await openLine(to);
    try {
      return await work(line, to);
    } finally {
      line.close();
    }
  };
  const stateOf = line => readState(line.report(), line.info());

  const keepPicture = async (jpeg, name) => {
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writeFile(at(name), jpeg, {mode: 0o600});
    return at(name);
  };

  /** Looks at the plate with the light as witness. Whatever goes wrong is "unsure", never a yes. */
  const checkPlate = async (line, to, plate) => {
    try {
      const {jpeg} = await takePicture(to, {line, settle});
      const picture = await keepPicture(jpeg, 'plate.jpg');
      const saw = await judge({picture: jpeg, reference: await readFile(reference(plate)).catch(() => undefined), wanted: plate});
      return {verdict: saw.verdict, why: saw.why, ...(saw.found?.length && {found: saw.found}), picture};
    } catch (error) {
      return {verdict: 'unsure', why: error.message};
    }
  };

  /** How often the camera was right where the truth was known: the owner said empty, or a print had just finished. */
  const record = async () => {
    const checks = (await history()).filter(e => e.what === 'plate' && e.truth);
    const right = truth => checks.filter(e => e.truth === truth && e.verdict === (truth === 'empty' ? 'empty' : 'not_empty')).length;
    return {emptyRight: right('empty'), emptyDoubted: checks.filter(e => e.truth === 'empty').length - right('empty'), printsSeen: right('full'), printsMissed: checks.filter(e => e.truth === 'full' && e.verdict === 'empty').length};
  };
  const proven = r => r.printsMissed === 0 && r.printsSeen >= PROVEN && r.emptyRight >= PROVEN;

  const sweep = async () => {
    for (const id of await readdir(at('plans')).catch(() => [])) {
      const {mtimeMs = now()} = await stat(at('plans', id)).catch(() => ({}));
      if (now() - mtimeMs > KEEP) await rm(at('plans', id), {recursive: true, force: true});
    }
  };
  const planOf = async code => (/^\d{4}$/.test(code ?? '') && (await readJsonFile(at('plans', code, 'plan.json'), null))) || no(`There is no prepared print ${code ?? ''}. Prepare it first`);
  const makePlan = async work => {
    await sweep();
    await mkdir(at('plans'), {recursive: true, mode: 0o700});
    for (;;) {
      const code = newCode();
      // Never the same number twice while the old one is still kept.
      if (await mkdir(at('plans', code), {mode: 0o700}).then(() => true, error => (error.code === 'EEXIST' ? false : Promise.reject(error)))) {
        try {
          const plan = {code, createdAt: now(), ...(await work(at('plans', code)))};
          await writePrivate(at('plans', code, 'plan.json'), plan);
          return plan;
        } catch (error) {
          await rm(at('plans', code), {recursive: true, force: true});
          throw error;
        }
      }
    }
  };

  /** The owner's go for this plan, typed after it was made and not used before. */
  const goFor = async (plan, verb, chat) => {
    if (now() - plan.createdAt > PLAN_LASTS) no('That was prepared more than an hour ago. Prepare it again');
    if (await stat(at('plans', plan.code, 'used')).catch(() => null)) no(`That go was used already. Each one is for one start: prepare it again and ask ${OWNER} again`);
    if (!chat) no(`Only the lead chat does this, after ${OWNER} typed "${verb} ${plan.code}" there`);
    return findGo(await typed(chat, plan.createdAt), verb, plan.code, now()) ?? no(`${OWNER} has not given a go. It is typed as "${verb} ${plan.code}" in this chat by ${OWNER}; it counts for ${GO_LASTS / 60_000} minutes and one start`);
  };
  /** Uses the go up, before the printer is told anything. Two at once cannot both get it. */
  const use = async (plan, go) => {
    if (now() > go.until) no(`${OWNER}'s go ran out meanwhile. Ask again`);
    await writeFile(at('plans', plan.code, 'used'), JSON.stringify({at: now(), words: go.words}), {flag: 'wx', mode: 0o600}).catch(error => (error.code === 'EEXIST' ? no('That go was used already') : Promise.reject(error)));
  };

  /**
   * Pausing and stopping go out at once: nothing is looked up or waited for first, and the state does not matter. Without an
   * answer they are sent again on a new connection, which does no harm. A start under way is called off first.
   */
  const urgent = (name, reached) => async () => {
    await mkdir(folder, {recursive: true, mode: 0o700}).then(() => writePrivate(at('halt.json'), {at: now(), what: name})).catch(() => {});
    const press = `Press ${name} on the printer's screen`;
    const to = await link();
    const patience = Math.min(to.patience ?? URGENT, URGENT);
    let why = 'it did not answer';
    let state = null;
    for (let tries = 1; tries <= 3; tries++) {
      let line;
      try {
        line = await openLine({...to, quick: true, patience});
        // The command first, and in the same breath the question how things stand.
        const [answer] = await Promise.all([line.send('print', {command: name, param: ''}, {wait: patience}), (async () => line.askAll())()]);
        const refused = answer && refusal(answer);
        const idle = r => name === 'pause' && r.gcode_state && !BUSY.includes(r.gcode_state);
        const done = !refused && (await line.until(r => reached.includes(r.gcode_state) || idle(r), answer ? 10_000 : patience)) && !idle(line.report());
        state = line.report().gcode_state ?? null;
        if (done || answer || idle(line.report())) {
          await note({what: name, answer: answer?.result ?? null, state, done}).catch(() => {});
          return done ? {done, state} : {done, state, note: refused ? `The printer refused it (${refused}). ${press} now` : idle({gcode_state: state}) ? `It is not printing (${state})` : `The printer took the command, but has not said that it is done. ${press} if it goes on`};
        }
      } catch (error) {
        why = error.message;
      } finally {
        line?.close();
      }
      if (tries === 1) warn(`No answer from the printer yet. ${press}; I keep trying.`);
    }
    await note({what: name, answer: null, state, done: false}).catch(() => {});
    return {done: false, state, note: `Not confirmed: ${why}. ${press} now`};
  };

  /** The stop or pause that somebody asked for after the owner gave their go. */
  const haltSince = async go => {
    const halt = await readJsonFile(at('halt.json'), null);
    return halt && halt.at >= go.at ? halt.what : null;
  };
  /** Why a go no longer counts: a stop or pause since, or the owner's own word. Asked again right before the order. */
  const calledOff = async (chat, go) => {
    const halt = await haltSince(go);
    if (halt) return `Somebody asked the printer to ${halt} meanwhile`;
    return tookBack(await typed(chat, go.at), go) ? `${OWNER} took the go back` : null;
  };

  const notAnyMore = async (chat, go) => (await calledOff(chat, go)) ?? (now() > go.until ? `${OWNER}'s go ran out meanwhile. Ask again` : null);

  const DO = {
    status: () => withLine(async line => {
      const s = stateOf(line);
      return {...s, inTheWay: BUSY.includes(s.state) ? undefined : obstacles(s), camera: await record()};
    }),

    picture: () => withLine(async (line, to) => {
      const {state} = stateOf(line);
      const printing = BUSY.includes(state);
      const {jpeg, at: taken} = await takePicture(to, printing ? {} : {line, settle});
      return {
        picture: await keepPicture(jpeg, 'picture.jpg'), taken: new Date(taken).toISOString(), state,
        proof: printing ? 'The camera is sending new pictures. The light was left on for the print, so this is less than proof' : 'It followed the light, so it is from now',
      };
    }),

    plate: async () => withLine(async (line, to) => {
      if (BUSY.includes(stateOf(line).state)) no('It is printing');
      const saw = await checkPlate(line, to, (await settings()).plate);
      await note({what: 'plate', ...saw});
      return saw;
    }),

    /** Keeps a picture of the empty plate to compare with, on the owner's word alone. */
    plateIsEmpty: async ({plate, chat}) => {
      const known = await settings();
      const kind = plate ?? known?.plate;
      if (!PLATES.includes(kind)) no(`"plate" is one of: ${PLATES.join(', ')}`);
      if (!chat || !saidEmpty(await typed(chat, now() - GO_LASTS), now())) no(`Only on ${OWNER}'s word: look first, then type "plate is empty" in this chat`);
      return withLine(async (line, to) => {
        if (BUSY.includes(stateOf(line).state)) no('It is printing');
        const {jpeg} = await takePicture(to, {line, settle});
        await keepPicture(jpeg, `empty-${kind.split(' ')[0].toLowerCase()}.jpg`);
        await writePrivate(at('settings.json'), {...known, plate: kind});
        return {kept: reference(kind), plate: kind};
      });
    },

    /**
     * Slices a model and says what would be printed. `spools` are the places that status names, such as ["AMS A2"], in the
     * order of the model's colours. Without a printer, `filament` and `side` give an estimate that cannot be started.
     */
    prepare: async ({file, spools, filament, side = 'right', nozzle, quality, plate, supports, infill, brim}) => {
      if (typeof file !== 'string') no('Give the "file" to print: an STL, STEP, OBJ or 3MF');
      const from = await realpath(file).catch(() => no('That file is not there'));
      if (infill !== undefined && !(infill >= 0 && infill <= 100)) no('"infill" is a percentage');
      const known = await settings();
      const bed = plate ?? known?.plate ?? PLATES[0];
      if (!PLATES.includes(bed)) no(`"plate" is one of: ${PLATES.join(', ')}`);
      const s = filament && !spools ? null : await withLine(async line => stateOf(line));
      if (s && !s.spools.length) no('The printer has no spool loaded, or does not know what is on it. Set the material on its screen');
      const wanted = s && (spools ?? (s.spools.length === 1 ? [s.spools[0].where] : no(`Say which spool, in "spools". There is: ${s.spools.map(p => `${p.where} (${words([p.name, p.colour, p.gramsLeft && `${p.gramsLeft} g`, p.nozzle && `${p.nozzle} nozzle`])})`).join(', ')}`)));
      const chosen = wanted?.map(w => s.spools.find(p => p.where === w || p.where === `AMS ${w}`) ?? no(`There is no spool in "${w}". There is: ${s.spools.map(p => p.where).join(', ')}`));
      if (chosen?.some(p => !p.nozzle)) no('The printer does not say which nozzle that spool feeds');
      const size = nozzle ?? (Number(s?.nozzles[chosen[0].nozzle].diameter) || 0.4);
      const studio = findStudio();
      const profiles = openProfiles(studio);
      const filaments = chosen
        ? chosen.map(p => {
          const found = profiles.filament(filament ? {name: filament} : {id: p.id}, size);
          if (found.profile.filament_type[0] !== p.material) no(`${p.where} holds ${p.material}, and "${found.name}" is ${found.profile.filament_type[0]}`);
          return {...found, nozzle: p.nozzle};
        })
        : [{...profiles.filament({name: filament}, size), nozzle: side === 'left' ? 'left' : 'right'}];
      const changes = {...(supports !== undefined && {enable_support: supports ? '1' : '0'}), ...(infill !== undefined && {sparse_infill_density: `${infill}%`}), ...(brim !== undefined && {brim_type: brim ? 'outer_only' : 'no_brim'})};
      const plan = await makePlan(async work => {
        const {file: print, picture, uses, ...facts} = await slicer({file: from, work, studio, profiles, quality, filaments, nozzle: size, plate: bed, changes});
        await writeFile(join(work, 'plate.png'), picture, {mode: 0o600});
        // Every filament of the project has a spool, or the order of the spools would shift.
        if (chosen && uses.length !== chosen.length) no(`The model uses ${uses.length} of the ${chosen.length} spools you named. Name one for each colour it uses`);
        const bytes = await readFile(print);
        return {
          kind: 'print', name: from.split('/').at(-1), plate: bed, nozzle: size, quality: quality ?? 'Standard', ...facts, print, sha: sha256(bytes), picture: join(work, 'plate.png'),
          uses: uses.map(u => ({...u, profile: filaments[u.filament - 1].name, ...(chosen && (({tray, unit, slot, where, id, colour}) => ({tray, unit, slot, where, id, colour}))(chosen[u.filament - 1]))})),
        };
      });
      const {sha, print, createdAt, kind, bedType, ...shown} = plan;
      const inTheWay = s && obstacles(s, plan);
      return {
        ...shown, ...(inTheWay?.length && {inTheWay}),
        next: s ? `Show ${OWNER} the picture, the size, the time, the grams and the spool. ${OWNER} looks at the plate and types "print ${plan.code} plate empty" in the lead chat; then start with {"do":"start","code":"${plan.code}"} within ${GO_LASTS / 60_000} minutes` : 'Only an estimate: no spool was chosen, so it cannot be started',
      };
    },

    start: async ({code, chat}) => {
      const plan = await planOf(code);
      if (plan.kind !== 'print' || plan.uses.some(u => u.tray === undefined)) no('That was not prepared for a start');
      const go = await goFor(plan, 'print', chat);
      const bytes = await readFile(plan.print);
      if (sha256(bytes) !== plan.sha) no(`The file changed since ${OWNER} saw it. Prepare it again and ask again`);
      return withLine(async (line, to) => {
        const wrong = obstacles(stateOf(line), plan);
        if (wrong.length) no(`Not started: ${wrong.join('; ')}`);
        await step('checking');
        const saw = await checkPlate(line, to, plan.plate);
        const seen = () => note({what: 'plate', verdict: saw.verdict, why: saw.why, ...(go.sawEmpty && {truth: 'empty'}), code});
        if (saw.verdict === 'not_empty') await seen();
        // Something seen always stops it. When the owner looked, a camera that is not sure does not.
        if (saw.verdict === 'not_empty') no(`Not started: the camera sees something. ${words([saw.why, saw.found?.join(', ')])} (${saw.picture}). If the plate is empty, ${OWNER} types "plate is empty" for a new picture to compare with`);
        const alone = (await settings()).cameraMayDecide && proven(await record());
        if (!go.sawEmpty && !(alone && saw.verdict === 'empty')) no(`Not started: ${saw.verdict === 'empty' ? 'the camera sees an empty plate, but may not decide that alone' : `the camera is not sure (${saw.why})`}. ${OWNER} looks at the plate and types "print ${code} plate empty"`);
        await step('checked');
        const off = await notAnyMore(chat, go);
        if (off) no(`Not started: ${off}`);
        if (!line.isOpen()) no('Not started: the connection was lost');
        await use(plan, go);
        // Only now, so that one go counts once for the camera's record.
        await seen();
        await note({what: 'go', code, words: go.words, sha: plan.sha});
        const name = `huskyline-${code}-${plan.name.replace(/\.\w+$/, '').replace(/[^\w-]+/g, '-').slice(0, 40)}.gcode.3mf`;
        await putFile(to, name, bytes);
        await step('sent');
        // Everything told anew: the check and the file took their time, and a spool may be gone or the door open.
        const told = await line.refresh();
        const again = told ? obstacles(stateOf(line), plan) : ['the connection was lost'];
        if (again.length) no(`Not started: ${again.join('; ')}. The go is used up`);
        const late = await notAnyMore(chat, go);
        if (late) no(`Not started: ${late}. The go is used up`);
        const order = printOrder(plan, name, createHash('md5').update(bytes).digest('hex'));
        // Sent once and never again: a second one could start a second print.
        const answer = await line.send('print', order, {wait: 15_000});
        await step('ordered');
        const refused = answer && refusal(answer);
        const running = !refused && (await line.until(r => BUSY.includes(r.gcode_state) && r.subtask_name === order.subtask_name, 60_000));
        await note({what: 'start', code, outcome: refused ? 'refused' : running ? 'started' : 'unknown'});
        if (refused) no(`The printer refused it: ${refused}. Nothing is printing`);
        // A stop may have reached the printer just before the order did, and the owner may have changed their mind while it began.
        const after = await calledOff(chat, go);
        if (after) {
          const {done, note: how} = await DO.stop();
          no(`${after}, just as the order went out. ${done ? 'I stopped the print again' : how}`);
        }
        if (!running) no('It is not known whether the print started: the printer did not confirm it. Look at the printer or its picture. Do not send it again');
        await writePrivate(at('job.json'), {name: order.subtask_name, code, plate: plan.plate, startedAt: now()});
        return {started: plan.name, minutes: plan.minutes, state: stateOf(line).state, plate: saw.verdict, watched: 'The printer watches for spaghetti itself, and Huskyline looks every few minutes'};
      });
    },

    /** Going on after a pause heats and moves again, so it needs a go of its own. */
    resume: async ({code, chat}) => {
      if (!code) {
        const job = await withLine(async line => {
          const s = stateOf(line);
          if (s.state !== 'PAUSE') no(`It is not paused (${s.state})`);
          return s.job;
        });
        const plan = await makePlan(async () => ({kind: 'resume', job}));
        return {paused: job, next: `Show ${OWNER} a fresh picture. ${OWNER} types "resume ${plan.code}" in the lead chat; then {"do":"resume","code":"${plan.code}"}`};
      }
      const plan = await planOf(code);
      if (plan.kind !== 'resume') no('That number is for a start');
      const go = await goFor(plan, 'resume', chat);
      return withLine(async line => {
        const s = stateOf(line);
        if (s.state !== 'PAUSE' || s.job !== plan.job) no('It is not the paused print any more');
        if (s.door === 'open') no('Its door or cover is open');
        const off = await notAnyMore(chat, go);
        if (off) no(`Not resumed: ${off}`);
        await use(plan, go);
        const answer = await line.send('print', {command: 'resume', param: ''});
        await step('resumed');
        const refused = answer && refusal(answer);
        const running = !refused && (await line.until(r => r.gcode_state === 'RUNNING', 60_000));
        await note({what: 'resume', code, words: go.words, outcome: refused ? 'refused' : running ? 'running' : 'unknown'});
        if (refused) no(`The printer refused it: ${refused}. It is still paused`);
        const after = await calledOff(chat, go);
        if (after) {
          // Whatever was asked for meanwhile, or a pause again when they only took their word back.
          const {done, note: how} = await DO[(await haltSince(go)) ?? 'pause']();
          no(`${after}, just as the print went on. ${done ? 'I halted it again' : how}`);
        }
        return running ? {resumed: plan.job} : {note: 'The printer has not confirmed that it goes on. Look at it'};
      });
    },

    pause: urgent('pause', ['PAUSE']),
    stop: urgent('stop', ['IDLE', 'FAILED', 'FINISH']),
    light: async ({on}) => {
      const line = await openLine({...(await link()), quick: true});
      try {
        const answers = await setLight(line, on === true);
        return {light: on === true ? 'on' : 'off', confirmed: answers.some(a => /success/i.test(a?.result ?? ''))};
      } finally {
        line.close();
      }
    },

    /** Lets the camera's yes stand in for the owner's look, once it has earned it. */
    cameraMayDecide: async ({on = true, chat}) => {
      const known = (await settings()) ?? no('The printer is not set up yet');
      if (on) {
        const r = await record();
        if (!proven(r)) no(`Not yet: it needs ${PROVEN} empty plates and ${PROVEN} finished prints told right and none missed. So far: ${r.emptyRight} empty, ${r.printsSeen} prints, ${r.printsMissed} missed`);
        if (!chat || !(await typed(chat, now() - GO_LASTS)).some(t => /^\W*(?:yes\W+)?the camera may decide\W*$/i.test(t.text))) no(`${OWNER} types "the camera may decide" in this chat`);
      }
      await writePrivate(at('settings.json'), {...known, cameraMayDecide: on});
      return {cameraMayDecide: on};
    },
  };

  return {
    run: async ({do: what = 'status', ...given} = {}) => {
      if (!Object.hasOwn(DO, what)) no(`"do" is one of: setup, ${Object.keys(DO).join(', ')}`);
      return DO[what](given);
    },
    /** For the owner, in Terminal: they read the access code from the printer's screen, and it goes nowhere but the Keychain. */
    setup: async ({address, serial, plate = PLATES[0]}, {ask, say = () => {}, find = findPrinters}) => {
      let to = {address, serial};
      if (!address || !serial) {
        say('Listening for the printer, 20 seconds …');
        const found = (await find()).filter(p => (!serial || p.serial === serial) && (!p.model || p.model === MODEL_ID));
        if (found.length !== 1) no(found.length ? `There are ${found.length} H2D printers. Give "serial"` : 'No H2D was heard. Is it on the same network as this Mac? Otherwise give "address" and "serial" from its screen');
        [to] = found;
      }
      checkAddress(to.address);
      if (!/^[\w-]{8,32}$/.test(to.serial)) no('That is not a serial number');
      const {certificate, byBambu} = await readCertificate({host: to.address, serial: to.serial, port: ports?.messages});
      say(`Printer at ${to.address}, serial number ${to.serial}. ${byBambu ? 'Its certificate was issued by Bambu Lab.' : 'Its certificate could not be traced to Bambu Lab, so compare the serial number with the screen: Settings > Device.'}`);
      const code = (await ask('Type the access code from the printer\'s screen (Settings > LAN Only) and press Return. Nothing shows while you type: ')).trim();
      if (!/^[\w-]{4,32}$/.test(code)) no('That does not look like an access code. Nothing was kept');
      const line = await openLine({host: to.address, serial: to.serial, code, certificate, ...(ports && {ports})});
      const s = stateOf(line);
      line.close();
      await vault.write(folder, code);
      await mkdir(folder, {recursive: true, mode: 0o700});
      await writePrivate(at('settings.json'), {address: to.address, serial: to.serial, certificate, plate});
      return {
        ready: s.model ?? 'the printer', firmware: s.firmware,
        stillToDo: [
          s.canBeControlled === false && 'Turn on Developer Mode: Settings > LAN Only > Developer Mode. Until then it can only be watched',
          s.liveView === 'off' && 'Turn on the camera: Settings > LAN Only > LAN Only Liveview',
          s.usbStick === false && 'Put a USB stick into the printer: files for a print go there',
          s.ownChecks.somethingOnThePlate === false && 'Turn on its look for things on the plate: Settings > Print Options > Foreign Object Detection',
          s.ownChecks.kindOfPlate === false && 'Turn on its look at the plate: Settings > Print Options > Build Plate Detection',
          s.ownChecks.spaghetti === false && 'Turn on its own watch: Settings > Print Options > AI Print Monitoring',
        ].filter(Boolean),
      };
    },
    // For the watch in the server.
    link, settings, note, checkPlate, record,
  };
};
