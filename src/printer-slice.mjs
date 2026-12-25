import {execFile} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {extname, join} from 'node:path';
import {PrinterError} from './printer-net.mjs';
import {HOME, run} from './util.mjs';

/**
 * Turns a model into a print for the H2D with Bambu Studio's own command line and Bambu's own profiles. Only models go in,
 * never finished G-code: a 3MF is sliced afresh, and every piece of G-code it brings along is replaced by Bambu's.
 */

const MACHINE = 'Bambu Lab H2D';
export const MODEL_ID = 'O1D';
/** Of the H2D: the hottest nozzle, bed and chamber, and the space both nozzles share or reach alone. */
const HOTTEST = {nozzle: 350, bed: 120, chamber: 65};
const TALLEST = 325;
/** The plates by the name on them, and what Bambu Studio calls them. */
export const PLATES = {'Textured PEI Plate': 'Textured PEI Plate', 'Smooth PEI Plate': 'High Temp Plate'};
/** The H2D looks for itself, as told by Bambu's start code: things on the plate (twice), a plate at all, and a plate in place. */
const OWN_CHECKS = ['M972 S24', 'M972 S26', 'M972 S19', 'M972 S34'];
const ABOUT_ITSELF = ['name', 'instantiation', 'type', 'from', 'inherits', 'include'];
const no = message => {
  throw new PrinterError(message);
};

export const findStudio = () => {
  const app = [process.env.HUSKYLINE_STUDIO, '/Applications/BambuStudio.app', join(HOME, 'Applications/BambuStudio.app')].find(a => a && existsSync(a));
  return app ?? no('Bambu Studio is not installed. It does the slicing: brew install --cask bambu-studio');
};

/** Bambu's profiles build on each other, and its command line does not put them together by itself. */
export const openProfiles = studio => {
  const folder = join(studio, 'Contents/Resources/profiles');
  const list = JSON.parse(readFileSync(join(folder, 'BBL.json'), 'utf8'));
  const known = new Map();
  const whole = (kind, name) => {
    const key = `${kind}/${name}`;
    if (known.has(key)) return known.get(key);
    const entry = list[`${kind}_list`].find(e => e.name === name) ?? no(`Bambu Studio has no ${kind} profile "${name}"`);
    const own = JSON.parse(readFileSync(join(folder, 'BBL', entry.sub_path), 'utf8'));
    const parts = [own.include ?? []].flat().map(part => Object.fromEntries(Object.entries(whole(kind, part)).filter(([k]) => !ABOUT_ITSELF.includes(k))));
    const {include, ...all} = Object.assign({}, own.inherits ? whole(kind, own.inherits) : {}, ...parts, own, {inherits: ''});
    known.set(key, all);
    return all;
  };
  const machineName = nozzle => `${MACHINE} ${nozzle} nozzle`;
  /** The profiles of one kind that fit this machine. */
  const fitting = (kind, nozzle) => list[`${kind}_list`].map(e => e.name).filter(n => n.includes('@BBL H2D') && !n.includes('H2DP')).filter(n => whole(kind, n).compatible_printers?.includes(machineName(nozzle)));
  const short = name => name.replace(/ @BBL H2D.*$/, '');
  return {
    version: list.version,
    machine: nozzle => whole('machine', machineName(nozzle)),
    process: (name, nozzle) => {
      const names = fitting('process', nozzle);
      const wanted = name ?? `${(nozzle / 2).toFixed(2)}mm Standard`;
      return whole('process', names.find(n => n === wanted || short(n) === wanted) ?? no(`There is no quality "${wanted}" for a ${nozzle} mm nozzle. There is: ${names.map(short).join(', ')}`));
    },
    /** By its name, or by the id that the printer tells of a spool. */
    filament: ({name, id}, nozzle) => {
      const names = fitting('filament', nozzle);
      const found = name ? names.find(n => n === name || short(n) === name) : names.find(n => whole('filament', n).filament_id === id);
      return found ? {name: short(found), profile: whole('filament', found)} : no(`Bambu Studio has no profile for ${name ? `"${name}"` : `the spool (${id || 'unknown'})`} with a ${nozzle} mm nozzle. Name one with "filament", such as "Generic PLA"`);
    },
  };
};

