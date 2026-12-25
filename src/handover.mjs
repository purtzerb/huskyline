import {dayName, idOf, isDue, isOpen, sortInbox} from './inbox.mjs';
import {held} from './needs.mjs';
import {SETTINGS} from './util.mjs';

const NOT_MINE = 'Not mine';
const NOT_NEEDED = 'Not needed';
const ASK_AGAIN = 18 * 3_600_000;
const dayOf = at => new Date(at).toLocaleDateString('en-CA');

/**
 * Takes back what became of the items on the needs list. The needs list is the one place where things wait for the owner, so
 * snoozed and unanswered live only there; the inbox keeps only how a thing ended.
 */
export const takeBack = async ({state, items, projects, put}) => {
  state.outcomes ??= {};
  for (const need of items) {
    const {about, as} = need.source;
    const at = need.closed?.at ?? need.answer?.at;
    const item = state.items.find(i => i.id === about);
    if (need.status === 'open') {
      // The owner undid it, or brought it back: the inbox item is open again.
      if (need.source.restored && state.outcomes[need.id]) {
        if (item) {
          delete item.closed;
          delete item.settled;
        }
        delete state.poked?.[about];
        delete state.outcomes[need.id];
      }
      continue;
    }
    if (need.closed?.by === 'Huskyline' || state.outcomes[need.id] === at || held(need, Date.now())) continue;
    // Rejected is the same as "Not mine".
    const choice = need.closed?.rejected ? NOT_MINE : need.answer?.choice;
    const words = need.closed?.words ?? need.answer?.words;
    const note = (words ?? need.closed?.reason)?.slice(0, 300);
    if (as === 'poke') (state.poked ??= {})[about] = {at, ...((choice === NOT_NEEDED || need.closed) && {stopped: true})};
    else if (item && as === 'unsure' && projects.includes(choice)) {
      item.priority = item.priority === 'low' ? 'normal' : item.priority;
      delete item.old;
      await put(item, choice);
      // Asked again at once it would only fail again.
      if (!item.todo) item.askAfter = at + ASK_AGAIN;
    } else if (item && (choice === NOT_MINE || choice === 'Done' || need.answer?.doIt)) {
      item.closed = at;
      // Only the owner ticks their list, so a todo they call done is shown as one that looks finished.
      if (choice === 'Done' && item.todo) state.items.push({id: idOf('finished', need.id, String(at)), kind: 'finished', what: item.todo.text, why: 'You said it is done', about: item.todo.text, todo: item.todo, project: item.todo.area, refs: item.refs, at, lastAt: at});
    } else if (item) item.settled = {at, note};
    state.outcomes[need.id] = at;
  }
};

const background = (item, labels) => {
  const ref = item.refs?.at(-1);
  return [
    item.who && `This is about ${item.who}.`, item.why && `${item.why.replace(/[.!?]?$/, '')}.`,
    item.quietDays && `Quiet for ${item.quietDays} working days, since ${dayName(item.since)}.`,
    item.doubt && !item.todo && `Why it asks: ${item.doubt}`,
    ref && `Found in ${labels[ref.source] ?? ref.source}, ${dayName(ref.at)}.`,
    item.todo && `It is on your ${item.todo.area} list${item.todo.number ? `, number ${item.todo.number}` : ''}.`,
    ref?.url ?? item.url,
  ].filter(Boolean).join(' ') || 'Found in your messages.';
};

const FORMS = {
  ask: item => ({kind: 'todo', project: item.todo?.area ?? item.project ?? 'Inbox', question: item.who ? `${item.who}: ${item.what}` : item.what, choices: ['Done']}),
  poke: item => ({kind: 'todo', project: (item.integration && SETTINGS.sync?.partnersOf) ?? item.project ?? 'Inbox', question: `Poke ${item.who}${item.integration ? ` (${item.integration})` : ''}: ${item.what}`, choices: ['Poked', NOT_NEEDED]}),
  unsure: (item, projects) => ({kind: 'question', project: item.project ?? 'Inbox', question: `Is this yours to do? “${item.what}”`, choices: [...projects.slice(0, 5), NOT_MINE]}),
};
const give = (needs, type, item, {projects, labels}) =>
  needs.add({about: item.id, type, ...FORMS[type](item, projects), background: background(item, labels), due: item.by ?? undefined});

/**
 * Hands over what needs the owner, few at a time: what is due or important, one poke, and one thing it is not sure about.
 * What needs them no longer is taken off again. `may` looks once more, right now, whether a thing is still open.
 */
export const handOver = async ({state, needs, todos, settings, projects, labels, now, may}) => {
  let items = await needs.items();
  const sorted = sortInbox({state, todos, settings, now});
  const {pokes} = sorted;
  for (const need of items.filter(i => i.status === 'open')) {
    const {about, as} = need.source;
    // Just brought back, and `takeBack` has not reopened its inbox item yet.
    if (need.source.restored && state.outcomes?.[need.id]) continue;
    const item = state.items.find(i => i.id === about);
    const proof = item?.proof ?? (as === 'poke' && !pokes.some(p => p.id === about) ? state.poked?.[about]?.proof : null);
    const over = proof ? proof.text : as === 'poke' ? !pokes.some(p => p.id === about) && 'There was contact, so no poke is due' : (!item || !isOpen(item, todos)) ? 'It was ticked, finished or taken off the list' : as === 'unsure' && item.todo ? 'It is on a list now' : null;
    if (over) await needs.close(need.id, over, proof);
  }
  items = await needs.items();
  const isOn = id => items.some(i => i.status === 'open' && i.source.about === id);
  const open = as => items.filter(i => i.status === 'open' && i.source.as === as);
  const context = {projects, labels};

  const today = (...kinds) => items.filter(i => kinds.includes(i.source.as) && dayOf(i.askedAt) === dayOf(now)).length;
  const wanted = sorted.onList.filter(i => i.priority === 'high' || isDue(i, now));
  /** The first `most` of these that are still open. */
  const stillOpen = async (list, most) => {
    const found = [];
    for (const item of list) {
      if (found.length >= most) break;
      if (await may(item)) found.push(item);
    }
    return found;
  };
  for (const item of await stillOpen(wanted.filter(i => !isOn(i.id)), settings.maxNeedsPerDay - today('ask'))) await give(needs, 'ask', item, context);
  // One at a time. One they put off until later does not hold up the next.
  const waits = as => open(as).some(i => !(i.snoozedUntil > now));
  let room = settings.maxAsidesPerDay - today('poke', 'unsure');
  const [poke] = room > 0 && !waits('poke') ? await stillOpen(pokes.filter(p => !isOn(p.id)), 1) : [];
  if (poke) {
    await give(needs, 'poke', poke, context);
    room--;
  }
  const [unsure] = room > 0 && !waits('unsure') ? await stillOpen(sorted.unsure.filter(i => !isOn(i.id) && !(i.askAfter > now)), 1) : [];
  if (unsure) await give(needs, 'unsure', unsure, context);
};

/** Puts one item of the inbox on the needs list because the owner or the lead asks for it. */
export const handOne = async (id, {state, needs, todos, settings, projects, labels, now}) => {
  const {onList, unsure, pokes, forProgram} = sortInbox({state, todos, settings, now});
  for (const [type, list] of [['ask', [...onList, ...forProgram]], ['unsure', unsure], ['poke', pokes]]) {
    const item = list.find(i => i.id === id);
    if (item) return give(needs, type, item, {projects, labels});
  }
  throw new Error(`Nothing open in the inbox is called ${id}. \`inbox\` with "all" lists them.`);
};
