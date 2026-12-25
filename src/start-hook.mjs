// Claude Code runs this when a chat starts and before each prompt. What it prints goes to the chat. A chat must never be
// held up by it, so a failure is only named.
import {open} from 'node:fs/promises';
import {createStartPage} from './start-page.mjs';

/** Claude shows a chat at most 10,000 characters of what a hook says, and of more only the beginning. */
const MOST_SHOWN = 9500;
/** What a chat was told further back than this has long left its view, and conversation files grow past a gigabyte. */
const MOST = 64 << 20;
const endOf = async path => {
  const file = await open(path).catch(() => null);
  if (!file) return null;
  try {
    const {size} = await file.stat();
    const {buffer, bytesRead} = await file.read({buffer: Buffer.alloc(Math.min(size, MOST)), position: Math.max(0, size - MOST)});
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await file.close();
  }
};

try {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const {hook_event_name: event, source, cwd, transcript_path: transcript} = JSON.parse(input);
  const pages = createStartPage();
  // A new chat gets the whole page, and so does one that was just compacted. One taken up again still has it, and hears what is new with
  // its next prompt.
  // Only what hooks said was told: a chat may also have read this code or a page of another project.
  const told = event === 'UserPromptSubmit' ? (await endOf(transcript))?.split('\n').filter(l => l.includes('"attachment":{"type":"hook_')).join('\n') : '';
  // The file is only written with the first prompt, and the page came right before it.
  const text = source === 'resume' || told === undefined ? '' : await pages.update({cwd, told, most: MOST_SHOWN});
  if (text) console.log(text);
} catch (error) {
  console.error(`Huskyline start page: ${error.message}`);
}