const inside = (file, name) => run('/usr/bin/unzip', ['-p', file, name]);
/** A picture is bytes, not text. */
const bytesInside = (file, name) => new Promise((done, fail) => execFile('/usr/bin/unzip', ['-p', file, name], {encoding: 'buffer', maxBuffer: 32 * 1024 * 1024}, (error, out) => (error ? fail(error) : done(out))));
const names = async file => (await run('/usr/bin/unzip', ['-Z1', file])).split('\n').filter(Boolean);
/** Puts changed members back into a 3MF, which is a zip file. */
const replaceInside = async (file, members, work) => {
  const folder = join(work, 'members');
  for (const [name, text] of Object.entries(members)) {
    await mkdir(join(folder, name, '..'), {recursive: true});
    await writeFile(join(folder, name), text);
  }
  await run('/usr/bin/zip', ['-q', file, ...Object.keys(members)], {cwd: folder});
};

const PROJECT = 'Metadata/project_settings.config';
const PARTS = 'Metadata/model_settings.config';
const SLICED = 'Metadata/slice_info.config';
const isCode = key => key.endsWith('_gcode');
const same = (a, b) => JSON.stringify([a].flat()) === JSON.stringify([b].flat());

/** Runs without a network and with its own empty settings folder. */
const studioRun = async (studio, work, args) => {
  const out = await run('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', join(studio, 'Contents/MacOS/BambuStudio'), '--datadir', join(work, 'studio'), '--debug', '2', '--outputdir', work, ...args], {cwd: work, timeout: 15 * 60_000}).catch(error => error);
  const result = JSON.parse(await readFile(join(work, 'result.json'), 'utf8').catch(() => 'null'));
  if (out instanceof Error || (result && result.return_code !== 0)) {
    const lines = String(out.message ?? out).split('\n').filter(l => /\[(error|fatal)\]/.test(l)).map(l => l.replace(/^.*\[(?:error|fatal)\]\s*/, ''));
    no(`Bambu Studio could not slice it: ${(result?.error_string || lines.at(-1) || 'it gave no reason').slice(0, 300)}`);
  }
  return result;
};

const most = (code, pattern) => Math.max(0, ...[...code.matchAll(pattern)].map(m => Number(m[1])));
const value = (xml, key) => xml.match(new RegExp(`key="${key}" value="([^"]*)"`))?.[1];
const attributes = tag => Object.fromEntries([...tag.matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], m[2]]));

/**
 * Slices a model. `filaments` are [{profile, nozzle: 'left' | 'right'}] in the order the model numbers them. Gives the
 * finished file, what it will use, and a picture of the plate; throws when anything is not as asked.
 */
export const slice = async ({file, work, studio, profiles, quality, filaments, nozzle, plate, changes = {}}) => {
  const kind = extname(file).toLowerCase();
  if (!['.stl', '.step', '.stp', '.obj', '.3mf'].includes(kind)) no('Give a model: STL, STEP, OBJ or 3MF. Finished G-code is not taken');
  await mkdir(work, {recursive: true, mode: 0o700});
  const model = join(work, `model${kind}`);
  await copyFile(file, model);
  const isProject = kind === '.3mf' && (await names(model)).includes(PARTS);
  if (isProject && ((await inside(model, PARTS)).match(/<plate>/g) ?? []).length > 1) no('This project has several plates. Save the one to print as a project of its own, or give its model');

  const machine = profiles.machine(nozzle);
  const process = {...profiles.process(quality, nozzle), curr_bed_type: PLATES[plate], post_process: [], ...changes};
  const save = async (name, settings) => {
    const path = join(work, name);
    await writeFile(path, JSON.stringify(settings));
    return path;
  };
  const settings = [await save('machine.json', machine), await save('process.json', process)].join(';');
  const spools = await Promise.all(filaments.map((f, i) => save(`filament${i + 1}.json`, f.profile)));

  // First only placed on the plate, so that nothing a stranger's project says has any effect before it is replaced below.
  const placed = join(work, 'placed.3mf');
  await studioRun(studio, work, ['--load-settings', settings, '--load-filaments', spools.join(';'), ...(kind === '.3mf' ? [] : ['--load-filament-ids', '1']), '--arrange', '1', '--ensure-on-bed', '--allow-newer-file', '--export-3mf', 'placed.3mf', model]);

  const project = JSON.parse(await inside(placed, PROJECT));
  // The slicer counts its nozzles from the left, starting with 1.
  const map = filaments.map(f => (f.nozzle === 'left' ? '1' : '2'));
  const bambus = {};
  for (const key of Object.keys(project).filter(isCode)) bambus[key] = key.startsWith('filament_') ? filaments.map(f => [f.profile[key] ?? ''].flat()[0]) : machine[key] ?? '';
  Object.assign(project, bambus, {
    post_process: [], filament_map: map, filament_map_mode: 'Manual',
    extruder_nozzle_count: ['1', '1'], extruder_nozzle_stats: ['Standard#1', 'Standard#1'], extruder_nozzle_stats_new: ['Standard#1', 'Standard#1'], extruder_nozzle_volume_type: ['Standard', 'Standard'],
  });
  let parts = await inside(placed, PARTS);
  for (const [key, text] of Object.entries({filament_map_mode: 'Manual', filament_maps: map.join(' '), filament_volume_maps: map.map(() => '0').join(' ')})) {
    parts = parts.replace(new RegExp(`\\s*<metadata key="${key}"[^>]*/>`, 'g'), '').replace('</plate>', `  <metadata key="${key}" value="${text}"/>\n  </plate>`);
  }
  await replaceInside(placed, {[PROJECT]: JSON.stringify(project), [PARTS]: parts}, work);
  // Pauses and code that a project adds between layers.
  if ((await names(placed)).some(n => /custom_gcode/i.test(n))) await run('/usr/bin/zip', ['-q', '-d', placed, 'Metadata/custom_gcode*']);

  const result = await studioRun(studio, work, ['--arrange', '0', '--slice', '0', '--export-3mf', 'print.gcode.3mf', placed]);
  const print = join(work, 'print.gcode.3mf');
  // The command line leaves the printer's model empty, which the printer compares.
  const info = (await inside(print, SLICED)).replace('key="printer_model_id" value=""', `key="printer_model_id" value="${MODEL_ID}"`);
  await replaceInside(print, {[SLICED]: info}, work);
  return {file: print, ...(await checkSliced({print, info, result, machine, filaments, nozzle, plate, bambus})), picture: await bytesInside(print, 'Metadata/plate_1.png')};
};

