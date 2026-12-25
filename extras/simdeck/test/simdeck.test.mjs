import assert from 'node:assert/strict';
import {test} from 'node:test';
import {tmpdir} from 'node:os';
import {cleanBundleUrl, frameOf, isMainBundle} from '../src/debugger.mjs';
import {Deck, chooseDevice, outline, under} from '../src/deck.mjs';
import {Monitor} from '../src/monitor.mjs';
import {MB} from '../src/util.mjs';

const mine = {id: 'emulator-5580', name: 'pixel', booted: true};
const theirs = {id: 'emulator-5570', name: 'pixel', booted: true};

test('never guesses between look-alike devices', () => {
  assert.throws(() => chooseDevice([theirs, mine], 'android', 'pixel'), /Several.*emulator-5570.*emulator-5580/);
  assert.equal(chooseDevice([theirs, mine], 'android', 'emulator-5580'), mine);
  assert.equal(chooseDevice([theirs, mine], 'android', undefined, mine), mine);
});

test('does not reuse a remembered serial that now belongs to another emulator', () => {
  const reused = {id: 'emulator-5580', name: 'tablet', booted: true};
  assert.throws(() => chooseDevice([theirs, reused], 'android', undefined, mine), /Choose/);
});

test('never takes a running device nobody chose, even when it is the only one', () => {
  assert.throws(() => chooseDevice([theirs], 'android'), /Choose/);
  assert.throws(() => chooseDevice([theirs], 'android', undefined, mine), /Choose/);
});

test('starts the remembered emulator again after it was shut down', () => {
  const stopped = {id: 'avd:tablet', name: 'tablet', booted: false};
  assert.equal(chooseDevice([theirs, stopped], 'android', undefined, {id: 'emulator-5580', name: 'tablet'}), stopped);
});

test('repairs the bundle address that crashes the dev server', () => {
  const fixed = 'http://h:8081/index.bundle?platform=ios&dev=true';
  assert.equal(cleanBundleUrl('http://h:8081/index.bundle//&platform=ios&dev=true'), fixed);
  assert.equal(cleanBundleUrl(fixed), fixed);
});

test('follows the main bundle of any app, not hot updates or lazy parts', () => {
  const base = 'http://h:8081/node_modules/expo-router/entry.bundle//&platform=ios&dev=true&hot=false&lazy=true';
  assert.ok(isMainBundle(base));
  assert.ok(isMainBundle('http://h:8081/index.bundle//&platform=ios&modulesOnly=false&runModule=true'));
  assert.ok(!isMainBundle(`${base}&modulesOnly=true&runModule=false`));
});

const simulate = (seconds, sampleAt, onSecond = () => {}) => {
  let clock = 1_000_000;
  const flags = [];
  const monitor = new Monitor((kind, text) => flags.push({kind, text}), () => clock);
  for (let s = 0; s < seconds; s++) {
    clock += 1000;
    onSecond(s, monitor);
    monitor.add({at: clock, ...sampleAt(s)});
  }
  return flags;
};
const steady = {cpu: 10, memory: 500 * MB, heap: 100 * MB};

test('flags a CPU and memory jump that follows an edit, and names the file', () => {
  const flags = simulate(
    50,
    s => (s < 30 ? steady : {cpu: 80, memory: 700 * MB, heap: 160 * MB}),
    (s, m) => s === 30 && m.changed('Map.tsx'),
  );
  assert.equal(flags.filter(f => f.kind === 'change').length, 3);
  assert.ok(flags.every(f => f.text.includes('Map.tsx')));
});

test('several quick edits are still judged against the state before the first', () => {
  const flags = simulate(
    60,
    s => (s < 30 ? steady : {...steady, cpu: 80}),
    (s, m) => [30, 34, 38].includes(s) && m.changed('Map.tsx'),
  );
  assert.deepEqual(flags.map(f => f.kind), ['change']);
});

