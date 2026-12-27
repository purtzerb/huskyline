import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR} from './util.mjs';

/**
 * What a job is from the words of its order, how jobs of each kind went on each model, and the advice that comes of both.
 */

const DAY = 24 * 3_600_000;
/** Failures older than this no longer count against a model. */
const REMEMBERED = 30 * DAY;
/** This many failures of a kind put a model behind the others for it. */
const TOO_MANY = 3;
/** An order that says why it names its model is left as it is. */
export const REASON = /^\s*Model reason:/im;

const CRITICAL = /\b(?:money|payments?|billing|invoices?|refunds?|stripe|paywall|sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|passwords?|medic(?:al|ine|ation)s?|vaccin\w*|dos(?:e|age)s?|user data|customer data|migrations?|releases?|deploy(?:s|ment)?)\b/i;
const SECRET = /\b(?:customer|user|patient|client)s?'? (?:data|records?|details)|\bdatabase dump|\bsecrets?\b|\.env\b|\bpasswords?\b|\bcredentials?\b|\bproduction data\b/i;
/** Three numbered wishes or more are a long job, and a weak model forgets one of them. */
const WISH = /^\s*(?:#+\s*)?\(?\d+[.)]\s/gm;
/** Research in the web, not in a folder. */
const WEB = /\b(?:the web|online|internet|competitors?|app store|what people (?:say|write)|on x\b|twitter|reddit)/i;
const DECISION = /\bdecision records?\b|\bdocs\/decisions\b|\b(?:written|earlier|standing) decisions?\b/i;
const KIND = [
  ['review', /\breview|\bsecond opinion/i],
  ['research', /\bresearch|\bsearch (?:the web|x)\b|\bcompetitors?\b|\bwhat people (?:say|write)/i],
  ['draft', /\bdraft|\bwrite (?:a |the )?(?:post|copy|text|article|mail)/i],
  ['tests', /\b(?:write|add)(?: the)? tests?\b/i],
  ['read', /\bread (?:through|all|the)|\bsummari[sz]e|\blist (?:what|all)|\blook through/i],
  ['mechanical', /\brename|\btidy|\breformat|\bmove (?:the )?files|\bbump\b|\bmechanical\b/i],
];

/** What an order is about. What it says must not be done says nothing about what it is. */
export const classify = ({title = '', text = ''}) => {
  const asked = `${title}. ${text}`.replace(/\b(?:no|not|never|don't|without)\b[^.;,\n]*|\b\w+ nothing\b/gi, '');
  const head = `${title}. ${text.slice(0, 300)}`;
  return {
    kind: KIND.find(([, words]) => words.test(head))?.[0] ?? 'build',
    ...(CRITICAL.test(asked) && {critical: true}),
    ...(SECRET.test(asked) && {private: true}),
    ...((text.match(WISH) ?? []).length >= 3 && {long: true}),
    ...(DECISION.test(text) && {decision: true}),
    ...(WEB.test(head) && {web: true}),
  };
};

export const createLedger = ({folder = DATA_DIR, now = Date.now} = {}) => {
  const file = join(folder, 'model-results.json');
  let state = null;
  const load = async () => (state ??= await readJsonFile(file, {jobs: {}}));

  /** Keeps how each finished job went: accepted at the first try, needed fixing, or failed. */
  const record = async items => {
    await load();
    let changed = false;
    for (const item of items) {
      const before = state.jobs[item.id];
      // Once it needed fixing it stays so, also after the orders that show it are no longer kept.
      const outcome = item.failed ? 'failed' : before?.outcome === 'fixed' || item.tries > 1 ? 'fixed' : 'first';
      if (before?.outcome === outcome) continue;
      state.jobs[item.id] = {model: item.model, ...classify({title: item.what}), what: item.what, outcome, minutes: item.minutes, ...(item.tokens && {tokens: item.tokens}), at: now()};
      changed = true;
    }
    for (const [id, job] of Object.entries(state.jobs)) {
      if (now() - job.at > 3 * REMEMBERED) {
        delete state.jobs[id];
        changed = true;
      }
    }
    if (!changed) return;
    await mkdir(folder, {recursive: true, mode: 0o700});
    await writePrivate(file, state);
  };

  const failures = async () => Object.values((await load()).jobs).filter(j => j.outcome === 'failed' && now() - j.at < REMEMBERED);

  /** `(model, kind)`: whether it failed this kind too often. */
  const lowered = async () => {
    const failed = await failures();
    return (model, kind) => failed.filter(j => j.model === model && j.kind === kind).length >= TOO_MANY;
  };
  /** The model that last failed a job of this name. */
  const failedAt = async what => (await failures()).filter(j => j.what === what).sort((a, b) => b.at - a.at)[0]?.model;

  return {record, lowered, failedAt};
};

/** The advice for orders as the `task` tool takes them: one line for each that names no model or another than advised. */
export const createAdvice = ({planFor, ledger}) => {
  const choose = async ({title = '', text = ''}, orderable = true) => {
    const failed = await ledger.failedAt(title);
    return planFor({...classify({title, text}), ...(failed && {failed}), orderable});
  };
  const advise = async ({orders = []} = {}) => {
    const lines = [];
    for (const order of orders) {
      if (REASON.test(order.text ?? '')) continue;
      // Who goes first for this kind may be one that the task tool cannot start: then that is the better advice.
      const any = await choose(order, false);
      const advice = any.preferred ? any : await choose(order);
      const named = String(order.model ?? '').split(':')[0];
      if (!advice.model || named === advice.model) continue;
      lines.push(`“${order.title || 'This order'}”: ${advice.run ?? advice.model} would do (${advice.why})${advice.reviewer ? `, with a review by ${advice.reviewer}` : ''}${named ? `, not ${named}` : ''}.`);
    }
    return lines.length ? {advice: `${lines.join('\n')}\nOrder it with that model (or run “huskyline agy” where that is named), or keep yours and say why in a line "Model reason: …" in the task.`} : {};
  };
  return {choose, advise};
};
