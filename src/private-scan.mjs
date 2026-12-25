import {homedir} from 'node:os';

/**
 * Finds what must not be in a text that others get to see: the private words of a list, and what looks like somebody's
 * folder, address, machine or key. It cannot know a private thing that is neither on the list nor of a known shape.
 */

const USER = homedir().split('/').at(-1);
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Addresses and hosts that are nobody's, by the rules for examples and tests. */
const NOBODY = /@(?:[\w-]+\.)*(?:example(?:\.(?:com|org|net))?|test|local|localhost|invalid|x\.com|shop\.app)\b|^(?:git|user|t)@/i;

const SHAPES = [
  {kind: 'a home folder', find: /\/Users\/(?!name\b|you\b|kim\b|alexandrasample\b|Shared\b|x\b|me\b)[A-Za-z][\w.-]+/g},
  {kind: 'a home folder', find: /-Users-(?!name\b|kim\b|alexandrasample\b)[a-z]\w+/g},
  {kind: 'a mail address', find: /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi, fine: NOBODY},
  // The blocks set aside for documents and tests, and this Mac itself.
  {kind: 'an address of a machine', find: /(?<![\d.])(?!127\.|0\.0\.0\.0|255\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g},
  {kind: 'a Slack id', find: /\b[CUTDG]0[A-Z0-9]{8,}\b/g},
  // GitHub refuses a push for one of these, made up or not, so none is ever fine: a test puts its own together as it runs.
  {kind: 'a key', always: true, find: /\b(?:sk-(?:ant|proj)-[\w-]{16,}|(?:[sr]k|pk)_(?:live|test)_\w{10,}|whsec_\w{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_\w{20,}|xox[abeprs]-\d{8,}-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|ph[cx]_\w{30,}|GOCSPX-[\w-]{20,}|SG\.[\w-]{16,}\.[\w-]{16,})/g},
];

/** A list as a person keeps it: one word or name to a line, `#` starts a remark. */
export const wordsIn = text => text.split('\n').map(l => l.replace(/(?:^|\s)#.*$/, '').trim()).filter(Boolean);

/**
 * Every hit in `text`: {line, kind, found}. A word counts alone or as a part of a name like `acmeBilling`, `acme-web` or
 * `ACME_KEY`, but not inside another word. `fine` holds texts that were looked at and may stay;
 * a key never may.
 */
export const scan = (text, words, {fine = []} = {}) => {
  const patterns = [
    ...[USER, ...words].filter(w => w.length > 1).map(w => {
      const [lower, upper, title] = [w.toLowerCase(), w.toUpperCase(), w[0].toUpperCase() + w.slice(1)];
      // Of a short name only the ways it is really written: "kim" may be a part of something, "Kim" is somebody.
      const any = [...new Set(w.length > 3 ? [w, lower, title] : [w, title])].filter(x => x !== upper).map(escaped);
      const alone = [...any.map(x => `${x}(?![a-z0-9])`), `${escaped(upper)}(?![A-Za-z0-9])`].join('|');
      return {kind: 'a private word', find: new RegExp(`(?<![A-Za-z0-9])(?:${alone})|(?<=[a-z0-9])(?:${escaped(title)}|${escaped(upper)})(?![A-Za-z0-9]|[a-z])|(?<=[a-z0-9])${escaped(title)}(?=[A-Z])`, 'g')};
    }),
    ...SHAPES,
  ];
  return text.split('\n').flatMap((line, i) => patterns.flatMap(({kind, find, fine: nobody, always}) =>
    [...line.matchAll(find)].filter(m => !nobody?.test(m[0]) && (always || !fine.includes(m[0]))).map(m => ({line: i + 1, kind, found: m[0]}))));
};
