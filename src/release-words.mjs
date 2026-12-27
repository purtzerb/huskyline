/** Releases in words the owner would use. */

const LISTED = 12;
/** Kinds of commit nobody outside notices. */
export const INNER = /^(?:chore|test|tests|ci|docs|review|refactor|style|build)$/;
export const KINDS = /^(feat|fix|perf|revert|chore|tests?|ci|docs|review|refactor|style|build)(?:\([^)]*\))?!?:\s*/i;
const REPAIRS = /^(?:fix(?:es|ed)?|correct(?:s|ed)?|repair(?:s|ed)?|stop(?:s|ped)?|no longer)\b|\b(?:no longer|again)\b/i;
const ADDS = /^(?:add(?:s|ed)?|new|let)\b/i;

export const flat = (text, most = 200) => {
  const line = String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
};
const upper = text => text.charAt(0).toUpperCase() + text.slice(1);

/** What a commit is for, without its kind and numbers. Null for what nobody notices. `sort` is new, better or fixed. */
export const plainSubject = subject => {
  const text = subject.replace(/^#?\d+:?\s+/, '').replace(/(?:\s*\(#\d+\))+$/, '');
  const [all, named] = text.match(KINDS) ?? ['', ''];
  const kind = named.toLowerCase();
  if (INNER.test(kind)) return null;
  const plain = flat(upper(text.slice(all.length)));
  // Where a repo names no kinds, only plain words for it count; the rest is a change.
  const sort = kind === 'feat' ? 'new' : kind === 'fix' ? 'fixed' : kind ? 'better' : REPAIRS.test(plain) ? 'fixed' : ADDS.test(plain) ? 'new' : 'better';
  return {text: plain, sort};
};

/** Each change that somebody notices once, what counts most first, and how many there are that nobody does. */
const noticed = commits => {
  const seen = new Set();
  const list = [];
  const inner = [];
  for (const c of commits) {
    // Until its own sentence is written (release-sentences.mjs), its subject has to do.
    const own = c.said === undefined ? plainSubject(c.subject) : c.said;
    if (!own) inner.push(flat(c.subject));
    else if (!seen.has(own.text)) {
      seen.add(own.text);
      list.push({text: own.text, sort: own.sort, weight: own.weight ?? (own.sort === 'new' ? 1.5 : 1)});
    }
  }
  return {list: list.sort((a, b) => b.weight - a.weight), inner};
};

/** One sentence for a pile of changes: the one that most people notice. */
export const gist = commits => {
  const {list, inner} = noticed(commits);
  return {count: commits.length, text: list[0]?.text ?? '', more: Math.max(0, list.length - 1), inner: inner.length, list: list.slice(0, LISTED).map(l => l.text)};
};

/** All of it, as [{title, list, more}]. What nobody notices comes last, with `inner`. */
export const sorted = (commits, most = 30) => {
  const {list, inner} = noticed(commits);
  const groups = [['New', 'new'], ['Better', 'better'], ['Fixed', 'fixed']].flatMap(([title, sort]) => {
    const own = list.filter(l => l.sort === sort).map(l => l.text);
    return own.length ? [{title, list: own.slice(0, most), more: Math.max(0, own.length - most)}] : [];
  });
  return inner.length ? [...groups, {title: 'Smaller things', inner: true, list: inner.slice(0, most), more: Math.max(0, inner.length - most)}] : groups;
};

const NUMBER = String.raw`\b(?:[a-z]+(?:/[\w.]+)*/\d{4}-\d\d-\d\d-\d{4}|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40})\b`;
/** The commits and tags a text names. They stand at the very end of an entry. */
export const numbersIn = text => [...String(text ?? '').matchAll(new RegExp(NUMBER, 'g'))].map(m => m[0]);
/** The text without them. */
export const unnumbered = text => String(text ?? '').replace(new RegExp(`\\s*\\([^()]*${NUMBER}[^()]*\\)|\\s*${NUMBER}`, 'g'), '');

const field = (body, name) => body?.match(new RegExp(`^${name}: (.*)$`, 'm'))?.[1];
const ended = text => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** What a release tag says about its tests, as sentences: what passed, and what was left out and why. */
export const testsIn = body => {
  const [e2e, gate, checks, smoke] = ['e2e', 'gate', 'checks', 'smoke'].map(name => field(body, name));
  const skipped = gate?.match(/^STAGING CHECK SKIPPED: (.*)$/)?.[1];
  return [
    ...(e2e === 'passed' ? [{ok: true, text: 'The whole test on an iPhone and an Android phone passed.'}] : e2e?.startsWith('skipped') ? [{ok: false, text: ended(`Left out: the whole test on both phones. ${flat(upper(e2e.replace(/^skipped:?\s*/, '')), 300)}`)}] : []),
    ...(/journey passed/.test(gate ?? '') ? [{ok: true, text: 'It ran on the test server first, and a walk through it like a user passed.'}] : gate?.startsWith('staging-verified') ? [{ok: true, text: 'It ran on the test server first.'}] : []),
    ...(skipped ? [{ok: false, text: ended(`Left out: the test server. ${flat(upper(skipped), 300)}`)}] : []),
    ...(checks?.includes('passed') || field(body, 'journey')?.startsWith('passed') ? [{ok: true, text: 'All automatic tests passed.'}] : []),
    ...(smoke?.includes('answered') ? [{ok: true, text: 'Every address of the server answered afterwards.'}] : []),
  ];
};
/** The version of the app from the store that an update needs, or null. */
export const runtimeIn = body => field(body, 'runtime') ?? null;
export const isRollback = body => Boolean(field(body, 'rollback-override'));
