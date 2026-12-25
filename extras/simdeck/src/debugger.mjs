import WebSocket from 'ws';
import {sleep} from './util.mjs';

const STALL_MS = 200;

// Runs inside the app: notes every time the JS thread was too busy to run a timer.
const STALL_WATCH = `(() => {
  if (globalThis.__simdeckStalls) return;
  const stalls = (globalThis.__simdeckStalls = []);
  let last = Date.now();
  setInterval(() => {
    const now = Date.now();
    const late = now - last - 50;
    last = now;
    if (late > ${STALL_MS} && stalls.length < 50) stalls.push({at: now, ms: late});
  }, 50);
})()`;

// Runs inside the app: lists what React has on screen, with tap points and source components.
const reactTree = withSource => `(() => {
  const hook = globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  const out = [];
  const fabric = globalThis.nativeFabricUIManager;
  if (!hook || !fabric) return out;
  const roots = [...hook.renderers.keys()].flatMap(id => [...(hook.getFiberRoots?.(id) ?? [])]);
  const textOf = f => {
    if (f.tag === 6) return String(f.memoizedProps);
    let s = '';
    for (let c = f.child; c; c = c.sibling) s += textOf(c);
    return s;
  };
  const wordsOf = f => {
    if (f.type === 'RCTText' || f.type === 'RCTParagraph') return [textOf(f).trim()];
    const words = [];
    for (let c = f.child; c; c = c.sibling) words.push(...wordsOf(c));
    return words.filter(Boolean);
  };
  // Where the element was written: React keeps, for each one, the line that created it. The nearest are often
  // library buttons, so the ones around it come along too.
  const stackOf = f => {
    const lines = [];
    for (let p = f, n = 0; p && n < 24; p = p.return, n++) {
      const s = String(p._debugStack?.stack ?? '').split('react_stack_bottom_frame')[0].split('\\n');
      lines.push(...s.filter(l => l.includes('http')));
    }
    return lines;
  };
  const owner = f => {
    for (let p = f.return; p; p = p.return) {
      const t = p.type;
      const name = typeof t === 'function' ? t.displayName || t.name : t?.displayName || t?.render?.name || t?.type?.name;
      if (name && !/^(Animated|View|Text|Pressable|Touchable|Css|Component|Unknown|ForwardRef|Fragment)/.test(name)) return name;
    }
  };
  let top;
  const screensIn = (f, found = []) => {
    for (let c = f.child; c; c = c.sibling) c.type === 'RNSScreen' ? found.push(c) : screensIn(c, found);
    return found;
  };
  const seeThrough = s => /transparent|sheet/i.test(s.memoizedProps?.stackPresentation ?? '');
  const walk = (f, inButton = false) => {
    // Tabs and screens underneath stay mounted, so skip whatever the user cannot see.
    if (f.tag === 22 && f.memoizedState) return;
    if (f.memoizedProps?.activityState === 0) return;
    if (f.type === 'RNSScreenStack') {
      const screens = screensIn(f);
      let first = screens.length - 1;
      while (first > 0 && seeThrough(screens[first])) first--;
      return screens.slice(Math.max(first, 0)).forEach(s => walk(s, inButton));
    }
    if (typeof f.type === 'string') {
      const p = f.memoizedProps ?? {};
      const node = f.stateNode?.node;
      const isText = f.type === 'RCTText' || f.type === 'RCTParagraph';
      // Libraries sometimes put objects in these props.
      const pressable = !/ScrollView/.test(f.type) && Boolean(p.onClick || p.onResponderRelease || p.accessibilityRole === 'button');
      const own = [p.accessibilityLabel, isText && textOf(f).trim(), p.placeholder].find(v => v && typeof v === 'string');
      // A whole screen can be pressable, to close the keyboard; only something short is a button with that text.
      const words = !own && pressable ? wordsOf(f).join(' ') : '';
      const label = own || (words.length <= 200 && words) || undefined;
      if (node && (!top || label || p.testID)) {
        const [left, above, width, height] = fabric.getBoundingClientRect(node, true);
        if (!top && width > 0) top = {width, height};
        const x = left + width / 2, y = above + height / 2;
        if ((label || p.testID) && width > 0 && height > 0 && x >= 0 && y >= 0 && x <= top.width && y <= top.height)
          out.push({text: label, id: p.testID || undefined, role: pressable ? 'button' : isText ? 'text' : undefined, component: owner(f), part: inButton || undefined, x, y${withSource ? ', stack: stackOf(f)' : ''}});
        if (pressable && label) inButton = true;
      }
    }
    for (let c = f.child; c; c = c.sibling) walk(c, inButton);
  };
  for (const root of roots) walk(root.current, false);
  return {top, nodes: out};
})()`;

