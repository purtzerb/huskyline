import {SETTINGS} from './util.mjs';


/**
 * What must never be stored, logged or shown to a model: login codes, passwords, keys, and bank or health details. In
 * doubt a message is left out, and counted where the owner can see it. Work about logins and passwords is not a secret.
 */

const SECRETS = [
  // Login codes
  /\b(?:verification|security|login|log-?in|sign-?in|one[- ]time|2fa|auth(?:entication)?|confirmation|access|wi-?fi|door|gate|alarm)\s+(?:code|pin|passcode)\b[^\n]{0,25}\d/i,
  /(?<!\b(?:status|error|zip|postal|area|exit|response|http|country|promo|discount|source|bar|qr)[ -]?)\b(?:code|passcode|pin|otp)\b[^\n]{0,25}?\b\d{3}[- ]?\d{1,5}\b/i,
  /\b(?:2fa|mfa|otp|one[- ]time)\b[^\n]{0,20}\d{3}/i, /\b\d{3}[- ]?\d{1,5}\b is your\b/i, /\bG-\d{6}\b/,
  /\b(?:use|enter|type)\b[^\n]{0,15}\b\d{3}[- ]?\d{3,5}\b/i, /\b\d{3}[- ]?\d{3,5}\b\s+(?:is\s+)?(?:to|for)\s+(?:your\s+)?(?:sign|log|verif|confirm|unlock)/i,
  /(?<!\b(?:[Ss]tatus|[Ee]rror|[Zz]ip|[Pp]ostal|[Aa]rea|[Ee]xit|[Rr]esponse|[Hh]ttp|[Cc]ountry|[Pp]romo|[Dd]iscount|[Ss]ource|[Bb]ar|[Qq]r|[Pp]roduct|[Oo]rder)[ -]?)\b(?:code|passcode|pin|otp|2fa)\b\s*(?:is|:|=)?\s*(?:(?:\d[ -]?){4,8}\b|(?=[A-Z-]*\d)[A-Z\d][A-Z\d-]{3,9}\b)/,
  // Names and passwords written as "login: bob"; after "is" only what looks like a value
  /\b(?:log-?in|user ?name|creds?|credentials?|wi-?fi(?: (?:key|name))?)\b\s*[:=]\s*\S+/i,
  /\b(?:log-?in|user(?: ?name)?|creds?|credentials?|wi-?fi(?: (?:key|name))?)\b\s*(?:is|are|-)\s*["'`]?(?=[^\s]*\d)[^\s]{4,}/i,
  /\blog-?in\b[^\n]{0,40}(?:\bis\b|:|=)\s*(?:\S*[@\d]\S*\s*(?:\/|\||,|and\b)\s*\S+|\S+\s*[/|]\s*(?=\S*\d)\S+)/i,
  /\bpass\b(?! rates?\b)[^\n]{0,30}(?:\bis\b|:|=)\s*["'`]?(?=\S*\d)\S{4,}/i, /\bpass\b\s*(?:[:=]|is\b)\s*\S+/i, /\b(?:log-?in|user ?name|user)\b[^\n]{1,40}\bpass\b\s+\S+/i,
  // Keys
  /\b(?:api[ _-]?key|secret|token|private key|client[ _-]?secret|bearer)\b\s*(?:is|:|=)?\s*["'`]?[\w./+-]{16,}/i,
  /\b[A-Z][A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASS|PWD|PASSWORD)\s*[=:]\s*\S+/, /\w:\/\/[^\s/:@]+:[^\s@]+@/, /[?&](?:token|code|key|sig|signature|password|secret)=[\w%-]{6,}/i,
  /-----BEGIN [A-Z ]*KEY-----/, /\b(?:sk|pk|rk|ghp|gho|xox[abeprs]|AKIA|AIza)[-_A-Za-z0-9]{14,}/, /onetimesecret|1password\.com\/share/i,
  /(?<![\w/=.#-])(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{32,}(?![\w/])/,
];

/** Bank, cards and identity numbers written out. */
const NUMBERS = [
  /\b(?:routing|account|acct|iban|swift|sort code)\b[^\n]{0,20}?(?:#|no\.?|number|:)?\s*[A-Z]{0,2}\d[\d -]{6,}/i, /\b\d{3}-\d{2}-\d{4}\b/, /\b(?:\d[ -]?){15,16}\b/,
  // A card can be many things, so only the length of a payment card counts
  /\bcard\b[^\n]{0,20}?(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/i,
  /\b(?:ssn|social security|tax id|passport (?:no|number)|driver'?s licen[cs]e)\b[^\n]{0,25}\d{3}/i, /\bcv[vc]2?\b/i, /\bexp(?:iry|ires|iration)?\b\.?(?: date)?[: ]*\d{1,2}\s*\/\s*\d{2,4}\b/i,
];
/** Somebody's money, without a number that opens anything. */
const MONEY = [
  /\b(?:account|card|acct)\b[^\n]{0,20}\bending (?:in|with)\s+\d{4}\b/i, /\bbalance\b[^\n]{0,40}[$€£]\s?\d/i, /[$€£]\s?\d[^\n]{0,30}\bbalance\b/i,
  /\b(?:account balance|available balance|payment due|bank statement|direct deposit)\b/i,
];

const ILL = String.raw`(?:diagnos(?:is|ed)|prescri(?:ption|bed)\w*|lab (?:results?|work)|test results|biops\w+|mri|blood (?:tests?|work|pressure|sugar|type)|heart rate|mychart|patient portal|dosage|chemo\w*|stds?(?! ?(?:dev|err|out|in|lib)\b)|therap(?:y|ist)|pregnan\w+|clinics?|surge(?:ry|on)\w*|hospitals?|medications?|meds|pharmacy|symptoms?|doctor'?s?|dentist|urgent care|health insurance|cancer|leuk[ae]*mi\w+|diabet\w+|tumou?rs?|alzheimer\w*|parkinson\w*|hiv|adhd|antidepress\w+|antibiotics?${(SETTINGS.healthWords ?? []).map(w => `|${w}`).join('')})`;
/** A screen, a word or a bug in an app about health is work: "the vet clinic page", "a medications screen", "symptoms of the crash". */
const ABOUT_APP = new RegExp(String.raw`\b${ILL}(?: \w+)? (?:pages?|screens?|tabs?|lists?|buttons?|fields?|forms?|features?|checkers?|trackers?|reminders?|sections?|categor(?:y|ies)|filters?|search|exports?|icons?|menus?|views?|api|endpoints?|tables?|labels?|widgets?|notifications?|logs?)\b|\bsymptoms? of (?:the|this|that|a) (?:\w+ ){0,2}(?:bug|crash|issue|leak|outage|error|problem)\b`, 'gi');
const PERSONAL = new RegExp(String.raw`\b${ILL}\b`, 'i');
/** Somebody's own health all the same: a dose, "my", a relative, or a name with it, as in "Dana medication list". */
const SOMEBODY = [
  /\b\d+(?:\.\d+)?\s?(?:mg|mcg|ml|iu|pills?|tablets?)\b/i, new RegExp(String.raw`\b(?:my|their|her|(?:mom|dad|mother|father|wife|husband|partner|daughter|son)(?:['’]?s)?)(?: (?!(?:vet|pet|dog|cat|animal|app)\b)\w+)? ${ILL}\b`, 'i'),
  new RegExp(String.raw`\b(?!(?:The|A|An|Add|Fix|New|Old|Pets?|Vet|Dog|Cat|Animal|Show|Hide|Update|Remove|Move|Make|Rename|Edit|Change|Delete|Create|Build|Test|Check|Open|Save|Sort|Put|Use|Our|Your|Their|This|That|Each|Every|All|No|Android|Web|App|And|On|In|For|When|If)\b)[A-Z][a-z]+ ${ILL}\b`),
  /\b(?!(?:It|Let|That|What|There|Here|They|She|Who|Where|How)\b)[A-Z][a-z]+['’]s\b/, /\b(?:for|of) (?!(?:Android|Google|Apple)\b)[A-Z][a-z]+\b/,
];
const HEALTH = {test: text => PERSONAL.test(SOMEBODY.some(p => p.test(text)) ? text : text.replace(ABOUT_APP, ''))};

const WORD = String.raw`(?:pass ?words?|passwd|passphrase|passcode|pwd?|log-?in details|credentials?)`;
/** What makes it work on a feature and not a password: "password reset", "password field". */
const FEATURE = String.raw`(?:[ -]+(?:re-?sets?|pages?|fields?|forms?|e-?mails?|managers?|polic(?:y|ies)|flows?|screens?|inputs?|links?|buttons?|rules?|protect\w*|hash\w*|validation|strength|requirements?|settings?|bugs?|errors?|issues?|prompts?|box(?:es)?|updates?|changes?|rotation|recovery|reviews?|logic|checks?|storage|handling|less))`;
const NAMED = new RegExp(String.raw`\b${WORD}\b`, 'i');
const ABOUT_FEATURE = new RegExp(String.raw`\b${WORD}\b(?=${FEATURE}\b)`, 'gi');
/** Whose password in general: "users cannot change their password". */
const ABOUT_USERS = new RegExp(String.raw`\b(?:users?|customers?|people|staff|sellers?|buyers?|members?|they|their|everyone|nobody|somebody|someone)\b[^.\n]{0,60}\b${WORD}\b(?!\s*(?:is|was|are|:|=|-|to)\s)`, 'gi');
const VALUE = String.raw`["'${'`'}]?(?=\S*[\d!@$%^&*_])\S{4,}`;
const WITH_VALUE = [
  new RegExp(String.raw`\b${WORD}\b[^\n]{0,40}?(?::|=|\b(?:is|was|to|as)\b|-)\s*${VALUE}`, 'i'), new RegExp(String.raw`\b${WORD}\b\s*[:=]\s*\S+`, 'i'), new RegExp(String.raw`\b${WORD}\b\s+${VALUE}`, 'i'),
];

/** 'given' when it holds a password, 'talk' when it is about one that may follow, or null for ordinary work. */
const passwordIn = text => {
  if (!NAMED.test(text)) return null;
  if (WITH_VALUE.some(p => p.test(text))) return 'given';
  const rest = text.replace(ABOUT_FEATURE, '').replace(ABOUT_USERS, '');
  return NAMED.test(rest) ? 'talk' : null;
};

const ASKS_CODE = /\b(?:send|give|share|text|tell|forward|read|need|got|get|have|what(?:'?s| is| was)?|which)\b[^\n]{0,40}\b(?:code|2fa|otp|pin)\b\s*(?:please|pls|again|now)?\s*[?.!]*\s*$/i;

/** "What is the login for staging?" is answered with the login itself. */
const ASKS_LOGIN = /\b(?:send|give|share|text|tell|need|have|forgot|remind|what(?:'?s| is| was)?)\b[^\n]{0,25}\blog-?ins?\b(?:\s+(?:info|for|to)\b[^\n?.]{0,30})?\s*[?.!]*\s*$/i;

/** Mail breaks its lines anywhere, so a value may stand on the next one. */
const joined = text => text.replace(/(\S)[ \t]*\n[ \t]*(?=\S)/g, '$1 ');
/** Names that only look like a password, such as a town called "Otter Pass" (`notPasswords` in the settings). With a colon after one, it stays suspicious. */
const NAMES = (SETTINGS.notPasswords ?? []).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const NO_PASSWORD = NAMES.length ? new RegExp(String.raw`\b(?:${NAMES.join('|')})\b(?!\s*[:=])`, 'g') : null;
const withoutNames = text => (NO_PASSWORD ? text.replace(NO_PASSWORD, 'there') : text);
const isSecret = said => {
  const text = withoutNames(said);
  return [text, joined(text)].some(t => [...SECRETS, ...NUMBERS, ...MONEY].some(p => p.test(t)) || passwordIn(t) === 'given');
};
/** What not even the owner's own memory keeps: whatever opens or identifies something. `isHealth` is told apart, as the memory decides on it by itself. */
export const isKey = said => {
  const text = withoutNames(said);
  return [text, joined(text)].some(t => [...SECRETS, ...NUMBERS].some(p => p.test(t))) || Boolean(passwordIn(text));
};
export const isMoney = text => MONEY.some(p => p.test(text));
export const isHealth = text => HEALTH.test(text);
/** Only when a name or "my" stands beside it: for the name of a topic, where "Vet clinics" is everyday work. */
export const isSomebodysHealth = text => SOMEBODY.some(p => p.test(text)) && PERSONAL.test(text);
/** Words about an app for animals speak of medicines and clinics all day. Without a word of that, it is about a person. */
const OF_PETS = new RegExp(String.raw`\b(?:${['pets?|vets?|dogs?|cats?|animals?|app|api|kennels?|sitters?|care (?:lists?|sheets?|text)|owners?', ...(SETTINGS.memory?.workWords ?? [])].join('|')})\b`, 'i');
export const isPersonsHealth = text => isSomebodysHealth(text.replace(ABOUT_APP, '')) || (HEALTH.test(text) && !OF_PETS.test(text));
export const isPrivate = text => HEALTH.test(text) || isSecret(text) || passwordIn(text) === 'talk';

/** What is said around this may be the secret itself, or go on about somebody's health. */
export const tellsMore = text => HEALTH.test(text) || Boolean(passwordIn(text)) || ASKS_LOGIN.test(text);

/** A message that ends by naming a code or number, as in "The door code is" or "routing number for the wire:". */
const NAMES_NUMBER = /\b(?:(?:door|gate|garage|building|alarm|access|entry|entrance|lock|locker|safe|security|verification|log-?in|sign-?in|confirmation|auth(?:entication)?|one[- ]time|2fa|sms|wi-?fi|backup|recovery|key ?pad|unlock) ?codes?|passcodes?|pins?|otp|2fa|(?:safe|lock|locker|padlock|door|gate) comb(?:o|ination)s?|comb(?:o|ination)(?= (?:is|for)\b|\s*:)|routing(?: (?:number|no\.?))?|(?:account|acct) (?:number|no\.?)|iban|ssn|social security(?: number)?|tax id|passport (?:number|no\.?))(?: (?:for|to|of|at) [^\n.?!]{1,40}?)?(?: (?:is|are))?\s*[:=-]*$/i;
/** In a team that builds software "here is the code" mostly means another kind, so then only a bare number counts. */
const NAMES_CODE = /(?<!\b(?:status|error|zip|postal|area|exit|response|http|country|promo|discount|source|bar|qr|product|order|grade|tracking)[ -]?)\bcode(?: (?:for|to|of|at) [^\n.?!]{1,40}?)?(?: is)?\s*[:=-]*$/i;
const BARE_NUMBER = /^[^\w#$€£]{0,3}\d(?:[ .-]?\d){2,19}\W{0,3}$/;
const bare = text => text.replace(/[*_`"“”]/g, '').trim();
const isGiven = (text, lead) => {
  if (BARE_NUMBER.test(text)) return true;
  if (!lead.sure || /[#$€£]\s?\d/.test(text)) return false;
  const words = text.split(/\s+/).length;
  return words === 1 ? /^[\w@!%&.-]{4,30}$/.test(text) && /\d|[A-Z].*[A-Z]/.test(text) : words <= 4 && text.replace(/\D/g, '').length >= 3;
};
const FEW_MINUTES = 5 * 60_000;
/** The codes and numbers somebody sends by themselves, right after their message that names them. */
const givenNext = messages => {
  const given = new Set();
  const leads = new Map();
  for (const m of messages.toSorted((a, b) => a.at - b.at)) {
    const who = m.address ?? m.from;
    const text = bare(m.text);
    const lead = leads.get(who);
    if (lead && m.at - lead.at <= FEW_MINUTES && isGiven(text, lead)) {
      given.add(m);
      lead.used = true;
      continue;
    }
    const sure = NAMES_NUMBER.test(text);
    if (sure || NAMES_CODE.test(text)) leads.set(who, {at: m.at, sure});
    else if (lead?.used) leads.delete(who);
  }
  return given;
};

const NEAR = 20 * 60_000;
/**
 * The messages that may be read. A password often comes alone in the next message, a login code too, and talk about
 * somebody's health goes on without the telling words, so what was said around those is left out as well.
 */
export const readable = (messages, isLeftOut = isSecret) => {
  const at = test => messages.filter(m => test(m.text)).map(m => m.at).sort((a, b) => a - b);
  // Finds the first one that is not too long before, as a document can have very many lines.
  const near = (times, m) => {
    let [from, to] = [0, times.length];
    while (from < to) {
      const middle = (from + to) >> 1;
      if (times[middle] <= m.at - NEAR) from = middle + 1;
      else to = middle;
    }
    return times[from] < m.at + NEAR;
  };
  const around = at(tellsMore);
  const codes = at(text => ASKS_CODE.test(text));
  const given = givenNext(messages);
  return messages.filter(m => !isLeftOut(m.text) && !given.has(m) && !near(around, m) && !(near(codes, m) && (/\d/.test(m.text) || ASKS_CODE.test(m.text))));
};

/*
 * The owner's own talks with their assistant and the history of their code. People's mail is left out in wide circles around anything
 * secret; here that cost a third of what they said, as nearly every day of work speaks of a login or a medicine for pets.
 */

/** A key itself, not talk about one. */
export const isGivenKey = text => [text, joined(text)].some(t => [...SECRETS, ...NUMBERS].some(p => p.test(t))) || passwordIn(text) === 'given';
/** What nobody has to see of our own work: a key, bank numbers, or somebody's health. */
export const isPrivateWork = text => isGivenKey(text) || isMoney(text) || isPersonsHealth(text);
/** A text without the sentences that hold a key. A key alone in its line goes with the line before that names it. */
export const withoutKeys = text => {
  if (!isGivenKey(text) && !text.split('\n').some(l => NAMES_NUMBER.test(bare(l)))) return text;
  const parts = text.split(/((?<=[.!?])[ \t]+|\n)/);
  let out = '';
  let named = false;
  for (let i = 0; i < parts.length; i += 2) {
    const [part, gap = ''] = [parts[i], parts[i + 1]];
    const alone = part.trim() && !/\s/.test(part.trim());
    if (!(isGivenKey(part) || (named && (alone || /\d{3}/.test(part))))) out += part + gap;
    if (part.trim()) named = NAMES_NUMBER.test(bare(part)) || Boolean(passwordIn(part)) || ASKS_CODE.test(part);
  }
  return isGivenKey(out) ? '' : out;
};
/** The messages of an own chat without keys: neither those in a sentence, nor one sent by itself after it was asked for. */
export const ownWords = messages => {
  const given = givenNext(messages);
  let asked = -Infinity;
  return messages.toSorted((a, b) => a.at - b.at).flatMap(m => {
    const alone = !/\s/.test(m.text.trim()) && m.text.trim().length < 80;
    const isAnswer = m.at - asked < 15 * 60_000 && alone && !/^(?:yes|no|ok(?:ay)?|done|go|sure|thanks?|[\d]{1,2})[.!]*$/i.test(m.text.trim());
    if (ASKS_LOGIN.test(m.text) || ASKS_CODE.test(m.text) || passwordIn(m.text)) asked = m.at;
    if (given.has(m) || isAnswer) return [];
    const text = withoutKeys(m.text);
    return text.trim() ? [text === m.text ? m : {...m, text}] : [];
  });
};
