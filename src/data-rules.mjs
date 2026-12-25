import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {mask} from './mask.mjs';
import {expand, SETTINGS} from './util.mjs';

/** What a change to the project's database may hold, what it would do to a record, and what of a record may be shown. */

/** Said by us, in words that hold nothing of a record or a login. Any other error is only named, never repeated. */
export class Refusal extends Error {}
export const refuse = text => {
  throw new Refusal(text);
};

/** The driver the project itself uses, from its own repo: Huskyline has no packages of its own. */
let driver;
export const mongo = () => {
  if (driver) return driver;
  const own = process.env.HUSKYLINE_MONGODB_DRIVER ?? SETTINGS.data?.driverIn;
  const repo = own ? expand(own) : refuse('"data": {"driverIn"} in config.json has to name a repo that has the MongoDB driver installed');
  try {
    return (driver = createRequire(join(repo, 'package.json'))('mongodb'));
  } catch {
    return refuse(`${repo} has no MongoDB driver installed. Run npm install there`);
  }
};

// ── Records without loss ─────────────────────────────────────────────────────────────────────────────────────────────

// As plain JavaScript a whole number, a decimal and a long one look the same, and would be put back as another type.
const TYPED = {promoteValues: false, promoteLongs: false, promoteBuffers: false, bsonRegExp: true};
const typed = value => {
  const {BSON} = mongo();
  return BSON.deserialize(BSON.serialize({v: value}), TYPED).v;
};
export const toText = value => mongo().BSON.EJSON.stringify({v: value}, {relaxed: false});
export const fromText = text => typed(mongo().BSON.EJSON.parse(text, {relaxed: false}).v);

/** A record as the database holds it, from its raw bytes. */
export const readRaw = raw => {
  const {BSON} = mongo();
  const doc = BSON.deserialize(raw, TYPED);
  if (Buffer.compare(BSON.serialize(fromText(toText(doc))), raw)) refuse('A record holds an old kind of value that could not be put back exactly as it was, so this tool does not touch it');
  return doc;
};

const sorted = value => (Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])])) : value);
/** The same for the same content, whatever order the fields are in. */
export const contentOf = value => JSON.stringify(sorted(JSON.parse(toText(value))));
export const hash = text => createHash('sha256').update(text).digest('hex');
export const hashOf = doc => (doc ? hash(contentOf(doc)) : null);

// ── What may be asked ────────────────────────────────────────────────────────────────────────────────────────────────

