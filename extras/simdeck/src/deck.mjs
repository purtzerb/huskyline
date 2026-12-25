import {EventEmitter} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir, readdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {stripVTControlCharacters} from 'node:util';
import {AndroidDevice} from './android.mjs';
import {build, ensureInstalled} from './builds.mjs';
import {AppDebugger} from './debugger.mjs';
import {IosDevice} from './ios.mjs';
import {devServer} from './metro.mjs';
import {Monitor, compare, describe, summarize} from './monitor.mjs';
import {identify, localPorts} from './project.mjs';
import {ReloadWatcher} from './reload.mjs';
import {Services, missingBackend, parseServices, portOf} from './services.mjs';
import {saved, save} from './store.mjs';
import {DATA_DIR, sleep} from './util.mjs';

const TYPES = {ios: IosDevice, android: AndroidDevice};
const PERF_DIR = join(DATA_DIR, 'perf');
const MAX_LOGS = 3000;
const LOAD_MS = 6000;
const DRAWINGS_DIR = join(DATA_DIR, 'drawings');
// A chat asks for drawings every couple of seconds; one that stopped asking has been closed.
const CHAT_GONE_MS = 8000;
// The first bundle of a large app is compiled from scratch.
const FIRST_LOAD_MS = 90_000;
const RESTART_MS = 25_000;
const STOCK = {ios: /^iPhone/, android: /^(pixel|nexus|small|medium)/i};

