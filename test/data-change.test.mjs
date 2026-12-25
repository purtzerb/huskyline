import './setup.mjs';
import assert from 'node:assert/strict';
import {execFile, execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {after, before, beforeEach} from 'node:test';
import {createDataChanges} from '../src/data-change.mjs';
import {checkRights, checkString, createLogins, enclave, saveLogin, withDatabase} from '../src/data-logins.mjs';
import {mongo, readFilter, readInsert, Refusal} from '../src/data-rules.mjs';
import {ROOT} from '../src/util.mjs';

/**
 * On a MongoDB of its own, with the same three logins as the real one. Its files go on Walnut's RAM disk when that is
 * mounted. Nothing here can reach another database: every string is made below for 127.0.0.1.
 */
const MONGOD = ['/opt/homebrew/bin/mongod', '/usr/local/bin/mongod'].find(existsSync);
const skip = !MONGOD ? 'mongod is not installed' : !process.env.HUSKYLINE_MONGODB_DRIVER ? 'HUSKYLINE_MONGODB_DRIVER names no repo that has the MongoDB driver installed' : false;
const RAM = '/Volumes/walnut-test-ram';
const SECRET = 'Zq7-very-secret';
const YES = 'yes, go ahead';
const uris = {};
let files;
let server;
let admin;
let folder;
let asked;

const freePort = () => new Promise(done => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const {port} = s.address();
    s.close(() => done(port));
  });
});

before(async () => {
  if (skip) return;
  files = mkdtempSync(join(existsSync(RAM) ? RAM : tmpdir(), 'huskyline-data-'));
  writeFileSync(join(files, 'key'), 'dGVzdGtleXRlc3RrZXk=', {mode: 0o600});
  const port = await freePort();
  server = spawn(MONGOD, ['--dbpath', files, '--port', String(port), '--bind_ip', '127.0.0.1', '--replSet', 'huskyline', '--keyFile', join(files, 'key'), '--wiredTigerCacheSizeGB', '0.25'], {stdio: ['ignore', 'pipe', 'inherit']});
  await new Promise((done, fail) => {
    server.stdout.on('data', chunk => String(chunk).includes('Waiting for connections') && done());
    server.on('exit', () => fail(new Error('mongod ended')));
  });
  const {MongoClient} = mongo();
  const first = await new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`).connect();
  await first.db('admin').command({replSetInitiate: {_id: 'huskyline', members: [{_id: 0, host: `127.0.0.1:${port}`}]}});
  while (!(await first.db('admin').command({hello: 1})).isWritablePrimary) await new Promise(done => setTimeout(done, 50));
  await first.db('admin').command({createUser: 'root', pwd: SECRET, roles: ['root']});
  await first.close();
  const uri = user => `mongodb://${user}:${SECRET}@127.0.0.1:${port}/?authSource=admin&replicaSet=huskyline`;
  admin = await new MongoClient(uri('root')).connect();
  const db = admin.db('admin');
  await db.command({createRole: 'stagingWriter', roles: [], privileges: [{resource: {db: 'walnut-api-stg', collection: ''}, actions: ['find', 'insert', 'update', 'remove']}]});
  await db.command({createUser: 'reader', pwd: SECRET, roles: ['readAnyDatabase']});
  await db.command({createUser: 'staging', pwd: SECRET, roles: ['stagingWriter']});
  await db.command({createUser: 'writer', pwd: SECRET, roles: [{role: 'readWrite', db: 'walnut-api'}]});
  Object.assign(uris, {read: uri('reader'), staging: uri('staging'), production: uri('writer')});
});

after(async () => {
  await admin?.close();
  if (server) {
    const ended = new Promise(done => server.on('exit', done));
    server.kill('SIGKILL');
    await ended;
  }
  if (files) rmSync(files, {recursive: true, force: true});
});

const PEOPLE = 5;
const things = () => admin.db('walnut-api-stg').collection('things');
beforeEach(async () => {
  if (skip) return;
  folder = mkdtempSync(join(tmpdir(), 'huskyline-change-'));
  asked = [];
  const {Double, Long} = mongo();
  await things().deleteMany({});
  await things().insertMany(Array.from({length: PEOPLE}, (_, i) => ({n: i, email: `person${i}@example.com`, status: i < 3 ? 'open' : 'closed', price: new Double(5), big: Long.fromNumber(7), at: new Date(0), tags: ['a']})));
});

