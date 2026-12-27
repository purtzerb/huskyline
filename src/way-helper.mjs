import {readFileSync} from 'node:fs';
import {loadavg, setPriority} from 'node:os';
import {join} from 'node:path';
import {contained} from './held-in.mjs';
import {createWays} from './way.mjs';
import {DATA_DIR, loadConfig} from './util.mjs';
import {writePrivate} from './files.mjs';

/** The program beside the server that starts the git programs. `way-apart.mjs` starts it and asks it: `slow` for the look at how far things are, `quick` for the work list. */
const [role] = process.argv.slice(2);
const KEPT = 5000;
if (role === 'slow') setPriority(19);

// What git says of two commits never changes: kept on disk, a start needs almost no git. Another number here throws the old away.
const FORM = 1;
const file = join(DATA_DIR, `commits-${role}.json`);
const kept = new Map();
let said = '';
try {
  const before = JSON.parse(readFileSync(file, 'utf8'));
  if (before.form === FORM) {
    for (const [k, v] of before.contained) contained.set(k, v);
    for (const [k, v] of before.kept) kept.set(k, v);
  }
  said = `${contained.size} ${kept.size}`;
} catch {
  // Missing or broken: it is found again.
}
let saving = null;
const write = async () => {
  saving = null;
  const is = `${contained.size} ${kept.size}`;
  if (is !== said) await writePrivate(file, {form: FORM, contained: [...contained].slice(-KEPT), kept: [...kept].slice(-KEPT)}).then(() => (said = is), error => console.error(`States: ${error.message}`));
};
const save = () => (saving ??= setTimeout(write, 5000));

let told = {evidence: {}};
const evidence = {get: (area, kind) => told.evidence[`${area.name}:${kind}`] ?? null};
let ways = null;
process.on('disconnect', () => write().finally(() => process.exit()));
process.on('message', async ({id, what, given, from, busy}) => {
  try {
    // The Mac has other things to do first. Only this look can wait: the rest is asked for by pages.
    while (what === 'of' && loadavg()[0] > busy) await new Promise(done => setTimeout(done, 15_000));
    told = from;
    ways ??= createWays({areas: loadConfig, evidence, own: from.own, running: () => told.running, kept});
    process.send({id, value: await ways[what](given)});
    save();
  } catch (error) {
    process.send({id, error: error.message});
  }
});
