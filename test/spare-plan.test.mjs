import './setup.mjs';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createAiPlans, roomOf} from '../src/ai-plans.mjs';
import {createCheck} from '../src/memory-check.mjs';
import {askOn, createSpareModel, WrongAccount} from '../src/spare-plan.mjs';
import {program} from '../src/util.mjs';

const NOW = new Date(2027, 5, 15, 4).getTime();
const HOUR = 3_600_000;
const plan = more => ({maker: 'claude', id: 7, email: 'kim@example.com', left: 80, resetsAt: NOW + 20 * HOUR, perHour: 1, ...more});

test('only a plan whose week is nearly over gives away what is left beside the share of the others', () => {
  const room = more => roomOf([plan(more)], 'claude', NOW)?.percent ?? null;
  assert.equal(room(), 49);
  assert.equal(room({resetsAt: NOW + 72 * HOUR}), null);
  assert.equal(room({left: 32}), null);
  assert.equal(room({perHour: 9}), null, 'leads and agents need it');
  assert.equal(room({blockedUntil: NOW + HOUR}), null);
  assert.equal(room({perHour: null}), null, 'how fast it goes is not known');
});

test('an account that cannot be read for a moment is asked for again, and is not taken for one without room', async () => {
  const report = {provider: 'anthropic', metadata: {credentialId: 7, email: 'kim@example.com'}, limits: [{id: 'anthropic:7d', amount: {used: 10, unit: 'percent'}, window: {durationMs: 168 * HOUR, resetsAt: NOW + 20 * HOUR}}]};
  const answers = [{reports: [], accountsWithoutUsage: [{provider: 'anthropic'}]}, {reports: [report], accountsWithoutUsage: []}];
  const plans = createAiPlans({usage: async () => JSON.stringify(answers.shift()), history: async () => '{}', antigravity: async () => [], names: async () => ({}), now: () => NOW});
  assert.equal((await plans.room('claude', {pause: 1})).id, 7);
  let looked = 0;
  const silent = createAiPlans({usage: async () => (looked++, JSON.stringify({reports: [], accountsWithoutUsage: [{provider: 'anthropic'}]})), history: async () => '{}', antigravity: async () => [], names: async () => ({}), now: () => NOW});
  for (let i = 0; i < 3; i++) assert.equal(await silent.room('claude', {tries: 2, pause: 1}), null);
  assert.equal(looked, 2, 'the next questions do not wait for it again');
});

test('the questions of an exam go back to the fixed limits when the room is gone', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'spare-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const on = [];
  const usage = {dollars: 26};
  const model = createSpareModel({
    plans: {room: async () => (on.length ? null : {id: 7, percent: 40})}, models: async () => ({approved: ['anthropic/claude-sonnet-9', 'anthropic/claude-opus-9']}),
    on: async (account, {model: m}) => (on.push(m), {text: '{"answer":"Nothing is known."}', usage}),
    otherwise: async () => assert.fail('26 dollars are gone, more than a day may cost'),
  });
  const check = createCheck({folder, memory: {}, recall: async () => '', model, now: () => NOW});
  const [row] = await check.examine([{kind: 'nothing', question: 'Who is Zed?', answer: null}]);
  assert.equal(row.given, 'Nothing is known.');
  assert.deepEqual(on, ['anthropic/claude-sonnet-9']);
});

