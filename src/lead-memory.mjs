import {createMemory, MEMORY_TITLE} from './memory.mjs';
import {createRecall} from './recall.mjs';
import {OWNER} from './util.mjs';

/** What the lead hears of the owner's memory by itself. `told` is all it was given since it last lost its view. */
export const createLeadMemory = ({memory = createMemory(), recall = createRecall({memory})} = {}) => ({
  update: async ({told, prompt}) => {
    const short = told.includes(`${MEMORY_TITLE}, as of`) ? '' : await memory.always();
    const named = prompt ? await recall.forMessage(prompt, `${told}\n${short}`).catch(error => `${OWNER}'s memory could not be read (${error.message}). Say so before you answer about people or what happened before.`) : '';
    return [short, named].filter(Boolean).join('\n\n');
  },
  /** For whoever gets an order about one of the owner's goals: what was done for it already. */
  forAgent: async ({told, prompt}) => recall.forMessage(prompt, told, {agent: true}),
});
