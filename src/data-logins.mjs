import {execFile} from 'node:child_process';
import {readFile, stat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {mongo, refuse, Refusal} from './data-rules.mjs';
import {DATA_DIR, expand, OWNER, SETTINGS, WB} from './util.mjs';
import {keychainOf} from './vault.mjs';

/**
 * The logins to the project's MongoDB. The read-only one serves every plan and check, from a file of its own. `staging`
 * writes to staging, from the Keychain. `production` lies in the Keychain locked with a key of the Secure Enclave, so each
 * use needs the owner's finger or their Mac password.
 */
export const DATA = {name: 'the project\'s', production: 'app', staging: 'app-staging', readLogin: '~/.config/huskyline-mongodb-uri', ...SETTINGS.data};
export const DATABASES = {production: DATA.production, staging: DATA.staging};
const READ_FILE = expand(DATA.readLogin);
const HELPER = fileURLToPath(new URL('unlock.swift', import.meta.url));
const NOT_APPROVED = 3;

/** The text goes in and out through pipes only, and what the helper complains about is not passed on. */
const helper = (ask, timeout = 30_000) =>
  new Promise(done => {
    const child = execFile('/usr/bin/swift', [HELPER], {timeout}, (error, stdout) => done({code: error ? error.code ?? 1 : 0, text: stdout}));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(ask));
  });

export const enclave = {
  lock: async text => {
    const {code, text: locked} = await helper({op: 'lock', text});
    return code ? refuse('This Mac could not lock the login. Nothing was kept') : JSON.parse(locked);
  },
  open: async (locked, reason) => {
    const {code, text} = await helper({op: 'open', locked, reason}, 120_000);
    if (code) refuse(code === NOT_APPROVED ? 'It was not approved on the Mac\'s screen' : 'Nobody approved it on the Mac\'s screen within two minutes, or the login could not be unlocked');
    return text;
  },
  /** Whether it stays shut when nobody is there to approve. */
  staysShut: async locked => (await helper({op: 'probe', locked})).code === NOT_APPROVED,
};

/** `open` gives a connection string. Only production asks, and the question on the screen says what for. */
export const createLogins = ({folder = DATA_DIR, readFrom = READ_FILE, vault = keychainOf('Huskyline database logins'), lock = enclave} = {}) => {
  const account = name => `${folder} ${name}`;
  const held = async name => (await vault.read(account(name))) ?? refuse(`The ${name} login is not saved yet. ${OWNER} runs this in Terminal: ${WB} dataLogin '{"name":"${name}"}'`);
  const reader = async () => {
    const info = await stat(readFrom).catch(() => refuse(`The read-only login is not at ${readFrom}`));
    if (info.mode & 0o077) refuse(`Others on this Mac can read ${readFrom}. Run: chmod 600 ${readFrom}`);
    return (await readFile(readFrom, 'utf8')).trim();
  };
  return {
    open: async (name, reason) => (name === 'read' ? reader() : name === 'production' ? lock.open(await held(name), reason) : held(name)),
    save: async (name, uri) => {
      const kept = name === 'production' ? await lock.lock(uri) : uri;
      if (name === 'production' && (await lock.open(kept, 'check the login you are saving')) !== uri) refuse('The locked login did not come back the same. Nothing was kept');
      await vault.write(account(name), kept);
    },
    status: async () => {
      const [read, staging, production] = await Promise.all([stat(readFrom).catch(() => null), vault.read(account('staging')), vault.read(account('production'))]);
      return {
        read: read ? 'there' : 'missing',
        staging: staging ? 'saved' : 'not saved',
        production: !production ? 'not saved' : (await lock.staysShut(production)) ? `saved, and shut until ${OWNER} approves on the screen` : `PROBLEM: it did not prove to stay shut without ${OWNER}. Save it again`,
      };
    },
  };
};

/** Errors of the driver can repeat a record or the connection string, so only their kind is said. */
export const safeError = error => {
  if (error instanceof Refusal) return error;
  const kind = [error?.codeName, error?.code, error?.name].filter(v => /^\w{1,60}$/.test(String(v ?? ''))).join(' ');
  const why =
    error?.code === 11000 ? 'another record already has a value that must be unique'
      : /ServerSelection|Network/.test(error?.name) ? 'the database could not be reached. Is this Mac\'s address allowed in Atlas?'
        : /Unauthorized|AuthenticationFailed|AtlasError/.test(error?.codeName) ? 'the login was refused or may not do this'
          : 'it refused or failed';
  return new Refusal(`MongoDB: ${why} (${kind || 'unknown'})`);
};

