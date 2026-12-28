import {randomBytes, timingSafeEqual} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {copyFile, open, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile} from 'node:fs/promises';
import {basename, extname, join, sep} from 'node:path';
import {tmpdir} from 'node:os';
import {answered, asksOf, awake, drawn, goes, standOf, takenBack, touchedAt, waitsIn} from './asks.mjs';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR, OWNER, realPlaces, ROOT, run} from './util.mjs';

/**
 * What the lead and agents show the owner: pictures, films, sound, PDFs, models, texts and pages, each kept as a copy of its own for
 * 30 days. The pane draws a still picture of each and opens the whole of it over itself (panes/sheet.luau), most of it from the file.
 * Only an HTML page comes from this server, under an address nobody can guess and only to this Mac; Tern brings it to the phone. It
 * runs in a frame that reaches nothing. What is chosen in it is only offered: the pane puts it in the field below, and the owner sends it.
 */
const DAY = 86_400_000;
const KEEP = 30 * DAY;
/** How long what asks nothing stands on Decide when nobody says anything to it. One just opened stays a little, however old: they come back from it. */
const OPENED_FOR = 2 * DAY;
const UNOPENED_FOR = 7 * DAY;
const JUST_OPENED = 60 * 60_000;
const MOST_BYTES = 500 * 1024 * 1024;
const MOST_FILES = 12;
const STILL = 1200;
/** Of a larger picture: enough for a phone's screen, and to look closer, without the megabytes of the whole. */
const LARGE = 2000;
/** Tern copies a whole film to the phone before it plays, and an iPhone plays neither webm nor every mov. */
const LIGHT_FILM = 6 * 1024 * 1024;
const MOST_TEXT = 1024 * 1024;
const MOST_ROWS = 300;
const MOST_COLUMNS = 30;
/** So much of a text is drawn: a phone gets all of it at once. */
const MOST_DRAWN = 200_000;
const MOST_OFFER = 200;
/** A page has its pictures inside. */
const MOST_PAGE = 1024 * 1024;
const MOST_PAGE_PICTURES = 15 * 1024 * 1024;
/** All that is shown together; what was shown first goes first. */
const MOST_ALL = 5 * 1024 * 1024 * 1024;
/** How long a page may take to load after the frame around it. */
const FRAME_WAITS = 60_000;
const ID = /^show-[0-9a-f]{8}$/;
/** What the sheet of the pane can show, by the end of a name. */
export const KINDS = {'.png': 'picture', '.jpg': 'picture', '.jpeg': 'picture', '.webp': 'picture', '.gif': 'film', '.mp4': 'film', '.mov': 'film', '.webm': 'film', '.m4v': 'film', '.pdf': 'pdf', '.html': 'page', '.htm': 'page', '.svg': 'picture', '.mp3': 'sound', '.m4a': 'sound', '.wav': 'sound', '.aac': 'sound', '.stl': 'model', '.obj': 'model', '.glb': 'model', '.3mf': 'model', '.md': 'text', '.txt': 'text', '.log': 'text', '.csv': 'text', '.tsv': 'text', '.json': 'text', '.diff': 'text', '.patch': 'text'};
const TYPES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/mp4', '.pdf': 'application/pdf', '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.aac': 'audio/aac'};
const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const escaped = text => flat(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/** The rows of a table of text, as far as they are drawn, and how many more there are. A quoted cell may hold the separator, quotes and lines. */
const rowsOf = (text, between) => {
  const rows = [];
  let row = [], cell = '', quoted = false, more = 0;
  const end = () => {
    row.push(cell);
    cell = '';
  };
  const next = () => {
    end();
    if (row.some(Boolean)) rows.length <= MOST_ROWS ? rows.push(row) : more++;
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === between) end();
    else if (c === '\n') next();
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) next();
  return {rows, more};
};
/** As Markdown, which the pane draws. */
const table = (text, between) => {
  const {rows: [head = [], ...rest], more} = rowsOf(text, between);
  const width = Math.min(MOST_COLUMNS, Math.max(1, head.length, ...rest.map(r => r.length)));
  const line = cells => `| ${Array.from({length: width}, (_, i) => flat(cells[i]).slice(0, 300).replace(/[\\|<>[\]*_`~]/g, '\\$&')).join(' | ')} |`;
  return [line(head), `|${' --- |'.repeat(width)}`, ...rest.map(line), ...(more ? ['', `${more} more rows are not shown.`] : [])].join('\n');
};
const LANGUAGE = {'.json': 'json', '.diff': 'diff', '.patch': 'diff'};
const asMarkdown = (whole, end) => {
  if (end === '.csv' || end === '.tsv') return table(whole, end === '.csv' ? ',' : '\t');
  const text = whole.slice(0, MOST_DRAWN);
  const cut = whole.length > MOST_DRAWN ? `\n\nThe rest of it, ${Math.round((whole.length - MOST_DRAWN) / 1000)} thousand characters, is not shown.` : '';
  if (end === '.md') return text + cut;
  let longest = 0;
  for (const [run] of text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  if (longest > 100) throw new Error('This text cannot be drawn: it has more than 100 ` in a row');
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${LANGUAGE[end] ?? ''}\n${text}\n${fence}${cut}`;
};

const given = name => readFile(join(ROOT, 'web', name), 'utf8');

/** `folders()` are the places something may be shown from, `keep` how long it stays, unless `stays()` has its "show:…" in it, and `path` where its pages are. With `mustAsk` each says what it asks of them (asks.mjs). `decided()` gives the "show:…" something was
 * decided about in its talk, with the time of the last decision.
 */
export const createShows = ({folder = DATA_DIR, folders, keep = KEEP, path: base_ = '/look', stays = async () => new Set(), decided = () => new Map(), mostAll = MOST_ALL, mustAsk = false, now = Date.now, tool = run} = {}) => {
  const root = join(folder, 'shows');
  const metaOf = id => join(root, id, 'show.json');
  const allowed = async path => {
    const real = await realpath(path).catch(() => {
      throw new Error(`There is no file ${path}`);
    });
    const places = await realPlaces([ROOT, tmpdir(), '/private/tmp', ...folders()]);
    if (!places.some(p => real.startsWith(p + sep)) || real.split(sep).some(part => part.startsWith('.') && part !== '.cache' && part !== '.omp')) throw new Error(`Only files of a project, of a task or of the temporary folder can be shown, not ${path}`);
    const {size} = await stat(real);
    if (size > MOST_BYTES) throw new Error(`${basename(path)} is larger than ${MOST_BYTES / 1024 / 1024} MB`);
    return real;
  };
  /** What each show's page offers just now, and which frames may load their page: both only as long as this server runs. */
  const offers = new Map();
  /** How often the page that is open took a step: {part, n}, see shown-frame.html. */
  const turns = new Map();
  const frames = new Map();
  const ffmpeg = (...args) => tool('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args], {timeout: 300_000});
  /** Read as what it is by its first bytes, and as nothing else: a playlist under the name of a film would make ffmpeg open other files. */
  const input = async file => {
    const handle = await open(file);
    const {buffer} = await handle.read(Buffer.alloc(16), 0, 16, 0).finally(() => handle.close());
    const [head, box] = [buffer.toString('latin1'), buffer.toString('latin1', 4, 8)];
    const as = head.startsWith('\x89PNG') ? 'png_pipe' : head.startsWith('\xff\xd8\xff') ? 'jpeg_pipe' : head.startsWith('GIF8') ? 'gif' : head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP' ? 'webp_pipe' : head.startsWith('\x1a\x45\xdf\xa3') ? 'matroska' : ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(box) ? 'mov' : null;
    if (!as) throw new Error(`${basename(file)} is no picture or film`);
    return ['-protocol_whitelist', 'file', '-f', as, '-i', file];
  };
  const facts = async file => {
    const {streams: [stream] = [], format} = JSON.parse(await tool('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', ...(await input(file))], {timeout: 60_000}));
    if (!stream?.width) throw new Error(`${basename(file)} is no picture or film`);
    return {width: stream.width, height: stream.height, seconds: Number(format?.duration) || 0};
  };
  const within = (width, height, most) => {
    const scale = Math.min(1, most.width / width, most.height / height);
    return [Math.max(2, Math.round(width * scale / 2) * 2), Math.max(2, Math.round(height * scale / 2) * 2)];
  };
  const still = async (from, to, {width, height, seconds = 0}, most = STILL) => {
    const [w, h] = within(width, height, {width: most, height: most * 2});
    await ffmpeg(...(seconds ? ['-ss', String(Math.min(1.5, seconds / 2))] : []), ...(await input(from)), '-frames:v', '1',
      // What is see-through stands on white, not on black.
      '-filter_complex', `[0:v]scale=${w}:${h},format=rgba[own];color=white:s=${w}x${h}[under];[under][own]overlay=shortest=1`, '-q:v', '3', '-update', '1', to);
    return {width: w, height: h};
  };
  /** The files of a folder stand for it, in the order of their names. */
  const inFolders = async list => {
    const all = [];
    for (const one of list) {
      const path = (typeof one === 'string' ? one : one?.file)?.replace?.(/^~(?=\/)/, process.env.HOME);
      if (path && (await stat(path).catch(() => null))?.isDirectory()) {
        await allowed(path);
        const names = (await readdir(path)).filter(n => !n.startsWith('.') && KINDS[extname(n).toLowerCase()]).sort((a, b) => a.localeCompare(b, 'en', {numeric: true}));
        if (!names.length) throw new Error(`Nothing in ${path} can be shown`);
        all.push(...names.map(n => ({file: join(path, n), label: basename(n, extname(n))})));
      } else all.push(one);
    }
    return all;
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
    if (kind === 'text') {
      if ((await stat(copy)).size > MOST_TEXT) throw new Error(`${basename(real)} is too long to read here: keep it under 1 MB`);
      Object.assign(one, {text: join(dir, `${i + 1}-text.md`)});
      await writeFile(one.text, asMarkdown(await readFile(copy, 'utf8'), end), {mode: 0o600});
    } else if (kind === 'page') {
      const own = await readFile(copy, 'latin1');
      if (own.length > (/data:(?:image|video|audio|font)\//.test(own) ? MOST_PAGE_PICTURES : MOST_PAGE)) throw new Error(`${basename(real)} is too large for a page: 1 MB, or 15 MB with its pictures inside`);
    } else if ((kind === 'picture' && end !== '.svg') || kind === 'film') {
      const size = await facts(copy);
      Object.assign(one, {still: small, ...(await still(copy, small, kind === 'film' ? size : {...size, seconds: 0}))});
      if (kind === 'film') {
        Object.assign(one, {seconds: Math.round(size.seconds * 10) / 10});
        if (end !== '.gif' && (!['.mp4', '.m4v'].includes(end) || (await stat(copy)).size > LIGHT_FILM)) {
          const light = join(dir, `${i + 1}-light.mp4`);
          const [w, h] = within(size.width, size.height, {width: 1280, height: 1280});
          await ffmpeg(...(await input(copy)), '-vf', `scale=${w}:${h},fps='min(30,source_fps)'`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', light);
          Object.assign(one, {light});
        }
      }
      else if (Math.max(size.width, size.height / 2) > STILL) {
        const large = join(dir, `${i + 1}-large.jpg`);
        await still(copy, large, {...size, seconds: 0}, LARGE);
        Object.assign(one, {large});
      }
    } else if (kind === 'pdf') {
      // Its first page. Without one it is shown by its name.
      const page = join(dir, `${i + 1}-page.png`);
      const made = await tool('/usr/bin/sips', ['-s', 'format', 'png', copy, '--out', page], {timeout: 60_000}).then(() => facts(page)).catch(() => null);
      if (made) Object.assign(one, {still: small, ...(await still(page, small, {...made, seconds: 0}))});
      await rm(page, {force: true});
    }
    return one;
  };
  const all = async () => {
    const ids = (await readdir(root).catch(() => [])).filter(id => ID.test(id));
    return (await Promise.all(ids.map(id => readJsonFile(metaOf(id), null).catch(() => null)))).filter(Boolean).sort((a, b) => b.at - a.at);
  };
  /** The files of a folder, together. */
  const weight = async dir => (await Promise.all((await readdir(dir).catch(() => [])).map(n => stat(join(dir, n)).then(f => f.size, () => 0)))).reduce((a, b) => a + b, 0);
  /** It still asks them something, or comes back to ask: then it is never too old. */
  const waits = show => !show.replacedBy && ['asks', 'held'].includes(standOf(show, now())?.state);
  const clean = async () => {
    const held = await stays();
    const left = [];
    for (const id of (await readdir(root).catch(() => [])).filter(n => ID.test(n) || n.startsWith('.making-'))) {
      const show = await readJsonFile(metaOf(id), null).catch(() => null);
      const at = show ? touchedAt(show) : (await stat(join(root, id)).catch(() => null))?.mtimeMs;
      if (at === undefined || held.has(`show:${id}`) || (show && waits(show))) continue;
      if (now() - at > (id.startsWith('.') ? DAY : keep)) await rm(join(root, id), {recursive: true, force: true});
      else if (!id.startsWith('.')) left.push({id, at});
    }
    // What stays as long as something else does is not old before that.
    if (keep === Infinity) return;
    let all = 0;
    for (const {id} of left.sort((a, b) => b.at - a.at)) {
      all += await weight(join(root, id));
      if (all > mostAll && id !== left[0].id) await rm(join(root, id), {recursive: true, force: true});
    }
  };
  let last = Promise.resolve();
  /** One change after another: opening it and a tap on it may come at once. */
  const change = (id, work) => {
    const done = last.then(async () => {
      if (!ID.test(id ?? '')) throw new Error('There is no such thing to look at');
      const show = await readJsonFile(metaOf(id), null);
      if (!show) throw new Error('This was kept for 30 days and is gone');
      await writePrivate(metaOf(id), work(show));
    });
    last = done.catch(() => {});
    return done;
  };
  const opened = s => (s.seenAt ? s : {...s, seenAt: now(), openedAt: now()});
  /** Why it waits on Decide no more, or undefined while it does. */
  const goneFrom = (s, settled) => {
    if (s.replacedBy) return 'newer';
    const stand = standOf(s, now());
    if (stand) {
      // Lines of a review are answered one by one, never by a word about all of it.
      if (!s.parts && stand.state !== 'answered' && settled.get(`show:${s.id}`) >= touchedAt(s)) return 'decided';
      return stand.state === 'asks' ? undefined : stand.state;
    }
    if (s.away) return s.away.how;
    if (settled.has(`show:${s.id}`)) return 'decided';
    // Opened when that alone took it away. What they saw then does not come back.
    if (s.seenAt && !s.openedAt) return 'opened';
    if (s.seenAt) return now() - s.at > OPENED_FOR && now() - s.seenAt > JUST_OPENED ? 'opened' : undefined;
    return now() - s.at > UNOPENED_FOR ? 'unopened' : undefined;
  };
  const idsIn = given => [given ?? []].flat().map(r => String(r).replace(/^show:/, ''));
  /** Older ones make way for this one. */
  const makeWay = async (id, older) => {
    for (const old of older) if (old !== id) await change(old, s => ({...s, replacedBy: id}));
  };
  const asking = async ids => (await Promise.all(ids.map(id => readJsonFile(metaOf(id), null)))).filter(s => s && waits(s));
  /** What they have not answered yet does not go with an older version when the newer one asks nothing. */
  const mayGo = async (asks, ids) => {
    const [open] = asks ? [] : await asking(ids);
    if (open) throw new Error(`“${open.title}” (${open.id}) still waits for an answer. Give the newer one its question, "ask" and "go" or "parts", or say why it needs no answer any more: '{"id":"${open.id}","settled":"…"}'`);
  };
  const mustBe = async ids => {
    for (const id of ids) if (!ID.test(id) || !(await readJsonFile(metaOf(id), null))) throw new Error(`There is no ${id} to replace`);
  };
  const address = show => `${base_}/${show.id}/${show.word}`;

  return {
    root,
    clean,
    /**
     * Copies the files and makes what the phone needs of them. It takes the place of those in `replaces`, and of an older one made of
     * the same path for the same request, unless that still asks them something else. With the `id` of one that is there it only takes that place.
     */
    show: async ({id: known, file, files, title, request, project, private: isPrivate = false, by, replaces, settled: over, ask, go, parts, choose, nothing} = {}) => {
      const older = idsIn(replaces);
      const given = {ask, go, parts, choose, nothing};
      const says = Object.values(given).some(v => v !== undefined);
      await mustBe(older);
      if (known !== undefined && over !== undefined) {
        const [id] = idsIn(known);
        const why = flat(over);
        if (why.length < 8 || why.length > 200) throw new Error(`Say in "settled" why it needs no answer any more, in a sentence ${OWNER} can read`);
        await mustBe([id]);
        await change(id, s => {
          if (!waits(s)) throw new Error('It waits for no answer');
          return {...s, settled: {why, at: now()}};
        });
        return {id, settled: why};
      }
      if (known !== undefined) {
        const [id] = idsIn(known);
        if (!(older.length || says) || file !== undefined || files !== undefined) throw new Error('With "id" give only "replaces", the older ones whose place it takes, or what it asks: "ask" and "go", "parts", "choose" or "nothing"');
        await mustBe([id]);
        const asks = says ? asksOf(given) : null;
        const known_ = await readJsonFile(metaOf(id), null);
        if (known_.replacedBy) throw new Error(`There is a newer one, ${known_.replacedBy}: say it of that`);
        await mayGo(asks ? asks.ask : waits(known_), older);
        if (asks && !asks.ask) await mayGo(false, [id]);
        if (asks) {
          if (known_.answers && Object.keys(known_.answers).length) throw new Error(`${OWNER} has answered it already. Show what is new as something new`);
          await change(id, ({ask: _, go: __, parts: ___, choose: ____, nothing: _____, settled: ______, ...s}) => ({...s, ...asks, askedAt: now()}));
        }
        await makeWay(id, older);
        return {id, ...(older.length && {replaced: older}), ...(asks && {asks: asks.ask ?? 'nothing'})};
      }
      const asked = files ?? (file === undefined ? [] : [file]);
      const list = Array.isArray(asked) ? await inFolders(asked) : [];
      const from = JSON.stringify((await Promise.all((Array.isArray(asked) ? asked : []).map(one => realpath(String(typeof one === 'string' ? one : one?.file).replace(/^~(?=\/)/, process.env.HOME)).catch(() => null)))).sort());
      if (!list.length || list.length > MOST_FILES) throw new Error(`Give "file", or "files" with up to ${MOST_FILES}`);
      if (!flat(title)) throw new Error('Say in "title" what it shows, in a few plain words');
      const asks = mustAsk || says ? asksOf(given) : {};
      await mayGo(asks.ask, older);
      const id = `show-${randomBytes(4).toString('hex')}`;
      const making = join(root, `.making-${id}`);
      await mkdir(making, {recursive: true, mode: 0o700});
      try {
        const made = [];
        for (const [i, one] of list.entries()) made.push(await taken(one, i, making));
        for (const {text, name} of asks.nothing ? made : []) {
          const said = text && waitsIn(await readFile(text, 'utf8'));
          if (said) throw new Error(`${name} says “${said}”, so it asks something. Give "ask", "go" and "parts"`);
        }
        const settled = JSON.parse(JSON.stringify(made).replaceAll(JSON.stringify(making).slice(1, -1), JSON.stringify(join(root, id)).slice(1, -1)));
        await writePrivate(join(making, 'show.json'), {id, word: randomBytes(16).toString('hex'), title: flat(title).slice(0, 90), at: now(), ...(request && {request}), ...(project && {project}), ...(isPrivate && {private: true}), ...(by && {by}), from, ...asks, files: settled});
        await rename(making, join(root, id));
      } catch (error) {
        await rm(making, {recursive: true, force: true});
        throw error;
      }
      const same = (await all()).filter(s => s.id !== id && !s.replacedBy && s.from === from && s.request === request && (request || s.by === by) && (!waits(s) || (!s.parts && s.ask === asks.ask))).map(s => s.id);
      await makeWay(id, [...new Set([...older, ...same])]);
      await clean();
      return {id, title: flat(title), ...((older.length || same.length) && {replaced: [...new Set([...older, ...same])]}), say: `Tell them in one short line: it stands on Decide${asks.ask ? '' : ', under “Only to look at”'}${request ? ', and at the request' : ''}, as “${asks.ask ?? flat(title)}”.`};
    },
    /** For the owner's own pane: the newest first, with the paths it draws them from. `gone` says why one waits there no more, `stand` how it is with what it asks. */
    list: async () => {
      const [list, held] = await Promise.all([all(), stays()]);
      const settled = decided();
      return {shows: list.filter(s => now() - touchedAt(s) <= keep || held.has(`show:${s.id}`) || waits(s)).map(({word: _, from: __, ...one}) => {
        const [gone, s] = [goneFrom(one, settled), drawn(one, now())];
        return gone ? {...s, gone} : s;
      })};
    },
    /** Their tap: `good` is what they think of it, `away` only clears the page. */
    judge: async ({id, how}) => {
      if (!['good', 'away'].includes(how)) throw new Error('That is "good" or "away"');
      return change(id, ({away, ...s}) => ({...s, away: {how, at: now(), ...(away && {before: {how: away.how, at: away.at}})}}));
    },
    /** Takes that back: it is as it was before the tap. */
    back: ({id}) => change(id, ({away, ...s}) => ({...s, ...(away?.before && {away: away.before})})),
    /** Their answer to what it asks, or to some of its lines, and the way back. What follows from it is done with `follow`. */
    answer: async ({id, parts, how, until, message, turn, quiet}) => {
      await change(id, s => opened(answered(s, {parts, how, until, message, turn, quiet}, now())));
    },
    unanswer: ({id, message}) => change(id, s => takenBack(s, message)),
    wake: ({id}) => change(id, s => awake(s, now())),
    turnOf: async id => (await readJsonFile(metaOf(id), null))?.turn ?? 0,
    /**
     * Does what their taps on one of them still owe, in order, and once: `work({show, goes, owed})` puts their Go in Work and tells the lead, and may be
     * asked for the same again when it was cut off. Without an id all that is owed, as after a start.
     */
    follow: async (id, work) => {
      for (const show of id ? [await readJsonFile(metaOf(id), null)] : await all()) {
        if (!show?.owed?.length) continue;
        await work({show, goes: goes(show), owed: show.owed});
        await change(show.id, ({owed = [], ...s}) => {
          const left = owed.filter(o => !show.owed.some(done => done.n === o.n));
          return {...s, ...(left.length && {owed: left})};
        });
      }
    },
    /** Those that went unopened between two moments, for one line in the morning. */
    unopened: async (since, until) => {
      const settled = decided();
      return (await all()).filter(s => goneFrom(s, settled) === 'unopened' && s.at + UNOPENED_FOR > since && s.at + UNOPENED_FOR <= until).map(({id, title, at, request}) => ({id, title, at, request}));
    },
    /** What is chosen on its page just now. These are the page's words, until the owner sends them. */
    offer: async ({id}) => {
      if (!ID.test(id ?? '')) throw new Error('There is no such thing to look at');
      return {text: offers.get(id) ?? '', ...(turns.has(id) && {turn: turns.get(id)})};
    },
    /** What the lead needs to know about one of them the owner speaks of. */
    named: async id => {
      const show = ID.test(id ?? '') ? await readJsonFile(metaOf(id), null) : null;
      if (!show) throw new Error('This was kept for 30 days and is gone');
      return {id, title: show.title, ...(show.request && {request: show.request}), ...(show.project && {project: show.project})};
    },
    /** The owner opened it. `at` is where its pages are. */
    look: async ({id}, base) => {
      let at;
      offers.delete(id);
      turns.delete(id);
      await change(id, s => {
        at = `${base}${address(s)}`;
        return opened(s);
      });
      return {at};
    },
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
      if (open) await change(id, opened);
      return {open};
    },
    /** `/look/<id>/<word>` and its files. Whoever does not know the word learns not even that there is one. */
    handle: async (req, res, pathname, {readBody} = {}) => {
      if (!pathname.startsWith(`${base_}/`)) return false;
      const [, id, word, part, of] = pathname.slice(base_.length).match(/^\/(show-[0-9a-f]{8})\/([0-9a-f]{32})(?:\/(\d{1,2})(\/page|\/offer)?)?$/) ?? [];
      const none = () => {
        res.writeHead(404, {'content-type': 'text/plain', 'cache-control': 'no-store'});
        res.end('Not found');
        return true;
      };
      if (!id || !(of === '/offer' ? ['POST'] : ['GET', 'HEAD']).includes(req.method)) return none();
      const show = await readJsonFile(metaOf(id), null);
      if (!show || !timingSafeEqual(Buffer.from(show.word), Buffer.from(word)) || (now() - touchedAt(show) > keep && !waits(show) && !(await stays()).has(`show:${id}`))) return none();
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
      if (!one || (of && one.kind !== 'page')) return none();
      if (of === '/offer') {
        if (req.headers['content-type'] !== 'application/json') return none();
        const {text, turn} = await readBody(req);
        if (Number.isInteger(turn)) turns.set(id, {part: Number(part), n: turn});
        else offers.set(id, flat(text).slice(0, MOST_OFFER));
        res.writeHead(204, safe);
        res.end();
        return true;
      }
      if (of) {
        const [nonce, pass] = [randomBytes(16).toString('base64'), randomBytes(16).toString('hex')];
        for (const [old, until] of frames) if (until < now()) frames.delete(old);
        frames.set(pass, now() + FRAME_WAITS);
        turns.delete(id);
        const at = `${address(show)}/${part}`;
        const filled = {title: escaped(one.label ?? show.title), nonce, src: `${at}?${pass}`, offer: `${at}/offer`};
        const here = `http://${req.headers.host}${at}`;
        res.writeHead(200, {...safe, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; frame-src ${here}; connect-src ${here}/offer; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'none'; base-uri 'none'`});
        res.end((await given('shown-frame.html')).replace(/\{(title|nonce|src|offer)\}/g, (_, name) => filled[name]));
        return true;
      }
      if (one.kind === 'page') {
        // Only inside its frame, which it cannot leave: each frame may load it once. On its own it could go anywhere, with this address.
        const pass = req.url.split('?')[1];
        const until = frames.get(pass);
        frames.delete(pass);
        if (!(until >= now())) {
          res.writeHead(302, {...safe, location: `${address(show)}/${part}/page`});
          res.end();
          return true;
        }
        // A part of a page is enough: it gets the look and the few things a page can do.
        const [own, style, script] = await Promise.all([readFile(one.file, 'utf8').catch(() => null), given('shown-page.css'), given('shown-page.js')]);
        if (own === null) return none();
        const whole = /<html[\s>]|<!doctype/i.test(own);
        const help = `<script>${script}</script>`;
        res.writeHead(200, {...safe, 'x-frame-options': 'SAMEORIGIN', 'content-type': TYPES['.html'], 'content-security-policy': "sandbox allow-scripts; default-src 'unsafe-inline' data: blob:; frame-ancestors 'self'; form-action 'none'; base-uri 'none'"});
        res.end(whole ? own.replace(/<head[^>]*>|<html[^>]*>|<!doctype[^>]*>/i, found => (/^<!/.test(found) && /<html[\s>]/i.test(own) ? found : `${found}${help}`)) : `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${style}</style>${help}</head><body>${own}</body></html>`);
        return true;
      }
      const size = (await stat(one.file).catch(() => null))?.size;
      if (size === undefined) return none();
      const headers = {...safe, 'content-type': TYPES[extname(one.file)], 'accept-ranges': 'bytes', ...(extname(one.file) === '.svg' && {'content-security-policy': "sandbox; default-src 'unsafe-inline' data:"})};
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