const nameOf = text => text.toLowerCase().replace(/\s+/g, ' ').trim();
// The same failure against different addresses, ids or line numbers is one problem.
const signature = text => text.replace(/https?:\/\/[^\s,}"']+/g, 'URL').replace(/0x[\da-f]+|\d+/gi, '#').slice(0, 160);

/** Source maps cover the app's bundle; a hot-reloaded module only tells us its file. */
const sourceOf = (mapped, url) => {
  if (mapped?.file && mapped.lineNumber != null && !/^http|^\[/.test(mapped.file)) return `${mapped.file}:${mapped.lineNumber}`;
  const hot = url.includes('modulesOnly=true') && url.match(/^https?:\/\/[^/]+\/(.+?)\.bundle/)?.[1];
  return hot ? `${decodeURIComponent(hot)} (hot reloaded)` : undefined;
};

/**
 * Other sessions may be using a look-alike device, so this never takes a running one it was not given:
 * an exact id wins, a name must fit one device, then the device chosen last time.
 * A new app gets a stock device that is switched off and that no other app uses.
 */
export const chooseDevice = (list, platform, wanted, remembered, taken = new Set()) => {
  const describeAll = found => found.map(d => `${d.name} (${d.id})`).join(', ');
  if (wanted) {
    const exact = list.find(d => d.id === wanted);
    if (exact) return exact;
    const named = list.filter(d => d.name === wanted);
    if (named.length === 1) return named[0];
    if (!named.length) throw new Error(`There is no ${platform} device "${wanted}"`);
    throw new Error(`Several ${platform} devices are called "${wanted}". Use an id: ${describeAll(named)}`);
  }
  const same = remembered && list.find(d => d.id === remembered.id && d.name === remembered.name);
  if (same) return same;
  // A stopped emulator loses its serial, so its name is all that is left to go by.
  const idle = remembered && list.filter(d => d.name === remembered.name && !d.booted);
  if (idle?.length === 1) return idle[0];
  const spare = list.filter(d => !d.booted && STOCK[platform].test(d.name) && !taken.has(d.id));
  if (!remembered && spare.length) return spare[0];
  throw new Error(`Choose which ${platform} device to use, by id. Running ones may belong to another session: ${describeAll(list)}`);
};

const readable = text => (text ?? '').replace(/[\ue000-\uf8ff]/g, '').replace(/\s+/g, ' ').trim();

/** The screen as a few lines an agent can read cheaply: what it says and what can be tapped, without the layout around it. */
export const outline = nodes =>
  nodes.flatMap(n => {
    const text = readable(n.text);
    const button = n.role === 'button';
    if (n.part && !button) return [];
    if (!text && !(button && n.id)) return [];
    const place = `${n.x.toFixed(2)},${n.y.toFixed(2)}`;
    return [[button ? 'button' : 'text', text && JSON.stringify(text), n.id && `#${n.id}`, n.component && `<${n.component}>`, button && `at ${place}`].filter(Boolean).join(' ')];
  }).join('\n');

const NEAR = 0.04;

/** What a mark is about: everything inside the area it covers, or else the closest thing to it. */
export const under = (nodes, strokes) => {
  const found = new Set();
  const named = nodes.filter(n => readable(n.text) || n.id);
  for (const points of strokes) {
    const [xs, ys] = [points.map(p => p.x), points.map(p => p.y)];
    const box = {left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys)};
    const inside = named.filter(n => n.x >= box.left && n.x <= box.right && n.y >= box.top && n.y <= box.bottom);
    const distance = n => Math.hypot(Math.max(box.left - n.x, 0, n.x - box.right), Math.max(box.top - n.y, 0, n.y - box.bottom));
    const closest = named.toSorted((a, b) => distance(a) - distance(b))[0];
    for (const n of inside.length ? inside : closest && distance(closest) < NEAR * 4 ? [closest] : []) found.add(n);
  }
  return [...found].slice(0, 12);
};

class Slot {
  logs = [];
  update = null;
  checkedAt = 0;
  #seenErrors = new Set();
  #pid = null;
  #pidAt = 0;
  #expectExit = 0;
  #edits = 0;
  restartedAt = 0;
  restarting = null;
  #sampling;
  #closed = false;

  constructor(deck, device) {
    this.deck = deck;
    this.device = device;
    this.monitor = new Monitor((kind, text, hint) => deck.flag(device.platform, kind, text, hint));
  }

  get running() {
    return Boolean(this.#pid);
  }

  async open(metroPort) {
    await this.device.start(entry => this.log(entry));
    this.debugger = new AppDebugger({
      device: this.device,
      metroPort,
      onLog: entry => this.log(entry),
      onStall: stall => this.monitor.stalled(stall),
      onBundle: url => this.reloads.follow(url),
      onReload: () => this.#restarted(),
    });
    this.reloads = new ReloadWatcher({
      metroPort,
      onStart: () => (this.updating = true),
      onUpdate: update => this.#updated(update),
    });
    this.monitor.reset();
    this.#sampling = this.#sampleLoop();
  }

  async close() {
    this.#closed = true;
    this.debugger?.close();
    this.reloads?.close();
    await this.device.stop();
    await this.#sampling;
  }

  expectExit() {
    this.#expectExit = Date.now() + 5000;
    this.monitor.reset();
  }

  log({source, level, text, stack, at = Date.now()}) {
    const entry = {id: ++this.deck.logId, platform: this.device.platform, at, source, level, text: text.slice(0, 4000), stack};
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, MAX_LOGS / 10);
    this.deck.emit('event', {type: 'log', entry});
    if (level !== 'error' || source !== 'js' || !this.debugger) return;
    const key = signature(text);
    if (this.#seenErrors.has(key)) return;
    this.#seenErrors.add(key);
    // Errors replayed when we first attach are history, not something that just went wrong.
    if (at > this.debugger.connectedAt) this.deck.flag(this.device.platform, 'error', `New error: ${text.split('\n')[0].slice(0, 300)}`);
  }

  /** React Native restarts the whole app when an edited file cannot be swapped in place. */
  #restarted() {
    this.monitor.reset();
    this.restartedAt = Date.now();
    this.restarting ??= this.#untilLoaded()
      .catch(() => {})
      .finally(() => (this.restarting = null));
  }

  async #untilLoaded() {
    for (;;) {
      const edits = this.#edits;
      await this.debugger.settled(RESTART_MS);
      if (edits === this.#edits) return;
      // An edit that lands while the app is loading can be skipped, leaving old code on screen.
      await this.debugger.reload();
      await sleep(500);
    }
  }

  #updated(update) {
    this.updating = false;
    if (!update.error) this.#edits++;
    this.update = update;
    this.deck.emit('event', {type: 'update', platform: this.device.platform, update});
    if (update.error) this.deck.flag(this.device.platform, 'build', `The edit does not compile: ${update.error.slice(0, 600)}`);
    else this.monitor.changed(update.files.slice(0, 3).join(', '));
  }

  async #sampleLoop() {
    while (!this.#closed) {
      const began = performance.now();
      await this.#sample().catch(() => {});
      await sleep(Math.max(100, 1000 - (performance.now() - began)));
    }
  }

  async #sample() {
    const metrics = this.#pid && (await this.device.sample(this.#pid));
    if (!metrics) {
      if (Date.now() - this.#pidAt < 1000) return;
      this.#pidAt = Date.now();
      const was = this.#pid;
      this.#pid = await this.device.pid();
      // Installing a fresh build also closes the app.
      if (was && was !== this.#pid && Date.now() > this.#expectExit && !this.deck.building[this.device.platform])
        this.deck.flag(this.device.platform, 'crash', 'The app quit unexpectedly', 'Check native logs for the reason.');
      if (was !== this.#pid) this.monitor.reset();
      return;
    }
    const heap = this.debugger.connected ? await this.debugger.heap().catch(() => null) : null;
    if (this.debugger.connected) await this.debugger.drainStalls().catch(() => {});
    const sample = {at: Date.now(), ...metrics, heap};
    this.monitor.add(sample);
    this.deck.emit('event', {type: 'metrics', platform: this.device.platform, sample});
  }
}

export class Deck extends EventEmitter {
  slots = {};
  flags = [];
  backendLogs = [];
  logId = 0;
  building = {};
  drawings = [];
  #chats = new Map();
  #attaching = {};
  #booted = new Map();
  #server;

  /** One app, with its own devices and dev server. `usedElsewhere` names the app holding a device, if any. */
  constructor(root, usedElsewhere = () => undefined) {
    super();
    this.setMaxListeners(0);
    this.root = root;
    this.usedElsewhere = usedElsewhere;
    this.services = new Services({
      root,
      onLine: (name, text) => this.#backendLog(name, text),
      onStopped: (name, output) => this.flag(name, 'service', `${name} stopped running: ${output}`, 'Call start to bring it back.'),
    });
    saved.apps[root] ??= {devices: {}};
    this.config = saved.apps[root];
  }

  get name() {
    return this.app?.name ?? this.config.name ?? this.root.split('/').at(-1);
  }

  #backendLog(name, line) {
    const text = stripVTControlCharacters(line).trim();
    if (!text) return;
    const level = /\berror\b|⨯/i.test(text) ? 'error' : /\bwarn(ing)?\b|⚠/i.test(text) ? 'warn' : 'info';
    const entry = {id: ++this.logId, platform: name, at: Date.now(), source: 'backend', level, text: text.slice(0, 4000)};
    this.backendLogs.push(entry);
    if (this.backendLogs.length > MAX_LOGS) this.backendLogs.splice(0, MAX_LOGS / 10);
    this.emit('event', {type: 'log', entry});
  }

  flag(platform, kind, text, hint) {
    const flag = {id: this.flags.length + 1, at: Date.now(), platform, kind, text, hint};
    this.flags.push(flag);
    this.emit('event', {type: 'flag', flag});
  }

  slot(platform) {
    const slot = this.slots[platform];
    if (!slot) throw new Error(`No ${platform} device is attached. Call start first.`);
    return slot;
  }

  #platforms(platform) {
    if (platform) return [platform].filter(p => this.slot(p));
    const attached = Object.keys(this.slots);
    if (!attached.length) throw new Error('No device is attached. Call start first.');
    return attached;
  }

  #each(platform, fn) {
    return Promise.all(
      this.#platforms(platform).map(async p => {
        try {
          return {platform: p, ...(await fn(this.slot(p), p))};
        } catch (error) {
          return {platform: p, problem: error.message};
        }
      }),
    );
  }

  /** Reads the app and makes sure its dev server is up. */
  async #prepare(metroPort) {
    const app = await identify(this.root);
    app.services = parseServices(app.services);
    const server = await devServer(app, {port: metroPort ?? this.config.metroPort});
    const moved = this.app && (server.port !== this.config.metroPort || JSON.stringify(app.ids) !== JSON.stringify(this.app.ids));
    this.app = app;
    if (server.stop) this.#server = server;
    Object.assign(this.config, {name: app.name, metroPort: server.port});
    save();
    if (moved) await this.#detachAll();
  }

  #detachAll() {
    return Promise.all(Object.keys(this.slots).map(platform => this.detach({platform})));
  }

  async devices() {
    const lists = await Promise.all(Object.values(TYPES).map(T => T.list().catch(() => [])));
    return lists.flat().map(d => ({...d, usedBy: this.usedElsewhere(d.id)}));
  }

  async attach({platform, id}) {
    // Two callers asking at once must share one capture, not race for it.
    const running = this.#attaching[platform];
    if (running) {
      await running.catch(() => {});
      if (this.slots[platform] && (!id || this.slots[platform].device.id === id)) return;
    }
    this.#attaching[platform] = this.#attach(platform, id).finally(() => delete this.#attaching[platform]);
    return this.#attaching[platform];
  }

  async #attach(platform, id) {
    if (!this.app) await this.#prepare();
    const appId = this.app.ids[platform];
    if (!appId) throw new Error(`${this.name} is not set up for ${platform}`);
    const Type = TYPES[platform];
    let list = await Type.list();
    const taken = new Set(
      Object.entries(saved.apps).flatMap(([root, a]) => {
        const device = root !== this.root && existsSync(root) && a.devices[platform];
        return device ? list.filter(d => d.id === device.id || d.name === device.name).map(d => d.id) : [];
      }),
    );
    let target = chooseDevice(list, platform, id, this.config.devices[platform], taken);
    const user = this.usedElsewhere(target.id);
    if (user) throw new Error(`${target.name} is showing ${user}. Choose another ${platform} device.`);
    if (!target.booted) {
      const booted = await Type.boot(target.id);
      this.#booted.set(booted, Type);
      list = await Type.list();
      target = list.find(d => d.id === booted);
    }
    if (this.slots[platform]?.device.id === target.id) return;
    await this.detach({platform});
    const slot = new Slot(this, new Type(target, appId));
    try {
      await slot.open(this.config.metroPort);
    } catch (error) {
      await slot.close();
      throw error;
    }
    this.slots[platform] = slot;
    this.config.devices[platform] = {id: target.id, name: target.name};
    save();
    this.emit('event', {type: 'state'});
  }

  async detach({platform}) {
    const slot = this.slots[platform];
    if (!slot) return;
    delete this.slots[platform];
    await slot.close();
    this.emit('event', {type: 'state'});
  }

  /** Lets go of the devices, and shuts down whatever this app's session started: devices and dev server. */
  async stop() {
    await this.#detachAll();
    const devices = [...this.#booted];
    this.#booted.clear();
    await Promise.all(devices.map(([id, Type]) => Type.shutdown(id).catch(() => {})));
    this.services.stop();
    this.#server?.stop();
    this.#server = undefined;
    return {stopped: this.name};
  }

  #launch(slot) {
    slot.expectExit();
    return slot.device.launch({
      metroPort: this.config.metroPort,
      devClientScheme: this.app.devClientScheme,
      localPorts: this.#backendPorts(),
    });
  }

  #backendPorts() {
    const listed = this.app.services.flatMap(s => [...(s.ready === undefined ? [] : [portOf(s)]), ...s.ports]);
    return [...new Set([...localPorts(this.root), ...listed])];
  }

  /** Compiles in the background, since a first native build takes minutes, and reports the end as a flag. */
  #build(slot) {
    const {platform} = slot.device;
    if (this.building[platform]) return;
    this.building[platform] = Date.now();
    this.emit('event', {type: 'state'});
    build(this.app, slot.device)
      .then(() => this.#launch(slot))
      .then(
        () => this.flag(platform, 'built', `${this.name} was built, installed and launched`),
        error => this.flag(platform, 'build', `The native build failed: ${error.message.slice(0, 1500)}`),
      )
      .finally(() => {
        delete this.building[platform];
        this.emit('event', {type: 'state'});
      });
  }

  build({platform}) {
    return this.#each(platform, slot => {
      this.#build(slot);
      return {building: true, note: 'This takes a few minutes. A flag tells when it is done, and the app then launches itself.'};
    });
  }

  async start({ios, android, metroPort, launch = true}) {
    await this.#prepare(metroPort);
    const wanted = Object.entries({ios, android}).filter(([, v]) => v !== false);
    const problems = {};
    const notes = {};
    const backend = launch ? this.services.start(this.app.services) : Promise.resolve({});
    await Promise.all(
      wanted.map(async ([platform, id]) => {
        try {
          await this.attach({platform, id: typeof id === 'string' ? id : undefined});
          const slot = this.slot(platform);
          if (!launch || this.building[platform]) return;
          const {ready, note} = await ensureInstalled(this.app, slot.device);
          if (note) notes[platform] = note;
          if (!ready) {
            this.#build(slot);
            notes[platform] = `Building the app because it is not installed. This takes a few minutes; a flag tells when it is done.`;
            return;
          }
          await backend;
          await this.#launch(slot);
          if (!(await slot.debugger.settled(FIRST_LOAD_MS))) throw new Error('The app did not finish loading. Check logs and the dev server.');
        } catch (error) {
          problems[platform] = error.message;
        }
      }),
    );
    Object.assign(problems, await backend);
    if (!this.app.services.length) {
      const missing = await missingBackend(this.root, localPorts(this.root));
      if (missing) notes.backend = missing;
    }
    return {...(await this.state()), notes, problems};
  }

  async state({all = false} = {}) {
    return {
      ...(all && {available: await this.devices()}),
      app: this.name,
      project: this.root,
      metroPort: this.config.metroPort,
      services: this.services.status,
      building: Object.fromEntries(Object.entries(this.building).map(([p, at]) => [p, `for ${Math.round((Date.now() - at) / 1000)} s`])),
      devices: Object.fromEntries(
        Object.entries(this.slots).map(([platform, s]) => [
          platform,
          {
            id: s.device.id,
            name: s.device.name,
            appRunning: s.running,
            debuggerConnected: s.debugger.connected,
            lastReload: s.update && {...s.update, secondsAgo: Math.round((Date.now() - s.update.at) / 1000)},
            now: describe(summarize(s.monitor.between(Date.now() - 5000))),
          },
        ]),
      ),
    };
  }

  flagsSince({after = 0}) {
    return this.flags.filter(f => f.id > after);
  }

  control({platform, action, path, url}) {
    return this.#each(platform, async slot => {
      const {device} = slot;
      if (action === 'reload') {
        slot.monitor.reset();
        await slot.debugger.reload();
      } else {
        if (action !== 'open_url') slot.expectExit();
        if (action === 'launch') await this.#launch(slot);
        else if (action === 'terminate') await device.terminate();
        else if (action === 'install') await device.install(path);
        else if (action === 'open_url') await device.openUrl(url);
        else throw new Error(`Unknown action "${action}"`);
      }
      return {done: action};
    });
  }

  screenshot({platform, maxSize = 1000}) {
    return this.#each(platform, async slot => ({image: (await slot.device.screenshot(maxSize)).toString('base64')}));
  }

  async #tree(slot) {
    const react = slot.debugger.connected ? await slot.debugger.tree().catch(() => null) : null;
    return react?.length ? react : slot.device.tree();
  }

  tree({platform, compact = false}) {
    return this.#each(platform, async slot => {
      const elements = await this.#tree(slot);
      return compact ? {screen: outline(elements)} : {elements};
    });
  }

  /** The screen once it has stopped changing, or once it shows what the caller is waiting for. */
  async #after(slot, expect, waitMs) {
    const wanted = expect && nameOf(expect);
    let last;
    await sleep(250);
    for (const deadline = Date.now() + waitMs; ; await sleep(200)) {
      const nodes = await this.#tree(slot).catch(() => []);
      const now = outline(nodes);
      if (wanted ? nodes.some(n => n.id === expect || nameOf(n.text ?? '').includes(wanted)) : now && now === last) return now;
      if (Date.now() > deadline) {
        if (wanted) throw new Error(`Tapped, but "${expect}" did not appear within ${waitMs / 1000} s. On screen now:\n${now}`);
        return now;
      }
      last = now;
    }
  }

  /** Keeps what the user drew on the page, with the elements and source files the marks point at. */
  async draw({platform, strokes, note = '', image}) {
    if (!strokes?.length && !note.trim()) throw new Error('Draw something or write a note first');
    const slot = this.slot(platform);
    const nodes = slot.debugger.connected ? await slot.debugger.tree({withSource: true}).catch(() => null) : null;
    const marked = under(nodes?.length ? nodes : await slot.device.tree().catch(() => []), strokes);
    const sources = slot.debugger.connected ? await slot.debugger.sourcesOf(marked) : [];
    await mkdir(DRAWINGS_DIR, {recursive: true});
    const at = Date.now();
    const file = join(DRAWINGS_DIR, `${at}-${platform}.jpg`);
    await writeFile(file, Buffer.from(image, 'base64'));
    const drawing = {
      at, platform, file, note: note.trim(), image,
      elements: marked.map((n, i) => ({...(readable(n.text) && {text: readable(n.text).slice(0, 120)}), ...(n.id && {id: n.id}), ...(n.component && {component: n.component}), ...(sources[i]?.length && {source: sources[i].map(s => s.replace(`${this.root}/`, ''))})})),
    };
    this.drawings.push(drawing);
    this.drawings.splice(0, this.drawings.length - 10);
    const chat = this.#activeChat();
    if (!chat) this.flag(platform, 'drawing', `The user drew on the screen${note ? `: "${note.trim()}"` : ''}`, 'Call the drawings tool to see it.');
    return {sentTo: chat ? 'chat' : 'waiting'};
  }

  /** Several chats can have this app open; the one typed in last is the one the user is talking to. */
  #activeChat() {
    return [...this.#chats].filter(([, c]) => Date.now() - c.asked < CHAT_GONE_MS).sort((a, b) => b[1].typed - a[1].typed)[0]?.[0];
  }

  /** Each drawing goes to one chat, once. */
  takeDrawings({chat, typed = 0}) {
    this.#chats.set(chat, {asked: Date.now(), typed});
    if (this.#activeChat() !== chat) return [];
    return this.drawings.filter(d => !d.taken).map(d => {
      d.taken = true;
      const {taken: _, ...drawing} = d;
      return drawing;
    });
  }

  recentDrawings({limit = 3}) {
    return this.drawings.slice(-limit).map(({taken: _, ...d}) => d);
  }

  async #find(slot, target) {
    const wanted = nameOf(target);
    for (let attempt = 0; attempt < 6; attempt++) {
      const nodes = await this.#tree(slot);
      const exact = nodes.filter(n => n.id === target || nameOf(n.text ?? '') === wanted);
      const hits = exact.length ? exact : nodes.filter(n => nameOf(n.text ?? '').includes(wanted));
      const hit = hits.find(n => n.role === 'button') ?? hits[0];
      if (hit) return hit;
      await sleep(400);
    }
    throw new Error(`Nothing on screen matches "${target}"`);
  }

  tap({platform, target, x, y, expect, waitMs = expect ? 8000 : 2500}) {
    return this.#each(platform, async slot => {
      const at = target ? await this.#find(slot, target) : {x, y};
      if (!(at.x >= 0 && at.x <= 1 && at.y >= 0 && at.y <= 1)) throw new Error('Give a target, or x and y between 0 and 1');
      await slot.device.touch('down', at.x, at.y);
      await sleep(60);
      await slot.device.touch('up', at.x, at.y);
      const {stack: _, ...tapped} = at;
      return {tapped, screen: await this.#after(slot, expect, waitMs)};
    });
  }

  swipe({platform, from, to, ms = 250}) {
    return this.#each(platform, async ({device}) => {
      const steps = Math.max(4, Math.round(ms / 16));
      await device.touch('down', from.x, from.y);
      for (let i = 1; i <= steps; i++) {
        await sleep(ms / steps);
        await device.touch('move', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
      }
      await device.touch('up', to.x, to.y);
      return {swiped: true};
    });
  }

  type({platform, text, button}) {
    return this.#each(platform, async ({device}) => {
      if (text) await device.type(text);
      if (button) await device.press(button);
      return {typed: text, pressed: button};
    });
  }

  press({platform, button}) {
    return this.#each(platform, async ({device}) => (await device.press(button), {pressed: button}));
  }

  logs({platform, level, contains, since = 0, limit = 60}) {
    const levels = {error: ['error'], warn: ['error', 'warn']}[level];
    const needle = contains?.toLowerCase();
    return this.#platforms(platform)
      .flatMap(p => this.slot(p).logs)
      .concat(platform ? [] : this.backendLogs)
      .filter(l => l.at >= since && (!levels || levels.includes(l.level)) && (!needle || l.text.toLowerCase().includes(needle)))
      .sort((a, b) => a.at - b.at)
      .slice(-limit);
  }

  /** The after-an-edit check: did it compile, did it land, what broke, what does it look like. */
  check({platform, waitMs = 8000, performance: withPerf = false}) {
    return this.#each(platform, async slot => {
      const deadline = Date.now() + waitMs;
      while ((!slot.update || slot.update.at <= slot.checkedAt || slot.updating) && Date.now() < deadline) await sleep(50);
      const update = slot.update?.at > slot.checkedAt ? slot.update : null;
      if (update) {
        slot.checkedAt = update.at;
        await sleep(Math.max(0, update.at + 500 - Date.now()));
        // Looking while the app restarts would show the old screen, or none.
        while (slot.restarting) await slot.restarting;
        if (withPerf) await sleep(Math.max(0, Math.max(update.at, slot.restartedAt) + 12_500 - Date.now()));
      }
      const since = update ? update.at - update.ms : Date.now() - waitMs;
      return {
        reload: update
          ? {
              ok: !update.error,
              ms: update.ms,
              files: update.files.slice(0, 10),
              error: update.error,
              ...(slot.restartedAt >= update.at - update.ms && {
                restarted: 'The whole app restarted, so it is back on its first screen. React Native does this when a file also exports something other than components.',
              }),
            }
          : {ok: null, note: `No hot reload seen in ${waitMs / 1000}s. The edit may not be imported by the app, or the app is not on this dev server.`},
        errors: [
          ...new Map(
            slot.logs.filter(l => l.level === 'error' && l.source === 'js' && l.at >= since).map(l => [signature(l.text), l.text.slice(0, 800)]),
          ).values(),
        ].slice(-10),
        metrics: describe(summarize(slot.monitor.between(Date.now() - 5000))),
        image: (await slot.device.screenshot(1000)).toString('base64'),
      };
    });
  }

  profile({platform, seconds = 5}) {
    return this.#each(platform, async slot => {
      const profile = await slot.debugger.profile(seconds * 1000);
      const file = join(DATA_DIR, `${slot.device.platform}-${Date.now()}.cpuprofile`);
      await writeFile(file, JSON.stringify(profile));
      const total = profile.samples.length;
      const hits = new Map();
      const nodes = new Map(profile.nodes.map(n => [n.id, n.callFrame]));
      for (const id of profile.samples) {
        const f = nodes.get(id);
        const key = `${f.functionName}|${f.url}|${f.lineNumber}|${f.columnNumber}`;
        const seen = hits.get(key) ?? {name: f.functionName, url: f.url, line: f.lineNumber + 1, column: f.columnNumber, count: 0};
        seen.count++;
        hits.set(key, seen);
      }
      const busy = [...hits.values()].filter(h => !/^[[(](root|idle|program)/.test(h.name));
      const top = busy.sort((a, b) => b.count - a.count).slice(0, 15);
      const mapped = await slot.debugger.symbolicate(top).catch(() => null);
      return {
        jsBusy: `${Math.round((busy.reduce((n, h) => n + h.count, 0) / total) * 100)}%`,
        top: top.map((h, i) => ({
          share: `${((h.count / total) * 100).toFixed(1)}%`,
          name: mapped?.[i]?.methodName || h.name,
          at: sourceOf(mapped?.[i], h.url),
        })),
        file,
      };
    });
  }

  /** Fresh reloads on both sides of a change remove the memory that hot reload itself leaves behind. */
  async perfRun({platform, label, compareTo, seconds = 12, runs = 3}) {
    if (!/^[\w.-]+$/.test(label)) throw new Error('A label can use letters, digits, dots, dashes and underscores');
    await mkdir(PERF_DIR, {recursive: true});
    return this.#each(platform, async (slot, p) => {
      const before = compareTo && JSON.parse(await readFile(join(PERF_DIR, `${p}-${compareTo}.json`), 'utf8').catch(() => {
        throw new Error(`There is no saved run "${compareTo}" for ${p}`);
      }));
      const results = [];
      for (let i = 0; i < runs; i++) {
        slot.monitor.reset();
        await slot.debugger.reload();
        await sleep(LOAD_MS);
        const from = Date.now();
        await sleep(seconds * 1000);
        const taken = slot.monitor.between(from);
        if (taken.length < seconds / 2) throw new Error('The app was not running long enough to measure');
        results.push(...taken);
      }
      const summary = summarize(results);
      await writeFile(join(PERF_DIR, `${p}-${label}.json`), JSON.stringify(summary));
      const worse = before ? compare(before, summary).map(c => c.text) : undefined;
      for (const text of worse ?? []) this.flag(p, 'regression', `${text} (${compareTo} to ${label}, clean reloads)`);
      return {label, result: describe(summary), before: before && describe(before), worse};
    });
  }

  async perfLabels() {
    return (await readdir(PERF_DIR).catch(() => [])).map(f => f.replace(/\.json$/, ''));
  }
}

