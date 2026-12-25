import {randomBytes} from 'node:crypto';
import {appendFile, mkdir, readdir, readFile, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {writeWhole} from './backup.mjs';
import {createLogins, DATA, DATABASES, safeError, withDatabase} from './data-logins.mjs';
import {changesOfType, contentOf, fromText, hash, hashOf, labelOf, readFilter, readInsert, readRaw, readUpdate, Refusal, refuse, scrub, showChange, showRecord, toText, updated} from './data-rules.mjs';
import {DATA_DIR, OWNER} from './util.mjs';

/**
 * Changes to a project's data by hand: first a plan, which only reads, then the same plan applied after the owner's yes, and undone
 * if need be. The log beside Huskyline's other data holds no record. Plans and copies do, so they lie in a folder of their
 * own that the daily backup leaves out, and go after 30 days.
 */
const MOST = 100;
const EXAMPLES = 3;
const PLAN_LASTS = 3_600_000;
const COPY_LASTS = 30 * 86_400_000;
const BYPASSED = 'This writes straight to the database. The app\'s rules and checks, its hooks and its side effects do not run: no notifications, no search update, nothing at Stripe, and "updatedAt" stays as it is. When the app or its admin has a function for this, use that instead.';
const CHANGES = {update: 'change', insert: 'add', remove: 'delete'};
const records = n => `${n} record${n === 1 ? '' : 's'}`;

export const createDataChanges = ({folder = DATA_DIR, logins = createLogins({folder}), who = 'a terminal', now = Date.now, step = () => {}} = {}) => {
  const root = join(folder, 'data-changes');
  const fileOf = (id, what) => join(root, `${id}.${what}.json`);
  const load = async (id, what) => JSON.parse(await readFile(fileOf(id, what), 'utf8'));
  const keep = (id, what, value) => writeWhole(fileOf(id, what), JSON.stringify(value, null, 1));
  /** Each step leaves a file of its own, and a try only takes its own away: two at once never undo each other's notes. */
  const stateOf = async id => {
    const notes = (await readdir(root)).filter(n => n.startsWith(`${id}.`) && n.endsWith('.json'));
    return ['undone', 'applied', 'started'].find(status => notes.some(n => n.startsWith(`${id}.${status}`))) ?? 'planned';
  };

  const log = async (action, plan, more) => {
    await mkdir(folder, {recursive: true, mode: 0o700});
    const entry = {at: new Date(now()).toISOString(), who, action, plan: plan.id, target: plan.target, collection: plan.collection, change: plan.change, reason: plan.reason, ...more};
    await appendFile(join(folder, 'data-changes.jsonl'), `${JSON.stringify(entry)}\n`, {mode: 0o600});
  };

  const sweep = async () => {
    for (const name of await readdir(root).catch(() => [])) {
      // Another plan may be sweeping too, so a file can be gone already.
      const {mtimeMs = Infinity} = await stat(join(root, name)).catch(error => (error.code === 'ENOENT' ? {} : Promise.reject(error)));
      if (now() - mtimeMs > COPY_LASTS) await rm(join(root, name), {force: true});
    }
  };

  const loadPlan = async (id, fingerprint) => {
    if (!/^[0-9a-f]{8}$/.test(id ?? '')) refuse('Give the id of a plan');
    const plan = await load(id, 'plan').catch(() => refuse(`There is no plan ${id}`));
    if (hash(JSON.stringify(plan)).slice(0, 24) !== fingerprint) refuse('The fingerprint does not fit this plan: it was changed, or another one was approved. Plan again');
    return plan;
  };

  const readDocs = async (cursor, most = Infinity) => {
    const docs = [];
    for await (const raw of cursor) {
      docs.push(readRaw(raw));
      if (docs.length > most) break;
    }
    return docs;
  };
  const keyOf = doc => contentOf(doc._id);
  /** The records of a plan as they are now, in its order. One that is not there is null. */
  const currently = async (db, plan, session) => {
    const ids = plan.records.map(r => fromText(r.id));
    const docs = await readDocs(db.collection(plan.collection).find({_id: {$in: ids}}, {raw: true, session}));
    const byKey = new Map(docs.map(d => [keyOf(d), d]));
    return ids.map(id => byKey.get(contentOf(id)) ?? null);
  };

  /** Refuses unless the filter finds the very same records, unchanged. Gives them in the plan's order. */
  const mustMatch = async (db, plan, session) => {
    const docs = await currently(db, plan, session);
    if (plan.change !== 'insert') {
      const found = await readDocs(db.collection(plan.collection).find(fromText(plan.filter), {raw: true, session}), plan.count);
      if (found.length !== plan.count) refuse(`The filter found ${plan.count} when this was planned, and now ${found.length > plan.count ? 'more' : found.length}. Plan again`);
      const known = new Set(plan.records.map(r => contentOf(fromText(r.id))));
      if (found.some(d => !known.has(keyOf(d)))) refuse('The filter now finds other records than when this was planned. Plan again');
    }
    const changed = docs.filter((d, i) => hashOf(d) !== plan.records[i].before).length;
    if (changed) refuse(`${records(changed)} of the plan changed since. Plan again`);
    return docs;
  };

  /** After a crash or a lost answer: all of a transaction happened or none, so the records themselves tell which. */
  const settle = async (db, plan) => {
    const docs = await currently(db, plan);
    const told = plan.records.map((r, i) => [r, hashOf(docs[i])]).filter(([r]) => r.before !== r.after);
    // One record as it was before, or as planned, is proof. One that is missing is not: the app may have deleted it since.
    const fits = side => told.every(([r, h]) => h === r[side]) || told.some(([r, h]) => h !== null && h === r[side]);
    const [before, after] = [fits('before'), fits('after')];
    if (before !== after) return after ? 'applied' : 'planned';
    return refuse(`It cannot be told whether plan ${plan.id} was applied: its records changed again since. The copy from before is in ${fileOf(plan.id, 'copy')}`);
  };

  const wordsOf = words => (typeof words === 'string' && words.trim() ? scrub(words.trim()).slice(0, 1000) : refuse(`Give ${OWNER}'s exact words in "words"`));
  const readOnly = async (plan, work) => withDatabase(await logins.open('read'), plan.target, work);

  const finished = async (plan, words, checked) => {
    await keep(plan.id, 'applied', {at: now()});
    await log('apply', plan, {outcome: 'done', count: plan.changing, words});
    return {applied: plan.id, target: plan.target, collection: plan.collection, change: plan.change, count: plan.changing, checked, undoUntil: new Date(now() + COPY_LASTS).toISOString().slice(0, 10)};
  };

  /** Everything or nothing. The database's own errors are kept apart from ours, which mean that it was rolled back. */
  const inTransaction = async (client, work) => {
    const session = client.startSession();
    try {
      return await session.withTransaction(() => work(session), {readConcern: {level: 'snapshot'}, writeConcern: {w: 'majority'}, readPreference: 'primary'});
    } finally {
      await session.endSession().catch(() => {});
    }
  };
  const mustBe = (count, wanted) => count === wanted || refuse(`The database touched ${count} records instead of ${wanted}, so everything was rolled back`);

  const WRITE = {
    update: async (at, plan, ids, session) => (await at.updateMany({_id: {$in: ids}}, fromText(plan.update), {session})).matchedCount,
    insert: async (at, plan, ids, session) => (await at.insertMany(plan.inserts.map(fromText), {session})).insertedCount,
    remove: async (at, plan, ids, session) => (await at.deleteMany({_id: {$in: ids}}, {session})).deletedCount,
  };

  return {
    plan: async ({target, collection, filter, update, insert, remove, reason, count: named}) => {
      await sweep();
      if (!Object.hasOwn(DATABASES, target ?? '')) refuse('"target" is staging or production');
      if (typeof collection !== 'string' || !/^[A-Za-z][\w.-]{0,80}$/.test(collection) || collection.startsWith('system.')) refuse('Give the name of a collection');
      const asked = [update !== undefined && 'update', insert !== undefined && 'insert', remove !== undefined && 'remove'].filter(Boolean);
      if (asked.length !== 1 || (asked[0] === 'remove' && remove !== true)) refuse('Give one of "update", "insert" or "remove":true. Collections and indexes cannot be dropped here');
      const [change] = asked;
      if (typeof reason !== 'string' || reason.trim().length < 5) refuse('Give a reason');
      if (scrub(reason) !== reason) refuse('The reason goes into the log, so leave out addresses, phone numbers and keys');
      if (named !== undefined && !(Number.isInteger(named) && named > 0)) refuse('"count" is the exact number of records you expect');
      const inserts = change === 'insert' ? readInsert(insert) : null;
      if (inserts && filter !== undefined) refuse('New records take no filter');
      const wanted = inserts ? null : readFilter(filter);
      const doing = change === 'update' ? readUpdate(update) : null;

      return withDatabase(await logins.open('read'), target, async db => {
        const [found] = await db.listCollections({name: collection}, {nameOnly: true, authorizedCollections: true}).toArray();
        if (found?.type !== 'collection') refuse(`There is no collection "${collection}" in ${DATABASES[target]}`);
        const at = db.collection(collection);
        const count = inserts ? inserts.length : await at.countDocuments(wanted);
        if (!count) refuse('Nothing matches that filter. An id is written {"$oid":"…"} and a date {"$date":"…"}');
        if (named !== undefined && named !== count) refuse(`You named ${named} records, but it is ${count}`);
        if (named === undefined && count > MOST) refuse(`That is ${records(count)}, more than ${MOST}. If that is right, add "count":${count}`);
        if (named === undefined && !inserts && count > 1 && count >= (await at.estimatedDocumentCount())) refuse(`That filter finds every record there is. If that is right, add "count":${count}`);

        let before;
        let after;
        if (inserts) {
          after = inserts;
          before = await currently(db, {collection, records: inserts.map(d => ({id: toText(d._id)}))});
          if (before.some(Boolean)) refuse('A record with one of those ids is already there');
        } else {
          before = await readDocs(at.find(wanted, {raw: true}), count);
          if (before.length !== count) refuse('The records changed while they were read. Plan again');
          after = before.map(d => (doing ? updated(d, doing) : null));
        }
        const list = before.map((d, i) => ({id: toText((d ?? after[i])._id), before: hashOf(d), after: hashOf(after[i])}));
        const differing = list.flatMap((r, i) => (r.before === r.after ? [] : [i]));
        if (!differing.length) refuse(`${records(count)} match, and all of them are like that already`);

        const id = randomBytes(4).toString('hex');
        const plan = {
          id, target, collection, change, reason, count, changing: differing.length, createdAt: now(),
          ...(wanted && {filter: toText(wanted)}), ...(doing && {update: toText(doing)}), ...(inserts && {inserts: inserts.map(toText)}), records: list,
        };
        await keep(id, 'plan', plan);
        const fingerprint = hash(JSON.stringify(plan)).slice(0, 24);
        const types = doing ? [...new Set(before.flatMap((d, i) => changesOfType(d, after[i], doing)))] : [];
        return {
          plan: id, fingerprint, target, database: DATABASES[target], collection, change: `${CHANGES[change]} ${records(differing.length)}`, matching: count,
          ...(count > differing.length && {alreadyLikeThat: count - differing.length}),
          examples: differing.slice(0, EXAMPLES).map(i => ({
            record: labelOf((before[i] ?? after[i])._id, i),
            ...(doing ? showChange(before[i], after[i], doing) : inserts ? {after: showRecord(after[i])} : {before: showRecord(before[i])}),
          })),
          ...(types.length && {careful: types}),
          note: BYPASSED,
          reason, validUntil: new Date(now() + PLAN_LASTS).toISOString(), written: 'nothing yet',
        };
      });
    },

    apply: async ({plan: id, fingerprint, words: said}) => {
      const words = wordsOf(said);
      const plan = await loadPlan(id, fingerprint);
      const status = await stateOf(id);
      if (status !== 'planned' && status !== 'started') refuse(`Plan ${id} was ${status} already`);
      // An earlier try that broke off may have gone through, however long ago that was.
      if (status === 'started' && (await readOnly(plan, db => settle(db, plan))) === 'applied') return {...(await finished(plan, words, 'an earlier try had gone through; nothing was written now')), already: true};
      if (now() - plan.createdAt > PLAN_LASTS) refuse('The plan is older than an hour. Plan again');
      // Looked at first with the read-only login, so the owner is not asked to approve what would be refused.
      await readOnly(plan, db => mustMatch(db, plan));
      const uri = await logins.open(plan.target, `${CHANGES[plan.change]} ${records(plan.changing)} in ${plan.collection}, ${DATA.name} ${plan.target} (plan ${id})`);

      return withDatabase(uri, plan.target, async (db, client) => {
        const note = `started-${randomBytes(4).toString('hex')}`;
        let started = false;
        try {
          await inTransaction(client, async session => {
            const docs = await mustMatch(db, plan, session);
            await keep(id, 'copy', {plan: id, target: plan.target, collection: plan.collection, change: plan.change, records: docs.map(d => d && toText(d))});
            if (!started) {
              await keep(id, note, {at: now()});
              await log('apply', plan, {outcome: 'started', count: plan.changing, words});
              started = true;
            }
            await step('copied');
            mustBe(await WRITE[plan.change](db.collection(plan.collection), plan, plan.records.map(r => fromText(r.id)), session), plan.count);
            const made = await currently(db, plan, session);
            if (made.some((d, i) => hashOf(d) !== plan.records[i].after)) refuse('The database made something else of it than the plan showed, so everything was rolled back');
            await step('written');
          });
        } catch (error) {
          if (!started) throw error;
          const outcome = error instanceof Refusal ? 'planned' : await settle(db, plan).catch(() => 'unknown');
          if (outcome !== 'applied') {
            // Our own refusal ended the transaction for certain. After any other error the next try looks first.
            if (error instanceof Refusal) await rm(fileOf(id, note), {force: true});
            const {message} = safeError(error);
            await log('apply', plan, {outcome: outcome === 'planned' ? 'nothing changed' : 'unknown', why: message, words});
            refuse(outcome === 'planned' ? `${message}. Nothing was changed` : `${message}. Whether it went through is not known: run dataApply again with the same plan, which looks first`);
          }
        }
        await step('committed');
        const left = await currently(db, plan).then(docs => docs.filter((d, i) => hashOf(d) !== plan.records[i].after).length, () => null);
        return finished(plan, words, left === null ? 'applied, but reading it back failed' : left ? `applied, and ${records(left)} changed again right after` : 'read back, all as planned');
      });
    },

    undo: async ({plan: id, fingerprint, words: said, overwrite = [], skip = []}) => {
      const words = wordsOf(said);
      const plan = await loadPlan(id, fingerprint);
      const status = await stateOf(id);
      if (status === 'undone') refuse(`Plan ${id} was undone already`);
      if (status !== 'applied' && (status !== 'started' || (await readOnly(plan, db => settle(db, plan))) !== 'applied')) refuse(`Plan ${id} was never applied, so there is nothing to undo`);
      const copy = (await load(id, 'copy').catch(() => refuse('The copy from before is gone'))).records.map(text => text && fromText(text));
      if (copy.length !== plan.count || copy.some((d, i) => hashOf(d) !== plan.records[i].before)) refuse('The copy from before is damaged, so nothing was put back');
      const labels = plan.records.map((r, i) => labelOf(fromText(r.id), i));
      if (![overwrite, skip].every(l => Array.isArray(l) && l.every(name => labels.includes(name)))) refuse('"overwrite" and "skip" are lists of records of this plan, as the refusal names them');

      /** Which records to put back. One that is as before already needs nothing. */
      const choose = async (db, session) => {
        const docs = await currently(db, plan, session);
        const touched = plan.records.flatMap((r, i) => (r.before === r.after || hashOf(docs[i]) === r.before ? [] : [i]));
        const changed = touched.filter(i => hashOf(docs[i]) !== plan.records[i].after && !overwrite.includes(labels[i]) && !skip.includes(labels[i]));
        if (changed.length) refuse(`${records(changed.length)} changed since plan ${id} was applied: ${changed.slice(0, 20).map(i => labels[i]).join(', ')}${changed.length > 20 ? ' and more' : ''}. Name each in "overwrite", which loses those later changes, or in "skip". Nothing was changed`);
        return {docs, back: touched.filter(i => !skip.includes(labels[i]))};
      };
      const done = async count => {
        if (!skip.length) await keep(id, 'undone', {at: now()});
        await log('undo', plan, {outcome: 'done', count, words});
        return {undone: id, target: plan.target, collection: plan.collection, count, ...(skip.length && {skipped: skip.length})};
      };
      const {back: first} = await readOnly(plan, db => choose(db));
      if (!first.length) return done(0);
      const uri = await logins.open(plan.target, `undo plan ${id}: put back ${records(first.length)} in ${plan.collection}, ${DATA.name} ${plan.target}`);
      return withDatabase(uri, plan.target, async (db, client) => {
        const aside = `before-undo-${randomBytes(4).toString('hex')}`;
        let count = 0;
        await inTransaction(client, async session => {
          const {docs, back} = await choose(db, session);
          count = back.length;
          await keep(id, aside, {plan: id, target: plan.target, collection: plan.collection, records: back.map(i => docs[i] && toText(docs[i]))});
          const at = db.collection(plan.collection);
          let touched = 0;
          for (const i of back) {
            const _id = fromText(plan.records[i].id);
            if (!copy[i]) touched += (await at.deleteOne({_id}, {session})).deletedCount;
            else if (docs[i]) touched += (await at.replaceOne({_id}, copy[i], {session})).matchedCount;
            else touched += (await at.insertOne(copy[i], {session})).acknowledged ? 1 : 0;
          }
          mustBe(touched, count);
          const made = await currently(db, plan, session);
          if (back.some(i => hashOf(made[i]) !== plan.records[i].before)) refuse('The records did not come back as they were, so everything was rolled back');
          await step('undone');
        });
        return done(count);
      });
    },

    changes: async () => {
      const lines = (await readFile(join(folder, 'data-changes.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
      return {logins: await logins.status(), latest: lines.slice(-20).map(l => JSON.parse(l))};
    },
  };
};
