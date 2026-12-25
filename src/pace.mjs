/** A little more than the minute that Google and Slack count over. */
const WINDOW = 61_000;
/** After the lead asked for something, the sync leaves the way free for this long. */
const STEP_ASIDE = 3000;

/**
 * Counts what was asked in the last minute, so that a limit is never reached. The sync works in the background and gets
 * `background` of it; the rest, up to `most`, stays free for what the lead asks in between.
 */
export const createPace = ({most, background: share}, {now = Date.now, sleep = ms => new Promise(done => setTimeout(done, ms))} = {}) => {
  let used = [];
  let quietUntil = 0;
  const sum = list => list.reduce((total, u) => total + u.units, 0);
  return {
    now, sleep,
    /** Waits until `units` fit. */
    take: async (units, background) => {
      for (;;) {
        const at = now();
        used = used.filter(u => at - u.at < WINDOW);
        if (!background) quietUntil = Math.max(quietUntil, at + STEP_ASIDE);
        const fits = sum(used) + units <= most && (!background || (at >= quietUntil && sum(used.filter(u => u.background)) + units <= share));
        if (fits) {
          used.push({at, units, background});
          return;
        }
        const next = [...used.map(u => u.at + WINDOW), ...(background && quietUntil > at ? [quietUntil] : [])];
        await sleep(Math.max(50, Math.min(...next) - at));
      }
    },
    /** The service said it is too much after all: the sync waits, the lead may still try. */
    hold: ms => (quietUntil = Math.max(quietUntil, now() + ms)),
  };
};

const paces = new Map();
/** One count for each account in this server, whoever asks. */
export const paceOf = (key, limits) => paces.get(key) ?? paces.set(key, createPace(limits)).get(key);