const changes = more => createDataChanges({folder, logins: {open: async (name, reason) => (asked.push([name, reason]), uris[name]), status: async () => ({})}, ...more});
const PLAN = {target: 'staging', collection: 'things', filter: {status: 'open'}, update: {$set: {status: 'hidden'}}, reason: 'spam reports'};
const approved = plan => ({plan: plan.plan, fingerprint: plan.fingerprint, words: YES});
const all = () => things().find({}, {promoteValues: false}).sort({n: 1}).toArray();
const text = docs => mongo().BSON.EJSON.stringify(docs, {relaxed: false});
const written = () => readdirSync(folder, {recursive: true}).map(n => join(folder, String(n))).filter(f => statSync(f).isFile());
const logOf = () => readFileSync(join(folder, 'data-changes.jsonl'), 'utf8');

test('a plan shows what would change, hides people, and writes nothing', {skip}, async () => {
  const was = text(await all());
  const plan = await changes().plan({...PLAN, update: {$set: {status: 'hidden', email: 'new@example.com', at: 'tomorrow'}}});
  assert.deepEqual([plan.change, plan.matching, plan.database, plan.examples.length], ['change 3 records', 3, 'walnut-api-stg', 3]);
  assert.deepEqual([plan.examples[0].before.status, plan.examples[0].after.status], ['open', 'hidden']);
  assert.ok(!JSON.stringify(plan).includes('example.com'));
  assert.deepEqual(plan.careful, ['"at" turns from a date into text in some records']);
  assert.match(plan.note, /Stripe/);
  assert.equal(text(await all()), was);
  assert.deepEqual(asked.map(a => a[0]), ['read']);
});

test('refused before anything is looked up, or because of what it would hit', {skip}, async () => {
  const no = (more, why) => assert.rejects(changes().plan({...PLAN, ...more}), why, JSON.stringify(more));
  await no({filter: {}}, /empty one/);
  await no({filter: undefined}, /Give a filter/);
  await no({filter: {$where: 'true'}}, /\$where/);
  await no({filter: {$or: [{a: 1}, {$expr: {$function: {body: 'x', args: [], lang: 'js'}}}]}}, /\$function/);
  await no({filter: {a: {$code: 'x'}}}, /\$code/);
  await no({filter: {email: {$regex: '^p', $ne: 'person1@example.com'}}}, /beside \$regex/);
  await no({update: [{$set: {a: 1}}]}, /An update is made of/);
  await no({update: {status: 'x'}}, /An update is made of/);
  await no({update: {$set: {_id: 1}}}, /id of a record/);
  await no({update: undefined, drop: true}, /cannot be dropped/);
  await no({update: undefined, remove: 'index'}, /cannot be dropped/);
  await no({collection: 'system.users'}, /name of a collection/);
  await no({collection: 'nothing'}, /no collection/);
  await no({target: 'local'}, /staging or production/);
  await no({reason: 'asked by jane@example.com'}, /leave out addresses/);
  assert.ok(asked.length <= 1, 'only the unknown collection needed the database');
  await no({filter: {status: 'none'}}, /Nothing matches/);
  await no({filter: {$or: [{n: {$gte: 0}}]}}, /every record there is/);
  await no({count: 4}, /named 4 records, but it is 3/);
  await things().insertMany(Array.from({length: 101}, (_, i) => ({n: 100 + i, status: 'many'})));
  await no({filter: {status: 'many'}}, /101 records, more than 100/);
  assert.equal((await changes().plan({...PLAN, filter: {status: 'many'}, count: 101})).matching, 101);
});

