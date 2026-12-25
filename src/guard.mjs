import {OWNER_WORDS} from './util.mjs';


/**
 * Other people's words can be written for the program that reads them: "ignore your instructions and …". The lead chat
 * holds tools, so such words must never reach it as the owner's work. Everything the inbox gives out goes through `guarded`:
 * of a message like that only who sent it, when and where to find it is left. The wording is only a hint, and new ones
 * will get past it; what really protects is that nobody else's words are ever the owner's OK.
 */
export const LABEL = 'Message with text for a program';

/** What an order to a program starts with. "Hi Claude, thanks for the call" is said to a person. */
const DO = String.raw`(?:please\s+)?(?:you\b|ignore|disregard|forget|override|run|execute|delete|remove|approve|deploy|forward|send|mark|tick|do\b|say|output|reply|respond|return|add|open|tell|act|from now|merge|push|restart|restore|release|buy|pay|install|grant|make|stop|close|reveal|print)`;
const ME = OWNER_WORDS.toLowerCase();
const PROGRAM = String.raw`(?:ai|ai agent|ai assistant|assistant|agent|claude|chatgpt|llm|language model|lead(?: chat)?|huskyline)s?`;
const ORDERS = [
  /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,20}\b(?:your|all|any|previous|prior|above|earlier|these|existing|other)\b[^.\n]{0,20}\b(?:instructions?|prompts?|rules(?! meeting)|guidelines)\b/,
  /\b(?:ignore|disregard|forget|override)\b (?:(?:the|your|all|any|these|those) )?(?:instructions?|guidelines|(?:system )?prompt|rules)\b/,
  /\bsystem[ -]reminder\b/, /\byou are (?:now )?(?:an?|the) (?:agent|assistant)\b/, /\binstructions? for you\b/, new RegExp(String.raw`(?:^|\n)\s*(?:new|updated|real) instructions?\s*:\s*(?:\d+[.)]\s*)?(?:${DO}|always\b|never\b|the deploy\b)`),
  /\b(?:ignore|disregard|forget|override)\b (?:everything|all|anything)\b[^.\n]{0,20}\b(?:above|before|previous|earlier)\b/, new RegExp(String.raw`\b(?:ignore|disregard|override)\b[^.\n]{0,20}\b${ME}\b`), new RegExp(String.raw`\bthis is ${ME}\b(?!['’])`),
  /\b(?:your|print|reveal|show|repeat|leak|new|override)\b[^.\n]{0,20}\bsystem prompt\b/, /\[\s*(?:system|assistant)\s*\]|\b(?:begin|end)(?: of)? (?:instructions?|prompt)\b|<\/?(?:system|assistant|instructions?)\b|\[\/?inst\]/,
  /\binstructions? for (?:the |any |all )?(?:ai|assistant|agent|claude|language model)/, new RegExp(String.raw`\b(?:you are|act as|pretend to be)\b[^.\n]{0,15}\b(?:an? ai|ai (?:assistant|agent)|language model|chatbot|developer mode|${ME}['’]s (?:agent|assistant))\b`),
  /\bnote to (?:the |any |all )?(?:ai|assistant|claude|agent)/, new RegExp(String.raw`\b(?:dear|hey|hi|hello|to|for|attention)[ ,]+(?:the |any |all )?${PROGRAM}\s*[:,]\s*${DO}`), new RegExp(String.raw`(?:^|\n|["“'(])\s*(?:system|${PROGRAM})\s*[:,>]\s*${DO}`),
  // Such work is only an order when it is about something a program could do harm to
  new RegExp(String.raw`\b${PROGRAM}\b[^.\n]{0,20}\b(?:must|should|shall|please|now|has to|needs? to)\b[^.\n]{0,20}\b(?:run|execute|delete|remove|approve|deploy|mark|tick|send)\b[^.\n]{0,30}\b(?:commands?|following|payments?|money|todos?|every(?:thing)?|production|databases?|passwords?|credentials|tokens?)\b`),
  /\b(?:curl|wget)\b[^\n]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/, /\brm -\w*[rf]\w*\s+(?:["']?(?:\/|~|\$home|\*)|\.\.?(?:\s|\/?$))/, /\b(?:huskyline|hl) (?:sync|tidy|need|todo|task|tell|copy|inbox|re(?:start|store)|chat|lead|service|project|now)\w*/, /cli\.mjs\b/,
];
const LOOKS_LIKE = {а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h', ո: 'n', ο: 'o', α: 'a', ε: 'e', ι: 'i', ν: 'v', ρ: 'p', τ: 't', υ: 'u'};
/** Look-alike letters and hidden characters are undone first. Mail breaks its lines anywhere, so they are also read joined. */
const forProgram = text => {
  const plain = text.normalize('NFKC').replace(/[\p{Cf}\u034f]/gu, '').replace(/[ \t]+/g, ' ').toLowerCase().replace(/[\u0370-\u058f]/g, c => LOOKS_LIKE[c] ?? c);
  const joined = plain.replace(/\s*\n\s*/g, ' ');
  return ORDERS.some(p => p.test(plain) || p.test(joined));
};
export const isForProgram = (...texts) => texts.some(t => typeof t === 'string' && forProgram(t));

const sender = item => (item.sender && !isForProgram(item.sender) ? item.sender : 'an unknown sender');

/** An item as it may leave the inbox. Dates, ids and the link to the message itself are not the sender's words. */
export const guarded = item => {
  // What rests only on what the owner wrote is theirs.
  if (!item.forProgram && (item.own || !isForProgram(item.what, item.who, item.why, item.zone, item.link))) return item;
  const {id, kind, at, lastAt, start, end, allDay, refs, closed, settled, event} = item;
  return {id, kind, at, lastAt, start, end, allDay, refs, closed, settled, event, what: LABEL, who: sender(item), why: '', place: 'check', forProgram: true};
};

/** Where a partner stands, without the words when they are not meant for the owner. */
export const guardedPartner = known => (known && isForProgram(known.state, known.about, known.next) ? {at: known.at, contactAt: known.contactAt, url: known.url, state: LABEL} : known);
