/** For tests about other things: every item counts as looked at just now and still open. */
export const allOpen = async ({state, items, now}) => {
  state.checks ??= {};
  for (const {id} of items) state.checks[id] = {state: 'open', at: now, triedAt: now, looked: {at: now, saw: 'made up'}};
};

/** Nothing was said since, and a model that finds everything still open. */
export const nothingNew = async items => new Map(items.map(i => [i.id, {messages: [], hidden: 0, notChecked: []}]));
export const stillOpen = async ({prompt}) => ({
  text: JSON.stringify({items: prompt.split('\n').filter(l => l.startsWith('{"item":')).map(l => ({i: JSON.parse(l).item, state: 'open'}))}),
  usage: {runs: 1, input: 0, output: 0, dollars: 0},
});
