/** Pictures and files that went along with the owner's words. They stand below the words, wherever those are kept or told. */

const HEAD = '[Sent along. Look at it before you answer:]';
/** What the pane sends when they wrote nothing beside it. */
export const ONLY = 'Look at what I sent along.';

export const withFiles = (text, files) => `${String(text ?? '').trim() || ONLY}\n${HEAD}\n${files.map(f => `File: ${f.file}`).join('\n')}`;
/** Their words alone, for a title. */
export const withoutFiles = text => String(text ?? '').replace(/\n?\[Sent along[^\]\n]*\]\n(?:File: [^\n]+\n?)+/g, '').trim();