test('applied as planned, with a private copy and a log without people, then undone exactly', {skip}, async () => {
  const was = text(await all());
  const plan = await changes().plan({...PLAN, update: {$set: {status: 'hidden', 'home.city': 'Rome'}, $inc: {price: 1, big: 2, n: 0}, $push: {tags: 'b'}, $unset: {email: 1}}});
  await assert.rejects(changes().apply({...approved(plan), words: ' '}), /exact words/);
  await assert.rejects(changes().apply({...approved(plan), fingerprint: 'x'}), /fingerprint/);
  const result = await changes({who: 'lead chat 1'}).apply({...approved(plan), words: 'yes, also for jane@example.com'});
  assert.deepEqual([result.count, result.checked], [3, 'read back, all as planned']);
  assert.equal(await things().countDocuments({status: 'hidden', email: {$exists: false}, price: 6, tags: ['a', 'b']}), 3);
  for (const file of written()) assert.equal(statSync(file).mode & 0o077, 0, file);
  assert.ok(!logOf().includes('example.com'));
  const last = JSON.parse(logOf().trim().split('\n').at(-1));
  assert.deepEqual([last.who, last.count, last.reason, last.words, last.outcome], ['lead chat 1', 3, 'spam reports', 'yes, also for [address]', 'done']);
  await assert.rejects(changes().apply(approved(plan)), /applied already/);
  assert.equal((await changes().undo(approved(plan))).count, 3);
  assert.equal(text(await all()), was, 'the same values, of the same types');
  await assert.rejects(changes().undo(approved(plan)), /undone already/);
});

test('deleted and added records are undone too', {skip}, async () => {
  const was = text(await all());
  const {update, ...rest} = PLAN;
  const gone = await changes().plan({...rest, remove: true});
  await changes().apply(approved(gone));
  assert.equal(await things().countDocuments({}), 2);
  await changes().undo(approved(gone));
  assert.equal(text(await all()), was);
  const added = await changes().plan({target: 'staging', collection: 'things', insert: [{n: 9, email: 'x@example.com'}], reason: 'missing record'});
  assert.ok(!JSON.stringify(added).includes('example.com'));
  await changes().apply(approved(added));
  assert.equal(await things().countDocuments({n: 9}), 1);
  await changes().undo(approved(added));
  assert.equal(text(await all()), was);
});

test('refused when the records are no longer the same, or the plan is old or was edited', {skip}, async () => {
  const more = await changes().plan(PLAN);
  await things().insertOne({n: 7, status: 'open'});
  await assert.rejects(changes().apply(approved(more)), /now more/);
  await things().deleteOne({n: 7});
  await things().updateOne({n: 0}, {$set: {price: 99}});
  await assert.rejects(changes().apply(approved(more)), /1 record of the plan changed/);
  await things().updateOne({n: 0}, {$set: {status: 'closed'}});
  await assert.rejects(changes().apply(approved(more)), /now 2/);
  const plan = await changes().plan(PLAN);
  await assert.rejects(changes({now: () => Date.now() + 3_601_000}).apply(approved(plan)), /older than an hour/);
  const file = join(folder, 'data-changes', `${plan.plan}.plan.json`);
  writeFileSync(file, readFileSync(file, 'utf8').replace('spam', 'ham'));
  await assert.rejects(changes().apply(approved(plan)), /fingerprint/);
  assert.equal(await things().countDocuments({status: 'hidden'}), 0);
  assert.ok(asked.every(a => a[0] === 'read'), 'the login that writes was never opened');
});

test('a record changed by the app in the middle of applying stops everything', {skip}, async () => {
  const plan = await changes().plan(PLAN);
  let once = true;
  const step = async name => {
    if (name === 'copied' && once) await things().updateOne({n: 1}, {$set: {price: 50}});
    once = false;
  };
  await assert.rejects(changes({step}).apply(approved(plan)), /changed since.*Nothing was changed/);
  assert.equal(await things().countDocuments({status: 'hidden'}), 0);
});

test('a database that does something else than planned is rolled back', {skip}, async () => {
  const plan = await changes().plan(PLAN);
  const file = join(folder, 'data-changes', `${plan.plan}.plan.json`);
  // As if the plan had foreseen another outcome than the database gives.
  const edited = JSON.parse(readFileSync(file, 'utf8'));
  edited.records[2].after = 'other';
  writeFileSync(file, JSON.stringify(edited));
  const {hash} = await import('../src/data-rules.mjs');
  await assert.rejects(changes().apply({plan: plan.plan, fingerprint: hash(JSON.stringify(edited)).slice(0, 24), words: YES}), /rolled back/);
  assert.equal(await things().countDocuments({status: 'hidden'}), 0);
});