const preview = arg => {
  if (arg.type === 'string') return arg.value;
  if ('value' in arg) return JSON.stringify(arg.value);
  const p = arg.preview;
  if (!p?.properties) return arg.description ?? arg.type;
  const body = p.properties.map(q => (p.subtype === 'array' ? q.value : `${q.name}: ${q.value}`)).join(', ');
  return arg.subtype === 'error' ? arg.description : p.subtype === 'array' ? `[${body}]` : `{${body}}`;
};

/** Keeps a debugger session open to one app, reconnecting across reloads and restarts. */
export class AppDebugger {
  #ws;
  #id = 0;
  #pending = new Map();
  #timer;
  #busy = false;

  constructor({device, metroPort, onLog, onStall, onBundle, onReload}) {
    Object.assign(this, {device, metroPort, onLog, onStall, onBundle, onReload});
    this.#timer = setInterval(() => this.#connect().catch(() => {}), 1000);
  }

  get connected() {
    return this.#ws?.readyState === WebSocket.OPEN;
  }

  close() {
    clearInterval(this.#timer);
    this.#ws?.terminate();
  }

  async #connect() {
    if (this.connected || this.#busy) return;
    this.#busy = true;
    try {
      // Expo compares Origin with this exact address and drops anything else without a reason.
      const origin = `http://127.0.0.1:${this.metroPort}`;
      const pages = await (await fetch(`${origin}/json/list`, {signal: AbortSignal.timeout(2000)})).json();
      const candidates = pages.filter(p => p.appId === this.device.appId && this.device.matches(p)).reverse();
      let ws;
      for (const page of candidates) {
        ws = await this.#open(page.webSocketDebuggerUrl, origin);
        if (ws) break;
      }
      if (!ws) return;
      ws.on('message', data => this.#receive(JSON.parse(data)));
      ws.on('close', () => {
        for (const {reject} of this.#pending.values()) reject(new Error('The app disconnected'));
        this.#pending.clear();
      });
      this.#ws = ws;
      this.connectedAt = Date.now();
      await this.call('Runtime.enable');
      await this.call('Log.enable');
      await this.#prepare();
    } finally {
      this.#busy = false;
    }
  }

  /** Two emulators can look identical to the dev server, so the app must prove which device it is on. */
  async #open(url, origin) {
    const ws = new WebSocket(url, {origin});
    ws.on('error', () => {});
    const opened = await new Promise(resolve => {
      ws.once('open', () => resolve(true));
      ws.once('close', () => resolve(false));
    });
    if (!opened) return null;
    const token = `simdeck-${crypto.randomUUID()}`;
    ws.send(JSON.stringify({id: 0, method: 'Runtime.evaluate', params: {expression: `nativeLoggingHook("${token}", 1)`}}));
    for (let i = 0; i < 4; i++) {
      await sleep(300);
      if (ws.readyState === WebSocket.OPEN && (await this.device.logged(token).catch(() => false))) return ws;
    }
    ws.terminate();
    return null;
  }

  async #prepare() {
    // Debugger stays off afterwards so a stray "debugger" statement cannot freeze the app.
    await this.call('Debugger.enable');
    await this.call('Debugger.disable');
    await this.evaluate(STALL_WATCH);
  }

  #receive(message) {
    if (message.id) {
      const waiting = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error) waiting?.reject(new Error(message.error.message));
      else waiting?.resolve(message.result);
      return;
    }
    const {method, params} = message;
    if (method === 'Runtime.consoleAPICalled') {
      const level = {warning: 'warn', error: 'error', assert: 'error'}[params.type] ?? 'info';
      const at = params.timestamp;
      this.onLog({source: 'js', level, text: params.args.map(preview).join(' '), at, stack: this.#stack(params.stackTrace, level)});
    } else if (method === 'Runtime.exceptionThrown') {
      const e = params.exceptionDetails;
      this.onLog({source: 'js', level: 'error', text: e.exception?.description ?? e.text, at: params.timestamp});
    } else if (method === 'Debugger.scriptParsed' && isMainBundle(params.url)) {
      // Hot updates and lazy chunks are announced too; only the app's own bundle can be followed.
      this.onBundle(params.url);
    } else if (method === 'Runtime.executionContextCreated' && Date.now() - this.connectedAt > 1000) {
      this.onReload();
      this.#prepare().catch(() => {});
    }
  }

  #stack(trace, level) {
    if (level !== 'error') return undefined;
    return trace?.callFrames.slice(0, 6).map(f => ({name: f.functionName, url: f.url, line: f.lineNumber + 1, column: f.columnNumber}));
  }

