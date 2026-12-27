import {pageKey, sameKey} from './needs-server.mjs';
import {DATA_DIR} from './util.mjs';
import {offered} from './offered.mjs';

/** The view "Permissions": how each project stands, a tap that changes it, and the questions Huskyline has about it. */
export const trustService = ({trust, needs, preferences, folder = DATA_DIR}) => {
  const TAPS = {
    set: ({project, level}) => trust.set({project, level}, {tap: true}),
    undo: ({project, at}) => trust.undo({project, at}, {tap: true}),
    'preference-undo': ({id}) => preferences.undo({id}),
  };
  offered('/trust/', TAPS);
  return {
    methods: {
      trustView: async () => ({...(await trust.view()), preferences: (await preferences.preferences()).map(({id, text, at}) => ({id, text, at}))}),
    },
    /** Puts a new question on the Needs list, once, and does what was tapped under an old one when Undo has run out. */
    look: async () => {
      // A project may have been added to the settings since.
      await trust.tellGuard();
      for (const {key, ...question} of await trust.proposals()) {
        await needs.add({...question, kind: 'question', recommended: question.choices[0]}, {askedBy: 'Huskyline', source: {type: 'trust', key}});
        await trust.proposed(key);
      }
      for (const {source, answer} of await needs.answeredFrom('trust')) await trust.answered({key: source.key, choice: answer.choice ?? ''});
    },
    /** The request's host and origin were already checked. */
    handle: async (req, res, pathname, {json, readBody}) => {
      const action = req.method === 'POST' && pathname.startsWith('/trust/') && pathname.slice('/trust/'.length);
      if (!action || !Object.hasOwn(TAPS, action)) return false;
      try {
        if (!req.headers.origin || !sameKey(req.headers['x-needs-key'], await pageKey(folder))) json(403, {error: 'Only the pane can do this'});
        else if (req.headers['content-type'] !== 'application/json') json(415, {error: 'Send JSON'});
        else json(200, await TAPS[action](await readBody(req)));
      } catch (error) {
        json(400, {error: error.message});
      }
      return true;
    },
  };
};
