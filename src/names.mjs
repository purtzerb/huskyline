import {readFileSync} from 'node:fs';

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