test('stays quiet for a harmless edit and normal noise', () => {
  const flags = simulate(
    200,
    s => ({cpu: 10 + (s % 7), memory: (500 + (s % 9)) * MB, heap: (100 + (s % 20)) * MB}),
    (s, m) => s % 40 === 30 && m.changed('Map.tsx'),
  );
  assert.deepEqual(flags, []);
});

test('flags memory whose floor keeps rising, but not garbage-collected memory', () => {
  const leaking = simulate(150, s => ({...steady, heap: (100 + s * 0.4 + (s % 10)) * MB}));
  assert.deepEqual(leaking.map(f => f.kind), ['leak']);
  const sawTooth = simulate(150, s => ({...steady, heap: (100 + (s % 40)) * MB}));
  assert.deepEqual(sawTooth, []);
});

test('flags sustained CPU once a minute, not a short burst', () => {
  assert.equal(simulate(60, () => ({...steady, cpu: 130})).filter(f => f.kind === 'busy').length, 1);
  assert.deepEqual(simulate(60, s => ({...steady, cpu: s > 30 && s < 34 ? 130 : 10})), []);
});

const SCREEN = [
  {id: 'backdrop', x: 0.5, y: 0.5},
  {text: 'Today', role: 'text', component: 'Header', x: 0.5, y: 0.1},
  {text: 'Add your \n pet', id: 'add', role: 'button', component: 'Card', x: 0.5, y: 0.4},
  {text: 'Add your pet', role: 'text', part: true, x: 0.5, y: 0.4},
  {text: '\ue91d', role: 'text', x: 0.2, y: 0.2},
  {id: 'close', role: 'button', x: 0.9, y: 0.1},
];

test('the outline keeps words and buttons once each, and drops layout and icon glyphs', () => {
  assert.equal(outline(SCREEN), 'text "Today" <Header>\nbutton "Add your pet" #add <Card> at 0.50,0.40\nbutton #close at 0.90,0.10');
});

test('a mark means what it surrounds, or the nearest thing when it surrounds nothing', () => {
  const circle = [{x: 0.3, y: 0.3}, {x: 0.7, y: 0.3}, {x: 0.7, y: 0.45}, {x: 0.3, y: 0.45}];
  assert.deepEqual(new Set(under(SCREEN, [circle]).map(n => n.id ?? n.text)), new Set(['add', 'Add your pet']));
  assert.deepEqual(under(SCREEN, [[{x: 0.86, y: 0.12}, {x: 0.87, y: 0.13}]]).map(n => n.id), ['close']);
  assert.deepEqual(under(SCREEN, [[{x: 0.05, y: 0.95}]]), []);
});

test('a drawing goes once, to the open chat that was typed in last', t => {
  t.mock.timers.enable({apis: ['Date'], now: 1_000_000});
  const real = new Deck(tmpdir());
  real.takeDrawings({chat: 'old', typed: 5});
  real.takeDrawings({chat: 'mine', typed: 9});
  real.drawings.push({note: 'bigger'});
  assert.deepEqual(real.takeDrawings({chat: 'old', typed: 5}), []);
  assert.deepEqual(real.takeDrawings({chat: 'mine', typed: 9}), [{note: 'bigger'}]);
  assert.deepEqual(real.takeDrawings({chat: 'mine', typed: 9}), []);
  real.drawings.push({note: 'again'});
  t.mock.timers.tick(20_000);
  assert.deepEqual(real.takeDrawings({chat: 'old', typed: 5}), [{note: 'again'}], 'a closed chat no longer counts');
});

test('reads the stack lines React Native writes', () => {
  assert.deepEqual(frameOf('    at Card (http://localhost:8082/index.bundle//&platform=ios:120:33)'), {name: 'Card', url: 'http://localhost:8082/index.bundle//&platform=ios', line: 120, column: 33});
  assert.equal(frameOf('    at native code'), undefined);
});