/** Reads the finished file itself, as that is what the printer gets. */
const checkSliced = async ({print, info, result, machine, filaments, nozzle, plate, bambus}) => {
  const [members, used, code] = [await names(print), JSON.parse(await inside(print, PROJECT)), await inside(print, 'Metadata/plate_1.gcode')];
  if (members.filter(n => /^Metadata\/plate_\d+\.gcode$/.test(n)).length !== 1 || members.some(n => /custom_gcode/i.test(n))) no('The sliced file holds more than one print, or code of its own. It is not used');
  if (value(info, 'printer_model_id') !== MODEL_ID || used.printer_model !== machine.printer_model || used.nozzle_diameter.some(d => Number(d) !== nozzle)) no('The sliced file is for another printer or nozzle');
  if (Object.entries(bambus).some(([key, own]) => !same(used[key], own)) || [used.post_process ?? []].flat().some(Boolean)) no('The sliced file holds G-code that is not Bambu\'s own. It is not used');
  if (used.curr_bed_type !== PLATES[plate]) no(`The sliced file is for the ${used.curr_bed_type}`);
  if (OWN_CHECKS.some(check => !code.includes(check))) no('Bambu\'s start code no longer makes the printer look at its plate by itself. Have this looked at before printing');
  if (value(info, 'outside') !== 'false') no('It does not fit on the plate');
  const hottest = {nozzle: most(code, /^M10[49][^;\n]*\bS(\d+)/gm), bed: most(code, /^M1[49]0[^;\n]*\bS(\d+)/gm), chamber: most(code, /^M1[49]1[^;\n]*\bS(\d+)/gm)};
  for (const [what, limit] of Object.entries(HOTTEST)) if (hottest[what] > limit) no(`It would heat the ${what} to ${hottest[what]} °C, over its limit of ${limit}`);
  const uses = [...info.matchAll(/<filament [^>]*>/g)].map(([tag]) => attributes(tag)).map(f => ({filament: Number(f.id), type: f.type, grams: Number(f.used_g), nozzle: f.group_id === '0' ? 'left' : 'right'}));
  if (!uses.length || uses.some(u => u.nozzle !== filaments[u.filament - 1]?.nozzle)) no('The slicer chose another nozzle than the spool feeds');
  const boxes = result.sliced_plates[0].objects.map(o => ({...o.bbox}));
  const span = (at, size) => Math.max(...boxes.map(b => b[at] + b[size])) - Math.min(...boxes.map(b => b[at]));
  const size = [span('x', 'width'), span('y', 'depth'), span('z', 'height')].map(mm => Math.round(mm * 10) / 10);
  if (size[2] > TALLEST) no(`It is ${size[2]} mm tall, and the printer can do ${TALLEST}`);
  return {
    minutes: Math.round(Number(value(info, 'prediction')) / 60), grams: Math.round(uses.reduce((sum, u) => sum + u.grams, 0) * 10) / 10,
    size, uses, hottest, bedType: JSON.parse(await inside(print, 'Metadata/plate_1.json')).bed_type, supports: value(info, 'support_used') === 'true', remark: result.sliced_plates[0].warning_message || undefined,
  };
};
