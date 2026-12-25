import './setup.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ADMIN_SCOPES, connect, GOOGLE_SCOPES, readAccounts} from '../src/accounts.mjs';
import {createGoogleAdmin} from '../src/google-admin.mjs';
import {factsIn} from '../src/memory-read.mjs';
import {SOURCES} from '../src/sync-sources.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), {status});
const fakeVault = (value = null) => ({read: async () => value, write: async (_, next) => (value = next)});
const tmp = () => mkdtempSync(join(tmpdir(), 'google-'));
const ADDRESS = 'kim@walnut.example.com';

const signIn = async (address, granted, vault = fakeVault()) => {
  const folder = tmp();
  const client = join(folder, 'client.json');
  writeFileSync(client, JSON.stringify({installed: {client_id: 'id', client_secret: 'hush'}}));
  let shown;
  const google = async url => (url.endsWith('/token') ? json({access_token: 'a', refresh_token: 'r', scope: granted.join(' ')}) : json({emailAddress: address}));
  await connect(folder, {type: 'google', address, client}, {fetching: google, show: async url => (shown = url), vault});
  const params = new URL(shown).searchParams;
  const said = await (await fetch(`${params.get('redirect_uri')}/?state=${params.get('state')}&code=x`)).text();
  return {asked: params.get('scope').split(' '), said, account: (await readAccounts(folder, vault)).google.accounts?.[address]};
};

test('only the Walnut account is asked for the admin right, and reads without it', async () => {
  const other = await signIn('kim@example.com', GOOGLE_SCOPES);
  assert.deepEqual(other.asked, GOOGLE_SCOPES);
  const full = await signIn(ADDRESS, [...GOOGLE_SCOPES, ...ADMIN_SCOPES]);
  assert.deepEqual(full.asked, [...GOOGLE_SCOPES, ...ADMIN_SCOPES]);
  assert.equal(full.account.admin, true);
  const part = await signIn(ADDRESS, [...GOOGLE_SCOPES, ADMIN_SCOPES[0]]);
  assert.equal(part.account.refresh, 'r');
  assert.equal(part.account.admin, undefined);
  assert.match(part.said, /admin right for groups was not given/);
});

