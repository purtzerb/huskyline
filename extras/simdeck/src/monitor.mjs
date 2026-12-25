import {MB, median} from './util.mjs';

const HISTORY_MS = 10 * 60_000;
const SETTLE_MS = 3000;
const JUDGE_MS = 11_000;
const LEAK_BUCKETS = 6;
const LEAK_BUCKET_MS = 15_000;

const METRICS = {
  cpu: {label: 'CPU', unit: v => `${Math.round(v)}%`, rise: 15, ratio: 1.3},
  memory: {label: 'App memory', unit: v => `${Math.round(v / MB)} MB`, rise: 40 * MB, ratio: 1.08},
  heap: {label: 'JS memory', unit: v => `${Math.round(v / MB)} MB`, rise: 15 * MB, ratio: 1.12},
};

export const summarize = samples =>
  Object.fromEntries(
    Object.keys(METRICS).map(key => [key, median(samples.map(s => s[key]).filter(v => v != null))]),
  );

/** Metrics that rose enough, in both absolute and relative terms, to be worth a look. */
export const compare = (before, after) =>
  Object.entries(METRICS).flatMap(([key, m]) => {
    const [a, b] = [before[key], after[key]];
    if (a == null || b == null || b - a < m.rise || b < a * m.ratio) return [];
    return [{metric: key, before: a, after: b, text: `${m.label} went from ${m.unit(a)} to ${m.unit(b)}`}];
  });

export const describe = values =>
  Object.fromEntries(Object.entries(METRICS).map(([k, m]) => [k, values[k] == null ? null : m.unit(values[k])]));

/** Watches one device's samples and raises flags when something looks wrong. */
export class Monitor {
  samples = [];
  #change;
  #quietUntil = 0;
  #lastBusyFlag = 0;
  #lastLeakFlag = 0;

  constructor(flag, now = Date.now) {
    this.flag = flag;
    this.now = now;
  }

  between(from, to = Infinity) {
    return this.samples.filter(s => s.at >= from && s.at <= to);
  }

  /** A new process or a full reload makes older samples useless as a baseline. */
  reset() {
    this.samples = [];
    this.#change = undefined;
    this.#quietUntil = this.now() + 8000;
  }

  changed(what) {
    const at = this.now();
    // Several quick edits share the baseline from before the first one.
    const baseline = this.#change?.baseline ?? summarize(this.between(Math.max(at - 10_000, this.#quietUntil)));
    this.#change = {at, what, baseline};
    this.#quietUntil = at + SETTLE_MS;
  }

  stalled({at, ms}) {
    if (at < this.#quietUntil) return;
    this.flag('stall', `The JS thread froze for ${Math.round(ms)} ms, so taps and JS animations stopped`);
  }

  add(sample) {
    this.samples.push(sample);
    while (this.samples[0].at < sample.at - HISTORY_MS) this.samples.shift();
    this.#judgeChange(sample.at);
    this.#checkBusy(sample.at);
    this.#checkLeak(sample.at);
  }

  #judgeChange(at) {
    const change = this.#change;
    if (!change || at < change.at + JUDGE_MS) return;
    this.#change = undefined;
    const after = summarize(this.between(change.at + SETTLE_MS));
    for (const {text} of compare(change.baseline, after))
      this.flag('change', `${text} after editing ${change.what}`, 'Hot reload adds some memory itself. Confirm with perf_run before and after.');
  }

  #checkBusy(at) {
    if (at < this.#quietUntil + 10_000 || at < this.#lastBusyFlag + 60_000) return;
    const recent = this.between(at - 10_000).filter(s => s.cpu != null);
    if (recent.length < 8) return;
    const cpu = median(recent.map(s => s.cpu));
    if (cpu < 90) return;
    this.#lastBusyFlag = at;
    this.flag('busy', `CPU has stayed near ${Math.round(cpu)}% for 10 seconds`, 'Run cpu_profile to see which functions are responsible.');
  }

  /** Garbage collection makes memory saw-tooth, so only a rising floor counts as a leak. */
  #checkLeak(at) {
    const span = LEAK_BUCKETS * LEAK_BUCKET_MS;
    const start = at - span;
    if (start < this.#quietUntil || at < this.#lastLeakFlag + 5 * 60_000) return;
    if (!this.samples.length || this.samples[0].at > start + LEAK_BUCKET_MS / 2) return;
    const floors = Array.from({length: LEAK_BUCKETS}, (_, i) => {
      const from = start + i * LEAK_BUCKET_MS;
      const heaps = this.between(from, from + LEAK_BUCKET_MS).map(s => s.heap).filter(v => v != null);
      return heaps.length ? Math.min(...heaps) : null;
    });
    if (floors.includes(null)) return;
    const rising = floors.every((v, i) => i === 0 || v > floors[i - 1]);
    const growth = floors.at(-1) - floors[0];
    if (!rising || growth < 10 * MB) return;
    this.#lastLeakFlag = at;
    this.flag('leak', `JS memory kept climbing for ${span / 1000} seconds, up ${Math.round(growth / MB)} MB, and was never freed`);
  }
}
