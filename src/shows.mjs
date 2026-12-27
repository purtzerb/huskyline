import {randomBytes, timingSafeEqual} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {copyFile, mkdir, readdir, realpath, rename, rm, stat} from 'node:fs/promises';
import {basename, extname, join, sep} from 'node:path';
import {tmpdir} from 'node:os';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR, ROOT, run} from './util.mjs';

/**
 * What the lead and agents show the owner: pictures, films, PDFs and pages, each kept as a copy of its own for 30 days. The pane
 * draws a still picture of each. The whole of it is a page of this server in a block beside the pane, which Tern also brings to the
 * phone, films included. Only this Mac is served, under an address nobody can guess.
 */
const DAY = 86_400_000;
const KEEP = 30 * DAY;
const MOST_BYTES = 500 * 1024 * 1024;
const MOST_FILES = 12;
const STILL = 1200;
const ID = /^show-[0-9a-f]{8}$/;
const KINDS = {'.png': 'picture', '.jpg': 'picture', '.jpeg': 'picture', '.webp': 'picture', '.gif': 'film', '.mp4': 'film', '.mov': 'film', '.webm': 'film', '.m4v': 'film', '.pdf': 'pdf', '.html': 'page', '.htm': 'page'};
const TYPES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/mp4', '.pdf': 'application/pdf', '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8'};
const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const escaped = text => flat(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/** `folders()` are the places something may be shown from, `keep` how long it stays, and `path` where its pages are. */
export const createShows = ({folder = DATA_DIR, folders, keep = KEEP, path: base_ = '/look', now = Date.now, tool = run} = {}) => {
  const root = join(folder, 'shows');
  const metaOf = id => join(root, id, 'show.json');
  const allowed = async path => {
    const real = await realpath(path).catch(() => {
      throw new Error(`There is no file ${path}`);
    });
    const places = (await Promise.all([ROOT, tmpdir(), '/private/tmp', ...folders()].map(f => realpath(f).catch(() => null)))).filter(Boolean);
    if (!places.some(p => real.startsWith(p + sep)) || real.split(sep).some(part => part.startsWith('.') && part !== '.cache' && part !== '.omp')) throw new Error(`Only files of a project, of a task or of the temporary folder can be shown, not ${path}`);
    const {size} = await stat(real);
    if (size > MOST_BYTES) throw new Error(`${basename(path)} is larger than ${MOST_BYTES / 1024 / 1024} MB`);
    return real;
  };
  const ffmpeg = (...args) => tool('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args], {timeout: 300_000});
  const facts = async file => {
    const {streams: [stream] = [], format} = JSON.parse(await tool('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], {timeout: 60_000}));
    if (!stream?.width) throw new Error(`${basename(file)} is no picture or film`);
    return {width: stream.width, height: stream.height, seconds: Number(format?.duration) || 0};
  };
  const within = (width, height, most) => {
    const scale = Math.min(1, most.width / width, most.height / height);
    return [Math.max(2, Math.round(width * scale / 2) * 2), Math.max(2, Math.round(height * scale / 2) * 2)];
  };
  const still = async (from, to, {width, height, seconds = 0}) => {
    const [w, h] = within(width, height, {width: STILL, height: STILL * 2});
    await ffmpeg(...(seconds ? ['-ss', String(Math.min(1.5, seconds / 2))] : []), '-i', from, '-frames:v', '1', '-vf', `scale=${w}:${h}`, '-q:v', '3', '-update', '1', to);
    return {width: w, height: h};
  };
  const taken = async (given, i, dir) => {
    const {file, label} = typeof given === 'string' ? {file: given} : given ?? {};
    if (typeof file !== 'string') throw new Error('Each file is a path, or {"file":"…","label":"Before"}');
    const real = await allowed(file.replace(/^~(?=\/)/, process.env.HOME));
    const end = extname(real).toLowerCase();
    const kind = KINDS[end];
    if (!kind) throw new Error(`${basename(real)} is none of: ${Object.keys(KINDS).join(' ')}`);
    const copy = join(dir, `${i + 1}${end}`);
    const small = join(dir, `${i + 1}-still.jpg`);
    await copyFile(real, copy);
    const one = {kind, file: copy, name: basename(real), ...(label && {label: flat(label).slice(0, 60)})};
    if (kind === 'picture' || kind === 'film') {
      const size = await facts(copy);
      Object.assign(one, {still: small, ...(await still(copy, small, kind === 'film' ? size : {...size, seconds: 0}))});
      if (kind === 'film') Object.assign(one, {seconds: Math.round(size.seconds * 10) / 10});
    } else if (kind === 'pdf') {
      // Its first page. Without one it is shown by its name.
      const page = join(dir, `${i + 1}-page.png`);
      const made = await tool('/usr/bin/sips', ['-s', 'format', 'png', copy, '--out', page], {timeout: 60_000}).then(() => facts(page)).catch(() => null);
      if (made) Object.assign(one, {still: small, ...(await still(page, small, {...made, seconds: 0}))});
    }
    return one;
  };
  const all = async () => {
    const ids = (await readdir(root).catch(() => [])).filter(id => ID.test(id));
    return (await Promise.all(ids.map(id => readJsonFile(metaOf(id), null).catch(() => null)))).filter(Boolean).sort((a, b) => b.at - a.at);
  };
  const clean = async () => {
    for (const id of (await readdir(root).catch(() => [])).filter(n => ID.test(n) || n.startsWith('.making-'))) {
      const at = (await readJsonFile(metaOf(id), null).catch(() => null))?.at ?? (await stat(join(root, id)).catch(() => null))?.mtimeMs;
      if (at !== undefined && now() - at > (id.startsWith('.') ? DAY : keep)) await rm(join(root, id), {recursive: true, force: true});
    }
  };
  const change = async (id, work) => {
    if (!ID.test(id ?? '')) throw new Error('There is no such thing to look at');
    const show = await readJsonFile(metaOf(id), null);
    if (!show) throw new Error('This was kept for 30 days and is gone');
    await writePrivate(metaOf(id), work(show));
  };
  const address = show => `${base_}/${show.id}/${show.word}`;

  return {
    root,
    clean,
    /** Copies the files and makes what the phone needs of them. */
    show: async ({file, files, title, request, project, private: isPrivate = false, by} = {}) => {
      const list = files ?? (file === undefined ? [] : [file]);
      if (!Array.isArray(list) || !list.length || list.length > MOST_FILES) throw new Error(`Give "file", or "files" with up to ${MOST_FILES}`);
      if (!flat(title)) throw new Error('Say in "title" what it shows, in a few plain words');
      const id = `show-${randomBytes(4).toString('hex')}`;
      const making = join(root, `.making-${id}`);
      await mkdir(making, {recursive: true, mode: 0o700});
      try {
        const made = [];
        for (const [i, one] of list.entries()) made.push(await taken(one, i, making));
        const settled = JSON.parse(JSON.stringify(made).replaceAll(JSON.stringify(making).slice(1, -1), JSON.stringify(join(root, id)).slice(1, -1)));
        await writePrivate(join(making, 'show.json'), {id, word: randomBytes(16).toString('hex'), title: flat(title).slice(0, 90), at: now(), ...(request && {request}), ...(project && {project}), ...(isPrivate && {private: true}), ...(by && {by}), files: settled});
        await rename(making, join(root, id));
      } catch (error) {
        await rm(making, {recursive: true, force: true});
        throw error;
      }
      await clean();
      return {id, title: flat(title), say: `Tell them in one short line: it stands under "Look" on Today${request ? ' and at the request' : ''}, as “${flat(title)}”.`};
    },
    /** For the owner's own pane: the newest first, with the paths it draws them from. */
    list: async () => ({shows: (await all()).filter(s => now() - s.at <= keep).map(({word: _, ...s}) => s)}),
    /**
     * One tap opens it beside the pane, a second closes it. There is one such block: what is tapped next takes its place. `browser`
     * does one step with Tern's browser blocks and gives back its answer.
     */
    toggle: async ({id, pane}, browser, base) => {
      if (!Number.isInteger(pane)) throw new Error('Which pane?');
      const show = ID.test(id ?? '') ? await readJsonFile(metaOf(id), null) : null;
      if (!show) throw new Error('This was kept for 30 days and is gone');
      const url = `${base}${address(show)}`;
      const {blocks = []} = await browser({op: 'blocks'});
      const there = blocks.find(b => ['/look/', `${base_}/`].some(p => b.url?.startsWith(base + p)));
      const open = there?.url !== url;
      if (!open) await browser({op: 'close', block: there.block});
      else {
        if (there) await browser({op: 'close', block: there.block});
        await browser({op: 'open', owner: pane, url, how: 'below'});
      }
      if (open) await change(id, s => ({...s, seenAt: s.seenAt ?? now()}));
      return {open};
    },
    /** `/look/<id>/<word>` and its files. Whoever does not know the word learns not even that there is one. */
    handle: async (req, res, pathname) => {
      if (!pathname.startsWith(`${base_}/`)) return false;
      const [, id, word, part] = pathname.slice(base_.length).match(/^\/(show-[0-9a-f]{8})\/([0-9a-f]{32})(?:\/(\d{1,2}))?$/) ?? [];
      const none = () => {
        res.writeHead(404, {'content-type': 'text/plain', 'cache-control': 'no-store'});
        res.end('Not found');
        return true;
      };
      if (!id || !['GET', 'HEAD'].includes(req.method)) return none();
      const show = await readJsonFile(metaOf(id), null);
      if (!show || !timingSafeEqual(Buffer.from(show.word), Buffer.from(word)) || now() - show.at > keep) return none();
      const safe = {'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY'};
      if (part === undefined) {
        const items = show.files.map((f, i) => {
          const at = `${address(show)}/${i + 1}`;
          const shown = f.kind === 'film' && extname(f.file) !== '.gif' ? `<video src="${at}" controls muted playsinline preload="metadata"></video>` : f.kind === 'picture' || f.kind === 'film' ? `<img src="${at}" alt="">` : `<p><a href="${at}">${escaped(f.name)}</a></p>`;
          return `<figure>${f.label ? `<figcaption>${escaped(f.label)}</figcaption>` : ''}${shown}</figure>`;
        });
        res.writeHead(200, {...safe, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'"});
        res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escaped(show.title)}</title><style>:root{color-scheme:light dark}body{font:16px system-ui;margin:16px;max-width:1100px}figure{margin:0 0 24px}img,video{max-width:100%;max-height:85vh;border-radius:8px}</style><h1>${escaped(show.title)}</h1>${items.join('')}`);
        return true;
      }
      const one = show.files[Number(part) - 1];
      if (!one) return none();
      const size = (await stat(one.file).catch(() => null))?.size;
      if (size === undefined) return none();
      const headers = {...safe, 'content-type': TYPES[extname(one.file)], 'accept-ranges': 'bytes', ...(one.kind === 'page' && {'content-security-policy': "sandbox allow-scripts; default-src 'unsafe-inline' data: blob:"})};
      const [, from, to] = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/) ?? [];
      const ranged = from || to;
      const start = ranged ? (from ? Number(from) : Math.max(0, size - Number(to))) : 0;
      const end = ranged && from && to ? Math.min(Number(to), size - 1) : size - 1;
      if (ranged && (start > end || start >= size)) {
        res.writeHead(416, {...headers, 'content-range': `bytes */${size}`});
        res.end();
        return true;
      }
      res.writeHead(ranged ? 206 : 200, {...headers, 'content-length': end - start + 1, ...(ranged && {'content-range': `bytes ${start}-${end}/${size}`})});
      if (req.method === 'HEAD') res.end();
      else createReadStream(one.file, {start, end}).on('error', () => res.destroy()).pipe(res);
      return true;
    },
  };
};
