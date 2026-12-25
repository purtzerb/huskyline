/** Hides anything that looks like a password, key or token before text from a session is shown. */

// What a secret is called, with what may follow in the same name, as in `SECRET_KEY` or `DB_PASSWORD_PROD`.
const NAME = String.raw`(?:password|passwd|passcode|pwd|(?<=_)pass(?![a-z])|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?key|credential)s?(?:_[a-z0-9]{1,30}){0,4}`;
// `:`, `=`, `=>`, `:=`, a table's `|` or "is", with any quoting, escaping or bold around it
const GIVEN = String.raw`[\\*"'\x60\]]{0,8}[ \t]*(?:=>|:=|==?|:|\||\bis\b)[ \t]*(?:\*{1,3}[ \t]*)?`;
// One value on a command line: quoted, spaces and all, or a single word
const WORD = String.raw`(?:"[^"\n]*"|'[^'\n]*'|[^\s"']+)`;
const rule = (source, shown, flags = 'gi') => [new RegExp(source, flags), shown];

// No rule may look ahead without limit from many places in one text: the whole server waits while it runs.
const RULES = [
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g, '••••'],
  // Keys that say what they are by how they start
  [/\b(?:sk-[\w-]{16,}|[sr]k_(?:live|test)_\w{10,}|whsec_\w{10,}|gh[pousr]_\w{16,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abeprs]-[\w-]{10,}|A[KS]IA[0-9A-Z]{16}|AIza[\w-]{30,}|ya29\.[\w-]{20,}|sntry[su]_[\w=-]{20,}|npm_\w{30,}|SG\.[\w-]{16,}\.[\w-]{16,})/g, '••••'],
  [/(?<![\w-])eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g, '••••'],
  // Addresses that are themselves the secret
  [/(https:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)|(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks)\/)[\w/-]+/g, '$1••••'],
  // A password in an address, database connection strings included. It may itself hold `@` or `/`.
  [/\b([a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@'"]{0,100}):(?!\d*(?:[/?#\s'"]|$))[^\s'"]{1,200}@/gi, '$1:••••@'],
  rule(String.raw`(\b(?:set-)?cookie[\\"']{0,3}[ \t]*:[ \t]*["']?)[^\n"']{4,}`, '$1••••'),
  rule(String.raw`(\bauthorization[\\"']{0,3}[ \t]*[:=][ \t]*[\\"']{0,3}(?:[a-z][\w-]{0,20}[ \t]+)?)[^\s"'\\,]{4,}`, '$1••••'),
  [/\b(Bearer|Basic)\s+(?=[\w+/=.~-]*\d)[\w+/=.~-]{12,}/g, '$1 ••••'],
  rule(String.raw`([?&](?:sig|signature|key|auth|code|x-amz-signature|x-goog-signature)=)[^&\s"'#]{4,}`, '$1••••'),
  // Command lines
  rule(String.raw`((?<!\S)(?:-u|--user|--proxy-user)[ \t=]*)(?:(["'])([^\s:"']{1,80}:)(?:(?!\2)[^\n]){1,200}\2|([^\s:"']{1,80}:)[^\s"']+)`, '$1$2$3$4••••$2', 'g'),
  rule(String.raw`(\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n|;&]{0,200}?[ \t]-p)(?!••••)${WORD}`, '$1••••', 'g'),
  rule(String.raw`(\bsshpass[ \t]+-p[ \t]*|\bredis-cli\b[^\n|;&]{0,200}?[ \t]-a[ \t]+)${WORD}`, '$1••••', 'g'),
  rule(String.raw`(--(?:password|passwd|pass|token|secret|client-secret|api-key)(?:=|[ \t]+))(?!-)${WORD}`, '$1••••'),
  // Anything given to a name that says it is secret: first a quoted value, whole, then a bare one
  rule(String.raw`(${NAME}${GIVEN})(\\{0,3}["'\x60])(?!••••)(?:(?!\2)[^\n]){1,400}\2`, '$1$2••••$2'),
  rule(String.raw`(${NAME}${GIVEN})(\\{0,3}["'\x60]?)(?!••••)[^\s"'\x60\\,;&|]{4,}`, '$1$2••••'),
  [/\b([A-Z0-9_]{0,60}(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD)[A-Z0-9_]{0,60}=)(["']?)(?!••••)[^\s"']{4,}/g, '$1$2••••'],
  // A long jumble of capitals, small letters and digits is a key; commit ids and file names are not
  [/(?<![\w+=-])(?=[\w+=-]*[a-z])(?=[\w+=-]*[A-Z])(?=[\w+=-]*\d)[A-Za-z0-9_+=]{32,}(?![\w+=-])/g, '••••'],
  [/\b[0-9a-f]{48,}\b/gi, '••••'],
];

export const mask = text => RULES.reduce((out, [pattern, shown]) => out.replace(pattern, shown), text);

const MOST_KEPT = 500;
const masked = new Map();

/** For text asked for on every poll, so that it is masked only the first time. */
export const maskOnce = text => {
  let out = masked.get(text);
  if (out === undefined) {
    masked.set(text, (out = mask(text)));
    if (masked.size > MOST_KEPT) masked.delete(masked.keys().next().value);
  }
  return out;
};
