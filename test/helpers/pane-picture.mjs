// Pictures of Huskyline's pane with made-up answers, on the phone and on the Mac:
//   node test/helpers/pane-picture.mjs machine [--dark] [--to folder] [--tap "text or key"]… [--real]
// `machine` is the name of a command in `tern/window.luau`. No window opens. `--real` shows Kim's own things as they are
// now, on the Mac's size only, from a copy that is deleted afterwards. Such pictures are private: they stay on this Mac.
import {chmodSync, copyFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {DATA_DIR} from '../../src/util.mjs';
import {FAKE, FAKE_OWNER} from '../fixtures/pane-answers.mjs';
import {openPane} from './pane.mjs';

const {positionals: [command = 'today'], values: {dark, to, tap, real}} = parseArgs({allowPositionals: true, options: {dark: {type: 'boolean'}, to: {type: 'string', default: join(tmpdir(), 'huskyline-panes')}, tap: {type: 'string', multiple: true, default: []}, real: {type: 'boolean'}}});
const LIST = '==== NOW ====\n1. -[] Answer the vet about the import\n    He wrote twice, and wants to know which files we need from him.\n2. -[] Check the booking flow on Android\n5. -[] Add the new clinic to the map (from a message: Dana, Dec 22)\n3. -[x] Renew the certificate\n==== LATER ====\n4. -[] Tidy the settings screen\n';
const settle = async pane => {
  const reading = async () => (await Promise.all(['.sf-shimmer', '.sf-skeleton'].map(kind => pane.tell(`tree ${kind}`)))).some(r => r.nodes.length);
  // Real things take the server up to a minute or two to read.
  for (let i = 0; i < 240 && (i < 1 || (await reading())); i++) {
    await new Promise(done => setTimeout(done, 500));
    await pane.tell('wait 800');
  }
};

// The copy of his things goes whatever happens here, also when this is stopped.
let clean = async () => {};
const stop = async code => {
  await clean();
  process.exit(code);
};
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => stop(1));
process.on('uncaughtException', error => (console.error(error.message), stop(1)));

mkdirSync(to, {recursive: true});
if (real) chmodSync(to, 0o700);
for (const phone of real ? [false] : [true, false]) {
  const after = [];
  clean = async () => {
    for (const f of after.splice(0)) await Promise.resolve().then(f).catch(error => console.error(error.message));
  };
  const pane = await openPane({after: f => after.unshift(f)}, command, {
    phone, size: real ? [1440, 1400] : [1280, 1000],
    ...(real && {real: DATA_DIR}),
    config: dir => ({areas: [{name: 'Walnut', folders: [], repos: [join(dir, 'api'), join(dir, 'app')], todo: join(dir, 'walnut.txt'), addTo: 'NOW'}, {name: 'ORB', folders: [], repos: [], todo: join(dir, 'orb.txt'), addTo: 'TODO'}]}),
    prepare: dir => {
      writeFileSync(join(dir, 'walnut.txt'), LIST);
      writeFileSync(join(dir, 'orb.txt'), '==== TODO ====\n-[] Send the invoice for December\n-[] Compare the two hosting offers\n');
    },
    seed: async ({api, tell, answerWith}) => {
      await tell(`appearance ${dark ? 'dark' : 'light'}`);
      if (real) return;
      await api('need', {project: 'Walnut', kind: 'approval', urgency: 'urgent', question: 'Release the app update with the booking fix?', background: 'Two customers could not book on Android. The fix is on staging.', covers: {commit: 'a1b2c3d', changes: 'Only the booking screen.', risk: 'Low. It can be taken back within minutes.', tested: 'On staging with both phones, plus all booking tests.'}});
      await api('need', {project: 'Walnut', question: 'Should reminders for unpaid invoices go out on weekends too?', background: 'Three vets asked for it.', choices: ['On', 'Off', 'Per clinic'], recommended: 'Per clinic'});
      await api('need', {project: 'ORB', kind: 'todo', question: 'Sign the contract with the printer company', background: 'It is in your mail.', onlyYou: 'your signature'});
      for (const [method, value] of Object.entries({...FAKE, ...FAKE_OWNER})) answerWith(JSON.stringify(value), method);
    },
  });
  await pane.shows('System');
  if (!phone) await pane.tell('zoom');
  await settle(pane);
  for (const what of tap) {
    const found = (await pane.tell('tree .sf')).nodes.findLast(n => n.text === what);
    if (found) {
      const [x, y, w, h] = found.rect;
      await pane.tell(`click ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`);
    } else await pane.press(what);
    await settle(pane);
  }
  const file = join(to, `${command}${tap.length ? '-open' : ''}-${phone ? 'phone' : 'mac'}-${dark ? 'dark' : 'light'}.png`);
  copyFileSync((await pane.tell('shot pane')).png, file);
  console.log(file);
  await clean();
}
await stop(0);