/** A domain with one group; every call is noted. */
const domain = ({admin = true, settings = {whoCanPostMessage: 'ALL_MEMBERS_CAN_POST'}, members = {}} = {}) => {
  const log = tmp();
  const calls = [];
  const fetching = async (url, {method = 'GET', body} = {}) => {
    if (url.includes('oauth2')) return json({access_token: 'a'});
    const {pathname, hostname} = new URL(url);
    if (method !== 'GET') calls.push({method, pathname, body: body && JSON.parse(body)});
    if (hostname === 'www.googleapis.com') return json(settings);
    const member = pathname.match(/\/members\/(.+)$/)?.[1];
    if (method === 'GET' && member) return members[decodeURIComponent(member)] ? json(members[decodeURIComponent(member)]) : json({error: {message: 'none'}}, 404);
    if (method === 'GET' && pathname.includes('/groups/')) return json({error: {message: 'none'}}, 404);
    return json({});
  };
  const vault = fakeVault({google: {client: {id: 'i', secret: 's'}, accounts: {[ADDRESS]: {refresh: 'r', ...(admin && {admin: true})}}}});
  const run = createGoogleAdmin({folder: tmp(), log, fetching, vault});
  const written = () => readFileSync(join(log, 'google-admin.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  return {run: given => run({address: ADDRESS, from: 'lead', ...given}), calls, written};
};

test('the admin right changes nothing by default, and then writes each change down with its way back', async () => {
  const d = domain();
  const ask = {do: 'groupSettings', group: 'support@walnut.example.com', settings: {whoCanPostMessage: 'ANYONE_CAN_POST'}};
  assert.equal((await d.run(ask)).dryRun, true);
  assert.deepEqual(d.calls, []);
  const done = await d.run({...ask, go: true});
  assert.deepEqual(d.calls.map(c => [c.method, c.body]), [['PATCH', {whoCanPostMessage: 'ANYONE_CAN_POST'}]]);
  assert.match(done.wayBack, /"whoCanPostMessage":"ALL_MEMBERS_CAN_POST"/);
  assert.deepEqual(d.written().map(e => [e.do, e.from, Boolean(e.done)]), [['groupSettings', 'lead', false], ['groupSettings', 'lead', true]]);

  await d.run({do: 'groupMember', group: 'support@walnut.example.com', member: 'dana@example.org', go: true});
  assert.deepEqual(d.calls.at(-1).body, {email: 'dana@example.org', role: 'MEMBER'});
  assert.match(d.written().at(-1).wayBack, /"remove":true/);
});

test('whatever is not on the allow list is refused before Google is asked', async () => {
  const d = domain();
  const group = 'support@walnut.example.com';
  for (const [given, says] of [
    [{do: 'userDelete', group}, /not allowed/],
    [{do: 'groupCreate', group: 'x@example.com'}, /Only groups of walnut.example.com/],
    [{do: 'groupMember', group, member: 'a@example.org', password: 'x'}, /takes no "password"/],
    [{do: 'groupSettings', group, settings: {whoCanViewGroup: 'ANYONE_CAN_VIEW'}}, /can be/],
    [{do: 'groupSettings', group, settings: {whoCanModerateMembers: 'ALL_MEMBERS'}}, /cannot be changed/],
    [{do: 'show', address: 'kim@example.com'}, /Only for kim@walnut.example.com/],
  ]) await assert.rejects(d.run({...given, go: true}), says);
  assert.deepEqual(d.calls, []);
  await assert.rejects(domain({admin: false}).run({do: 'show'}), /has not given the admin right/);
});

test("mail to support is a customer's, also through the group, and only Kim's own mailbox makes it his", async () => {
  const at = `${Date.now() - 1000}`;
  const url = `https://mail.google.com/mail/?authuser=${ADDRESS}#all/1`;
  const mail = (id, more) => ({id, internalDate: at, viewUrl: url, sender: 'Jo <jo@x.test>', toRecipients: [ADDRESS], plaintextBody: 'It crashes', ...more});
  const threads = [
    {id: 't1', messages: [mail('1', {toRecipients: ['support@walnut.example.com']}), mail('2', {sender: 'support@walnut.example.com', labelIds: ['SENT'], plaintextBody: 'Looking'})]},
    {id: 't2', messages: [mail('3', {sender: "'Jo' via Support <support@walnut.example.com>", listId: '<support.walnut.example.com>'})]},
    {id: 't3', messages: [mail('4', {})]},
  ];
  const connectors = {has: async () => true, read: async calls => calls.map(c => (c.input.threadId ? threads.find(t => t.id === c.input.threadId) : {threads}))};
  const got = await SOURCES.mail.fetch({settings: {type: 'mail', address: ADDRESS, viaClaude: true, customers: ['support@walnut.example.com']}, since: 0, now: Date.now(), mine: [ADDRESS], accounts: {google: {}, slack: {}}, left: () => 60_000, connectors});
  assert.deepEqual(got.conversations.flatMap(c => c.messages).map(m => [m.id, Boolean(m.customer), m.own]), [['mail:1', true, false], ['mail:2', false, true], ['mail:3', true, false], ['mail:4', false, false]]);
});

test("what a project's mailbox says is filed under that project", () => {
  const talk = {project: 'Walnut', place: 'customer mail', messages: [{id: 'mail:1', at: Date.now(), from: 'Jo', text: 'It crashes'}]};
  const [fact] = factsIn({facts: [{t: 0, m: [0], type: 'happened', text: 'Jo reported a crash', about: [{name: 'Jo', kind: 'person'}]}]}, [talk]);
  assert.deepEqual(fact.about.map(a => a.name), ['Jo', 'Walnut']);
});
