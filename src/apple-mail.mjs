import {open, readdir, readFile, rm, stat} from 'node:fs/promises';
import {join, sep} from 'node:path';
import {NotConnected} from './claude.mjs';
import {readHeaders, readParts} from './mime.mjs';
import {HOME, inBatches, ROOT, run} from './util.mjs';

/**
 * The mail that Apple's Mail app keeps on this Mac, read as files and never changed. No account, no password and no network:
 * whoever set up Mail has it. Mail's own index is left alone, as its form changes with macOS; a message is a file with the
 * mail in it, as it was sent.
 */

const FOLDER = join(HOME, 'Library/Mail');
/** Mail keeps the headers in front, and this is more than nearly all of them. */
const HEAD = 48 * 1024;
const MOST = 5 * 1024 * 1024;

/** Where the helper is, which alone gets the permission, and where it puts its copy: see mail-helper/main.swift. */
const HELPER = join(HOME, 'Applications/Huskyline Mail.app');
const COPY = join(HOME, '.local/state/huskyline/mail-copy');

export const MAIL_STEPS = [
  `Run: sh ${join(ROOT, 'mail-helper/build.sh')}. It builds the helper "Huskyline Mail" from one page of code that you can read, in mail-helper/main.swift.`,
  'Open System Settings, Privacy & Security, Full Disk Access. Press +, choose "Huskyline Mail" in the Applications folder in your home folder, and switch it on.',
  'Do not switch on Tern for this, or every program you start in Tern could read all your files.',
];
const closed = () => new NotConnected('macOS does not let Huskyline read Mail yet', MAIL_STEPS);
const refused = error => {
  if (error.code === 'EPERM' || error.code === 'EACCES') return closed();
  return error.code === 'ENOENT' ? new NotConnected('Apple Mail is not set up on this Mac', ['Open the Mail app and add your mailbox there.']) : error;
};

/** The helper works on when whoever started it no longer waits, and would put the copy back. */
const helperEnds = async (helper, {start = run, tries = 300} = {}) => {
  for (let i = 0; i < tries; i++) {
    if (!(await start('/usr/bin/pgrep', ['-f', `${helper}/Contents/MacOS/`], {allowFailure: true}).catch(() => '')).trim()) return;
    await new Promise(done => setTimeout(done, 1000));
  }
};
/** All that read at the same time share one copy, and the last of them clears it. */
let shared = null;
let clearing = Promise.resolve();
/** Clears a copy that a program which was ended has left. Not while somebody reads it. */
export const clearMailCopy = async ({copy = COPY} = {}) => {
  if (!shared) await rm(copy, {recursive: true, force: true});
};

/** Gives `work` the folder to read: Mail's own when this program may open it, or else what the helper copied, which goes afterwards. */
export const withMail = async (work, {folder = FOLDER, helper = HELPER, copy = COPY, start = run, ends = helperEnds} = {}) => {
  const direct = await readdir(folder).then(() => true, error => {
    if (error.code === 'EPERM' || error.code === 'EACCES') return false;
    throw refused(error);
  });
  if (direct) return work(folder);
  if (!(await stat(helper).catch(() => null))) throw closed();
  shared ??= {
    readers: 0,
    made: (async () => {
      await clearing;
      // Started by macOS and not by this program, or it would only have this program's rights.
      await start('/usr/bin/open', ['-W', '-g', helper], {timeout: 180_000}).catch(async error => {
        await ends(helper);
        throw error;
      });
      if (!/^copied/.test(await readFile(join(copy, 'result.txt'), 'utf8').catch(() => ''))) throw closed();
    })(),
  };
  const mine = shared;
  mine.readers++;
  try {
    await mine.made;
    return await work(copy);
  } finally {
    if (!--mine.readers) {
      // Whoever comes from now on gets a copy of their own, once this one is gone.
      shared = null;
      await (clearing = rm(copy, {recursive: true, force: true}).catch(error => console.error(`The copy of the mail: ${error.message}`)));
    }
  }
};

