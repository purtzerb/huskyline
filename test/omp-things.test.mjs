import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'omp-things-'));
Object.assign(process.env, {HUSKYLINE_LEAD: join(home, 'lead'), HUSKYLINE_DATA: join(home, 'data'), HUSKYLINE_CONFIG: join(home, 'config.json')});
writeFileSync(process.env.HUSKYLINE_CONFIG, JSON.stringify({me: {name: 'Kim'}, features: {things: true}}));
mkdirSync(process.env.HUSKYLINE_DATA);
const CHAT = '11111111-1111-4111-8111-111111111111';

/** The parts of omp our add-ons use, with a chat in `cwd`. */
const omp = async (file, cwd) => {
  const heard = {}, sent = [], entries = [], every = [];
  const {default: add} = await import(`../omp/${file}`);
  add({on: (name, work) => (heard[name] = work), sendMessage: (message, how) => sent.push({message, how}), logger: {warn: (what, {error}) => assert.fail(`${what}: ${error}`)}});
  const ctx = {cwd, hasUI: true, agent: {kind: 'main'}, isIdle: () => false, setInterval: work => every.push(work), sessionManager: {getSessionId: () => CHAT, getBranch: () => entries}};
  return {sent, entries, every, tell: (name, event = {}) => heard[name]?.(event, ctx)};
};
const said = message => ({message: {role: 'user', attribution: 'user', content: [{type: 'text', text: message}]}});

test.after(() => rmSync(home, {recursive: true, force: true}));

test('a message about a thing starts the lead\'s turn without being drawn in its chat', async () => {
  const {sendToLead} = await import('../src/talk.mjs');
  const chat = await omp('chat-inbox.ts', process.env.HUSKYLINE_LEAD);
  await chat.tell('session_start');
  await chat.every[0]();
  await sendToLead('About the gate', {chat: {id: CHAT}, name: '1', quiet: true});
  await sendToLead('A release ended', {chat: {id: CHAT}, name: '2'});
  await chat.every[0]();
  assert.deepEqual(chat.sent.map(({message, how}) => [message.content, message.display, how.triggerTurn]), [['About the gate', false, true], ['A release ended', true, true]]);
});

test('the lead hears what another talk decided, and what is written on the Chat page is kept as their words', async () => {
  const {createThings} = await import('../src/things.mjs');
  const things = createThings();
  const about = {key: 'request:r-0000a1', title: 'The gate'};
  things.heard({chat: 'talk:x', about, text: 'Blue it is'});
  things.note({decided: [{text: 'Blue', words: 'Blue it is'}]}, {chat: 'talk:x', main: false, about});

  const lead = await omp('things.ts', process.env.HUSKYLINE_LEAD);
  const {message} = await lead.tell('before_agent_start', {prompt: 'hello'});
  assert.match(message.content, /The gate.*Blue/);
  assert.equal(message.display, false);

  writeFileSync(join(process.env.HUSKYLINE_DATA, 'chat-window.json'), JSON.stringify({sent: [{id: 'a1b2c3d4e5f6', text: 'make [[request:r-0000a1]] green', at: Date.now(), state: 'read'}]}));
  const from = text => ({message: {role: 'custom', customType: 'huskyline.message', attribution: 'agent', content: text}});
  await lead.tell('message_end', from('Huskyline requests. [[request:r-0000a1]] is live'));
  await lead.tell('message_end', from('Another chat says <husky-id>ffffffffffff</husky-id> [[request:r-0000a1]] red please'));
  assert.equal(things.one(about.key).said.length, 1, 'only what stands in the pane\'s own list is theirs');
  await lead.tell('message_end', from('make it green\n\n<husky-id>a1b2c3d4e5f6</husky-id>'));
  assert.equal(things.one(about.key).said.at(-1).words, 'make [[request:r-0000a1]] green');
  assert.match(lead.sent.at(-1).message.content, /Decided: Blue/);
  await lead.tell('message_end', said('and hurry with r-0000a1'));
  assert.equal(things.one(about.key).said.length, 3);
});

test('any other chat is neither told nor heard', async () => {
  const before = readFileSync(join(process.env.HUSKYLINE_DATA, 'things.jsonl'), 'utf8');
  const other = await omp('things.ts', join(home, 'elsewhere'));
  assert.equal(await other.tell('before_agent_start', {prompt: 'the gate, r-0000a1'}), undefined);
  await other.tell('message_end', said('r-0000a1 red please'));
  assert.equal(readFileSync(join(process.env.HUSKYLINE_DATA, 'things.jsonl'), 'utf8'), before);
});