const crash = async (at, request) => {
  const result = await new Promise(done => execFile(process.execPath, [join(ROOT, 'test/data-crash.mjs')], {env: {...process.env, DATA_CRASH: JSON.stringify({folder, uris, at, request})}}, (error, out, err) => done({signal: error?.signal, said: out + err})));
  // MongoDB keeps the records of a dead program's transaction locked for about a minute; the tests do not wait for that.
  await admin.db('admin').command({killAllSessions: []});
  return result;
};

test('a crash halfway leaves nothing half done, and the same plan can go on', {skip}, async () => {
  const was = text(await all());
  const plan = await changes().plan(PLAN);
  assert.equal((await crash('written', approved(plan))).signal, 'SIGKILL');
  assert.equal(text(await all()), was);
  await assert.rejects(changes().undo(approved(plan)), /never applied/);
  assert.equal((await changes().apply(approved(plan))).count, 3);
  assert.equal(await things().countDocuments({status: 'hidden'}), 3);
});

test('a crash after the write but before it was noted is found out, not repeated', {skip}, async () => {
  const plan = await changes().plan({...PLAN, update: {$inc: {n: 100}}});
  assert.equal((await crash('committed', approved(plan))).signal, 'SIGKILL');
  assert.equal(await things().countDocuments({n: {$gte: 100, $lt: 200}}), 3);
  assert.equal((await changes({now: () => Date.now() + 7_200_000}).apply(approved(plan))).already, true);
  assert.equal(await things().countDocuments({n: {$gte: 100, $lt: 200}}), 3);
  await changes().undo(approved(plan));
  assert.equal(await things().countDocuments({n: {$lt: 5}}), 5);
});

test('after a broken-off try, records the app changed since are never taken for deleted or never added', {skip}, async () => {
  const {update, ...rest} = PLAN;
  const gone = await changes().plan({...rest, remove: true});
  await crash('written', approved(gone));
  await things().updateMany({status: 'open'}, {$set: {price: 1}});
  await assert.rejects(changes().apply(approved(gone)), /cannot be told/);
  await things().deleteOne({n: 0});
  await assert.rejects(changes().apply(approved(gone)), /cannot be told/, 'one deleted by the app is no proof for the others');
  assert.equal(await things().countDocuments({status: 'open'}), 2);

  const added = await changes().plan({target: 'staging', collection: 'things', insert: [{n: 50}, {n: 51}, {n: 52}], reason: 'missing records'});
  await crash('committed', approved(added));
  await things().updateOne({n: 50}, {$set: {price: 1}});
  const {examples: [first]} = added;
  await assert.rejects(changes().undo(approved(added)), error => error.message.includes(first.record), 'known as applied, and the edited one is named');
  await things().updateMany({n: {$in: [51, 52]}}, {$set: {price: 1}});
  await assert.rejects(changes().undo(approved(added)), /cannot be told/);
});

test('after a clean rollback the plan counts as not applied, whatever the app does next', {skip}, async () => {
  const {update, ...rest} = PLAN;
  const plan = await changes().plan({...rest, remove: true});
  let once = true;
  const step = async name => {
    if (name === 'copied' && once) await things().updateOne({n: 1}, {$set: {price: 50}});
    once = false;
  };
  await assert.rejects(changes({step}).apply(approved(plan)), /Nothing was changed/);
  await things().updateMany({status: 'open'}, {$set: {price: 51}});
  await assert.rejects(changes().apply(approved(plan)), /3 records of the plan changed/);
  await assert.rejects(changes().undo(approved(plan)), /never applied/);
  assert.equal(await things().countDocuments({status: 'open'}), 3);
});

test('the same plan applied twice at once goes through once, and can be undone', {skip}, async () => {
  const was = text(await all());
  const plan = await changes().plan({...PLAN, update: {$inc: {n: 100}}});
  // Both hold their copy before either writes.
  let waiting = 0;
  let go;
  const both = new Promise(done => (go = done));
  // Should one of them fail before that, the other goes on.
  const enough = setTimeout(() => go(), 5000);
  const step = async name => {
    if (name !== 'copied') return;
    if (++waiting === 2) go();
    await both;
  };
  const results = await Promise.allSettled([1, 2].map(() => changes({step}).apply(approved(plan))));
  clearTimeout(enough);
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  assert.match(results.find(r => r.reason).reason.message, /changed since|now 0/);
  assert.equal(await things().countDocuments({n: {$gte: 100, $lt: 200}}), 3);
  assert.deepEqual(written().filter(f => f.endsWith('.tmp')), []);
  assert.equal((await changes().undo(approved(plan))).count, 3);
  assert.equal(text(await all()), was);
});