/** Which of Mail's folders a file is in decides what it is. Junk, trash and drafts are never read. */
const LEFT_OUT = /^(?:junk|spam|trash|deleted|bin|draft|outbox|papierkorb|entw|corbeille|brouillon|papelera|borrador|cestino|bozze)/i;
const SENT = /^(?:sent|gesendet|envoy|enviad|inviat)/i;
const boxOf = path => path.split(sep).findLast(p => p.endsWith('.mbox'))?.slice(0, -5) ?? '';

/** Every message file of an account that was saved after `since`, as {path, sent, savedAt}. */
const filesOf = async (account, since) => {
  const all = (await readdir(account, {recursive: true})).filter(f => f.endsWith('.emlx') && !LEFT_OUT.test(boxOf(f)));
  const found = await inBatches(all, 64, async f => {
    const path = join(account, f);
    const {mtimeMs} = await stat(path).catch(() => ({mtimeMs: 0}));
    return mtimeMs >= since ? {path, sent: SENT.test(boxOf(f)), savedAt: mtimeMs} : null;
  });
  return found.filter(Boolean).sort((a, b) => b.savedAt - a.savedAt);
};

/** A file begins with a line that says how long the mail is; behind it come notes of Mail's own. */
const mailIn = bytes => {
  const line = bytes.indexOf(0x0a);
  const length = parseInt(bytes.toString('latin1', 0, line), 10);
  return length > 0 ? bytes.toString('latin1', line + 1, line + 1 + length) : '';
};
const headOf = async path => {
  const file = await open(path);
  try {
    const {buffer, bytesRead} = await file.read(Buffer.alloc(HEAD), 0, HEAD, 0);
    return mailIn(buffer.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
};

const ids = value => value?.match(/<[^<>\s]+>/g) ?? [];
/** Longer than any real one; whoever writes a mail decides how long these are. */
const people = value => (value ?? '').slice(0, 10_000).split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.trim()).filter(Boolean);
const addressIn = value => value?.match(/[\w.+-]+@[\w.-]+/)?.[0].toLowerCase();

const read = (file, raw) => {
  const {header} = readHeaders(raw);
  const at = Date.parse(header('received')?.split(';').at(-1)) || Date.parse(header('date')) || file.savedAt;
  const id = ids(header('message-id'))[0] ?? `<${file.path.split(sep).at(-1)}>`;
  return {
    ...file, id, at, before: [...ids(header('references')), ...ids(header('in-reply-to'))], subject: header('subject')?.slice(0, 1000), sender: header('from')?.slice(0, 2000), listId: header('list-id'),
    toRecipients: people(header('to')), ccRecipients: people(header('cc')),
  };
};

/** Messages that name each other are one talk. */
const talksOf = messages => {
  const parent = new Map();
  const top = id => {
    let at = id;
    while (parent.has(at)) at = parent.get(at);
    return at;
  };
  for (const m of messages) for (const id of m.before) if (top(id) !== top(m.id)) parent.set(top(m.id), top(id));
  return Map.groupBy(messages, m => top(m.id));
};

/** More of a page than this is decoration. */
const LONGEST_PAGE = 200_000;
const BREAKS = new Set(['br', 'br/', '/p', '/div', '/tr', '/li', '/h1', '/h2', '/h3', '/h4', '/h5', '/h6']);
/** The words of a page, in one go from its beginning to its end: whoever writes a mail decides what stands in it. */
export const plain = page => {
  const html = page.slice(0, LONGEST_PAGE);
  const small = html.toLowerCase();
  const out = [];
  for (let at = 0; at < html.length;) {
    const open = html.indexOf('<', at);
    if (open < 0) {
      out.push(html.slice(at));
      break;
    }
    out.push(html.slice(at, open));
    const close = html.indexOf('>', open);
    if (close < 0) break;
    const [tag] = small.slice(open + 1, Math.min(close, open + 12)).split(/\s/);
    if (BREAKS.has(tag)) out.push('\n');
    at = close + 1;
    if (tag === 'style' || tag === 'script' || tag === 'head') {
      const end = small.indexOf(`</${tag}`, at);
      if (end < 0) break;
      at = end;
    }
  }
  return out.join('').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d{1,6});/g, (all, n) => (n <= 0x10ffff ? String.fromCodePoint(n) : all)).replace(/&amp;/g, '&');
};
export const textOf = raw => {
  const {texts, attached} = readParts(raw);
  const of = type => texts.filter(t => t.type === type).map(t => t.text).join('\n').trim();
  return {text: of('text/plain') || plain(of('text/html')).trim(), attached};
};