/** Runs `work` on one of the two databases, whatever database the string itself names, and always closes. */
/** `quick` is for small reads in the background: the connection gives up by itself, and the copies of the database answer first. */
export const withDatabase = async (uri, target, work, {quick = false} = {}) => {
  let client;
  try {
    const {MongoClient} = mongo();
    client = new MongoClient(uri, {appName: 'huskyline-data', maxPoolSize: 2, serverSelectionTimeoutMS: 10_000, readPreference: 'primary', readConcern: {level: 'majority'}, writeConcern: {w: 'majority'}, ...(quick && {maxPoolSize: 1, connectTimeoutMS: 10_000, socketTimeoutMS: 12_000, readPreference: 'secondaryPreferred'})});
    await client.connect();
    return await work(client.db(DATABASES[target]), client);
  } catch (error) {
    throw safeError(error);
  } finally {
    await client?.close().catch(() => {});
  }
};

// ── Saving one ───────────────────────────────────────────────────────────────────────────────────────────────────────

const LOCAL = /^(?:localhost|127\.|\[::1\]|0\.0\.0\.0)/;
export const checkString = (name, uri) => {
  const [, user, password, host, database] = uri.match(/^mongodb(?:\+srv)?:\/\/([^:@/]+):([^@/]+)@([^/?]+)\/?([^?]*)/) ?? refuse('That is not a MongoDB connection string with a name and password. Nothing was kept');
  if (/[<>]/.test(user + password)) refuse('The string still has a placeholder such as <db_password> in it. Nothing was kept');
  if (LOCAL.test(host)) refuse('That string is for a database on this Mac. Nothing was kept');
  const other = DATABASES[name === 'staging' ? 'production' : 'staging'];
  if (database === other) refuse(`That string names ${other}, so it is not the ${name} one. Nothing was kept`);
};

const WRITES = new Set(['insert', 'update', 'remove', 'createCollection', 'dropCollection', 'createIndex', 'dropIndex', 'collMod', 'dropDatabase', 'renameCollectionSameDB', 'createUser', 'dropUser', 'grantRole', 'createRole', 'dropRole']);
/** Whether a login may write where it should and nowhere else. Gives a remark, or null when all is well. */
export const checkRights = (name, privileges) => {
  if (!privileges?.length) return 'The database did not say what this login may do, so check its rights in Atlas';
  const own = DATABASES[name];
  if (privileges.some(p => p.resource.db !== own && p.actions.some(a => WRITES.has(a)))) refuse(`That login can write outside ${own}. Nothing was kept`);
  const actions = new Set(privileges.filter(p => p.resource.db === own && p.resource.collection === '').flatMap(p => p.actions));
  if (['find', 'insert', 'update', 'remove'].some(a => !actions.has(a))) refuse(`That login cannot read and write all of ${own}. Nothing was kept`);
  return actions.has('dropCollection') ? 'It can also drop collections and indexes. This tool never does; a custom role takes that right away as well' : null;
};

/** Reads one line from the terminal without showing it. */
export const hiddenLine = question => {
  const {stdin, stderr} = process;
  if (!stdin.isTTY || !stderr.isTTY) refuse(`${OWNER} runs this in Terminal: the string is typed there and never passes through a chat`);
  stderr.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  return new Promise((done, fail) => {
    let line = '';
    const end = finish => {
      stdin.off('data', take);
      stdin.setRawMode(false);
      stdin.pause();
      stderr.write('\n');
      finish();
    };
    const take = chunk => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') return end(() => done(line.trim()));
        if (c === '\u0003' || c === '\u0004') return end(() => fail(new Refusal('Stopped. Nothing was kept')));
        line = c === '\u007f' ? line.slice(0, -1) : line + c;
      }
    };
    stdin.on('data', take);
  });
};

/** Tries the string before keeping it, and refuses one with the wrong rights. */
export const saveLogin = async ({name}, {logins = createLogins(), ask = hiddenLine, use = withDatabase, check = checkString} = {}) => {
  if (!Object.hasOwn(DATABASES, name ?? '')) refuse('"name" is staging or production');
  const uri = await ask(`Paste the ${name} connection string and press Return. Nothing shows while you paste: `);
  check(name, uri);
  const privileges = await use(uri, name, async db => (await db.command({connectionStatus: 1, showPrivileges: true})).authInfo?.authenticatedUserPrivileges);
  const remark = checkRights(name, privileges);
  await logins.save(name, uri);
  return {saved: name, ...(remark && {remark})};
};