const standIn = (t, script) => {
  const folder = mkdtempSync(join(tmpdir(), 'spare-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const file = join(folder, 'omp');
  writeFileSync(file, `#!${process.execPath}\n${script}`, {mode: 0o700});
  return file;
};
const question = {system: 'One word.', prompt: 'Say ok', model: 'anthropic/claude-sonnet-9', timeout: 1500};

test('an omp that cannot start or is cut off in the middle of a line is an error for who asked, and nothing else', async t => {
  const lost = [];
  const note = error => lost.push(error.message);
  process.on('unhandledRejection', note);
  t.after(() => process.off('unhandledRejection', note));
  await assert.rejects(askOn(plan(), question, {omp: '/nowhere/omp'}), /could not be started/);
  await assert.rejects(askOn(plan(), question, {omp: standIn(t, `process.stdout.write('{"type":"message_end","message":{"role":"assis'); setInterval(() => {}, 1000);`)}), /took too long/);
  await new Promise(done => setTimeout(done, 20));
  assert.deepEqual(lost, []);
});

test('after the first answer of another account nothing more is asked, and omp is given no key', async t => {
  process.env.ANTHROPIC_API_KEY = 'made-up';
  t.after(() => delete process.env.ANTHROPIC_API_KEY);
  const answer = id => `console.log(JSON.stringify({type: 'message_end', message: {role: 'assistant', credentialId: ${id}, stopReason: 'stop', content: [{type: 'text', text: [process.env.HUSKYLINE_ONLY_ACCOUNT, process.env.ANTHROPIC_API_KEY ?? 'no key'].join()}], usage: {input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: {total: 0}}}}))`;
  assert.equal((await askOn({id: 7, key: 'kim'}, question, {omp: standIn(t, answer(7))})).text, 'kim,no key');
  const omp = standIn(t, answer(8));
  let sent = 0;
  const model = createSpareModel({
    plans: {room: async () => ({id: 7, key: 'kim', percent: 40})}, models: async () => ({approved: ['anthropic/claude-sonnet-9']}),
    on: (...given) => (sent++, askOn(...given, {omp})), otherwise: async () => assert.fail('not to the usual account either'),
  });
  for (let i = 0; i < 3; i++) await assert.rejects(model({...question, model: 'sonnet'}), /another account/);
  assert.equal(sent, 1);
  assert.equal(await model.room(), null);
});

test('omp ends when what holds it to one account cannot be loaded, and asks nobody', async t => {
  const omp = program('omp');
  if (!existsSync(omp)) return t.skip('omp is not on this Mac');
  // An empty home: no account is there that a question could go to.
  const home = mkdtempSync(join(tmpdir(), 'spare-home-'));
  const before = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = before;
    rmSync(home, {recursive: true, force: true});
  });
  const said = join(home, 'said');
  const watched = standIn(t, `const {spawnSync} = require('node:child_process'); const r = spawnSync(${JSON.stringify(omp)}, process.argv.slice(2), {input: 'Say ok', encoding: 'utf8'}); require('node:fs').writeFileSync(${JSON.stringify(said)}, JSON.stringify({code: r.status, out: r.stdout, err: r.stderr}));`);
  writeFileSync(join(home, 'broken.mjs'), 'export default pi => {');
  for (const file of ['missing.mjs', 'broken.mjs']) {
    await assert.rejects(askOn({id: 7, key: 'kim'}, {...question, timeout: 20_000}, {omp: watched, hold: join(home, file)}), /no answer/);
    const {code, out, err} = JSON.parse(readFileSync(said, 'utf8'));
    assert.equal(code, 1, file);
    assert.match(err, /extension/i);
    assert.doesNotMatch(out, /"role":"user"/, 'the question was not even taken in');
  }
});

test('a try that failed before any account took it is an ordinary error, and the next question is asked', async t => {
  const failed = more => `console.log(JSON.stringify({type: 'message_end', message: {role: 'assistant', stopReason: 'error', errorMessage: 'Overloaded', content: [], usage: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: {total: 0}}, ...${JSON.stringify(more)}}}))`;
  await assert.rejects(askOn({id: 7, key: 'kim'}, question, {omp: standIn(t, failed({}))}), error => /Overloaded/.test(error.message) && !(error instanceof WrongAccount));
  for (const more of [{credentialId: 8}, {usage: {input: 9, output: 0, cacheRead: 0, cacheWrite: 0, cost: {total: 0}}}, {stopReason: 'stop'}]) await assert.rejects(askOn({id: 7, key: 'kim'}, question, {omp: standIn(t, failed(more))}), WrongAccount);
});

test('whether a question may still go out is asked when its turn has come, not before', async () => {
  let stopped = false;
  let turn;
  const sent = [];
  const model = createSpareModel({
    plans: {room: async () => null}, otherwise: async q => (sent.push(q), {text: 'ok', usage: {}}),
    turns: {inTurn: async work => (await new Promise(done => (turn = done)), work()), ready: async () => {}},
  });
  const waiting = model({prompt: 'words', may: () => { if (stopped) throw new Error('stopped'); }});
  while (!turn) await new Promise(done => setImmediate(done));
  stopped = true;
  turn();
  await assert.rejects(waiting, /stopped/);
  assert.equal(sent.length, 0);
});