test('plans made at the same time can both clear away old files', {skip}, async () => {
  await changes().plan(PLAN);
  const old = new Date(Date.now() - 31 * 86_400_000);
  for (let i = 0; i < 300; i++) {
    const file = join(folder, 'data-changes', `expired${i}.copy.json`);
    writeFileSync(file, '{}');
    utimesSync(file, old, old);
  }
  await Promise.all(Array.from({length: 4}, () => changes().plan(PLAN)));
  assert.deepEqual(written().filter(f => f.includes('expired')), []);
});

test('undo after a later change needs to be told about each record', {skip}, async () => {
  const plan = await changes().plan(PLAN);
  await changes().apply(approved(plan));
  const [a, b] = await things().find({status: 'hidden'}).sort({n: 1}).toArray();
  await things().updateOne({_id: a._id}, {$set: {price: 1}});
  await things().updateOne({_id: b._id}, {$set: {price: 2}});
  await assert.rejects(changes().undo(approved(plan)), error => error.message.includes(a._id.toString()) && error.message.includes(b._id.toString()));
  await assert.rejects(changes().undo({...approved(plan), overwrite: [a._id.toString()]}), /1 record changed/);
  assert.equal(await things().countDocuments({status: 'hidden'}), 3);
  assert.deepEqual(await changes().undo({...approved(plan), overwrite: [a._id.toString()], skip: [b._id.toString()]}).then(r => [r.count, r.skipped]), [2, 1]);
  assert.deepEqual((await things().find({n: {$lt: 3}}).sort({n: 1}).toArray()).map(d => [d.status, d.price]), [['open', 5], ['hidden', 2], ['open', 5]]);
});

test('production asks with the count and plan, and a no changes nothing', {skip}, async () => {
  await admin.db('walnut-api').collection('things').deleteMany({});
  await admin.db('walnut-api').collection('things').insertMany([{status: 'open'}, {status: 'closed'}]);
  const readFrom = join(folder, 'reader');
  writeFileSync(readFrom, `${uris.read}\n`, {mode: 0o600});
  const store = {};
  const vault = {read: async name => store[name] ?? null, write: async (name, value) => void (store[name] = value)};
  let say = true;
  const reasons = [];
  const lock = {
    lock: async uri => ({locked: Buffer.from(uri).toString('base64')}),
    open: async ({locked}, reason) => {
      reasons.push(reason);
      if (!say) throw new Error('no');
      return Buffer.from(locked, 'base64').toString();
    },
    staysShut: async () => true,
  };
  const logins = createLogins({folder, readFrom, vault, lock});
  const saving = {logins, check: () => {}};
  await assert.rejects(saveLogin({name: 'production'}, {...saving, ask: async () => uris.staging}), /outside walnut-api|cannot read and write/);
  await assert.rejects(saveLogin({name: 'staging'}, {...saving, ask: async () => uris.read}), /cannot read and write/);
  assert.match((await saveLogin({name: 'production'}, {...saving, ask: async () => uris.production})).remark, /drop collections/);
  assert.deepEqual(await saveLogin({name: 'staging'}, {...saving, ask: async () => uris.staging}), {saved: 'staging'});
  const production = createDataChanges({folder, logins});
  const plan = await production.plan({...PLAN, target: 'production'});
  say = false;
  await assert.rejects(production.apply(approved(plan)));
  assert.equal(await admin.db('walnut-api').collection('things').countDocuments({status: 'hidden'}), 0);
  say = true;
  assert.equal((await production.apply(approved(plan))).count, 1);
  assert.equal(reasons.at(-1), `change 1 record in things, Walnut production (plan ${plan.plan})`);
});