/** The folders of Mail's accounts. */
const accountsIn = async folder => {
  try {
    const version = (await readdir(folder)).filter(n => /^V\d+$/.test(n)).sort((a, b) => b.slice(1) - a.slice(1))[0];
    if (!version) throw Object.assign(new Error('no mail'), {code: 'ENOENT'});
    return (await readdir(join(folder, version))).filter(n => /^[\dA-F-]{36}$/i.test(n)).map(n => join(folder, version, n));
  } catch (error) {
    throw refused(error);
  }
};

/** Whose mailbox a folder is, by whom its sent mail is from, or else by whom most of it is to. */
const ownerOf = async files => {
  const sent = files.filter(f => f.sent).slice(0, 20);
  const count = new Map();
  for (const file of sent.length ? sent : files.slice(0, 60)) {
    const {header} = readHeaders(await headOf(file.path));
    const address = addressIn(sent.length ? header('from') : header('delivered-to') ?? header('to'));
    if (address) count.set(address, (count.get(address) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

/** The mailboxes Mail has, with how many messages came since then. Nothing of a message is given away. */
export const appleMailboxes = async (since, {folder = FOLDER} = {}) => (await Promise.all((await accountsIn(folder)).map(async account => {
  const all = await filesOf(account, 0);
  return {address: await ownerOf(all), messages: all.length, recent: all.filter(f => f.savedAt >= since).length, newest: all[0]?.savedAt ?? null};
}))).filter(a => a.messages);

/** Reads like the other ways to a mailbox do: ids first, then headers, then whole talks, always newest first. */
export const appleMailRoute = ({address, folder = FOLDER}) => {
  let known;
  const talks = async since => {
    for (const account of await accountsIn(folder)) {
      const files = await filesOf(account, 0);
      if ((await ownerOf(files)) !== address) continue;
      // Saved long ago but part of a talk that went on is not looked for: what is new stands on its own.
      const recent = await inBatches(files.filter(f => f.savedAt >= since), 32, async f => read(f, await headOf(f.path)));
      // The same mail lies in several folders. What was sent says so in only one of them.
      const once = new Map();
      for (const m of recent.filter(m => m.at >= since)) once.set(m.id, {...m, sent: m.sent || Boolean(once.get(m.id)?.sent)});
      return talksOf([...once.values()]);
    }
    throw new NotConnected(`Apple Mail has no mailbox for ${address}`, ['Open the Mail app and add that mailbox, or choose another one.']);
  };
  const shape = m => ({
    id: m.id, internalDate: String(m.at), labelIds: m.sent ? ['SENT'] : [], subject: m.subject, sender: m.sender, listId: m.listId, toRecipients: m.toRecipients, ccRecipients: m.ccRecipients, snippet: '',
    attachments: [], viewUrl: `message://${encodeURIComponent(m.id)}`,
  });
  const of = async id => ((await known)?.get(id) ?? []).toSorted((a, b) => a.at - b.at);
  return {
    ids: async query => {
      known = talks(Number(query.match(/after:(\d+)/)?.[1] ?? 0) * 1000);
      return [...await known].map(([id, list]) => ({id, historyId: String(list.length), at: Math.max(...list.map(m => m.at))})).sort((a, b) => b.at - a.at);
    },
    headers: async id => (await of(id)).map(shape),
    whole: async id => inBatches(await of(id), 8, async m => {
      const {size} = await stat(m.path);
      const {text, attached} = textOf(size > MOST ? await headOf(m.path) : mailIn(await readFile(m.path)));
      return {...shape(m), plaintextBody: text, attachments: attached};
    }),
  };
};
