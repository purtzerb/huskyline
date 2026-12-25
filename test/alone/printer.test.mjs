import '../setup.mjs';
import assert from 'node:assert/strict';
import {execFile, execFileSync} from 'node:child_process';
import {appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, describe, test} from 'node:test';
import {createPrinter} from '../../src/printer.mjs';
import {followed, live, takePicture} from '../../src/printer-camera.mjs';
import {judgePlate, judgePrint} from '../../src/printer-eye.mjs';
import {findGo, typedByOwner} from '../../src/printer-go.mjs';
import {joined, openLine, putFile} from '../../src/printer-net.mjs';
import {readState} from '../../src/printer-state.mjs';
import {createWatch} from '../../src/printer-watch.mjs';
import {CODE, idle, pretendPrinter, SERIAL} from '../fixtures/printer-sim.mjs';

// No real printer, model, Keychain or chat is touched: what stands in for them is handed in.
const made = [];
after(() => Promise.all(made.map(undo => undo())));

const seeing = verdict => async () => ({verdict, why: `it looks ${verdict}`, found: verdict === 'not_empty' ? ['a black loop'] : [], plate: 'textured'});

const world = async (is = {}, {judge = seeing('empty'), step, patience} = {}) => {
  const folder = await mkdtemp(join(tmpdir(), 'huskyline-printer-'));
  const sim = await pretendPrinter(is);
  made.push(async () => {
    sim.close();
    await rm(folder, {recursive: true, force: true});
  });
  const w = {folder, sim, kept: null, typed: [], clock: 0};
  w.printer = createPrinter({
    folder, ports: sim.ports, judge, settle: 4000, ...(patience && {patience}), ...(step && {step: name => step(name, w)}),
    now: () => Date.now() + w.clock,
    vault: {read: async () => w.kept, write: async (_, value) => (w.kept = value)},
    typed: async (chat, since) => w.typed.filter(t => t.at >= since).reverse(),
    slicer: async ({work}) => {
      const file = join(work, 'print.gcode.3mf');
      await writeFile(file, 'a sliced block');
      return {file, minutes: 12, grams: 4.3, size: [30, 30, 10], bedType: 'textured_plate', uses: [{filament: 1, type: 'PLA', grams: 4.3, nozzle: 'right'}], picture: Buffer.from('png')};
    },
  });
  w.setup = () => w.printer.setup({address: '127.0.0.1', serial: SERIAL}, {ask: async () => CODE});
  w.says = text => w.typed.push({at: Date.now() + w.clock, text});
  w.do = (what, given) => w.printer.run({do: what, chat: 'lead', ...given});
  w.prepare = async () => {
    await writeFile(join(folder, 'block.stl'), 'solid');
    return w.do('prepare', {file: join(folder, 'block.stl'), spools: ['A1']});
  };
  await w.setup();
  return w;
};

// The profiles come from Bambu Studio, which need not be here.
const studio = await mkdtemp(join(tmpdir(), 'huskyline-studio-'));
made.push(() => rm(studio, {recursive: true, force: true}));
{
  const own = join(studio, 'Contents/Resources/profiles');
  await mkdir(join(own, 'BBL'), {recursive: true});
  await writeFile(join(own, 'BBL.json'), JSON.stringify({version: '1', filament_list: [{name: 'Bambu PLA Basic @BBL H2D', sub_path: 'pla.json'}], process_list: [], machine_list: []}));
  await writeFile(join(own, 'BBL/pla.json'), JSON.stringify({name: 'Bambu PLA Basic @BBL H2D', filament_id: 'GFA00', filament_type: ['PLA'], compatible_printers: ['Bambu Lab H2D 0.4 nozzle']}));
  process.env.HUSKYLINE_STUDIO = studio;
}