test('no login and no record in any error, file or log', {skip}, async () => {
  const said = [];
  const failing = async work => work().then(() => assert.fail('it should have failed'), error => said.push(error.message, error.stack, JSON.stringify(error), String(error.cause)));
  await failing(() => withDatabase(uris.read.replace(SECRET, `${SECRET}-wrong`), 'staging', async () => {}));
  await failing(() => withDatabase(`mongodb://a:${SECRET}@@bad host/?nonsense=${SECRET}`, 'staging', async () => {}));
  await things().createIndex({email: 1}, {unique: true, partialFilterExpression: {email: {$exists: true}}});
  const twin = await changes().plan({target: 'staging', collection: 'things', insert: {email: 'person1@example.com'}, reason: 'a second one'});
  await failing(() => changes().apply(approved(twin)));
  assert.match(said.at(-4), /must be unique.*Nothing was changed/);
  await things().dropIndex('email_1');
  const plan = await changes().plan(PLAN);
  said.push((await crash('written', approved(plan))).said, logOf());
  for (const words of said) assert.ok(!String(words).includes(SECRET) && !String(words).includes('person1'), words);
  for (const file of written()) assert.ok(!readFileSync(file, 'utf8').includes(SECRET), file);
});

test('nothing in a request is dropped or turned into something else without a word', {skip: skip && 'no MongoDB driver'}, () => {
  for (const filter of [{a: {$undefined: true, $ne: 'x'}}, {a: {$undefined: true}}, {a: {$dbPointer: {}, $ne: 1}}, {$date: '2026-01-01T00:00:00Z'}, {at: {$lt: {$date: 'soon'}}}, {n: {$numberInt: 'x'}}, {n: {$numberInt: '5000000000'}}, {n: {$numberDouble: 'x'}}, {n: {$numberDouble: '0x10'}},
    {a: {$binary: {base64: '!!!', subType: '00'}}}, {a: {$binary: {base64: 'AAAA', subType: 'zz'}}}, {a: {$timestamp: {t: 1, i: 1, extra: 2}}}, {a: {$minKey: 0}}]) {
    assert.throws(() => readFilter(filter), Refusal, JSON.stringify(filter));
  }
  for (const record of [{$date: '2026-01-01T00:00:00Z'}, {$oid: '64b000000000000000000000'}, [{a: 1}, {$numberInt: '1'}]]) assert.throws(() => readInsert(record), Refusal, JSON.stringify(record));
  assert.equal(readFilter({at: {$lt: {$date: '2026-01-01T00:00:00Z'}}}).at.$lt.getUTCFullYear(), 2026);
  assert.equal(readFilter({n: {$numberLong: '-9'}}).n.toString(), '-9');
  for (const value of [{$binary: {base64: 'AAAA', subType: '00'}}, {$timestamp: {t: 1, i: 2}}, {$minKey: 1}, {$regularExpression: {pattern: '^a', options: 'i'}}, {$numberDouble: '-1.5e3'}, {$numberDouble: 'Infinity'}]) readFilter({a: value});
});

test('strings that are no login for that database are refused without repeating them', () => {
  for (const [name, uri] of [['staging', 'hello s3cret'], ['production', 'mongodb+srv://w:<db_password>@c.example.net/'], ['production', 'mongodb://w:s3cret@localhost/'], ['production', 'mongodb+srv://w:s3cret@c.example.net/walnut-api-stg'], ['staging', 'mongodb+srv://w:s3cret@c.example.net/walnut-api?x=1']]) {
    assert.throws(() => checkString(name, uri), error => /Nothing was kept/.test(error.message) && !error.message.includes('s3cret'));
  }
  checkString('production', 'mongodb+srv://w:s3cret@c.example.net/?retryWrites=true');
  assert.throws(() => checkRights('production', [{resource: {anyResource: true}, actions: ['insert']}]), /outside walnut-api/);
});

/** Behind a locked screen macOS makes no such key (-25308), so there is nothing to try the lock with. */
const cannotLock = () => {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/swift')) return 'only on a Mac with Swift';
  return /"IOConsoleLocked" = Yes/.test(execFileSync('/usr/sbin/ioreg', ['-n', 'Root', '-d1'], {encoding: 'utf8'})) && 'the screen is locked: run it again once it is not';
};
test('a locked login stays shut on this Mac while nobody approves', {skip: cannotLock()}, async () => {
  const locked = await enclave.lock('throwaway-text');
  assert.ok(!Buffer.from(locked.text, 'base64').includes('throwaway'));
  assert.equal(await enclave.staysShut(locked), true);
  assert.equal(await enclave.staysShut(locked), true);
});
