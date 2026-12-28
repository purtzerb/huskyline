import {PHONE as THEIR_PHONE, withPhone} from './phone.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer as createHttp, request} from 'node:http';
import {connect, createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {git, HOME, ROOT} from '../../src/util.mjs';

/** The program itself, for a Tern of the test's own: with a socket, settings and a home folder that are made up. */
const TERN = process.env.HUSKYLINE_TEST_TERN ?? join(existsSync('/Applications/Tern.app') || !existsSync(join(HOME, 'Applications/Tern.app')) ? '/' : HOME, 'Applications/Tern.app/Contents/MacOS/tern');

export const noTern = existsSync(TERN) ? false : 'Tern is not installed';

const PHONE = ['phone', 'home-indicator 34'];
const freePort = () => new Promise(done => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(() => done(port));
  });
});

/**
 * Huskyline's plugin in a Tern that draws to no screen, with a server, data and settings of its own. Nothing of it
 * reaches the owner's Tern, chats or list. `config` is what `config.json` holds; `prepare(dir)` runs before the server.
 * `more(dir)` is further environment of the server, and `load` are modules it starts with, to put something made up in place of a program.
 * With `theirs` every tap comes from Kim's own phone, as Tern would say: this Tern has no daemon and names nobody.
 * `real` is only for pictures: a copy of Kim's own data, read by a server that can change nothing outside of it.
 */
