import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {HOME, run} from './util.mjs';

/** What is left of the owner's paid plans, per maker. An order for a maker whose plan is used up waits instead of failing. */

const OMP = join(HOME, '.local/bin/omp');
export const PROVIDERS = {anthropic: 'claude', 'google-ai-ultra': 'gemini', 'google-antigravity': 'gemini', 'xai-oauth': 'grok'};
export const PLANS = {claude: "Claude's plan", gemini: "Gemini's plan", grok: "Grok's plan"};
/** In percent. The last bit is left, as what already runs goes on using it. */
export const USED_UP = 97;
const FRESH = 60_000;

/** The plan a model runs on. omp's own choice, when none is named, is Claude. */
export const planOf = model => (/gemini|google/i.test(model ?? '') ? 'gemini' : /grok|xai/i.test(model ?? '') ? 'grok' : !model || /claude|anthropic|opus|sonnet|haiku/i.test(model) ? 'claude' : null);

/** {claude: {free, until}}: a maker is free while one of its accounts is. One that is not in the answer is not known, so not listed. */
export const readPlans = text => {
  const plans = {};
  for (const r of JSON.parse(text).reports ?? []) {
    const plan = PROVIDERS[r.provider];
    // A part for a single product or a model nobody uses here does not stop the rest.
    const limits = (r.limits ?? []).filter(l => l.amount?.used !== undefined && l.amount.unit === 'percent' && !/fable|:product:/.test(l.id));
    if (!plan || !limits.length) continue;
    const full = limits.filter(l => l.amount.used >= USED_UP);
    const until = Math.max(0, ...full.map(l => l.window?.resetsAt ?? 0));
    const known = plans[plan];
    if (!full.length) plans[plan] = {free: true};
    else if (!known) plans[plan] = {free: false, until};
    else if (!known.free) known.until = Math.min(known.until, until);
  }
  return plans;
};

/** omp's own account of the plans, as text. */
export const usageText = (more = []) => run(existsSync(OMP) ? OMP : 'omp', ['usage', '--json', ...more], {timeout: 30_000});

export const createPlans = ({read = usageText, now = Date.now} = {}) => {
  let last = null;
  let reading = null;
  return () => {
    if (last && now() - last.at < FRESH) return last.plans;
    // Not knowing must not hold back work: omp itself says when a plan is used up.
    reading ??= read().then(readPlans).catch(() => last?.plans ?? {}).then(plans => (last = {at: now(), plans}).plans).finally(() => (reading = null));
    // Asking can take half a minute, and the last answer is good enough until then.
    return last ? last.plans : reading;
  };
};
