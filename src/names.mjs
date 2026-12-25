import {readFileSync} from 'node:fs';
import {OWNER} from './util.mjs';

/** Names as dictation writes them: another spelling, an accent lost, two words for one. */

export const plain = text => String(text ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
/** The words of a text; a version like 1.6.0 is one. */
export const wordsIn = text => plain(text).match(/\d+(?:\.\d+)+|[\p{L}\p{N}]+/gu) ?? [];

/** What is left of a word when only how its consonants sound counts. */
const sound = word => word.replace(/ph/g, 'f').replace(/ck|[cq]/g, 'k').replace(/z/g, 's').replace(/(?<=.)[aeiouyhw]+/g, '').replace(/(.)\1+/g, '$1');

/** How many letters have to be added, dropped, changed or swapped, counted no further than `most`. */
const distance = (a, b, most) => {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let [older, before] = [[], Array.from({length: b.length + 1}, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(before[j] + 1, row[j - 1] + 1, before[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], older[j - 2] + 1);
    }
    [older, before] = [before, row];
  }
  return before[b.length];
};

/** Whether one word may be the other, misheard. Both are plain. Short words are too easily another word. */
export const alike = (a, b) => {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4) return false;
  const [x, y] = [sound(a), sound(b)];
  if (x[0] !== y[0]) return false;
  const apart = distance(a, b, 2);
  return apart === 1 || (apart === 2 && x === y && x.length > 1);
};

/** Whether a word is a short form of a name: "Rosa" for Rosalind, but not "Ro". */
export const shortFor = (word, name) => word.length >= 4 && word.length < name.length && name.startsWith(word);

let words;
/** Words of the language, as against names: those a dictionary has in small letters. */
export const isOrdinary = word => {
  try {
    words ??= new Set(readFileSync('/usr/share/dict/words', 'utf8').split('\n').filter(w => w && w === w.toLowerCase()));
  } catch {
    words = new Set();
  }
  return words.has(word);
};

/** Words that say nothing about what a question is about. */
export const SMALL = new Set(`before after since until during around late early while ago day days week weeks month months year years january february march april june july august september october november december a about all came come comes happen happens became become whatever tell told idea mean means am an and any are as at be been but by can could did do does done find for from get give go had has have they her here them their how i if in into is it its just know last let like look made make me more my new no not now of off on one only or our out over please really regarding remember remind say said she should show so some somebody someone something tell than that the their them then there these they thing things think this those to too up us use used want was we were what when where which who whom whose why will with work would yes you your everything anything happened going status context full`.split(' ').concat(wordsIn(OWNER)));
/** What kind of thing it is, not which one: "the Working Hours app" is about Working Hours. */
const KIND_OF = new Set('app apps application program tool tools thing website site page account person guy company firm service software project subscription'.split(' '));
/** The words of a question that say which one is meant. */
export const subjectOf = text => {
  const words = wordsIn(text).filter(w => !SMALL.has(w));
  const core = words.filter(w => !KIND_OF.has(w));
  return core.length ? core : words;
};