// Side by side, as most of the time is spent waiting for a light to settle.
describe('the printer', {concurrency: 6}, () => {
  test('starts one print on Kim\'s go, with the right spool and file, and only once', async () => {
    const w = await world();
    const plan = await w.prepare();
    assert.equal(plan.uses[0].where, 'AMS A1');
    w.says(`print ${plan.code}, plate empty`);
    const out = await w.do('start', {code: plan.code});
    assert.equal(out.started, 'block.stl');
    const [order] = w.sim.ordered();
    assert.deepEqual([order.param, order.ams_mapping, order.ams_mapping2, order.use_ams], ['Metadata/plate_1.gcode', [0], [{ams_id: 0, slot_id: 0}], true]);
    assert.equal(w.sim.files.get(order.file).toString(), 'a sliced block');

    w.sim.change({gcode_state: 'FINISH'});
    await assert.rejects(w.do('start', {code: plan.code}), /used already/);
    assert.equal(w.sim.ordered().length, 1);
  });

  test('starts nothing without a go, on an old one, one for another print or one taken back', async () => {
    const w = await world();
    const plan = await w.prepare();
    const other = await w.prepare();
    await assert.rejects(w.do('start', {code: plan.code}), /has not given a go/);
    for (const text of [`print ${other.code} plate empty`, `don't print ${plan.code}`, `should we print ${plan.code}?`, 'yes', `print ${plan.code} tomorrow`]) {
      w.typed = [];
      w.says(text);
      await assert.rejects(w.do('start', {code: plan.code}), /has not given a go/, text);
    }
    w.typed = [];
    w.says(`print ${plan.code} plate empty`);
    await assert.rejects(w.printer.run({do: 'start', code: plan.code}), /Only the lead chat/);
    w.says('stop, wait');
    await assert.rejects(w.do('start', {code: plan.code}), /has not given a go/);
    w.typed.pop();
    w.clock = 6 * 60_000;
    await assert.rejects(w.do('start', {code: plan.code}), /has not given a go/);
    assert.deepEqual(w.sim.heard, []);
    assert.equal(w.sim.files.size, 0);
  });

  test('a go used twice at the same moment starts one print', async () => {
    const w = await world();
    const plan = await w.prepare();
    w.says(`print ${plan.code} plate empty`);
    const both = await Promise.allSettled([w.do('start', {code: plan.code}), w.do('start', {code: plan.code})]);
    assert.equal(both.filter(b => b.status === 'fulfilled').length, 1);
    assert.equal(w.sim.ordered().length, 1);
  });

  test('refuses a file that changed after the go, and one that arrived damaged', async () => {
    const w = await world();
    const plan = await w.prepare();
    w.says(`print ${plan.code} plate empty`);
    await appendFile(join(w.folder, 'plans', plan.code, 'print.gcode.3mf'), '!');
    await assert.rejects(w.do('start', {code: plan.code}), /changed since Kim saw it/);
    const fresh = await w.prepare();
    w.says(`print ${fresh.code} plate empty`);
    w.sim.is.damage = true;
    await assert.rejects(w.do('start', {code: fresh.code}), /not the one that was sent/);
    assert.deepEqual(w.sim.ordered(), []);
  });

  test('an old picture never counts: not when it ignores the light, nor when it stands still', async () => {
    const w = await world({frozen: true});
    assert.match((await w.do('plate')).why, /did not follow the light/);
    await assert.rejects(w.do('picture'), /did not follow the light/);
    w.sim.report.gcode_state = 'RUNNING';
    await assert.rejects(w.do('picture'), /stands still/);
    w.sim.report.gcode_state = 'IDLE';
    w.sim.is.frozen = false;
    w.sim.is.lightWorks = false;
    assert.equal((await w.do('plate')).verdict, 'unsure');
    await assert.rejects(w.do('picture'), /did not follow the light/);
    w.sim.is.lightWorks = true;
    assert.equal((await w.do('plate')).verdict, 'empty');

    w.sim.is.frozen = true;
    const plan = await w.prepare();
    w.says(`print ${plan.code}`);
    await assert.rejects(w.do('start', {code: plan.code}), /camera is not sure/);
    assert.deepEqual(w.sim.ordered(), []);
  });

  test('the light has to be what darkened the picture', () => {
    const times = Array.from({length: 60}, (_, i) => i * 100);
    const levels = dark => times.map((t, i) => (dark(t) ? 40 : 100 + (i % 2)));
    assert.equal(followed(levels(t => t > 1200 && t < 2600), times, 1000, 2500), true);
    assert.equal(followed(levels(() => false), times, 1000, 2500), false);
    assert.equal(followed(levels(t => t < 600), times, 1000, 2500), false);
    assert.equal(followed(levels(t => t > 1200), times, 1000, 2500), false);
  });

  test('something seen on the plate stops the start even when Kim said that it is empty', async () => {
    const w = await world({}, {judge: seeing('not_empty')});
    const plan = await w.prepare();
    w.says(`print ${plan.code} plate empty`);
    await assert.rejects(w.do('start', {code: plan.code}), /a black loop/);
    assert.deepEqual(w.sim.ordered(), []);
  });

  test('the camera\'s yes stands in for Kim\'s look only after it proved itself and they allowed it', async () => {
    const w = await world();
    const plan = await w.prepare();
    w.says(`print ${plan.code}`);
    await assert.rejects(w.do('start', {code: plan.code}), /may not decide that alone/);
    w.says('the camera may decide');
    await assert.rejects(w.do('cameraMayDecide'), /Not yet/);
    for (let i = 0; i < 10; i++) for (const [truth, verdict] of [['empty', 'empty'], ['full', 'not_empty']]) await w.printer.note({what: 'plate', truth, verdict});
    await w.do('cameraMayDecide');
    assert.equal((await w.do('start', {code: plan.code})).started, 'block.stl');
    await w.printer.note({what: 'plate', truth: 'full', verdict: 'empty'});
    w.sim.change({gcode_state: 'IDLE'});
    const next = await w.prepare();
    w.says(`print ${next.code}`);
    await assert.rejects(w.do('start', {code: next.code}), /may not decide that alone/);
  });

  test('refuses while the printer is busy, open, without its stick or its own checks, or with another spool', async () => {
    const w = await world();
    const plan = await w.prepare();
    const {stat: closed, xcam, ams} = structuredClone(w.sim.report);
    const swapped = structuredClone(ams);
    swapped.ams[0].tray[0].tray_info_idx = 'GFG02';
    for (const [is, was, said] of [
      [{gcode_state: 'RUNNING'}, {gcode_state: 'IDLE'}, /busy/], [{stat: '6382181F0'.replace('8', 'B')}, {stat: closed}, /open/], [{aux: '0'}, {aux: '2001004'}, /USB stick/],
      [{xcam: {cfg: 1 << 20}}, {xcam}, /things on the plate is off/], [{ams: swapped}, {ams}, /another one now/], [{fun: '1AFFF9CFF'}, {fun: '18FFF9CFF'}, /Developer Mode/],
      [{print_error: 0x0500806e}, {print_error: 0}, /0500_806E/],
    ]) {
      w.sim.change(is);
      w.says(`print ${plan.code} plate empty`);
      await assert.rejects(w.do('start', {code: plan.code}), said);
      w.sim.change(was);
    }
    assert.deepEqual(w.sim.ordered(), []);
  });

  test('an order the printer refuses, ignores or drops is told as such and never sent again', async () => {
    for (const [onOrder, said] of [['refuse', /refused it: mqtt message verify failed/], ['drop', /not known whether the print started/]]) {
      const w = await world({onOrder});
      const plan = await w.prepare();
      w.says(`print ${plan.code} plate empty`);
      await assert.rejects(w.do('start', {code: plan.code}), said);
      await assert.rejects(w.do('start', {code: plan.code}), /used already/);
      assert.equal(w.sim.ordered().length, 1);
    }
  });

  test('a connection lost after the file was sent orders no print', async () => {
    const w = await world({}, {step: async (name, {sim}) => {
      if (name !== 'sent') return;
      sim.vanish();
      await new Promise(done => setTimeout(done, 100));
    }});
    const plan = await w.prepare();
    w.says(`print ${plan.code} plate empty`);
    await assert.rejects(w.do('start', {code: plan.code}), /connection was lost/);
    assert.deepEqual(w.sim.ordered(), []);
  });

  test('pause and stop need no go; going on does', async () => {
    const w = await world();
    w.sim.change({gcode_state: 'RUNNING', subtask_name: 'vase'});
    assert.equal((await w.printer.run({do: 'pause'})).done, true);
    const {next} = await w.do('resume');
    const [, code] = next.match(/resume (\d{4})/);
    await assert.rejects(w.do('resume', {code}), /has not given a go/);
    w.says(`print ${code}`);
    await assert.rejects(w.do('resume', {code}), /has not given a go/);
    w.says(`resume ${code}`);
    assert.equal((await w.do('resume', {code})).resumed, 'vase');
    assert.equal((await w.printer.run({do: 'stop'})).done, true);
  });

  test('a refused resume is told at once, and one taken back is paused again', async () => {
    const w = await world({noResume: true}, {step: (name, own) => name === 'resumed' && !own.sim.is.noResume && own.says('no, wait')});
    w.sim.change({gcode_state: 'PAUSE', subtask_name: 'vase'});
    const ask = async () => (await w.do('resume')).next.match(/resume (\d{4})/)[1];
    let code = await ask();
    w.says(`resume ${code}`);
    await assert.rejects(w.do('resume', {code}), /refused it: not now. It is still paused/);
    w.sim.is.noResume = false;
    code = await ask();
    w.says(`resume ${code}`);
    await assert.rejects(w.do('resume', {code}), /took the go back, just as the print went on. I halted it again/);
    assert.equal(w.sim.report.gcode_state, 'PAUSE');
  });

  test('a stop while a print goes on again stays a stop, also when Kim typed it too', async () => {
    const w = await world({}, {step: async (name, own) => {
      if (name !== 'resumed') return;
      own.says('stop');
      await own.printer.run({do: 'stop'});
      own.sim.change({gcode_state: 'RUNNING'});
    }});
    w.sim.change({gcode_state: 'PAUSE', subtask_name: 'vase'});
    const code = (await w.do('resume')).next.match(/resume (\d{4})/)[1];
    w.says(`resume ${code}`);
    await assert.rejects(w.do('resume', {code}), /asked the printer to stop/);
    assert.deepEqual([w.sim.heard.at(-1).command, w.sim.report.gcode_state], ['stop', 'FAILED']);
  });

  test('a long pause is no silence', async () => {
    const w = await world();
    const pass = ms => new Promise(done => setTimeout(done, ms));
    const {watch, told} = watching(w, 'fine', 1500);
    w.sim.change({gcode_state: 'RUNNING', subtask_name: 'vase', layer_num: 3});
    await watch.tick();
    await pass(1600);
    w.sim.change({gcode_state: 'PAUSE'});
    await pass(50);
    await watch.tick();
    w.sim.vanish();
    await pass(50);
    await watch.tick();
    assert.equal(told.length, 1);
    await pass(1600);
    await watch.tick();
    assert.equal(told.length, 2);
    assert.match(told[1], /was paused then/);
  });

  test('a printer switched off after a print is no alarm', async () => {
    const w = await world();
    const {watch, told} = watching(w, 'fine');
    w.sim.change({gcode_state: 'RUNNING', subtask_name: 'vase', layer_num: 3});
    await watch.tick();
    w.sim.change({gcode_state: 'FAILED'});
    await new Promise(done => setTimeout(done, 100));
    await watch.tick();
    w.sim.vanish();
    await new Promise(done => setTimeout(done, 100));
    w.clock = 600_000;
    await watch.tick();
    await watch.tick();
    assert.equal(told.length, 1);
    assert.match(told[0], /ended without finishing/);
  });

  test('speaks only to the printer that was set up, and keeps the code out of files and errors', async () => {
    const [w, other] = [await world(), await world()];
    const {certificate} = JSON.parse(await readFile(join(w.folder, 'settings.json'), 'utf8'));
    await assert.rejects(openLine({host: '127.0.0.1', serial: SERIAL, code: CODE, certificate, ports: other.sim.ports}), /something else answered/);
    await assert.rejects(openLine({host: '127.0.0.1', serial: SERIAL, code: 'wrong999', certificate, ports: w.sim.ports}), error => /refused the access code/.test(error.message) && !error.message.includes('wrong999'));
    await assert.rejects(w.printer.setup({address: '8.8.8.8', serial: SERIAL}, {ask: async () => CODE}), /never reached over the open internet/);
    assert.equal(w.kept, CODE);
    assert.ok(!(await readFile(join(w.folder, 'settings.json'), 'utf8')).includes(CODE));
    assert.equal((await stat(join(w.folder, 'settings.json'))).mode & 0o077, 0);
    await assert.rejects(w.do('gcode', {line: 'G28'}), /"do" is one of/);
  });

  test('only what Kim typed into the chat is his word', () => {
    const line = (more, message) => JSON.stringify({type: 'message', timestamp: '2027-01-04T10:00:00Z', ...more, message: {role: 'user', attribution: 'user', content: [{type: 'text', text: 'print 4821'}], ...message}});
    const at = Date.parse('2027-01-04T10:00:00Z');
    const from = (...lines) => findGo(typedByOwner(lines, at - 1000), 'print', '4821', at + 1000);
    assert.ok(from(line()));
    assert.equal(from(line({type: 'custom_message', customType: 'huskyline.message'})), null);
    assert.equal(from(line({}, {attribution: 'agent'})), null);
    assert.equal(from(line({}, {role: 'assistant'})), null);
    assert.equal(findGo(typedByOwner([line()], at + 1), 'print', '4821', at + 1000), null);
  });

  test('no comparison picture, darkness, an unreadable answer or the wrong plate is never "empty"', async () => {
    const grey = level => execFileSync('/opt/homebrew/bin/ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=0x${level}:s=640x400`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1']);
    const [picture, dark] = [grey('909090'), grey('181818')];
    const saying = answer => ({ask: async () => ({text: typeof answer === 'string' ? answer : JSON.stringify(answer), usage: {}})});
    const yes = {plate: 'textured', found: [], verdict: 'empty', why: 'clear'};
    const wanted = 'Textured PEI Plate';
    const verdict = async (given, answer) => (await judgePlate({picture, reference: picture, wanted, ...given}, saying(answer))).verdict;
    assert.equal(await verdict({}, yes), 'empty');
    assert.equal(await verdict({reference: undefined}, yes), 'unsure');
    assert.equal(await verdict({picture: dark}, yes), 'unsure');
    assert.equal(await verdict({}, 'I think it is empty'), 'unsure');
    assert.equal(await verdict({}, {...yes, found: ['a thin line']}), 'unsure');
    assert.equal(await verdict({}, {...yes, plate: 'smooth'}), 'not_empty');

    const models = [];
    const failing = async ({model}) => (models.push(model), {text: '{"verdict":"failed","why":"strands"}', usage: {}});
    assert.equal((await judgePrint({picture, job: {}, again: async () => picture}, {ask: failing})).looks, 2);
    assert.equal(new Set(models).size, 2);
  });

  test('the watch pauses a failed print and tells Kim, and says when it lost the printer', async () => {
    const w = await world();
    const told = [];
    const pictures = {mark: 0};
    const verdicts = ['fine', 'failed', 'failed'];
    const watch = createWatch({
      folder: w.folder, printer: w.printer, tell: async t => told.push(t), now: () => Date.now() + w.clock, every: {often: 0, later: 0, silent: 60_000},
      look: async () => ({jpeg: Buffer.from('jpg'), mark: ++pictures.mark}), judge: async () => ({verdict: verdicts.shift(), why: 'loose strands.', looks: 1}),
    });
    made.push(async () => watch.stop());
    w.sim.change({gcode_state: 'RUNNING', subtask_name: 'vase', layer_num: 3, total_layer_num: 50});
    await watch.tick();
    assert.deepEqual([told.length, w.sim.report.gcode_state], [0, 'RUNNING']);
    await watch.tick();
    assert.equal(w.sim.report.gcode_state, 'PAUSE');
    assert.match(told[0].text, /I paused the print "vase" at layer 3: loose strands/);

    // Kim let it go on, so it only tells from now on.
    w.sim.change({gcode_state: 'RUNNING'});
    await new Promise(done => setTimeout(done, 50));
    await watch.tick();
    assert.equal(w.sim.report.gcode_state, 'RUNNING');
    assert.match(told[1].text, /still looks failed/);

    w.sim.vanish();
    await new Promise(done => setTimeout(done, 100));
    w.clock = 120_000;
    await watch.tick();
    await watch.tick();
    assert.equal(told.length, 3);
    assert.match(told[2].text, /has not answered for 2 minutes/);
  });

  test('a camera that repeats itself during a print is told, not taken for fine', async () => {
    const w = await world();
    const told = [];
    const watch = createWatch({folder: w.folder, printer: w.printer, tell: async t => told.push(t), every: {often: 0, later: 0, silent: 60_000}, look: async () => ({jpeg: Buffer.from('jpg'), mark: 'same'}), judge: async () => ({verdict: 'fine', why: ''})});
    made.push(async () => watch.stop());
    w.sim.change({gcode_state: 'RUNNING', subtask_name: 'vase', layer_num: 3});
    for (let i = 0; i < 5; i++) await watch.tick();
    assert.equal(told.length, 1);
    assert.match(told[0].text, /I cannot see the print/);
  });

  test('reads what the H2D reports, and joins its partial messages', () => {
    const s = readState({...idle(), print_error: 0x0300400c}, null);
    assert.deepEqual([s.canBeControlled, s.door, s.usbStick, s.faults, s.ownChecks.somethingOnThePlate], [true, 'closed', true, [], true]);
    assert.deepEqual(s.spools.map(p => [p.where, p.nozzle, p.gramsLeft]), [['AMS A1', 'right', 500], ['AMS A2', 'right', undefined]]);
    const more = joined(idle(), {ams: {ams: [{id: '0', tray: [{id: '1', remain: 20}]}]}, device: {extruder: {info: [{id: 1, temp: 220 * 65536 + 218}]}}});
    assert.equal(more.ams.ams[0].tray[1].tray_type, 'PETG');
    assert.deepEqual(readState(more).nozzles.left, {now: 218, wanted: 220, diameter: 0.4, type: 'HS01'});
    assert.equal(readState(more).spools.length, 2);
  });

  test('gives a picture and the light without a go', async () => {
    const w = await world();
    const {picture} = await w.do('picture');
    assert.equal((await readFile(picture)).readUInt16BE(0), 0xffd8);
    assert.equal((await w.do('light', {on: false})).confirmed, true);
    await assert.rejects(takePicture({...(await w.printer.link()), code: 'wrong999'}), /refused the access code/);
  });

  test('stop goes out whatever the printer is doing and before it told anything', async () => {
    const w = await world({}, {patience: 1500});
    w.sim.is.mute = true;
    const began = Date.now();
    const out = await w.printer.run({do: 'stop'});
    assert.equal(w.sim.heard.filter(h => h.command === 'stop').length, 1);
    assert.deepEqual([out.done, out.state], [true, 'FAILED']);
    assert.ok(Date.now() - began < 1500);
    await w.printer.run({do: 'pause'});
    assert.equal(w.sim.heard.at(-1).command, 'pause');
  });

  test('stop is sent again on a new connection, and says honestly when nobody answers', async () => {
    const w = await world({drops: 1}, {patience: 500});
    w.sim.change({gcode_state: 'RUNNING'});
    assert.equal((await w.printer.run({do: 'stop'})).done, true);
    assert.equal(w.sim.heard.filter(h => h.command === 'stop').length, 2);
    w.sim.is.deaf = true;
    const out = await w.printer.run({do: 'stop'});
    assert.equal(out.done, false);
    assert.match(out.note, /Not confirmed.*Press stop on the printer's screen now/);
  });

  test('the command for stopping looks up no chat', async () => {
    const home = await mkdtemp(join(tmpdir(), 'huskyline-home-'));
    made.push(() => rm(home, {recursive: true, force: true}));
    // Reading the chats asks a python3, which here never answers.
    await mkdir(join(home, '.claude/scripts'), {recursive: true});
    await writeFile(join(home, '.claude/scripts/session_index.py'), '');
    await mkdir(join(home, 'bin'));
    await writeFile(join(home, 'bin/python3'), '#!/bin/sh\nexec sleep 20\n', {mode: 0o755});
    const env = {...process.env, HOME: home, PATH: `${home}/bin:${process.env.PATH}`, HUSKYLINE_DATA: join(home, 'data'), HUSKYLINE_TERN: '/nowhere', PI_SESSION_ID: 'some-chat', CLAUDE_CODE_SESSION_ID: ''};
    const said = await new Promise(done => execFile(process.execPath, [new URL('../../src/cli.mjs', import.meta.url).pathname, 'printer', '{"do":"stop"}'], {env, timeout: 8000}, (error, out, err) => done(err)));
    assert.match(said, /not set up yet/);
  });

  test('a start is called off when Kim takes it back, somebody stops it, or the go runs out, until the order itself', async () => {
    for (const [when, how, said] of [
      ['checked', w => w.says('actually, stop'), /took the go back/], ['sent', w => w.says('no'), /took the go back/],
      ['checked', w => w.printer.run({do: 'stop'}), /asked the printer to stop/], ['sent', w => w.printer.run({do: 'pause'}), /asked the printer to pause/],
      ['sent', w => (w.clock = 5.5 * 60_000), /ran out/],
    ]) {
      const w = await world({}, {step: async (name, own) => name === when && void (await how(own))});
      const plan = await w.prepare();
      w.says(`print ${plan.code} plate empty`);
      await assert.rejects(w.do('start', {code: plan.code}), said);
      assert.deepEqual(w.sim.ordered(), []);
    }
  });

  test('a change of mind just as the order went out stops the print again', async () => {
    const w = await world({}, {step: (name, own) => name === 'ordered' && own.says('stop')});
    const plan = await w.prepare();
    w.says(`print ${plan.code} plate empty`);
    await assert.rejects(w.do('start', {code: plan.code}), /took the go back, just as the order went out. I stopped the print again/);
    assert.equal(w.sim.heard.at(-1).command, 'stop');
  });

  test('a stop between the go and the start counts, and a go that runs out after the order stops nothing', async () => {
    const w = await world({}, {step: (name, own) => name === 'ordered' && (own.clock = 6 * 60_000)});
    const plan = await w.prepare();
    w.says(`print ${plan.code} plate empty`);
    assert.equal((await w.do('start', {code: plan.code})).started, 'block.stl');
    assert.ok(!w.sim.heard.some(h => h.command === 'stop'));

    w.sim.change({gcode_state: 'IDLE'});
    const next = await w.prepare();
    w.says(`print ${next.code} plate empty`);
    await w.printer.run({do: 'stop'});
    await assert.rejects(w.do('start', {code: next.code}), /asked the printer to stop/);
    assert.equal(w.sim.ordered().length, 1);
  });

  test('what a dead camera kept is no picture, and an idle printer whose light is off is lit first', async () => {
    const w = await world({burst: true});
    w.sim.report.gcode_state = 'RUNNING';
    await assert.rejects(w.do('picture'), /stopped in the middle|not live/);
    const dark = await world({dark: true});
    assert.match((await dark.do('picture')).proof, /followed the light/);
    assert.equal((await dark.do('plate')).verdict, 'empty');

    const shots = (at, stamp = at, mark = i => i) => Array.from({length: 31}, (_, i) => ({at: at(i), stamp: stamp(i) * 90, mark: mark(i)}));
    const steady = i => i * 100;
    assert.equal(live(shots(steady), 3050), true);
    assert.equal(live(shots(i => i), 3050), false);
    assert.equal(live(shots(i => (i ? 2700 + i * 10 : 0)), 3050), false);
    assert.equal(live(shots(steady, steady, i => Math.min(i, 15)), 3050), false);
    assert.equal(live(shots(steady, i => i * 1000), 3050), false);
  });

  test('a connection that dies without a word is noticed, for messages and for files', {timeout: 20_000}, async () => {
    const w = await world({}, {patience: 400});
    const to = await w.printer.link();
    const line = await openLine(to);
    w.sim.is.deaf = true;
    for (let i = 0; i < 40 && line.isOpen(); i++) await new Promise(done => setTimeout(done, 100));
    const noticed = !line.isOpen();
    line.close();
    assert.ok(noticed);
    w.sim.is.deaf = false;
    w.sim.is.stuck = true;
    await assert.rejects(putFile(to, 'a.gcode.3mf', Buffer.alloc(20_000_000, 1)), /stopped answering while sending/);
    Object.assign(w.sim.is, {stuck: false, cuts: true});
    await assert.rejects(putFile(to, 'a.gcode.3mf', Buffer.from('x')), /closed the file connection while sending/);
  });

  test('a spool that was taken out stops the start', async () => {
    for (const ams of [{ams: [{id: '0', tray: [{id: '0'}]}]}, {tray_exist_bits: '2'}]) {
      const w = await world({}, {step: (name, {sim}) => name === 'sent' && sim.change({ams: {...sim.report.ams, ...ams}})});
      const plan = await w.prepare();
      w.says(`print ${plan.code} plate empty`);
      await assert.rejects(w.do('start', {code: plan.code}), /spool in AMS A1 is gone/);
      assert.deepEqual(w.sim.ordered(), []);
    }
    const old = {id: '0', tray_type: 'PLA', tray_info_idx: 'GFA00', remain: 50};
    assert.deepEqual(joined([old], [{id: '0'}]), [{id: '0'}]);
    assert.equal(joined([old], [{id: '0', remain: 40}])[0].tray_type, 'PLA');
  });

  test('a prepared print with the wrong number of spools leaves nothing that could be started', async () => {
    const w = await world();
    await writeFile(join(w.folder, 'block.stl'), 'solid');
    await assert.rejects(w.do('prepare', {file: join(w.folder, 'block.stl'), spools: ['A1', 'A1']}), /uses 1 of the 2 spools/);
    assert.deepEqual(await readdir(join(w.folder, 'plans')), []);
  });

  test('one go counts once for the camera\'s record', async () => {
    const w = await world();
    const plan = await w.prepare();
    w.says(`print ${plan.code} plate empty`);
    await Promise.allSettled([w.do('start', {code: plan.code}), w.do('start', {code: plan.code})]);
    assert.equal((await w.printer.record()).emptyRight, 1);
  });

  const watching = (w, verdict, silent = 60_000) => {
    const told = [];
    let mark = 0;
    const watch = createWatch({
      folder: w.folder, printer: w.printer, tell: async t => told.push(t.text), now: () => Date.now() + w.clock, every: {often: 0, later: 0, silent},
      look: async () => ({jpeg: Buffer.from('jpg'), mark: ++mark}), judge: async () => ({verdict, why: 'loose strands.', looks: 1}),
    });
    made.push(async () => watch.stop());
    return {watch, told};
  };

  test('the watch does not take its own late pause for Kim\'s word', async () => {
    const w = await world({alone: true});
    const {watch, told} = watching(w, 'failed');
    w.sim.change({gcode_state: 'RUNNING', subtask_name: 'vase', layer_num: 3});
    await watch.tick();
    w.sim.report.gcode_state = 'RUNNING';
    await watch.tick();
    assert.equal(told.length, 2);
    assert.ok(told.every(t => /I paused the print/.test(t)), told.join());
  });

  test('the watch asks again until the printer pauses', async () => {
    const w = await world({drops: 3}, {patience: 500});
    const {watch, told} = watching(w, 'failed');
    w.sim.change({gcode_state: 'RUNNING', subtask_name: 'vase', layer_num: 3});
    await watch.tick();
    assert.match(told[0], /pausing it did not work/);
    assert.equal(w.sim.report.gcode_state, 'RUNNING');
    await watch.tick();
    assert.equal(w.sim.report.gcode_state, 'PAUSE');
    await new Promise(done => setTimeout(done, 100));
    await watch.tick();
    await watch.tick();
    assert.equal(told.length, 2);
    assert.match(told[1], /is paused at layer 3 after all/);
  });

  test('a printer lost or paused while it still heats is told too', async () => {
    const w = await world();
    const {watch, told} = watching(w, 'fine');
    w.sim.change({gcode_state: 'PREPARE', subtask_name: 'vase', layer_num: 0});
    await watch.tick();
    w.sim.change({gcode_state: 'PAUSE', print_error: 0x0500806e});
    await new Promise(done => setTimeout(done, 100));
    await watch.tick();
    assert.match(told[0], /is paused at layer 0: .*0500_806E/);
    w.sim.change({gcode_state: 'PREPARE'});
    await new Promise(done => setTimeout(done, 100));
    await watch.tick();
    w.sim.vanish();
    await new Promise(done => setTimeout(done, 100));
    w.clock = 120_000;
    await watch.tick();
    await watch.tick();
    assert.match(told[1], /has not answered for 2 minutes/);
  });
});
