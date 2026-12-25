import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {HOME} from './util.mjs';

/** Where the app stands in the stores. Apple is asked with omp's own read-only tool, which alone holds the key; of Google Play the public page is read. */

const READER = join(HOME, '.omp/agent/mcp-servers/app-stores.mjs');
const LIVE = new Set(['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE']);
const OVER = new Set(['REPLACED_WITH_NEW_VERSION', 'REMOVED_FROM_SALE', 'DEVELOPER_REMOVED_FROM_SALE']);
const REFUSED = new Set(['REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);
const SAYS = {
  PREPARE_FOR_SUBMISSION: 'is being prepared', READY_FOR_REVIEW: 'is ready to be sent to Apple', WAITING_FOR_REVIEW: 'waits for Apple to review it', IN_REVIEW: 'is being reviewed by Apple', ACCEPTED: 'was accepted by Apple',
  PENDING_DEVELOPER_RELEASE: 'is approved, and goes live when you say so', PENDING_APPLE_RELEASE: 'is approved, and Apple puts it live', PROCESSING_FOR_DISTRIBUTION: 'is approved, and will be live soon',
  REJECTED: 'was refused by Apple', METADATA_REJECTED: 'was refused by Apple for its texts or pictures', INVALID_BINARY: 'was refused by Apple as a damaged file', DEVELOPER_REJECTED: 'was taken back from Apple\'s review',
};

/** One question to the tool, which speaks MCP: a line in, a line out. */
export const askReader = (path, params, {file = READER, timeout = 60_000} = {}) => new Promise((done, fail) => {
  const child = spawn(process.execPath, [file], {stdio: ['pipe', 'pipe', 'ignore'], timeout});
  let said = '';
  child.stdout.setEncoding('utf8').on('data', d => (said += d));
  child.on('error', fail);
  child.on('close', () => {
    try {
      const {content: [{text}], isError} = JSON.parse(said).result;
      if (isError) throw new Error(text.split('\n')[0].slice(0, 160));
      // The answer stands between two marks, with a warning before them.
      done(JSON.parse(text.slice(text.indexOf('\n{') + 1, text.lastIndexOf('}') + 1)));
    } catch (error) {
      fail(error instanceof SyntaxError || error instanceof TypeError ? new Error('The App Store reader gave no answer that can be read') : error);
    }
  });
  child.stdin.on('error', () => {}).end(`${JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'app_store', arguments: {path, params}}})}\n`);
});

export const appStore = async (app, ask = askReader) => {
  const {data} = await ask(`/v1/apps/${app}/appStoreVersions`, {'fields[appStoreVersions]': 'versionString,appVersionState,releaseType', limit: '6'});
  const all = data.map(d => ({version: d.attributes.versionString, state: d.attributes.appVersionState, byItself: d.attributes.releaseType === 'AFTER_APPROVAL'}));
  const next = all.find(v => !LIVE.has(v.state) && !OVER.has(v.state));
  return {
    live: all.find(v => LIVE.has(v.state))?.version ?? null,
    ...(next && {next: {version: next.version, says: `${SAYS[next.state] ?? 'is with Apple'}${/^(?:WAITING_FOR|IN)_REVIEW$/.test(next.state) && next.byItself ? ', then it goes live by itself' : ''}`, ...(REFUSED.has(next.state) && {bad: true})}}),
  };
};

export const playStore = async (app, fetching = fetch) => {
  const res = await fetching(`https://play.google.com/store/apps/details?id=${encodeURIComponent(app)}&hl=en&gl=US`, {signal: AbortSignal.timeout(30_000)});
  if (!res.ok) throw new Error(`Google Play answered with error ${res.status}`);
  const page = await res.text();
  const live = page.match(/\[\[\["(\d+(?:\.\d+)+)"\]\]/)?.[1];
  if (!live) throw new Error('The page on Google Play does not say its version');
  return {live, since: Date.parse(page.match(/Updated on<\/div><div[^>]*>([A-Z][a-z]{2} \d{1,2}, \d{4})</)?.[1]) || null};
};
