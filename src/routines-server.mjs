import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pageKey, sameKey} from './needs-server.mjs';
import {DATA_DIR, ROOT, dressed} from './util.mjs';
import {offered} from './offered.mjs';

/**
 * Who may do what with routines. A routine's task reaches the lead as Huskyline's own instruction, so only the lead and
 * the page may add, change, remove or run one. Any chat may set a reminder, which then carries its name. As with the
 * needs list, the sender id can be faked: this stops mistakes, not a hostile program.
 */

const PAGE_NAME = 'the Routines page';

/** `shared` gives what is wrong as {forYou, handled}, and `fix` does what one of their buttons there says (see findings.mjs). */
export const routinesService = ({routines, senderOf, shared, fix, folder = DATA_DIR}) => {
  let keyRead = null;
  const key = () => (keyRead ??= pageKey(folder).catch(error => {
    keyRead = null;
    throw error;
  }));

  /** For commands: the lead only. */
  const asLead = work => async ({from, ...request} = {}) => {
    const sender = await senderOf(from);
    if (!sender.isMain) throw new Error('Only the main lead chat or the Routines page can change or run routines. Tell the lead what you need: a chat may only set a reminder.');
    return work(request, sender.title);
  };

  const PAGE = {
    set: body => routines.set(body, PAGE_NAME),
    run: body => routines.run(body, PAGE_NAME),
    cancel: body => routines.remindCancel(body, PAGE_NAME),
    fix,
  };
  offered('/routines/', PAGE);

  return {
    methods: {
      routines: async request => {
        const [{problems, ...view}, found] = await Promise.all([routines.view(request), shared()]);
        return {...view, ...found};
      },
      routineSet: asLead(routines.set),
      routineRemove: asLead(routines.remove),
      routineRun: asLead(routines.run),
      remindCancel: asLead(routines.remindCancel),
      remindMe: async ({from, ...request} = {}) => {
        const sender = await senderOf(from);
        return routines.remindMe(request, sender.title, {mark: !sender.isMain});
      },
    },
    /** The page and its buttons. The request's host and origin were already checked. */
    handle: async (req, res, pathname, {json, readBody}) => {
      const page = req.method === 'GET' && pathname === '/routines';
      const action = req.method === 'POST' && pathname.startsWith('/routines/') && pathname.slice('/routines/'.length);
      if (!page && !(action && Object.hasOwn(PAGE, action))) return false;
      try {
        if (page) {
          const html = dressed((await readFile(join(ROOT, 'web/routines.html'), 'utf8')).replace('__PAGE_KEY__', await key()));
          res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY'});
          res.end(html);
        } else if (!req.headers.origin || !sameKey(req.headers['x-needs-key'], await key())) json(403, {error: 'Only the Routines page can do this'});
        else if (req.headers['content-type'] !== 'application/json') json(415, {error: 'Send JSON'});
        else json(200, await PAGE[action](await readBody(req)));
      } catch (error) {
        json(400, {error: error.message});
      }
      return true;
    },
  };
};