export const openTern = async (t, {phone = false, width = 390, text, size = [1280, 860], config = {me: {name: 'Kim'}, areas: []}, prepare, plugin = join(ROOT, 'tern'), real, more = {}, load = [], faults = false, theirs = false} = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'wbp-'));
  for (const folder of ['home', 'config', 'fix/tern', 'fix/tern-plugins/fixtures', 'shots']) mkdirSync(join(dir, folder), {recursive: true});
  // Tern 1.0.1 loads no plugin of ours without a window, except from where its own test plugins would be.
  for (const [name, folder] of [['huskyline', plugin], ['faker', join(ROOT, 'test/fixtures/faker')]]) writeFileSync(join(dir, `fix/tern-plugins/fixtures/${name}.path`), `${folder}\n`);
  const known = theirs ? await withPhone(t) : null;
  writeFileSync(join(dir, 'config.json'), JSON.stringify({me: {name: 'Kim'}, yesOnPage: 'counts', ...(known && {phones: known.phones}), ...(typeof config === 'function' ? config(dir) : config)}));
  writeFileSync(join(dir, 'last-tidy.json'), JSON.stringify({at: Date.now()}));
  await prepare?.(dir);
  const port = await freePort();
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('TERN'))),
    HOME: join(dir, 'home'), HUSKYLINE_PORT: String(port), HUSKYLINE_TAPPER: process.execPath, HUSKYLINE_DATA: dir, HUSKYLINE_CONFIG: join(dir, 'config.json'), HUSKYLINE_TASKS: join(dir, 'tasks'), HUSKYLINE_TERN: '/usr/bin/false',
    // Asked for the plans they would unpack 140 MB into the home folder, often only after the test took it away.
    HUSKYLINE_OMP: '/usr/bin/false', HUSKYLINE_AGY: '/usr/bin/false', FAKED: join(dir, 'faked'),
  };
  const started = [];
  /** Ends them, and waits until they are gone: what still runs writes into the folder that is about to go. */
  const endAll = () => Promise.all(started.map(child => child.exitCode !== null || child.signalCode !== null || new Promise(done => {
    child.once('exit', done).once('error', done);
    child.kill('SIGKILL');
  })));
  const own = {...env, ...known?.env, ...(typeof more === 'function' ? more(dir) : more)};
  const guard = load.flatMap(file => ['--import', file]);
  if (real) {
    env.HUSKYLINE_DATA = join(dir, 'data');
    // A clone, which takes no room; the folder is readable by him alone and goes when the picture is made, or could not be.
    t.after(async () => {
      await endAll();
      rmSync(dir, {recursive: true, force: true, maxRetries: 20, retryDelay: 100});
    });
    try {
      execFileSync('/bin/cp', ['-cR', real, env.HUSKYLINE_DATA], {stdio: 'ignore'});
    } catch {
      // A lock or a half-written file that went away while it was copied. All else is there.
    }
    writeFileSync(join(env.HUSKYLINE_DATA, 'last-tidy.json'), JSON.stringify({at: Date.now()}));
    const main = join((await git(ROOT, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim(), '..');
    // The pane reads the owner's name for all of this from the settings, and nothing else.
    writeFileSync(join(dir, 'config.json'), JSON.stringify({appName: JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8')).appName}));
    Object.assign(own, env, {HOME: process.env.HOME, HUSKYLINE_OMP: undefined, HUSKYLINE_AGY: undefined, HUSKYLINE_TERN: TERN, HUSKYLINE_CONFIG: join(ROOT, 'config.json'), HUSKYLINE_TASKS: join(process.env.HOME, '.cache/huskyline-tasks'), HUSKYLINE_LEAD: join(main, 'lead')});
    guard.push('--import', join(ROOT, 'test/helpers/only-reading.mjs'));
  }
  const start = () => {
    const server = spawn(process.execPath, [...guard, join(ROOT, 'src/server.mjs')], {stdio: 'ignore', env: own});
    started.push(server);
    return server;
  };
  let server = start();
  const api = async (method, body = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/${method}`, {method: 'POST', headers: {'content-type': 'application/json', connection: 'close'}, body: JSON.stringify(body)});
    const value = await res.json();
    if (!res.ok) throw new Error(value.error);
    return value;
  };
  const until = async (work, what, seconds = 10) => {
    for (let i = 0; i < seconds * 20; i++) {
      const found = await Promise.resolve().then(work).catch(() => null);
      if (found) return found;
      await new Promise(done => setTimeout(done, 50));
    }
    throw new Error(`Did not happen within ${seconds} seconds: ${what}`);
  };
  await until(() => api('version'), 'the server starts', 60);

  // Tern reaches the server through here, so that a test can lose the replies to what `lost` matches.
  let lost = null;
  const instead = new Map();
  const asked = [];
  const replies = [];
  const between = createHttp((req, res) => {
    const other = instead.get(req.url);
    if (other !== undefined) {
      let body = '';
      req.on('data', chunk => (body += chunk)).on('end', async () => {
        asked.push([req.url.replace('/api/', ''), JSON.parse(body)]);
        const text = typeof other === 'function' ? await other() : other;
        if (text === null) return res.destroy();
        res.writeHead(200, {'content-type': 'application/json'}).end(text);
      });
      return;
    }
    const on = request({host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers}, reply => {
      if (lost?.test(req.url)) return reply.resume().on('end', () => res.destroy());
      replies.push([req.url.replace('/api/', ''), reply.statusCode]);
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    }).on('error', () => res.destroy());
    if (!known || !req.headers['x-needs-key']) return void req.pipe(on);
    let body = '';
    req.on('data', chunk => (body += chunk)).on('end', () => {
      const with_ = Buffer.from(JSON.stringify({...JSON.parse(body), client: THEIR_PHONE}));
      on.setHeader('content-length', with_.length);
      on.end(with_);
    });
  });
  await new Promise(done => between.listen(0, '127.0.0.1', done));
  t.after(() => between.close());

  const control = join(dir, 'c.sock');
  const tern = spawn(TERN, ['serve', '--control', control, '--out', join(dir, 'shots')], {stdio: 'ignore', env: {...env, HUSKYLINE_PORT: String(between.address().port), TERN_CONFIG_DIR: join(dir, 'config'), STENCIL_LOG_DIR: join(dir, 'logs'), STENCIL_FIXTURE_ROOT: join(dir, 'fix/tern')}});
  started.push(tern);
  t.after(async () => {
    await endAll();
    const log = readdirSync(join(dir, 'logs')).map(name => readFileSync(join(dir, 'logs', name), 'utf8')).join('');
    rmSync(dir, {recursive: true, force: true, maxRetries: 20, retryDelay: 100});
    // A handler that failed shows only as something missing in the pane.
    // A test about faults looks at them itself.
    if (!faults) assert.equal(log.match(/.*plugin handler failed.*/)?.[0], undefined);
  });
  const socket = await until(() => new Promise((done, fail) => {
    const s = connect(control, () => done(s)).on('error', fail);
  }), 'Tern starts', 60);
  let rest = '';
  const waiting = [];
  socket.setEncoding('utf8').on('data', chunk => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    for (const line of lines) waiting.shift()?.(line);
  });
  /** One of Tern's script commands (its docs, `scripts/`). */
  const tell = async line => {
    const reply = JSON.parse(await new Promise(done => {
      waiting.push(done);
      socket.write(`${line}\n`);
    }));
    if (!reply.ok) throw new Error(`${line}: ${reply.error}`);
    return reply;
  };
  const hit = ([x, y, w, h]) => tell(`${phone ? 'touch tap 1' : 'click'} ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`);
  /** Whether it lies over the page: a drag there would close it. */
  const over = async at => (await tell('tree .sf-overlay .sf')).nodes.some(n => n.rect.join() === at.rect.join());
  /** Whether it is in what stands at the bottom, and not in the page behind that. */
  const standsBelow = async at => (await tell("tree .sf-dock .sf, [data-role='huskyline.ways'] .sf")).nodes.some(n => n.rect.join() === at.rect.join());
  /** Presses what `find` gives of the screen. Whoever has it above or below their phone's screen scrolls there first. */
  const reach = async find => {
    // Below this stands what does not scroll, as does the line on top.
    const tops = phone && (await tell("tree .sf-dock, [data-role='huskyline.ways']")).nodes.map(n => n.rect[1]);
    const foot = phone && (tops.length ? Math.min(...tops) : 800);
    let far = 150;
    let before;
    for (let i = 0; ; i++) {
      // Tern draws nothing that is far out of sight: a drag went past it on a long page, so it is above.
      const at = (await find()) ?? (i ? {rect: [0, -1000, 0, 0]} : undefined);
      const middle = at.rect[1] + at.rect[3] / 2;
      if (!phone || (middle > 60 && middle < foot) || (middle > foot && middle < 805 && await standsBelow(at)) || i === 12 || (middle > 60 && middle < 844 && await over(at))) {
        const reply = await hit(at.rect);
        // A field that was scrolled to comes over the keyboard first, and only then takes what is typed.
        if (i) await new Promise(done => setTimeout(done, 300));
        return reply;
      }
      const down = middle > 60;
      // A drag goes on after the finger: one that went past it is followed by a shorter one, or the two would go on for ever.
      if (before !== undefined && before !== down) far /= 2;
      before = down;
      const [from, to] = down ? [410 + far, 410 - far] : [410 - far, 410 + far];
      for (const line of [`touch down 1 ${width / 2} ${from}`, `touch move 1 ${width / 2} ${to} steps 8`, `touch up 1 ${width / 2} ${to}`, 'wait 900']) await tell(line);
    }
  };
  /** A click, and on a phone a finger: a click there counts as typing, and the bar at the bottom goes for the keyboard. */
  const tap = selector => {
    if (!phone) return tell(`click "${selector}"`);
    return reach(async () => (await tell(`tree ${selector}`)).nodes[0]);
  };
  /** Tern cuts the text of each element short, so all of them are asked for. */
  const drawn = async () => (await tell('tree .sf')).nodes.map(n => `${n.text ?? ''}${n.value ?? ''}`).join('\n');
  const node = key => `[data-id$='${key}']`;
  const pane = {
    /** Where the chat stands in the bar. */
    chat: `${phone ? 'bar' : 'tabs'}.chat`,
    dir, port, api, tell, until, drawn,
    shows: text => until(async () => {
      await tell('wait 20');
      return (await drawn()).includes(text);
    }, `the pane shows “${text}”`),
    /** Presses what has this key in the view. */
    press: async key => {
      await until(async () => (await tell(`tree ${node(key)}`)).nodes.length > 0, `${key} is there`).catch(async error => {
        throw new Error(`${error.message}\n${(await drawn()).slice(0, 4000)}`);
      });
      await tap(node(key));
    },
    /** Presses what stands there: [x, y, width, height]. */
    hit,
    reach,
    /** Goes to a tab, or to what stands below it: `jobs/done`, `machine`. */
    tab: async id => {
      const below = {requests: 'Now', todos: 'Todos', done: 'Done', agents: 'Agents', releases: 'Out'}[id];
      if (below) {
        await pane.tab('work');
        return pane.sub(below);
      }
      if (id === 'memory') return pane.sub('Memory');
      if (id === 'system') {
        await tap(node('system.gear'));
        await new Promise(done => setTimeout(done, 200));
        return tell('wait 100');
      }
      // On a phone they are the bar at the bottom, which is back as soon as the keyboard is away.
      const there = node(`${phone ? 'bar' : 'tabs'}.${id}`);
      if (phone) await until(async () => (await tell(`tree ${there}`)).nodes.length > 0, `the bar with ${id}`);
      await tap(there);
      // What stands below it follows a moment later.
      await new Promise(done => setTimeout(done, 200));
      await tell('wait 100');
    },
    sub: async label => {
      const inSystem = {Mac: 'machine', Routines: 'routines', 'AI plans': 'plans', Permissions: 'permissions', Connections: 'first', Memory: 'memory'}[label];
      if (inSystem) {
        await pane.tab('system');
        await pane.press(`to-${inSystem}`);
        await new Promise(done => setTimeout(done, 200));
        return tell('wait 100');
      }
      // What lies behind another page has a command of its own.
      const command = {Running: 'jobs', 'Done today': 'jobs', Agents: 'agents', Chats: 'chats', 'New project': 'new-project'}[label];
      if (command) {
        await tell(`plugins run plugin.huskyline.${command}`);
        await new Promise(done => setTimeout(done, 300));
        await tell('wait 100');
        if (command !== 'jobs') return;
      }
      await hit((await until(async () => (await tell(`tree [data-id*='subs.']`)).nodes.find(n => n.text === label), `a sub-tab ${label}`)).rect);
      await new Promise(done => setTimeout(done, 100));
    },
    lose: pattern => (lost = pattern),
    /** What was asked of a method that got its answer from `answerWith`. */
    asked: method => asked.filter(([name]) => name === method).map(([, body]) => body),
    /** How the real server answered a method so far, by status. */
    replies: method => replies.filter(([name]) => name === method).map(([, status]) => status),
    /** What a method is answered with, until null: a text, or a function that gives one when it likes, or null as if nobody were there. The server does not hear of it. */
    answerWith: (text, method = 'needs') => {
      const url = method.startsWith('/') ? method : `/api/${method}`;
      return text === null ? instead.delete(url) : instead.set(url, text);
    },
    stopServer: () => server.kill('SIGKILL'),
    startServer: async () => {
      server = start();
      await until(() => api('version'), 'the server starts again');
    },
    /** Another plugin writes this into the Huskyline pane, as `tern send` or any program on this Mac could. */
    fake: async text => {
      writeFileSync(join(dir, 'faked'), text);
      await tell('plugins run plugin.faker.fake');
    },
  };
  for (const line of [...(phone ? [`size ${width} 844 3`, ...PHONE] : [`size ${size.join(' ')} 2`]), 'ready', ...(text ? [`ui-font-size ${text}`, `font ${text}`] : []), 'plugins fixtures']) await tell(line);
  return pane;
};

/** What the + menu calls the pane. */
export const BLOCK = readFileSync(join(ROOT, 'tern/plugin.toml'), 'utf8').match(/^title = "(.+)"$/m)[1];

/** Opens the pane with Huskyline's own command: `needs`, `todos`, `machine`… */
export const openPane = async (t, command, options) => {
  const pane = await openTern(t, options);
  await options?.seed?.(pane);
  await pane.tell(`plugins run plugin.huskyline.${command}`);
  return pane;
};

/** Decide, with what asks nothing unfolded. */
export const onlyToLookAt = async pane => {
  await pane.until(async () => (await pane.tell("tree [data-id$='tabs.needs'], [data-id$='bar.needs']")).nodes.length, 'the tabs are there');
  // What has just moved takes no tap.
  await pane.tell('wait 900');
  await pane.tab('needs');
  await pane.shows('Earlier');
  await pane.reach(async () => (await pane.tell("tree [data-id$='fold-earlier'] > .sf-section-head")).nodes[0]);
};