  call(method, params = {}, timeout = 10_000) {
    if (!this.connected) return Promise.reject(new Error('The app is not connected to the dev server'));
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} got no answer; the JS thread may be blocked`));
      }, timeout);
      const settle = fn => value => (clearTimeout(timer), fn(value));
      this.#pending.set(id, {resolve: settle(resolve), reject: settle(reject)});
      this.#ws.send(JSON.stringify({id, method, params}));
    });
  }

  async evaluate(expression) {
    const {result, exceptionDetails} = await this.call('Runtime.evaluate', {expression, returnByValue: true});
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  async heap() {
    return (await this.call('Runtime.getHeapUsage')).usedSize;
  }

  async drainStalls() {
    for (const stall of (await this.evaluate('globalThis.__simdeckStalls?.splice(0)')) ?? []) this.onStall(stall);
  }

  async tree({withSource = false} = {}) {
    const {top, nodes} = await this.evaluate(reactTree(withSource));
    if (!top) return null;
    return nodes.map(n => ({...n, x: n.x / top.width, y: n.y / top.height}));
  }

  /** Names the app's own files that put each element on screen, nearest first. */
  async sourcesOf(nodes) {
    return Promise.all(nodes.map(async ({stack}) => {
      const frames = (stack ?? []).map(frameOf).filter(Boolean);
      if (!frames.length) return undefined;
      const mapped = await this.symbolicate(frames).catch(() => []);
      const own = mapped.filter(f => f.file && f.lineNumber != null && !/^http|^\[|node_modules/.test(f.file));
      const files = new Map(own.toReversed().map(f => [f.file, `${f.file}:${f.lineNumber}`]));
      return [...files.values()].reverse().slice(0, 3);
    }));
  }

  reload() {
    return this.call('Page.reload');
  }

  /** Waits until the app has drawn its screen and stopped changing, as after a restart. */
  async settled(ms) {
    let last;
    let firstDrawn;
    for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(250)) {
      const nodes = this.connected && (await this.tree().catch(() => null));
      if (!nodes?.length) continue;
      firstDrawn ??= Date.now();
      const now = nodes.map(n => `${n.id}${n.text}`).join();
      // A clock or a carousel never stops changing, so a drawn screen is enough after a while.
      if (now === last || Date.now() - firstDrawn > 3000) return true;
      last = now;
    }
    return false;
  }

  async profile(ms) {
    await this.call('Profiler.start');
    await new Promise(r => setTimeout(r, ms));
    return (await this.call('Profiler.stop', {}, 30_000)).profile;
  }

  /** Turns bundle positions into file:line using the dev server's source maps. */
  async symbolicate(frames) {
    const stack = frames.map(f => ({methodName: f.name || '', file: f.url, lineNumber: f.line, column: f.column}));
    const res = await fetch(`http://127.0.0.1:${this.metroPort}/symbolicate`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({stack: stack.map(f => ({...f, file: cleanBundleUrl(f.file)}))}),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`The dev server could not map ${frames.length} positions (${res.status})`);
    return (await res.json()).stack;
  }
}

/** One line of a JavaScript stack, such as "at Card (http://localhost:8081/index.bundle?a=b:12:34)". */
export const frameOf = line => {
  const [, name, url, row, column] = line.match(/^\s*at (?:(.*?) \()?(?:address at )?(https?:\/\/.+?):(\d+):(\d+)\)?$/) ?? [];
  return url && {name: name ?? '', url, line: Number(row), column: Number(column)};
};

/** Hot updates and lazily loaded parts have bundle addresses too, marked as modules that do not start an app. */
export const isMainBundle = url => /\.bundle\b/.test(url) && !/modulesOnly=true|runModule=false/.test(url);

/** React Native reports "index.bundle//&a=b"; sent back as is, that address crashes Expo's dev server. */
export const cleanBundleUrl = url => url.replace(/\.bundle\/*[?&]+/, '.bundle?');
