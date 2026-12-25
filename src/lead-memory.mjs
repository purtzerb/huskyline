import {isMain} from './lead.mjs';
import {createMemory, MEMORY_TITLE} from './memory.mjs';
import {isPrivate} from './private.mjs';
import {createRecall} from './recall.mjs';
import {OWNER} from './util.mjs';

const AVAILABLE = `# How ${OWNER} is available`;
const HOW = {away: 'away', off: 'day off', late: 'works late', busy: 'busy with other work'};

/** What a lead hears of the owner's memory by itself. `told` is all it was given since it last lost its view. */
export const createLeadMemory = ({memory = createMemory(), recall = createRecall({memory})} = {}) => {
  /** For whoever gets an order about one of the owner's goals: what was done for it already. */
  const forAgent = async ({told, prompt}) => recall.forMessage(prompt, told, {agent: true});

  /** What a lead for some projects may know of the rest of their life: when they are there, never why they are not. */
  const availability = async () => {
    const day = at => new Date(at).toLocaleDateString('en-US', {weekday: 'short', month: 'short', day: 'numeric'});
    const clock = at => new Date(at).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'});
    // Put into words here, from times and one of a few words only: no text from a calendar or a chat can slip through.
    const lines = ((await memory.availability?.()) ?? []).filter(e => Object.hasOwn(HOW, e.how) && e.until > e.from).map(({how, from, until, allDay}) => {
      const last = until - 1;
      const days = day(from) === day(last) ? day(from) : `${day(from)} to ${day(last)}`;
      return `- ${days}${allDay ? '' : day(from) === day(last) ? `, ${clock(from)} to ${clock(until)}` : `, from ${clock(from)} until ${clock(until)}`}: ${HOW[how]}`;
    });
    return lines.length ? [AVAILABLE, 'Plan with it. The reasons are the main lead\'s; ask it for what your work needs, not why.', ...lines].join('\n') : '';
  };

  return {
    update: async ({told, prompt, lead}) => {
      if (lead && !isMain(lead)) {
        const available = told.includes(AVAILABLE) ? '' : await availability();
        const goal = prompt ? await forAgent({told, prompt}) : '';
        return [available, isPrivate(goal) ? '' : goal].filter(Boolean).join('\n\n');
      }
      const short = told.includes(`${MEMORY_TITLE}, as of`) ? '' : await memory.always();
      const named = prompt ? await recall.forMessage(prompt, `${told}\n${short}`).catch(error => `${OWNER}'s memory could not be read (${error.message}). Say so before you answer about people or what happened before.`) : '';
      return [short, named].filter(Boolean).join('\n\n');
    },
    availability,
    forAgent,
  };
};
