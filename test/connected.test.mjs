import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createConnected, FILE, isStopped} from '../src/connected.mjs';
import {restoreBackup} from '../src/backup.mjs';
import {createSaid} from '../src/said.mjs';
import {keyOf, runSync, syncSettings} from '../src/sync.mjs';

const SOURCES = [{type: 'mail', address: 'kim@walnut.example', project: 'Walnut'}, {type: 'calendar', address: 'kim@walnut.example'}, {type: 'texts', off: true}];

test('what is connected says where it stands; one that is stopped stays so until it is started again', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-connected-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  mkdirSync(join(folder, 'sync'));
  writeFileSync(join(folder, 'sync/state.json'), JSON.stringify({sources: {'mail:kim@walnut.example': {okAt: 5}}}));
  const {view, set} = createConnected({folder, sources: () => SOURCES, keyOf, chats: () => true, code: () => ['Walnut'], now: () => 5 + 30 * 3_600_000});
  assert.deepEqual((await view()).sources.map(s => [s.key, s.on, s.late]), [['mail:kim@walnut.example', true, true], ['calendar:kim@walnut.example', true, false], ['chats', true, false], ['code', true, false]]);
  await Promise.all([set({key: 'calendar:kim@walnut.example', on: false}), set({key: 'chats', on: false})]);
  assert.deepEqual(['mail:kim@walnut.example', 'calendar:kim@walnut.example', 'chats'].map(k => isStopped(k, folder)), [false, true, true], 'two taps at once are both kept');
  await set({key: 'chats', on: true});
  assert.deepEqual((await view()).sources.filter(s => !s.on).map(s => s.key), ['calendar:kim@walnut.example']);
  await assert.rejects(set({key: 'code', on: false}), /no such source/);
  writeFileSync(join(folder, FILE), '{"mail');
  const broken = await view();
  assert.deepEqual([broken.broken, broken.sources.filter(s => s.on).map(s => s.key)], [true, ['code']], 'nothing is read while it cannot be read');
  const mended = await set({key: 'mail:kim@walnut.example', on: true});
  assert.deepEqual([mended.broken, mended.sources.filter(s => s.on).map(s => s.key)], [undefined, ['mail:kim@walnut.example', 'code']], 'a tap mends it, and starts only that one');
});

test('a stopped source is out of the settings every reader gets', t => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-connected-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const config = join(folder, 'config.json');
  writeFileSync(config, JSON.stringify({sync: {sources: SOURCES, integrations: [], me: {addresses: []}}}));
  writeFileSync(join(folder, FILE), JSON.stringify({'mail:kim@walnut.example': 1, chats: 1}));
  const {sources, offKeys, stoppedKeys} = syncSettings(config, folder);
  assert.deepEqual(sources.map(s => s.key), ['calendar:kim@walnut.example']);
  assert.deepEqual([offKeys, stoppedKeys], [['texts'], ['mail:kim@walnut.example']]);
});

const temp = t => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-connected-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  return folder;
};
const stop = (folder, ...keys) => writeFileSync(join(folder, FILE), JSON.stringify(Object.fromEntries(keys.map(k => [k, 1]))));
const NOW = Date.parse('2026-12-20T12:00:00');
const talk = (id, text) => ({id, title: id, messages: [{id: `${id}-1`, at: NOW - 3_600_000, from: 'Dana', text}]});

/** A sync over mail and Slack, where `during` runs while the mail is on its way. */
const syncWorld = t => {
  const folder = temp(t);
  const w = {folder, told: [], fetched: 0, during: () => {}};
  const settings = () => {
    const config = join(folder, 'config.json');
    writeFileSync(config, JSON.stringify({sync: {sources: [{type: 'mail', address: 'kim@walnut.example'}, {type: 'slack', address: 'kim@orb.example', name: 'ORB'}], integrations: [], me: {addresses: ['kim@walnut.example'], names: ['Kim'], about: ''}}}));
    return syncSettings(config, folder);
  };
  const sources = {
    mail: {fetch: async ({left}) => { left(); await w.during(); left(); w.fetched++; return {conversations: [talk('m', 'Please send the mail offer')], marker: {at: NOW}}; }},
    slack: {fetch: async () => ({conversations: [talk('s', 'Please check the slack thing')], marker: {at: NOW}})},
  };
  w.sync = () => runSync({
    check: async () => {}, folder: join(folder, 'sync'), settings: settings(), todos: async () => [], addTodo: async () => ({}), now: NOW, sources,
    model: async ({prompt}) => (w.told.push(prompt), {text: '{"talks":[]}', usage: {runs: 1, input: 0, output: 0, dollars: 0}}),
  });
  w.state = () => JSON.parse(readFileSync(join(folder, 'sync/state.json'), 'utf8'));
  return w;
};

