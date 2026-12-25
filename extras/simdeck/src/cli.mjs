#!/usr/bin/env node
import {call, ensureServer} from './client.mjs';
import {BASE_URL} from './util.mjs';

const [method = 'up', params = '{}'] = process.argv.slice(2);
const cwd = process.cwd();
try {
  await ensureServer();
  if (method === 'up') {
    // Outside any app the page still opens, and offers the apps it knows.
    const root = await call('locate', {cwd}).catch(() => null);
    if (root) await call('state', {cwd});
    console.log(root ? `${BASE_URL}/?app=${encodeURIComponent(root)}` : `${BASE_URL}/`);
  } else console.log(JSON.stringify(await call(method, {cwd, ...JSON.parse(params)}), null, 2));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
