import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {clearAsked, createAsked} from '../src/recall-asked.mjs';

const world = (t, recall, more = {}) => {
  const folder = mkdtempSync(join(tmpdir(), 'asked-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const asked = createAsked({folder, first: 30, pause: 2, begin: id => void asked.work(id, recall), end: () => {}, ...more});
  return {asked, folder, left: () => readdirSync(join(folder, 'memory/asked/jobs'))};
};
const later = ms => new Promise(done => setTimeout(done, ms));

test('a slow search gives its first part, and the whole on request, once', async t => {
  let end;
  const {asked, left} = world(t, async ({asked: question}, {early}) => {
    early(`chats on ${question}`);
    await new Promise(done => (end = done));
    return `all on ${question}`;
  });
  const first = await asked.ask({asked: 'the gate'});
  assert.match(first, /^chats on the gate\n/);
  const id = first.match(/"more":"(\w+)"/)[1];
  const whole = asked.more(id);
  await later(10);
  end();
  assert.equal(await whole, 'all on the gate');
  assert.deepEqual(left(), []);
  await assert.rejects(asked.more(id), /ask the question again/);
  await assert.rejects(asked.more('../x'), /Give in "more"/);
});

test('a quick one is whole at once, one that fails says why, and one whose program is gone ends', async t => {
  assert.equal(await world(t, async () => 'all of it').asked.ask({asked: 'x'}), 'all of it');
  await assert.rejects(world(t, async () => { throw new Error('no key'); }).asked.ask({asked: 'x'}), /no key/);
  await assert.rejects(world(t, null, {begin: () => {}, longest: 40}).asked.ask({asked: 'x'}), /did not end/);
});

test('what was cleared away does not come back, old searches go, and one that takes too long is ended', async t => {
  let end;
  const {asked, folder, left} = world(t, async (_, {early}) => {
    early('words of a chat');
    await new Promise(done => (end = done));
    return 'words of a mail';
  });
  await asked.ask({asked: 'x'});
  await clearAsked(folder, {olderThan: 60_000});
  assert.equal(left().length, 1);
  await clearAsked(folder);
  end();
  await later(20);
  assert.deepEqual(left(), []);
  let ended = 0;
  const slow = world(t, () => new Promise(() => {}), {longest: 40, end: () => ended++});
  await assert.rejects(slow.asked.ask({asked: 'x'}), /took too long|did not end/);
  for (let i = 0; i < 100 && !ended; i++) await later(20);
  assert.equal(ended, 1);
});

test('a program that may not even begin says so at once', async t => {
  const {asked} = world(t, null, {begin: async id => asked.fail(id, new Error('Only the lead chat may'))});
  await assert.rejects(asked.ask({asked: 'x'}), /Only the lead chat may/);
});
