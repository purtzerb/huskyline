import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pageKey, sameKey} from './needs-server.mjs';
import {DATA_DIR, ROOT, dressed} from './util.mjs';
import {offered} from './offered.mjs';

/** The Machine page and its one button, which only the owner's own page and pane can press. The request's host and origin were already checked. */
export const machineService = ({machine, folder = DATA_DIR}) => offered('/machine/', {stop: machine.stop}) && (async (req, res, pathname, {json, readBody}) => {
  const page = req.method === 'GET' && pathname === '/machine';
  if (!page && !(req.method === 'POST' && pathname === '/machine/stop')) return false;
  try {
    const key = await pageKey(folder);
    if (page) {
      const html = dressed((await readFile(join(ROOT, 'web/machine.html'), 'utf8')).replace('__PAGE_KEY__', key));
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY'});
      res.end(html);
    } else if (!req.headers.origin || !sameKey(req.headers['x-needs-key'], key)) json(403, {error: 'Only the Machine page can do this'});
    else if (req.headers['content-type'] !== 'application/json') json(415, {error: 'Send JSON'});
    else json(200, await machine.stop(await readBody(req)));
  } catch (error) {
    json(400, {error: error.message});
  }
  return true;
});