/** Code that would run in the database, writes hidden in a question, and chance, which would pick other records each time. */
const NEVER = new Set(['$where', '$function', '$accumulator', '$code', '$scope', '$out', '$merge', '$rand', '$sampleRate', '$undefined', '$dbPointer']);
/** How JSON writes a date or an id, with what may stand beside it. Anything else there would be dropped without a word. */
const VALUES = {$oid: [], $date: [], $uuid: [], $symbol: [], $numberInt: [], $numberLong: [], $numberDouble: [], $numberDecimal: [], $minKey: [], $maxKey: [], $timestamp: [], $regularExpression: [], $binary: [], $regex: ['$options']};
/** The library turns nonsense in these into 0 or 1970 instead of refusing it. */
const whole = (value, bits) => typeof value === 'string' && /^-?\d{1,19}$/.test(value) && BigInt.asIntN(bits, BigInt(value)) === BigInt(value);
const READABLE = {
  $numberInt: value => whole(value, 32),
  $numberLong: value => whole(value, 64),
  $numberDouble: value => typeof value === 'string' && /^(?:NaN|-?Infinity|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(value),
  $date: value => (typeof value === 'string' ? !Number.isNaN(Date.parse(value)) : whole(value?.$numberLong, 64) && !Number.isNaN(new Date(Number(value.$numberLong)).getTime())),
};
/** Rare ones, of which the library may drop or change a part: they have to come back exactly as they were written. */
const EXACT = new Set(['$binary', '$timestamp', '$minKey', '$maxKey', '$regularExpression']);
const comesBack = value => {
  try {
    return contentOf(mongo().BSON.EJSON.deserialize(value, {relaxed: false})) === JSON.stringify(sorted({v: value}));
  } catch {
    return false;
  }
};
const isPlain = value => Boolean(value) && Object.getPrototypeOf(value) === Object.prototype;

const checkKeys = value => {
  if (Array.isArray(value)) return value.forEach(checkKeys);
  if (!isPlain(value)) return;
  const keys = Object.keys(value);
  for (const key of keys) {
    if (NEVER.has(key)) refuse(`${key} is never allowed here`);
    if (key === '__proto__') refuse('A field cannot be called __proto__');
    if (Object.hasOwn(READABLE, key) && !READABLE[key](value[key])) refuse(`${key} holds something that is not one`);
    if (EXACT.has(key) && !comesBack(value)) refuse(`${key} is not written the way MongoDB writes it`);
    if (Object.hasOwn(VALUES, key) && keys.some(k => k !== key && !VALUES[key].includes(k))) refuse(`Nothing else may stand beside ${key}. Use "$and" to combine conditions`);
    checkKeys(value[key]);
  }
};

/** From the JSON of a request to what the database would be given. Dates and ids are written as {"$date":…} and {"$oid":…}. */
const parse = (value, what) => {
  checkKeys(value);
  let read;
  try {
    read = typed(mongo().BSON.EJSON.deserialize(value, {relaxed: false}));
  } catch {
    refuse(`The ${what} holds a value that cannot be read. Dates are {"$date":"2027-01-04T00:00:00Z"} and ids {"$oid":"…"}`);
  }
  // {"$date":…} by itself is an object as JSON, and a single value once read.
  if (!isPlain(read) || !Object.keys(read).length) refuse(`The ${what} is a single value instead of fields`);
  return read;
};

export const readFilter = filter => {
  if (!isPlain(filter) || !Object.keys(filter).length) refuse('Give a filter that says which records. An empty one would mean all of them');
  return parse(filter, 'filter');
};

const OPERATORS = ['$set', '$unset', '$inc', '$push', '$pull', '$addToSet'];

export const readUpdate = update => {
  const keys = isPlain(update) ? Object.keys(update) : [];
  if (!keys.length || keys.some(k => !OPERATORS.includes(k))) refuse(`An update is made of ${OPERATORS.join(', ')}. Others cannot be shown exactly beforehand`);
  for (const key of keys) {
    if (!isPlain(update[key]) || !Object.keys(update[key]).length) refuse(`${key} needs the fields it changes`);
    for (const path of Object.keys(update[key])) {
      const parts = path.split('.');
      if (parts.some(part => !part || part.startsWith('$') || part === '__proto__')) refuse('Name each field in full, without "$" in it');
      if (parts[0] === '_id') refuse('The id of a record cannot be changed');
    }
  }
  return parse(update, 'update');
};

const noOperators = value => {
  if (Array.isArray(value)) return value.forEach(noOperators);
  if (!isPlain(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    if (key.startsWith('$')) refuse('A new record cannot have fields that start with "$"');
    noOperators(inner);
  }
};

export const readInsert = given => {
  const docs = Array.isArray(given) ? given : [given];
  if (!docs.length || docs.some(d => !isPlain(d) || !Object.keys(d).length)) refuse('"insert" is a record, or a list of them');
  const read = docs.map(d => {
    const doc = parse(d, 'record');
    noOperators(doc);
    return '_id' in doc ? doc : {_id: new (mongo().ObjectId)(), ...doc};
  });
  if (new Set(read.map(d => contentOf(d._id))).size !== read.length) refuse('Two of the new records have the same id');
  return read;
};

// ── What an update does ──────────────────────────────────────────────────────────────────────────────────────────────

const NUMBERS = ['Int32', 'Long', 'Double', 'Decimal128'];
const kind = value => {
  if (value === null || value === undefined) return 'nothing';
  if (Array.isArray(value)) return 'a list';
  if (value instanceof Date) return 'a date';
  if (value._bsontype) return NUMBERS.includes(value._bsontype) ? 'a number' : value._bsontype;
  return {string: 'text', boolean: 'yes or no'}[typeof value] ?? 'an object';
};
const isNumber = value => kind(value) === 'a number';
const same = (a, b) => (isNumber(a) && isNumber(b) ? Number(a) === Number(b) : toText(a) === toText(b));

const add = (a, b) => {
  const {Int32, Long, Double} = mongo();
  const types = [a._bsontype, b._bsontype];
  if (types.includes('Decimal128')) refuse('$inc on an exact decimal cannot be shown beforehand. Use $set');
  if (types.includes('Double')) return new Double(Number(a) + Number(b));
  const sum = Long.fromString(String(a)).add(Long.fromString(String(b)));
  return types.includes('Long') || sum.gt(2147483647) || sum.lt(-2147483648) ? sum : new Int32(sum.toNumber());
};

const setAt = (doc, path, {to, onlyThere}) => {
  const parts = path.split('.');
  const last = parts.pop();
  let at = doc;
  const isPlace = part => !Array.isArray(at) || (/^\d+$/.test(part) && Number(part) <= at.length);
  for (const part of parts) {
    if (!isPlace(part)) refuse(`"${path}" goes through a list. Name an existing place in it by number`);
    if (at[part] === undefined) {
      if (onlyThere) return;
      at[part] = {};
    }
    at = at[part];
    if (!isPlain(at) && !Array.isArray(at)) refuse(`"${path}" goes through a field that holds a single value in some records`);
  }
  if (!isPlace(last)) refuse(`"${path}" is not a place in that list`);
  if (onlyThere && at[last] === undefined) return;
  const value = to(at[last]);
  if (value !== undefined) at[last] = value;
  else if (Array.isArray(at)) at[last] = null;
  else delete at[last];
};

const listed = (value, path) => (value === undefined ? [] : Array.isArray(value) ? value : refuse(`"${path}" is not a list in every record`));
const several = (value, operator) => {
  if (!isPlain(value) || !Object.keys(value).some(k => k.startsWith('$'))) return [value];
  if (Object.keys(value).join() !== '$each' || !Array.isArray(value.$each)) refuse(`${operator} takes a value, or only {"$each":[…]}`);
  return value.$each;
};
const CHANGES = {
  $set: value => ({to: () => value}),
  $unset: () => ({onlyThere: true, to: () => undefined}),
  $inc: (value, path) => {
    if (!isNumber(value)) refuse('$inc needs a number');
    return {to: old => (old === undefined ? value : isNumber(old) ? add(old, value) : refuse(`"${path}" is not a number in every record`))};
  },
  $push: (value, path) => ({to: old => [...listed(old, path), ...several(value, '$push')]}),
  $addToSet: (value, path) => ({to: old => several(value, '$addToSet').reduce((all, v) => (all.some(o => same(o, v)) ? all : [...all, v]), listed(old, path))}),
  $pull: (value, path) => {
    if (isPlain(value) || Array.isArray(value) || value?._bsontype === 'BSONRegExp') refuse('$pull takes one plain value');
    return {onlyThere: true, to: old => listed(old, path).filter(o => !same(o, value))};
  },
};

/** The record after the update. Applying compares this with what the database made of it, and rolls back if it differs. */
export const updated = (doc, update) => {
  const next = typed(doc);
  for (const [operator, fields] of Object.entries(update)) for (const [path, value] of Object.entries(fields)) setAt(next, path, CHANGES[operator](value, path));
  return typed(next);
};

// ── What may be shown ────────────────────────────────────────────────────────────────────────────────────────────────

const PERSONAL = /name|mail|phone|address|street|city|postal|location|coordinate|password|secret|token|birth|message|comment|handle|avatar|photo|image|device|session|stripe|customer|medic|health|weight|salary|income|balance|caption|description|title|note/i;
const PERSONAL_WORD = new Set(['ip', 'lat', 'lng', 'lon', 'latitude', 'longitude', 'geo', 'point', 'center', 'zip', 'dob', 'age', 'gender', 'sex', 'ssn', 'bio', 'about', 'text', 'body', 'url', 'link', 'code', 'otp', 'key', 'hash', 'pin', 'card', 'last4']);
const LABELS = /(?:status|type|kind|state|role|plan|tier|mode|category|visibility|platform|currency|phase|stage)$/i;
const isPersonal = path => PERSONAL.test(path) || path.split(/[._-]|(?<=[a-z\d])(?=[A-Z])/).some(w => PERSONAL_WORD.has(w.toLowerCase()));

/** Text is hidden unless its field is one that holds a label, such as "status". Fields that sound personal are always hidden. */
const shown = (path, value) => {
  if (value === undefined) return '(not there)';
  if (value === null) return null;
  if (isPersonal(path)) return `(hidden, ${kind(value)})`;
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '(not a real date)' : value.toISOString();
  if (value._bsontype === 'ObjectId') return value.toString();
  if (isNumber(value)) return Math.abs(Number(value)) < 1e7 ? Number(value) : '(hidden, a long number)';
  if (typeof value === 'string') return LABELS.test(path) && /^[A-Za-z][A-Za-z_-]{0,29}$/.test(value) ? value : `(hidden, text of ${value.length})`;
  if (Array.isArray(value)) return `(a list of ${value.length})`;
  return `(hidden, ${kind(value)})`;
};

const MOST_FIELDS = 12;
const leaves = (value, path = '') => (isPlain(value) && Object.keys(value).length ? Object.entries(value).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k)) : [[path, value]]);
export const showRecord = doc => {
  const fields = leaves(doc).filter(([path]) => path !== '_id');
  return {...Object.fromEntries(fields.slice(0, MOST_FIELDS).map(([p, v]) => [p, shown(p, v)])), ...(fields.length > MOST_FIELDS && {'…': `${fields.length - MOST_FIELDS} more fields`})};
};

