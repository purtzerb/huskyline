import {readFile} from 'node:fs/promises';
import {fileOf} from './talk.mjs';

/**
 * What the person typed into a chat, read from the chat's own file. omp and Claude Code both mark there what came from the
 * keyboard, so what a routine, another chat, an agent or a tool put in is never taken for it. Mails and other texts pasted
 * into a message are left out as well. A program that forges these files on purpose is not stopped: it has the same rights.
 */

const textOf = content => (typeof content === 'string' ? content : (content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n'));

/** What was quoted, pasted or added by the harness is not what was said. */
export const ownPart = text => {
  let own = text
    .replace(/<([\w-]+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g, '\n')
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(/\[(?:Paste|Pasted|Image|File|Attachment)[^\]]*\]/gi, '\n')
    .replace(/“[^”]*”|"[^"\n]*"/g, ' … ');
  // A mail's head, and all that comes after it.
  const mail = /^[ \t]*(?:(?:From|Von|Subject|Betreff|Sent|To|Date):\s.*|On .{4,80}wrote:|-{2,} ?(?:Forwarded|Original).*|Begin forwarded message.*)$/im.exec(own);
  if (mail) own = own.slice(0, mail.index);
  // "> quoted", and "Dana: go ahead" as chats are copied.
  return own.split('\n').filter(line => !/^\s*(?:>|\[?\d{1,2}:\d{2}|(?!(?:Yes|Yep|Yeah|Ok|Okay|Sure|No)\b)[A-Z][\w.'-]*(?: [A-Z][\w.'-]*){0,2}(?: \[?\d.{0,20})?:\s)/.test(line)).join('\n').trim();
};

const parsed = line => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};
/** An entry's own name and that of the one before it, both without reading a long line whole where that can be helped. */
const linkOf = line => {
  const [, id, , parent] = /^\{"type":"[^"]*","id":"([^"]*)","parentId":(null|"([^"]*)")/.exec(line) ?? [];
  if (id) return {id, parent: parent ?? null};
  if (!/"(?:id|uuid)":/.test(line)) return null;
  const e = parsed(line);
  // Claude begins a chain anew after it was summed up, and says there what came before.
  const own = e?.type === 'session' || e?.isSidechain ? undefined : e?.uuid ?? e?.id;
  return own ? {id: own, parent: e.uuid ? e.parentUuid ?? e.logicalParentUuid ?? null : e.parentId} : null;
};
/** The lines that are still part of the talk: whoever goes back in it and on from there leaves the others behind in the file. */
const kept = lines => {
  const links = lines.map(linkOf);
  const at = new Map();
  let last;
  for (const [i, link] of links.entries()) {
    if (!link) continue;
    link.above = last;
    at.set(link.id, i);
    last = i;
  }
  const on = new Set();
  for (let i = last; i !== undefined && !on.has(i); ) {
    on.add(i);
    const {parent, above} = links[i];
    // One that does not say what it follows, or names what is not in the file, as Claude does where it was summed up, follows the line above.
    i = parent === null ? undefined : at.get(parent) ?? above;
  }
  return i => !links[i] || on.has(i);
};

/**
 * Each message typed there, newest first: `{at, text, all, cut, last}`: their own words, the message as it was sent, whether
 * something in it is left out of `text`, and what the chat had said right before it. A message with `cut` is never a yes, and
 * neither is one the talk has gone back on; as a "stop" both still count.
 */
export const typedTurns = lines => {
  const turns = [];
  const isKept = kept(lines);
  let last_ = '';
  for (const [i, line] of lines.entries()) {
    if (!/"role":\s*"(?:user|assistant)"/.test(line)) continue;
    const entry = parsed(line);
    const message = entry?.message;
    if (!message || entry.isSidechain) continue;
    const here = isKept(i);
    if (message.role === 'assistant') {
      const said = here && textOf(message.content).trim();
      if (said) last_ = said;
      continue;
    }
    const omp = entry.type === 'message' && message.attribution === 'user' && !message.parentIrc;
    const claude = entry.type === 'user' && entry.origin?.kind === 'human' && !entry.isMeta && !entry.isCompactSummary;
    if (!omp && !claude) {
      // Somebody else's message came between: what is typed after it may answer that one.
      if (here && entry.type === 'message') last_ = '';
      continue;
    }
    const all = textOf(message.content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    const text = ownPart(all);
    turns.push({at: Date.parse(entry.timestamp), text, all, cut: !here || flat(text) !== flat(all), last: here ? last_ : ''});
    if (here) last_ = '';
  }
  return turns.reverse();
};

/** `chat` is `{agent, id, file}`; the file is looked up when it is not known. */
export const readTurns = async chat => typedTurns((await readFile(chat.file ?? await fileOf(chat), 'utf8')).split('\n'));

const flat = text => text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').replace(/^[\s\d.)*-]+|[\s.!,;…]+$/g, '').trim();
const sentences = text => text.split(/\n+|(?<=[.!?])\s+/).map(flat).filter(Boolean);

/** The newest message that is these words and nothing else. */
export const turnOf = (turns, words) => turns.find(({text, cut}) => !cut && flat(text) !== '' && sentences(text).join(' ') === sentences(String(words ?? '')).join(' '));
/** The newest message with these words as whole sentences of it, and what else it says. */
export const turnWith = (turns, words) => {
  const wanted = sentences(String(words ?? '')).join(' ');
  if (!wanted) return undefined;
  for (const turn of turns) {
    if (turn.cut) continue;
    const all = sentences(turn.text);
    for (let from = 0; from < all.length; from++) {
      for (let to = from + 1; to <= all.length; to++) if (all.slice(from, to).join(' ') === wanted) return {...turn, rest: [...all.slice(0, from), ...all.slice(to)]};
    }
  }
  return undefined;
};

/*
 * No free sentence is judged. A yes answers one fixed question, which the chat has to end with, and is the whole message;
 * or the message is itself a plain order that says where. Anything else is asked again, which costs one word.
 */
const COMMIT = '`?[\\da-f]{7,40}`?';
const clean = text => text.replace(/\*\*|__/g, '').trim();
/** "May 1a2b3c4 go to production?" with one commit or several, each with its project's name in front if need be. */
export const goQuestion = ({commits, to = 'production', rewrites}) => `May ${commits.join(' and ')} go to ${to}${rewrites ? ' and replace what is there now' : ''}?`;
const GO = new RegExp(String.raw`(?:^|\n\s*|[.!)]\s+)May ((?:[\w./-]+ )?${COMMIT}(?:(?:,| and|, and) (?:[\w./-]+ )?${COMMIT})*) go to (production|staging|staging and production)( and replace what is there now)?\?$`);
export const runQuestion = (command, project) => `May I run \`${flat_(command)}\` for ${project}?`;
const flat_ = text => text.replace(/\s+/g, ' ').trim();
export const leaveQuestion = ({project, what, to}) => `From now on, may ${what ? `${what} in ` : ''}${project} go ${to} without asking each time?`;
export const askQuestion = project => `From now on, may ${project} go live after a yes each time?`;

const words_ = text => new Set(text.split(' '));
const ASSENT = words_('y yes yep yup yeah ya ok okay k sure go approved approve agreed absolutely definitely do ship deploy release push publish 👍 ✅');
const FILL = words_('ahead it please now thanks thank you that is fine good sounds can may to production prod live and staging main them both all this them for me');
const tokens = text => flat(text).replace(/[^\p{L}\p{N}\p{Extended_Pictographic}'/-]+/gu, ' ').split(' ').filter(Boolean);
/** "yes", "ok go ahead", "yes please ship it": the whole message, without a word that could mean something else. */
const assents = text => {
  const used = tokens(text);
  return !text.includes('?') && used.some(w => ASSENT.has(w)) && used.every(w => ASSENT.has(w) || FILL.has(w)) && ASSENT.has(used[0]) && !/^do (?:you|i|we|that|this)\b/.test(used.join(' '));
};
const PROD = /\b(?:production|prod|live|main)\b/i;
const STAGE = /\bstaging\b/i;
const numbers = text => (text.match(/\b(?=[\da-f]*\d)[\da-f]{7,40}\b/gi) ?? []).map(n => n.toLowerCase());
const ORDER = /^(?:(?:yes|yep|yeah|ok|okay|sure|please|now)[, ]+)*(?:push|deploy|release|ship|merge|publish)(?: (?:it|this|that|them|both|all|everything|[\da-f]{7,40}))*(?: live)?(?: (?:to|on) (?:the )?(?:production|prod|staging|main)(?:(?:,| and|, and)(?: to)? (?:production|prod|staging|main))*)?(?:[, ]+(?:please|now))*$/i;

/** What a message lets go: `{commits, live, staging, rewrites}`, or null when it is no plain yes to the question before it and no plain order. */
export const readGo = ({text, last, cut}) => {
  if (cut) return null;
  const said = flat(text);
  const [, named, to, over] = GO.exec(clean(last)) ?? [];
  if (named && assents(text)) {
    // "Yes, to staging" is no yes to production.
    if (/production/.test(to) && STAGE.test(said) && !PROD.test(said)) return null;
    return {commits: numbers(named), live: /production/.test(to), staging: true, rewrites: Boolean(over)};
  }
  if (!ORDER.test(said)) return null;
  // The one in the order, or the only one the chat had named, in its very last sentence.
  const own = numbers(said);
  const near = numbers(last);
  const commits = own.length ? own : new Set(near.map(n => n.slice(0, 7))).size === 1 ? numbers(clean(last).split(/\n+|(?<=[.!?:])\s+/).at(-1)) : [];
  // "Push" alone is staging.
  return commits.length ? {commits, live: PROD.test(said), staging: true, rewrites: false} : null;
};
/** Whether a message lets exactly this command run. */
export const letsRun = ({text, last, cut}, command, project) => !cut && clean(last).endsWith(runQuestion(command, project)) && assents(text);
/** Whether a message says yes to exactly the question it answers. */
export const agreesTo = ({text, last, cut}, question) => !cut && clean(last).endsWith(question) && assents(text);
/** The sentence a card gives them to write in the chat. */
export const isCard = ({text}, question) => flat(text) === flat(`Yes: ${question}`);

const FREELY = [/\bas you (?:see fit|like|want|wish|please)\b/g, /\b(?:all )?by (?:your|it)self\b/g, /\bon your own\b/g, /\bwithout asking(?: me)?(?: first| each time| every time)?\b/g, /\b(?:you )?(?:don'?t|do not|no need to)(?: have to| need to)? ask(?: me)?(?: first| each time| every time)?\b/g, /\bwhenever you (?:want|like)\b/g, /\bany ?time\b/g, /\bany (?:fix|fixes|change|changes)\b/g];
const RELEASES = /\b(?:deploy|release|ship|publish|go live|goes live|push (?:\w+ )*(?:live|(?:to )?(?:prod|production)))\b/;
const HOLDS = /\b(?:wait|until|till|unless|but|only|if|when|once|first|after|before|not yet|except|then)\b/;
const LEAVE = words_('y yes yep yup yeah ya ok okay sure also and so for on in with the project you can may could feel free to just go ahead deploy release ship push publish it them everything anything all live prod production main is fine that');
/**
 * Whether words such as "for the shop you can deploy as you see fit" give a project its own way. Every word has to be a known
 * one, so that a ban, a question, a condition or a single release is none, and nothing else in the message may be about it.
 */
export const givesLeave = ({rest = [], last}, words, {project, others = [], question, inWords = true}) => {
  if (!rest.length && question && clean(last).endsWith(question) && assents(words)) return true;
  if (!inWords) return false;
  const naming = name => new RegExp(`(?<![\\p{L}\\p{N}])${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu');
  const about = (text, name) => text.search(naming(name)) >= 0;
  let said = flat(words);
  if (/\?/.test(words) || !about(said, project) || !/\b(?:you (?:can|may|could)|feel free)\b/.test(said) || !RELEASES.test(said) || !FREELY.some(f => said.search(f) >= 0)) return false;
  for (const phrase of FREELY) said = said.replace(phrase, ' ');
  if (!tokens(said.replace(naming(project), ' ')).every(w => LEAVE.has(w))) return false;
  return rest.every(r => !about(r, project) && !HOLDS.test(r) && others.some(o => about(r, o)));
};
/** "Undo that" right after the chat had said how the project now stands, in just the words `huskyline trust` gave it. */
export const undoes = ({text, last, cut}, says) => !cut && /^(?:please |ok |yes |no |actually )*(?:undo (?:that|it|this)|take (?:that|it) back|(?:change|put|set) (?:it|that) back)(?: please)?$/.test(flat(text)) && clean(last).includes(says);

const STOPS = /\b(?:stop|wait|hold|cancel|abort|never ?mind|not yet|not now|don'?t (?:deploy|release|push|ship|publish|do|run|send|merge)|do not (?:deploy|release|push|ship|publish|do|run|send|merge)|take (?:it|that) back)\b/i;
/** A leave is for good and was perhaps given hours ago: only a stop that names the project takes it back. */
export const leaveTakenBack = (turns, at, project) => turns.some(t => t.at > at && STOPS.test(t.all) && t.all.toLowerCase().includes(project.toLowerCase()));
/**
 * Whether a yes from then no longer holds. Until it was used, anything typed since ends it: nobody has to guess what a doubt
 * looks like. Once the release runs, only a stop does.
 */
export const tookBack = (turns, at, used) => turns.some(t => t.at > at && (!used || STOPS.test(t.all)));
