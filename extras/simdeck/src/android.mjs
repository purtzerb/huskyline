import {spawn} from 'node:child_process';
import {randomInt} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ADB, EMULATOR, SCRCPY_SERVER, devClientLink, keepAlive, run, sleep} from './util.mjs';

const SCRCPY_VERSION = '5.1';
const REMOTE_JAR = '/data/local/tmp/simdeck-scrcpy.jar';
const CLOCK_TICKS = 100;
const FINGER = BigInt.asUintN(64, -2n);
const KEYS = {home: 3, back: 4, enter: 66, backspace: 67, tab: 61, recents: 187, menu: 82};

const control = {
  key(action, code) {
    const b = Buffer.alloc(14);
    b[0] = 0;
    b[1] = action;
    b.writeUInt32BE(code, 2);
    return b;
  },
  text(value) {
    const body = Buffer.from(value);
    const head = Buffer.alloc(5);
    head[0] = 1;
    head.writeUInt32BE(body.length, 1);
    return Buffer.concat([head, body]);
  },
  touch(action, x, y, {width, height}) {
    const b = Buffer.alloc(32);
    b[0] = 2;
    b[1] = action;
    b.writeBigUInt64BE(FINGER, 2);
    b.writeInt32BE(Math.round(x * width), 10);
    b.writeInt32BE(Math.round(y * height), 14);
    b.writeUInt16BE(width, 18);
    b.writeUInt16BE(height, 20);
    b.writeUInt16BE(action === 1 ? 0 : 0xffff, 22);
    return b;
  },
  scroll(x, y, h, v, {width, height}) {
    const b = Buffer.alloc(21);
    const fixed = n => Math.max(-32768, Math.min(32767, Math.round((n / 16) * 32768)));
    b[0] = 3;
    b.writeInt32BE(Math.round(x * width), 1);
    b.writeInt32BE(Math.round(y * height), 5);
    b.writeUInt16BE(width, 9);
    b.writeUInt16BE(height, 11);
    b.writeInt16BE(fixed(h), 13);
    b.writeInt16BE(fixed(v), 15);
    return b;
  },
  resetVideo: () => Buffer.from([17]),
};