const valueAt = (doc, path) => path.split('.').reduce((at, part) => at?.[part], doc);
const pathsOf = update => Object.values(update).flatMap(fields => Object.keys(fields));
export const showChange = (before, after, update) => {
  const side = doc => Object.fromEntries(pathsOf(update).flatMap(p => leaves(valueAt(doc, p), p)).map(([p, v]) => [p, shown(p, v)]));
  return {before: side(before), after: side(after)};
};

/** A date written as text, or a number as text, is the usual way to break records by hand. */
export const changesOfType = (before, after, update) =>
  pathsOf(update).flatMap(path => {
    const [from, to] = [before, after].map(doc => kind(valueAt(doc, path)));
    return from !== to && from !== 'nothing' && to !== 'nothing' ? [`"${path}" turns from ${from} into ${to} in some records`] : [];
  });

/** An id is only shown when it cannot be somebody's address. Others go by their place in the plan. */
export const labelOf = (id, index) => (id?._bsontype === 'ObjectId' ? id.toString() : `#${index + 1}`);

/** Words for the log: addresses, numbers that could be a phone, and keys are taken out. Names cannot be recognised. */
export const scrub = text => mask(text).replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '[address]').replace(/\+?\d(?:[\s().-]{0,2}\d){6,}/g, '[number]');
