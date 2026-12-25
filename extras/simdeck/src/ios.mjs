import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import WebSocket from 'ws';
import {track} from './processes.mjs';
import {ROOT, devClientLink, eachLine, keepAlive, run, sleep} from './util.mjs';

const SERVE_SIM = join(ROOT, 'node_modules/@expo/serve-sim/dist/serve-sim.js');
const simctl = (...args) => run('xcrun', ['simctl', ...args]);

const cpuSeconds = time =>
  time
    .split(/[-:]/)
    .reduce((total, part) => total * 60 + Number.parseFloat(part), 0);

export class IosDevice {
  platform = 'ios';
  #helper;
  #input;
  #inputOpen;
  #stopLogs;
  #lastCpu;
  #footprint;
  #footprintAt = 0;

  constructor({id, name}, appId) {
    Object.assign(this, {id, name, appId});
  }

  static async list() {
    const {devices} = JSON.parse(await simctl('list', 'devices', 'available', '-j'));
    return Object.entries(devices).flatMap(([runtime, list]) =>
      list.map(d => ({
        platform: 'ios',
        id: d.udid,
        name: d.name,
        detail: runtime.split('.').at(-1).replace('-', ' ').replaceAll('-', '.'),
        booted: d.state === 'Booted',
      })),
    );
  }

  static async boot(id) {
    await simctl('bootstatus', id, '-b');
    return id;
  }

  static shutdown(id) {
    return simctl('shutdown', id);
  }