const unescapeXml = s =>
  s.replace(/&(quot|apos|lt|gt|amp|#(\d+));/g, (_, name, code) =>
    code ? String.fromCodePoint(code) : {quot: '"', apos: "'", lt: '<', gt: '>', amp: '&'}[name],
  );

export class AndroidDevice {
  platform = 'android';
  #viewers = new Set();
  #config;
  #size;
  #control;
  #video;
  #server;
  #stopLogs;
  #stopped = false;
  #lastCpu;
  #memory;
  #memoryAt = 0;

  constructor({id, name, model}, appId) {
    Object.assign(this, {id, name, model, appId});
  }

  static async list() {
    const running = [];
    const out = await run(ADB, ['devices']);
    for (const line of out.split('\n').slice(1)) {
      const [serial, state] = line.split('\t');
      if (state !== 'device') continue;
      const adb = (...args) => run(ADB, ['-s', serial, ...args]);
      const model = (await adb('shell', 'getprop', 'ro.product.model')).trim();
      const avd = serial.startsWith('emulator-')
        ? (await adb('emu', 'avd', 'name')).split('\n')[0].trim()
        : model;
      running.push({platform: 'android', id: serial, name: avd, model, detail: serial, booted: true});
    }
    const avds = (await run(EMULATOR, ['-list-avds'])).split('\n').map(s => s.trim());
    const idle = avds
      .filter(a => /^[\w.-]+$/.test(a) && !running.some(r => r.name === a))
      .map(a => ({platform: 'android', id: `avd:${a}`, name: a, detail: 'not running', booted: false}));
    return [...running, ...idle];
  }

  static shutdown(id) {
    return run(ADB, ['-s', id, 'emu', 'kill']);
  }

  static async boot(id) {
    const avd = id.replace(/^avd:/, '');
    const used = new Set((await run(ADB, ['devices'])).match(/emulator-\d+/g) ?? []);
    let port = 5580;
    while (used.has(`emulator-${port}`)) port += 2;
    spawn(
      EMULATOR,
      ['-avd', avd, '-port', String(port), '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot-save', '-gpu', 'host'],
      {detached: true, stdio: 'ignore'},
    ).unref();
    const serial = `emulator-${port}`;
    for (let i = 0; i < 120; i++) {
      const done = await run(ADB, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed']).catch(() => '');
      if (done.trim() === '1') return serial;
      await sleep(1000);
    }
    throw new Error(`${avd} did not finish booting in 2 minutes`);
  }

  #adb(...args) {
    return run(ADB, ['-s', this.id, ...args]);
  }

  async start(onLog) {
    if (!SCRCPY_SERVER) throw new Error('scrcpy is not installed: brew install scrcpy');
    await this.#adb('push', SCRCPY_SERVER, REMOTE_JAR);
    await this.#connect();
    this.#stopLogs = keepAlive(ADB, ['-s', this.id, 'logcat', '-T', '1', '-v', 'threadtime', '*:E', 'ReactNativeJS:S'], line => {
      const m = line.match(/^\S+ \S+\s+(\d+)\s+\d+ ([VDIWEF]) (.+?)\s*: (.*)$/);
      if (m && (Number(m[1]) === this.currentPid || m[3] === 'AndroidRuntime'))
        onLog({source: 'native', level: 'error', text: `${m[3]}: ${m[4]}`});
    });
  }

  async #connect() {
    const scid = randomInt(0x7fffffff).toString(16).padStart(8, '0');
    const port = (await this.#adb('forward', 'tcp:0', `localabstract:scrcpy_${scid}`)).trim();
    this.#server = spawn(
      ADB,
      [
        '-s', this.id, 'shell', `CLASSPATH=${REMOTE_JAR}`, 'app_process', '/', 'com.genymobile.scrcpy.Server',
        SCRCPY_VERSION, `scid=${scid}`, 'tunnel_forward=true', 'audio=false', 'control=true', 'cleanup=false',
        'send_device_meta=false', 'clipboard_autosync=false', 'max_size=1280', 'max_fps=60', 'video_bit_rate=12000000',
      ],
      {stdio: 'ignore'},
    );
    const open = async () => {
      const socket = connect(Number(port), '127.0.0.1');
      socket.setNoDelay(true);
      await once(socket, 'connect');
      return socket;
    };
    // adb accepts before the device side listens, so wait for the server's hello byte.
    for (let attempt = 0; ; attempt++) {
      const socket = await open();
      const first = await Promise.race([
        once(socket, 'data').then(([d]) => d),
        once(socket, 'close').then(() => null),
      ]);
      if (first) {
        this.#video = socket;
        this.#control = await open();
        this.#control.on('data', () => {});
        this.#control.on('error', () => {});
        await run(ADB, ['-s', this.id, 'forward', '--remove', `tcp:${port}`]);
        this.#read(first.subarray(1));
        return;
      }
      if (attempt > 60) throw new Error('Android capture did not start');
      await sleep(100);
    }
  }

  #read(initial) {
    let buffer = initial;
    let sawCodec = false;
    const parse = () => {
      if (!sawCodec) {
        if (buffer.length < 4) return;
        sawCodec = true;
        buffer = buffer.subarray(4);
      }
      while (buffer.length >= 12) {
        const flags = buffer[0];
        if (flags & 0x80) {
          this.#size = {width: buffer.readUInt32BE(4), height: buffer.readUInt32BE(8)};
          buffer = buffer.subarray(12);
          continue;
        }
        const size = buffer.readUInt32BE(8);
        if (buffer.length < 12 + size) return;
        const payload = buffer.subarray(12, 12 + size);
        buffer = buffer.subarray(12 + size);
        if (flags & 0x40) {
          this.#config = Buffer.from(payload);
          continue;
        }
        const key = Boolean(flags & 0x20);
        // Annex B: every key frame carries its own parameter sets.
        const frame = key
          ? Buffer.concat([Buffer.from([2]), this.#config, payload])
          : Buffer.concat([Buffer.from([3]), payload]);
        for (const viewer of this.#viewers) viewer(frame);
      }
    };
    this.#video.on('data', chunk => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      parse();
    });
    this.#video.on('error', () => {});
    this.#video.on('close', async () => {
      if (this.#stopped) return;
      this.#control?.destroy();
      while (!this.#stopped) {
        await sleep(1000);
        if (await this.#connect().then(() => true, () => false)) break;
      }
    });
    parse();
  }

  async stop() {
    this.#stopped = true;
    this.#stopLogs?.();
    this.#video?.destroy();
    this.#control?.destroy();
    this.#server?.kill();
  }

  video(onFrame) {
    this.#viewers.add(onFrame);
    this.#control.write(control.resetVideo());
    return () => this.#viewers.delete(onFrame);
  }

  async touch(phase, x, y) {
    this.#control.write(control.touch({down: 0, up: 1, move: 2}[phase], x, y, this.#size));
  }

  async scroll(x, y, dx, dy) {
    this.#control.write(control.scroll(x, y, dx * 20, dy * 20, this.#size));
  }

  async press(button) {
    const code = KEYS[button];
    if (!code) throw new Error(`Android has no "${button}" button`);
    this.#control.write(control.key(0, code));
    this.#control.write(control.key(1, code));
  }

  async type(text) {
    for (let i = 0; i < text.length; i += 80) this.#control.write(control.text(text.slice(i, i + 80)));
  }

  async screenshot(maxSize) {
    const png = await run(ADB, ['-s', this.id, 'exec-out', 'screencap', '-p'], {buffer: true});
    const dir = await mkdtemp(join(tmpdir(), 'simdeck-'));
    const [from, to] = [join(dir, 'a.png'), join(dir, 'b.jpg')];
    try {
      await writeFile(from, png);
      await run('sips', ['-Z', String(maxSize), '-s', 'format', 'jpeg', from, '--out', to]);
      return await readFile(to);
    } finally {
      await rm(dir, {recursive: true});
    }
  }

  async pid() {
    const out = await this.#adb('shell', 'pidof', '-s', this.appId).catch(() => '');
    this.currentPid = Number(out.trim()) || null;
    return this.currentPid;
  }

  async sample(pid) {
    const stat = await this.#adb('shell', 'cat', `/proc/${pid}/stat`).catch(() => null);
    if (!stat) return null;
    const now = performance.now();
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const used = (Number(fields[11]) + Number(fields[12])) / CLOCK_TICKS;
    const last = this.#lastCpu;
    this.#lastCpu = {pid, now, used};
    if (now - this.#memoryAt > 2500) {
      this.#memoryAt = now;
      const rollup = await this.#adb('shell', 'run-as', this.appId, 'cat', `/proc/${pid}/smaps_rollup`).catch(() => '');
      this.#memory = Number(rollup.match(/^Pss:\s+(\d+)/m)?.[1]) * 1024 || null;
    }
    return {
      cpu: last?.pid === pid ? ((used - last.used) / (now - last.now)) * 100_000 : null,
      memory: this.#memory,
    };
  }

  async tree() {
    const xml = await this.#adb('exec-out', 'uiautomator', 'dump', '/dev/tty');
    if (!xml.includes('<hierarchy')) throw new Error('Android could not read the screen while it is animating');
    const nodes = [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(([, attrs]) =>
      Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, unescapeXml(v)])),
    );
    const box = n => n.bounds.match(/\d+/g).map(Number);
    const [, , width, height] = box(nodes[0]);
    return nodes
      .filter(n => n.text || n['content-desc'])
      .map(n => {
        const [l, t, r, b] = box(n);
        return {
          text: n.text || n['content-desc'],
          id: n['resource-id'] || undefined,
          role: n.class.split('.').at(-1),
          x: (l + r) / 2 / width,
          y: (t + b) / 2 / height,
        };
      });
  }

  async launch({metroPort, devClientScheme, localPorts = []}) {
    await this.terminate();
    // "localhost" on Android is the phone itself; this sends the app's own API ports to the Mac.
    for (const port of localPorts) await this.#adb('reverse', `tcp:${port}`, `tcp:${port}`);
    await this.#pointAtMetro(metroPort);
    if (devClientScheme) return this.openUrl(devClientLink(devClientScheme, `http://${this.#metroHost}:${metroPort}`));
    await this.#adb('shell', 'monkey', '-p', this.appId, '-c', 'android.intent.category.LAUNCHER', '1');
  }

  get #metroHost() {
    return this.id.startsWith('emulator-') ? '10.0.2.2' : 'localhost';
  }

  /** Emulators reach the Mac at 10.0.2.2; React Native reads the address from this preference. */
  async #pointAtMetro(port) {
    const host = this.#metroHost;
    if (host === 'localhost') await this.#adb('reverse', `tcp:${port}`, `tcp:${port}`);
    const file = `shared_prefs/${this.appId}_preferences.xml`;
    const current = await this.#adb('shell', 'run-as', this.appId, 'cat', file).catch(() => '');
    const entry = `<string name="debug_http_host">${host}:${port}</string>`;
    const others = (current.match(/<map>([\s\S]*)<\/map>/)?.[1] ?? '').replace(
      /\s*<string name="debug_http_host">[^<]*<\/string>/,
      '',
    );
    const xml = `<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>${others}${entry}</map>\n`;
    const encoded = Buffer.from(xml).toString('base64');
    await this.#adb(
      'shell',
      `run-as ${this.appId} sh -c 'mkdir -p shared_prefs; echo ${encoded} | base64 -d > ${file}'`,
    );
  }

  async terminate() {
    await this.#adb('shell', 'am', 'force-stop', this.appId);
  }

  async installedPath() {
    const out = await this.#adb('shell', 'pm', 'path', this.appId).catch(() => '');
    return out.match(/^package:(\S+)/)?.[1] ?? null;
  }

  debuggable() {
    return this.#adb('shell', 'run-as', this.appId, 'true').then(() => true, () => false);
  }

  async abi() {
    return (await this.#adb('shell', 'getprop', 'ro.product.cpu.abi')).trim();
  }

  async copyInstalled(to) {
    await run(ADB, ['-s', this.id, 'pull', await this.installedPath(), to], {timeout: 180_000});
  }

  install(path) {
    return run(ADB, ['-s', this.id, 'install', '-r', path], {timeout: 180_000});
  }

  openUrl(url) {
    return this.#adb('shell', `am start -a android.intent.action.VIEW -d '${url.replaceAll("'", "'\\''")}' ${this.appId}`);
  }

  matches(page) {
    return page.deviceName.startsWith(this.model);
  }

  /** Whether this device's app, and not a look-alike's, just logged the token. */
  async logged(token) {
    return (await this.#adb('logcat', '-d', '-t', '400', '-s', 'ReactNativeJS:V')).includes(token);
  }
}