test('a source stopped while it is being read is not read on, and none of it reaches the model', async t => {
  const w = syncWorld(t);
  w.during = () => stop(w.folder, 'mail:kim@walnut.example');
  const {sources} = await w.sync();
  assert.deepEqual([w.fetched, sources.map(s => s.checked)], [0, [false, true]]);
  assert.ok(w.told.length && !w.told.some(p => p.includes('mail offer')) && w.told.some(p => p.includes('slack thing')), 'the other one goes on');
  assert.equal(w.state().sources['mail:kim@walnut.example'].marker, undefined, 'its mark does not move');
});

test('one that was read and is stopped while another is still being read does not count, and keeps its mark', async t => {
  const w = syncWorld(t);
  w.during = async () => {
    while (!w.told.some(p => p.includes('slack thing'))) await new Promise(done => setTimeout(done, 5));
    await new Promise(done => setTimeout(done, 50));
    stop(w.folder, 'slack:kim@orb.example');
  };
  const {sources} = await w.sync();
  assert.deepEqual(sources.map(s => s.checked), [true, false]);
  assert.equal(w.state().sources['slack:kim@orb.example']?.marker, undefined);
});

test('what a stopped source had brought stands aside, and is there again with its mark when it is started', async t => {
  const w = syncWorld(t);
  await w.sync();
  const state = w.state();
  const mark = state.sources['mail:kim@walnut.example'];
  const item = (id, ...from) => ({id, kind: 'ask', what: id, who: 'Dana', at: NOW, lastAt: NOW, place: 'check', refs: from.map(source => ({source, id: source, at: NOW}))});
  state.items = [item('only-mail', 'mail:kim@walnut.example'), item('both', 'mail:kim@walnut.example', 'slack:kim@orb.example')];
  writeFileSync(join(w.folder, 'sync/state.json'), JSON.stringify(state));
  stop(w.folder, 'mail:kim@walnut.example');
  await w.sync();
  assert.deepEqual([w.state().items.map(i => i.id), w.state().aside.map(i => i.id), w.state().sources['mail:kim@walnut.example']], [['both'], ['only-mail'], mark]);
  stop(w.folder);
  await w.sync();
  assert.deepEqual([w.state().items.map(i => i.id).sort(), w.state().aside], [['both', 'only-mail'], undefined]);
});

test('stopped chats are neither taken into the search nor found in it, until they are started again', async t => {
  const home = temp(t);
  const folder = temp(t);
  const chats = join(home, '.omp/agent/sessions/-work');
  mkdirSync(chats, {recursive: true});
  mkdirSync(join(home, 'work'));
  const line = text => `${JSON.stringify({type: 'message', timestamp: '2026-12-20T10:00:00Z', message: {role: 'user', content: [{type: 'text', text}]}})}\n`;
  const file = join(chats, 'x_11111111-1111-1111-1111-111111111111.jsonl');
  writeFileSync(file, `${JSON.stringify({type: 'session', cwd: join(home, 'work')})}\n${line('The zebra goes first')}`);
  const said = createSaid({folder, home, areas: () => [{folders: [join(home, 'work')]}]});
  t.after(() => said.close());
  await said.update();
  assert.deepEqual([said.search([['zebra']]).length, said.typed().length], [1, 1]);
  stop(folder, 'chats');
  writeFileSync(file, `${readFileSync(file, 'utf8')}${line('Then the giraffe')}`);
  assert.equal((await said.update()).stopped, true);
  assert.deepEqual([said.search([['zebra']]), said.search([['giraffe']]), said.typed()], [[], [], []], 'not even by a reader that goes through all of them');
  stop(folder);
  assert.equal(said.search([['giraffe']]).length, 0, 'it was not read meanwhile');
  await said.update();
  assert.equal(said.search([['giraffe']]).length, 1);
});

test('an older day that is put back starts nothing that was stopped', async t => {
  const folder = temp(t);
  mkdirSync(join(folder, 'backups/2026-12-19'), {recursive: true});
  writeFileSync(join(folder, 'backups/2026-12-19/needs.json'), '{}');
  writeFileSync(join(folder, `backups/2026-12-19/${FILE}`), '{}');
  stop(folder, 'chats');
  await restoreBackup('2026-12-19', folder);
  assert.ok(isStopped('chats', folder));
});
