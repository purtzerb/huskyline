import {pageKey, sameKey} from './needs-server.mjs';
import {DATA_DIR, OWNER} from './util.mjs';
import {offered} from './offered.mjs';

/** The buttons under one address that only the owner may press, in their own pane. The request's host and origin were already checked. */
export const tapsFor = (prefix, taps, folder = DATA_DIR) => offered(prefix, taps) && (async (req, res, pathname, {json, readBody}) => {
  const action = req.method === 'POST' && pathname.startsWith(prefix) && pathname.slice(prefix.length);
  if (!action || !Object.hasOwn(taps, action)) return false;
  try {
    if (!req.headers.origin || !sameKey(req.headers['x-needs-key'], await pageKey(folder))) json(403, {error: `Only ${OWNER} can do this, with a tap in the pane`});
    else if (req.headers['content-type'] !== 'application/json') json(415, {error: 'Send JSON'});
    else json(200, await taps[action](await readBody(req)));
  } catch (error) {
    json(400, {error: error.message});
  }
  return true;
});
