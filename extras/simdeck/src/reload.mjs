import WebSocket from 'ws';
import {cleanBundleUrl} from './debugger.mjs';

const fileOf = ([, code] = [], url) => {
  const path = url ?? code?.match(/sourceURL=(\S+)/)?.[1];
  if (!path) return null;
  return decodeURIComponent(path.replace(/^https?:\/\/[^/]+\//, '').replace(/\.bundle.*$|\?.*$/, ''));
};

/** Follows the dev server's hot-reload channel to know when an edit reached the app, or broke the build. */
export class ReloadWatcher {
  #ws;
  #timer;
  #url;
  #startedAt;
  #files = [];
  #initial = true;

  constructor({metroPort, onStart, onUpdate}) {
    Object.assign(this, {metroPort, onStart, onUpdate});
  }

  follow(bundleUrl) {
    const url = new URL(cleanBundleUrl(bundleUrl));
    url.host = `127.0.0.1:${this.metroPort}`;
    if (this.#url === url.toString()) return;
    this.#url = url.toString();
    clearInterval(this.#timer);
    this.#ws?.terminate();
    this.#ws = undefined;
    this.#connect();
    this.#timer = setInterval(() => this.#connect(), 1500);
  }

  close() {
    clearInterval(this.#timer);
    this.#ws?.terminate();
  }

  #connect() {
    if (this.#ws && this.#ws.readyState <= WebSocket.OPEN) return;
    const ws = new WebSocket(`ws://127.0.0.1:${this.metroPort}/hot`, {origin: `http://127.0.0.1:${this.metroPort}`});
    this.#ws = ws;
    this.#initial = true;
    ws.on('error', () => {});
    ws.on('open', () => ws.send(JSON.stringify({type: 'register-entrypoints', entryPoints: [this.#url]})));
    ws.on('message', data => this.#receive(JSON.parse(data)));
  }

  #receive({type, body}) {
    if (type === 'update-start') {
      this.#startedAt = Date.now();
      this.#files = [];
      this.#initial = body?.isInitialUpdate ?? this.#initial;
      if (!this.#initial) this.onStart();
    } else if (type === 'update') {
      const modules = [...(body.added ?? []), ...(body.modified ?? [])];
      this.#files = modules.map(m => fileOf(m.module, m.sourceURL)).filter(Boolean);
    } else if (type === 'update-done') {
      const wasInitial = this.#initial;
      this.#initial = false;
      if (!wasInitial && this.#files.length) this.#finish({files: this.#files});
    } else if (type === 'error' && /graph .* was not found|revision .* was not found/i.test(body.message)) {
      // The dev server restarted and has not built this app yet; try again rather than blame the edit.
      this.#ws.terminate();
    } else if (type === 'error') {
      this.#finish({files: this.#files, error: body.message ?? body.type});
    }
  }

  #finish(update) {
    const at = Date.now();
    this.onUpdate({at, ms: at - (this.#startedAt ?? at), ...update});
  }
}
