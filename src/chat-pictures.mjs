import {randomBytes, timingSafeEqual} from 'node:crypto';
import {constants, createReadStream, createWriteStream} from 'node:fs';
import {copyFile, mkdir, open as openFile, readdir, readFile, rename, rm, stat} from 'node:fs/promises';
import {basename, dirname, extname, join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {KINDS} from './shows.mjs';
import {APP_NAME, BASE_URL, dressed, expand, ROOT, run} from './util.mjs';

/** Pictures and files for a chat: a page that brings up the phone's own ones, and what lies on this Mac already. */

/** Tern shows no larger one in a pane. */
const MOST_PICTURE = 15 * 1024 * 1024;
const MOST_SENT = 500 * 1024 * 1024;
/** Models take no larger one. */
const SMALL = 3 * 1024 * 1024;
const MOST_PLUSES = 300;
const MOST_IN_WORDS = 5;
const PICK_FOR = 5 * 60_000;
const DAY = 24 * 60 * 60_000;
const KEPT_DAYS = 60;
/** Pictures are small, and stand in talks that go on for long. */
const PICTURE_DAYS = 400;
/** Tern draws no side longer than this. */
const LONGEST = 4096;

/** What a picture is, by its first bytes. A phone's HEIC is made a JPEG, as models do not read it. */
const kindOf = head => {
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return {ext: 'png', mime: 'image/png'};
  if (head[0] === 0xff && head[1] === 0xd8) return {ext: 'jpg', mime: 'image/jpeg'};
  if (/^GIF8/.test(head.toString('latin1', 0, 4))) return {ext: 'gif', mime: 'image/gif'};
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return {ext: 'webp', mime: 'image/webp'};
  if (head.toString('latin1', 4, 8) === 'ftyp' && /^(?:heic|heix|mif1|msf1|avif)/.test(head.toString('latin1', 8, 12))) return {ext: 'heic', mime: null};
  return null;
};

/** The paths in what Tern pastes for dropped files: with a backslash before what a shell would read, or in quotes. macOS writes the time of a
 * screenshot with a narrow no-break space, which a shell reads as a letter, so only its own spaces part two paths. */
export const pathsIn = text => {
  const words = text.trim().match(/'[^']*'|"[^"]*"|(?:\\.|[^ \t\r\n\\])+/g) ?? [];
  return words.map(w => expand(/^['"]/.test(w) ? w.slice(1, -1) : w.replace(/\\(.)/g, '$1')));
};

/** Pictures that stand in words, by their paths: as a shell or a person writes them, so also with spaces. */
const picturesIn = text => [...text.matchAll(/(?<![\w:/.])(?:~|\/)[^\n'"<>]*?\.(?:png|jpe?g|gif|webp|heic)(?!\w)/gi)].slice(0, MOST_IN_WORDS).flatMap(([path]) => [path, path.replace(/\\(.)/g, '$1')]).map(expand);

/** Writes the picture on the clipboard into a file, and says whether there was one. What a password manager put there is left alone. */
const FROM_CLIPBOARD = `ObjC.import('AppKit');
function run([file]) {
  const board = $.NSPasteboard.generalPasteboard;
  if (board.dataForType('org.nspasteboard.ConcealedType').js !== undefined) return '';
  let data = board.dataForType('public.png');
  if (data.js === undefined) {
    const other = board.dataForType('public.tiff');
    if (other.js === undefined) return '';
    data = $.NSBitmapImageRep.imageRepWithData(other).representationUsingTypeProperties(4, $({}));
  }
  return data.writeToFileAtomically(file, true) ? 'yes' : '';
}`;

/** Each field has a + of its own; `field` is its name, and none means the Chat page. What a page brings belongs to the field it was opened for,
 * whatever the page says. `moved(field)` hears that the + opened or closed. `add(one, field)` gets each one that was taken in: {id, file, name, mime, kind}, with a `mime` when it is a picture a pane can draw. */
export const createPictures = ({folder, browser, add, moved = () => {}, tool = run, now = Date.now}) => {
  const room = async () => {
    await mkdir(folder, {recursive: true, mode: 0o700});
    for (const old of await readdir(folder)) {
      const file = join(folder, old);
      if (now() - (await stat(file).then(s => s.mtimeMs, now)) > (/\.(?:png|jpg|gif|webp)$/.test(old) ? PICTURE_DAYS : KEPT_DAYS) * DAY) await rm(file, {force: true});
    }
    const id = randomBytes(8).toString('hex');
    return {id, part: join(folder, `${id}.part`)};
  };
  /** Gives what lies in `part` its place and name. */
  const takeIn = async ({id, part}, label, field) => {
    try {
      const name = basename(label).replace(/[\0-\x1f\x7f`]/g, '').slice(-80) || 'File';
      const {size} = await stat(part);
      const from = await openFile(part);
      const {buffer} = await from.read(Buffer.alloc(24), 0, 24, 0).finally(() => from.close());
      const kind = kindOf(buffer);
      const tall = kind?.ext === 'png' && size > 23 && Math.max(buffer.readUInt32BE(16), buffer.readUInt32BE(20)) > LONGEST;
      let file;
      let mime = kind?.mime;
      if (kind && (!mime || tall || (size > SMALL && kind.ext !== 'gif'))) {
        file = join(folder, `${id}.jpg`);
        await tool('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', tall ? '4000' : '2200', part, '--out', file], {timeout: 30_000});
        mime = 'image/jpeg';
      } else {
        // The lead sees the name too.
        file = join(folder, kind ? `${id}.${kind.ext}` : `${id}-${name.replace(/[^\p{L}\p{N}._-]+/gu, '-')}`);
        await rename(part, file);
        if (size > MOST_PICTURE) mime = undefined;
      }
      await add({id, file, name, mime, kind: mime ? 'picture' : KINDS[extname(file).toLowerCase()]}, field).catch(async error => {
        await rm(file, {force: true});
        throw error;
      });
      return {id};
    } finally {
      await rm(part, {force: true});
    }
  };

  /** The address of the open page: a word nobody can guess, for five minutes. */
  let open = null;
  /** The + itself is such a page on the phone, as small as a button: a word for each field, which stays as long as this server. */
  const pluses = new Map();
  const plusOf = field => {
    if (!pluses.has(field)) {
      if (pluses.size >= MOST_PLUSES) pluses.delete(pluses.keys().next().value);
      pluses.set(field, randomBytes(16).toString('hex'));
    }
    return pluses.get(field);
  };
  const fieldOf = word => [...pluses].find(([, own]) => same(own, word))?.[0];
  /** How the + stands in each pane, by its word: {open, turn}. Each has a page of its own. `turn` counts the steps it takes, see chat-pick.html. */
  const ways = new Map();
  const same = (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const isOpen = (word, small) => Boolean(word) && (small ? [...pluses.values()].some(own => same(own, word)) : open !== null && now() - open.at < PICK_FOR && same(open.word, word));
  const close = async () => {
    const {blocks = []} = await browser({op: 'blocks'});
    const there = blocks.filter(b => b.url?.startsWith(`${BASE_URL}/chat-pick/`));
    for (const b of there) await browser({op: 'close', block: b.block});
    open = null;
    return there.length > 0;
  };

  /** Files that have an address for the sheet: a word nobody can guess for each. */
  const shown = new Map();
  const here = async path => {
    if (typeof path !== 'string' || dirname(path) !== folder || !(await stat(path).catch(() => null))?.isFile()) throw new Error('That file is gone');
    return path;
  };
  const addressOf = file => {
    const known = [...shown].find(([, path]) => path === file)?.[0] ?? randomBytes(16).toString('hex');
    shown.set(known, file);
    return {at: `${BASE_URL}/chat-file/${known}`};
  };

  return {
    /** Its address, and whether it shows its ways. */
    plus: (pane, field) => {
      const {open: is = false, turn = 0} = ways.get(`${plusOf(field)}?${Number(pane) || 0}`) ?? {};
      return {at: `${BASE_URL}/chat-pick/${plusOf(field)}/plus?${Number(pane) || 0}${turn ? `#${turn}` : ''}`, open: is};
    },
    /** Takes in a copy of each, so that it stays when the first one goes: macOS takes the file of a screenshot's thumbnail away at once. When not every
     * word of it is a file, only the pictures it names go along, and `words` says that the text stays one. Tern gives an empty text when a picture is on the clipboard. */
    attach: async (text, field) => {
      if (typeof text !== 'string' || text.length >= 8000) return {added: 0};
      if (!text) {
        const place = await room();
        const there = await tool('/usr/bin/osascript', ['-l', 'JavaScript', '-e', FROM_CLIPBOARD, place.part], {timeout: 15_000, first: true});
        if (!there.trim()) return {added: 0};
        await takeIn(place, 'Pasted picture.png', field);
        return {added: 1};
      }
      const found = list => Promise.all(list.map(async path => {
        const is = path.startsWith('/') && (await stat(path).catch(() => null));
        return is && is.isFile() ? {path, size: is.size} : null;
      }));
      let files = await found(pathsIn(text));
      const words = !files.length || files.includes(null);
      if (words) files = (await found([...new Set(picturesIn(text))])).filter(Boolean);
      if (files.some(f => f.size > MOST_SENT)) throw new Error('That is over 500 MB. Write its path instead.');
      for (const {path} of files) {
        const place = await room();
        await copyFile(path, place.part, constants.COPYFILE_FICLONE).catch(error => {
          throw error.code === 'EPERM' ? new Error(`macOS does not let ${APP_NAME} read files in ${basename(dirname(path))}. Put it somewhere else, or allow it under Privacy & Security.`) : error;
        });
        await takeIn(place, basename(path), field);
      }
      return {added: files.length, words};
    },
    /** The same for one that lies here. */
    sent: async path => addressOf(await here(path)),
    /** One that lies here, as it was taken in. */
    known: async path => {
      const [, id, name] = /^([0-9a-f]{16})(?:-(.+)|\.\w+)$/.exec(basename(await here(path))) ?? [];
      if (!id) throw new Error('That file is gone');
      const mime = {'.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp'}[name ? '' : extname(path)];
      return {id, file: path, name: name ?? 'Photo', mime, kind: mime ? 'picture' : KINDS[extname(path).toLowerCase()]};
    },
    open: async file => {
      if (file?.kind !== 'pdf') throw new Error('That file is not in the talk');
      return addressOf(file.path);
    },
    /** Opens the page below the pane; a second tap puts it away. */
    pick: async (pane, field) => {
      if (!Number.isInteger(pane)) throw new Error('Which pane?');
      if (await close()) return {open: false};
      open = {word: randomBytes(16).toString('hex'), at: now(), field};
      await browser({op: 'open', owner: pane, url: `${BASE_URL}/chat-pick/${open.word}`, how: 'below'});
      return {open: true};
    },
    handle: async (req, res, pathname, {json}) => {
      const pdf = req.method === 'GET' && shown.get(/^\/chat-file\/([0-9a-f]{32})\/1$/.exec(pathname)?.[1]);
      if (pdf) {
        const size = (await stat(pdf).catch(() => null))?.size;
        res.writeHead(size === undefined ? 404 : 200, {'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-type': 'application/pdf', ...(size !== undefined && {'content-length': size})});
        if (size === undefined) res.end();
        else createReadStream(pdf).on('error', () => res.destroy()).pipe(res);
        return true;
      }
      if (!pathname.startsWith('/chat-pick/')) return false;
      const safe = {'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY'};
      // A browser says where a page sends from. A program that saw the address somewhere does not.
      const [, word, small] = /^\/chat-pick\/([0-9a-f]{32})(\/plus)?$/.exec(pathname) ?? [];
      if (!isOpen(word, small) || (req.method !== 'GET' && !req.headers.origin)) {
        res.writeHead(404, {...safe, 'content-type': 'text/plain'});
        res.end('This page is over. Tap + in the chat again.');
        return true;
      }
      const field = small ? fieldOf(word) : open.field;
      try {
        if (req.method === 'GET') {
          res.writeHead(200, {...safe, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src blob:"});
          res.end(dressed(await readFile(join(ROOT, 'web/chat-pick.html'), 'utf8')));
        } else if (req.method === 'PUT' && small) {
          let said = '';
          for await (const part of req) said += part;
          const [, is, turn] = /^(open)?#?(\d{1,6})?$/.exec(said) ?? [];
          ways.set(`${word}?${Number(req.url.split('?')[1]) || 0}`, {open: is === 'open', turn: Number(turn) || 0});
          moved(field);
          json(200, {});
        } else if (req.method === 'DELETE') {
          // The page is done, also when Tern does not close it.
          open = null;
          await close().catch(error => console.error(`The page for pictures: ${error.message}`));
          json(200, {});
        } else if (req.method === 'POST') {
          const place = await room();
          let size = 0;
          await pipeline(req, async function* (parts) {
            for await (const part of parts) {
              size += part.length;
              if (size > MOST_SENT) throw new Error('That is over 500 MB');
              yield part;
            }
          }, createWriteStream(place.part, {mode: 0o600})).catch(async error => {
            await rm(place.part, {force: true});
            throw error;
          });
          json(200, await takeIn(place, decodeURIComponent(req.headers['x-name'] ?? 'File'), field));
        } else json(405, {error: 'Not here'});
      } catch (error) {
        json(400, {error: error.message});
      }
      return true;
    },
  };
};
