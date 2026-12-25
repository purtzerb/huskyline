import './setup.mjs';
import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {appleCalendarRoute, calendarAccess} from '../src/apple-calendar.mjs';
import {appleMailboxes, appleMailRoute, plain, withMail} from '../src/apple-mail.mjs';
import {newWords} from '../src/sync-sources.mjs';
import {readParts, readWords} from '../src/mime.mjs';

const DAY = 86_400_000;
const NOW = Date.now();
const ACCOUNT = 'V10/0A1B2C3D-0000-4000-8000-000000000001';

const mailbox = t => {
  const folder = mkdtempSync(join(tmpdir(), 'apple-mail-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  let n = 0;
  const put = (box, daysAgo, headers, body, {partial} = {}) => {
    const at = new Date(NOW - daysAgo * DAY);
    const mail = Buffer.from(`${Object.entries({Date: at.toUTCString(), ...headers}).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n${body}`);
    const file = join(folder, ACCOUNT, `${box}.mbox/X/Data/Messages/${++n}${partial ? '.partial' : ''}.emlx`);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, Buffer.concat([Buffer.from(`${mail.length}      \n`), mail, Buffer.from('<?xml version="1.0"?><plist><dict><key>flags</key></dict></plist>')]));
    utimesSync(file, at, at);
  };
  return {folder, put};
};

test('mail on this Mac: talks newest first, what was sent is known, junk, drafts and the old are never opened', async t => {
  const {folder, put} = mailbox(t);
  const [kim, dana] = ['Kim Lee <kim@example.com>', '"Vale, Dana" <dana@example.org>'];
  put('INBOX', 3, {From: dana, To: kim, Subject: 'Fence', 'Message-ID': '<a@x>'}, 'When can you come?');
  put('Sent Messages', 2, {From: kim, To: dana, Subject: 'Re: Fence', 'Message-ID': '<b@x>', 'In-Reply-To': '<a@x>', References: '<a@x>'}, 'On Friday.');
  put('INBOX', 2, {From: kim, To: dana, Subject: 'Re: Fence', 'Message-ID': '<b@x>', 'In-Reply-To': '<a@x>'}, 'On Friday.');
  put('INBOX', 1, {From: 'Shop <no-reply@example.net>', To: kim, Subject: 'Sale', 'Message-ID': '<c@x>', 'List-Id': '<sale.example.net>'}, 'Buy');
  put('INBOX', 90, {From: dana, To: kim, Subject: 'Old', 'Message-ID': '<d@x>'}, 'Old');
  for (const box of ['Junk Email', 'Drafts', 'Deleted Messages']) put(box, 1, {From: dana, To: kim, Subject: box, 'Message-ID': `<${box.length}@y>`}, 'Never');

  const [box] = await appleMailboxes(NOW - 30 * DAY, {folder});
  assert.deepEqual([box.address, box.messages, box.recent], ['kim@example.com', 5, 4]);
  const route = appleMailRoute({address: 'kim@example.com', folder});
  const ids = await route.ids(`after:${Math.floor((NOW - 30 * DAY) / 1000)} -category:promotions`);
  assert.equal(ids.length, 2);
  assert.equal((await route.headers(ids[0].id))[0].listId, '<sale.example.net>');
  const talk = await route.whole(ids[1].id);
  assert.deepEqual(talk.map(m => [m.subject, m.plaintextBody, m.labelIds]), [['Fence', 'When can you come?', []], ['Re: Fence', 'On Friday.', ['SENT']]]);
  assert.deepEqual(talk[0].toRecipients, [kim]);
  await assert.rejects(appleMailRoute({address: 'else@example.com', folder}).ids('after:0'), /no mailbox for else/);
  await assert.rejects(appleMailboxes(0, {folder: join(folder, 'none')}), error => /not set up/.test(error.message) && error.steps.length > 0);
});

test('the words of a mail are read in any wrapping, and attachments give only their names', () => {
  assert.equal(readWords('=?utf-8?Q?Gr=C3?= =?utf-8?Q?=BC=C3=9Fe_von?= =?iso-8859-1?B?IErkZ2Vy?='), 'Grüße von Jäger');
  const {texts, attached} = readParts([
    'Content-Type: multipart/mixed; boundary="out"', '', 'not shown', '--out', 'Content-Type: multipart/alternative; boundary=in', '',
    '--in', 'Content-Type: text/plain; charset=windows-1252', 'Content-Transfer-Encoding: quoted-printable', '', 'Caf=E9 at =\r\nnoon', '--in', 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from('<b>Café</b>').toString('base64'), '--in--', '--out', 'Content-Type: text/plain; name="notes.txt"', 'Content-Disposition: attachment; filename="notes.txt"', '', 'secret notes', '--out--', '',
  ].join('\r\n'));
  assert.deepEqual(texts.map(p => p.text.trim()), ['Café at noon', '<b>Café</b>']);
  assert.deepEqual(attached, ['notes.txt']);
});

test('calendars: looking never makes macOS ask, and without its yes there is a way on instead of an empty week', async () => {
  const calls = [];
  const start = state => async (_, args) => {
    calls.push(args[4]);
    return JSON.stringify({state, ...(state === 3 && {events: [{id: '1', summary: 'Dentist'}]})});
  };
  assert.equal(await calendarAccess({start: start(0)}), 'not asked');
  assert.deepEqual(calls, ['look']);
  await assert.rejects(appleCalendarRoute({start: start(2)}).events(0, 1), error => /does not let/.test(error.message) && error.steps.length > 0);
  assert.equal((await appleCalendarRoute({start: start(3)}).events(0, 1))[0].summary, 'Dentist');
});

test('mail that macOS keeps closed is read through the helper alone, and its copy is gone afterwards, also after a failure', {skip: process.getuid?.() === 0}, async t => {
  const {folder} = mailbox(t);
  const [mail, copy, helper] = ['Mail', 'copy', 'Helper.app'].map(n => join(folder, n));
  mkdirSync(mail);
  chmodSync(mail, 0);
  t.after(() => existsSync(mail) && chmodSync(mail, 0o700));
  const opened = [];
  const says = text => async (program, args) => {
    opened.push(args.at(-1));
    mkdirSync(copy, {recursive: true});
    writeFileSync(join(copy, 'result.txt'), text);
  };
  const steps = error => error.steps?.length > 0;
  const given = {folder: mail, helper, copy};
  await assert.rejects(withMail(async () => 1, {...given, start: says('copied 1')}), steps);
  assert.deepEqual(opened, [], 'no helper, nothing started');
  mkdirSync(helper);
  await assert.rejects(withMail(async () => 1, {...given, start: says('closed')}), steps);
  assert.equal(await withMail(async place => place, {...given, start: says('copied 1')}), copy);
  await assert.rejects(withMail(async () => { throw new Error('broke off'); }, {...given, start: says('copied 1')}), /broke off/);
  assert.equal(existsSync(copy), false);
  chmodSync(mail, 0o700);
  assert.equal(await withMail(async place => place, {...given, start: says('closed')}), mail);
});

test('a mail made to hold everything up is read in one go', () => {
  for (const page of ['<style'.repeat(200_000), '<'.repeat(600_000), `${'<style>'.repeat(30_000)}`]) {
    const began = performance.now();
    plain(page);
    assert.ok(performance.now() - began < 500);
  }
  for (const words of [`x${'\n'.repeat(400_000)}x`, `x${'\n '.repeat(200_000)}x`]) {
    const began = performance.now();
    newWords(words);
    assert.ok(performance.now() - began < 500, 'blank lines without end');
  }
  assert.equal(newWords('Yes.\n\n\nOn Dec 3, 2026, Vera wrote:\n> How many?'), 'Yes.');
  assert.equal(plain('<head><title>x</title></head><p>Hello&nbsp;<b>Kim</b></p><style>p{}</style><header>Bye</header>'), 'Hello Kim\nBye');
});

test('two readings share one copy, and the last of them clears it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-copy-'));
  const [folder, helper, copy] = ['mail', 'helper.app', 'copy'].map(n => join(dir, n));
  mkdirSync(folder);
  chmodSync(folder, 0);
  t.after(() => {
    chmodSync(folder, 0o700);
    rmSync(dir, {recursive: true, force: true});
  });
  mkdirSync(helper);
  let started = 0;
  const start = async () => {
    started++;
    mkdirSync(copy, {recursive: true});
    writeFileSync(join(copy, 'result.txt'), 'copied 1');
  };
  let go;
  const held = new Promise(done => (go = done));
  const first = withMail(async () => held, {folder, helper, copy, start});
  await withMail(async () => {}, {folder, helper, copy, start});
  assert.ok(existsSync(copy), 'the other one still reads');
  go();
  await first;
  assert.deepEqual([started, existsSync(copy)], [1, false]);
  // Given up on, the helper goes on and puts its copy back. It is waited for, and then cleared.
  await assert.rejects(withMail(async () => {}, {folder, helper, copy, start: async () => { throw new Error('took longer'); }, ends: start}), /took longer/);
  assert.equal(existsSync(copy), false);
});