  async start(onLog) {
    this.#helper = spawn(
      process.execPath,
      [SERVE_SIM, '--no-preview', '-q', '--codec', 'h264', '-p', '3190', this.id],
      {detached: true, stdio: ['ignore', 'pipe', 'pipe']},
    );
    track(this.#helper);
    let stderr = '';
    this.#helper.stderr.on('data', d => (stderr = (stderr + d).slice(-2000)));
    const info = await new Promise((resolve, reject) => {
      eachLine(this.#helper.stdout, line => {
        if (line.startsWith('{')) resolve(JSON.parse(line));
      });
      this.#helper.once('error', reject);
      this.#helper.once('exit', code =>
        reject(new Error(`iOS capture stopped (${code}): ${stderr.trim()}`)),
      );
    });
    this.base = info.streamUrl.replace(/\/stream\.mjpeg$/, '');
    this.wsUrl = info.wsUrl;
    this.#stopLogs = keepAlive(
      'xcrun',
      [
        'simctl', 'spawn', this.id, 'log', 'stream', '--style', 'ndjson',
        '--level', 'default', '--predicate',
        `subsystem == "${this.appId}" OR (processImagePath CONTAINS "/Bundle/Application/" AND (messageType == error OR messageType == fault))`,
      ],
      line => {
        if (!line.startsWith('{')) return;
        const e = JSON.parse(line);
        // React Native mirrors console output here; the debugger already has it.
        if (!e.eventMessage || e.category === 'javascript') return;
        onLog({
          source: 'native',
          level: /Error|Fault/.test(e.messageType) ? 'error' : 'info',
          text: `${e.category || e.subsystem || 'app'}: ${e.eventMessage}`,
        });
      },
    );
  }

  async stop() {
    this.#stopLogs?.();
    this.#input?.close();
    this.#helper?.removeAllListeners('exit');
    this.#helper?.kill('SIGTERM');
  }

  /** Streams [tag, payload] frames: 1 decoder config, 2 key, 3 delta, 4 JPEG. */
  video(onFrame, onEnd) {
    const abort = new AbortController();
    (async () => {
      const res = await fetch(`${this.base}/stream.avcc`, {signal: abort.signal});
      let chunks = Buffer.alloc(0);
      for await (const chunk of res.body) {
        chunks = chunks.length ? Buffer.concat([chunks, chunk]) : Buffer.from(chunk);
        while (chunks.length >= 4 && chunks.length >= 4 + chunks.readUInt32BE(0)) {
          const end = 4 + chunks.readUInt32BE(0);
          onFrame(chunks.subarray(4, end));
          chunks = chunks.subarray(end);
        }
      }
    })()
      .catch(() => {})
      .finally(() => !abort.signal.aborted && onEnd());
    return () => abort.abort();
  }

  /** One shared connection: a quick tap's down and up must not each open their own. */
  #connectInput() {
    if (this.#input && this.#input.readyState <= WebSocket.OPEN) return this.#inputOpen;
    const ws = new WebSocket(this.wsUrl);
    this.#input = ws;
    this.#inputOpen = new Promise((resolve, reject) => {
      ws.once('open', () => resolve(ws));
      ws.on('error', reject);
    });
    return this.#inputOpen;
  }

  async #send(code, body) {
    const ws = await this.#connectInput();
    ws.send(Buffer.concat([Buffer.from([code]), Buffer.from(JSON.stringify(body))]));
  }

  touch(phase, x, y) {
    const type = {down: 'begin', move: 'move', up: 'end'}[phase];
    return this.#send(3, {type, x, y});
  }

  scroll(x, y, dx, dy) {
    return this.#send(11, {x, y, dx, dy});
  }

  async press(button) {
    if (button === 'home') return this.#send(4, {button: 'home'});
    const usage = {enter: 0x28, backspace: 0x2a, tab: 0x2b}[button];
    if (!usage) throw new Error(`iOS has no "${button}" button`);
    await this.#send(6, {type: 'down', usage});
    await this.#send(6, {type: 'up', usage});
  }

  type(text) {
    return run(process.execPath, [SERVE_SIM, 'type', '-d', this.id, '--', text]);
  }

  async screenshot(maxSize) {
    const dir = await mkdtemp(join(tmpdir(), 'simdeck-'));
    const file = join(dir, 'shot.jpg');
    try {
      await simctl('io', this.id, 'screenshot', '--type=jpeg', file);
      await run('sips', ['-Z', String(maxSize), file]);
      return await readFile(file);
    } finally {
      await rm(dir, {recursive: true});
    }
  }

  async pid() {
    const list = await simctl('spawn', this.id, 'launchctl', 'list');
    const row = list.split('\n').find(l => l.includes(`UIKitApplication:${this.appId}[`));
    const pid = Number(row?.split('\t')[0]);
    return pid || null;
  }

  async sample(pid) {
    let out;
    try {
      out = await run('ps', ['-o', 'time=', '-p', String(pid)]);
    } catch {
      return null;
    }
    const now = performance.now();
    const used = cpuSeconds(out.trim());
    const last = this.#lastCpu;
    this.#lastCpu = {pid, now, used};
    if (now - this.#footprintAt > 2500) {
      this.#footprintAt = now;
      const report = await run('footprint', ['-p', String(pid), '-f', 'bytes', '--noCategories']).catch(() => '');
      this.#footprint = Number(report.match(/phys_footprint: (\d+)/)?.[1]) || null;
    }
    return {
      cpu: last?.pid === pid ? ((used - last.used) / (now - last.now)) * 100_000 : null,
      memory: this.#footprint,
    };
  }

  async tree() {
    const res = await fetch(`${this.base}/ax`, {signal: AbortSignal.timeout(8000)});
    const [root] = await res.json();
    const {width, height} = root.frame;
    const found = [];
    const walk = node => {
      const label = node.AXLabel?.trim();
      if (label && node !== root)
        found.push({
          text: label,
          id: node.AXUniqueId || undefined,
          role: node.role_description,
          x: (node.frame.x + node.frame.width / 2) / width,
          y: (node.frame.y + node.frame.height / 2) / height,
        });
      node.children?.forEach(walk);
    };
    walk(root);
    return found;
  }

  async launch({metroPort, devClientScheme}) {
    await simctl('spawn', this.id, 'defaults', 'write', this.appId, 'RCT_jsLocation', `localhost:${metroPort}`);
    await this.terminate();
    const link = devClientScheme && ['--initialUrl', devClientLink(devClientScheme, `http://127.0.0.1:${metroPort}`)];
    await simctl('launch', this.id, this.appId, ...(link || []));
  }

  installedPath() {
    return simctl('get_app_container', this.id, this.appId, 'app').then(out => out.trim(), () => null);
  }

  debuggable(path) {
    // Release builds carry their JavaScript inside; debug builds load it from the dev server.
    return !existsSync(join(path, 'main.jsbundle'));
  }

  async copyInstalled(to) {
    await run('cp', ['-Rc', await this.installedPath(), to], {timeout: 60_000});
  }

  async terminate() {
    await simctl('terminate', this.id, this.appId).catch(() => {});
    await sleep(200);
  }

  install(path) {
    return simctl('install', this.id, path);
  }

  openUrl(url) {
    return simctl('openurl', this.id, url);
  }

  matches(page) {
    return page.deviceName === this.name;
  }

  /** Whether this device's app, and not a look-alike's, just logged the token. */
  async logged(token) {
    const pid = await this.pid();
    if (!pid) return false;
    const predicate = `processIdentifier == ${pid} AND eventMessage CONTAINS "${token}"`;
    const out = await simctl('spawn', this.id, 'log', 'show', '--last', '15s', '--debug', '--info', '--style', 'compact', '--predicate', predicate);
    return out.includes(token);
  }
}
