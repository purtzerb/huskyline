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

/** What everybody can see of an app in the App Store, without a login. It can lag, so it is asked with a word that changes. */
export const publicStore = async (app, fetching = fetch) => {
  const res = await fetching(`https://itunes.apple.com/lookup?id=${encodeURIComponent(app)}&country=us&at=${Date.now()}`, {signal: AbortSignal.timeout(30_000)});
  if (!res.ok) throw new Error(`The App Store answered with error ${res.status}`);
  const [found] = (await res.json()).results ?? [];
  return found ? {version: found.version, since: Date.parse(found.currentVersionReleaseDate) || null} : null;
};

const older = (a, b) => a.localeCompare(b, 'en', {numeric: true}) < 0;
/**
 * {live, since, everyone, phased, next: {version, says, uploaded, submitted, bad}}. `everyone`: no slow start holds it back; `phased` says how far one is.
 * Apple's own list and the public page are both asked, as either can be behind; with one of them silent the other counts.
 */
export const appStore = async (app, ask = askReader, look = publicStore) => {
  const [mine, seen] = await Promise.allSettled([
    ask(`/v1/apps/${app}/appStoreVersions`, {'fields[appStoreVersions]': 'versionString,appVersionState,releaseType,build,appStoreVersionPhasedRelease', include: 'build,appStoreVersionPhasedRelease', limit: '6'}), look(app),
  ]);
  const page = seen.status === 'fulfilled' ? seen.value : null;
  if (mine.status === 'rejected') {
    if (!page) throw mine.reason;
    return {live: page.version, since: page.since};
  }
  const {data, included = []} = mine.value;
  const with_ = (d, name) => included.find(i => i.id === d.relationships?.[name]?.data?.id && i.id !== undefined)?.attributes;
  const all = data.map(d => ({version: d.attributes.versionString, state: d.attributes.appVersionState, byItself: d.attributes.releaseType === 'AFTER_APPROVAL', uploaded: Date.parse(with_(d, 'build')?.uploadedDate) || null, phase: with_(d, 'appStoreVersionPhasedRelease')}));
  const out = all.find(v => LIVE.has(v.state));
  const live = page && (!out || older(out.version, page.version)) ? page.version : out?.version ?? null;
  const next = all.find(v => !LIVE.has(v.state) && !OVER.has(v.state) && v.version !== live);
  const submitted = next && /REVIEW|PENDING|ACCEPTED|REJECTED|PROCESSING/.test(next.state) ? await ask(`/v1/apps/${app}/reviewSubmissions`, {limit: '10'}).then(r => Math.max(...r.data.map(d => Date.parse(d.attributes.submittedDate) || 0)) || null, () => null) : null;
  const slow = out?.version === live && ['ACTIVE', 'PAUSED'].includes(out?.phase?.phasedReleaseState) ? out.phase : null;
  return {
    live, ...(page?.version === live && page.since && {since: page.since}), ...(out?.version === live && !slow && {everyone: true}),
    ...(slow && {phased: `day ${slow.currentDayNumber ?? 1} of 7${slow.phasedReleaseState === 'PAUSED' ? ', paused' : ''}`}),
    ...(next && {next: {version: next.version, says: `${SAYS[next.state] ?? 'is with Apple'}${/^(?:WAITING_FOR|IN)_REVIEW$/.test(next.state) && next.byItself ? ', then it goes live by itself' : ''}`, ...(next.uploaded && {uploaded: next.uploaded}), ...(submitted && {submitted}), ...(REFUSED.has(next.state) && {bad: true})}}),
  };
};

/** Google says on its page only which version is out and on which day, not for which share of the people. */
export const playStore = async (app, fetching = fetch) => {
  const res = await fetching(`https://play.google.com/store/apps/details?id=${encodeURIComponent(app)}&hl=en&gl=US`, {signal: AbortSignal.timeout(30_000)});
  if (!res.ok) throw new Error(`Google Play answered with error ${res.status}`);
  const page = await res.text();
  const live = page.match(/\[\[\["(\d+(?:\.\d+)+)"\]\]/)?.[1];
  if (!live) throw new Error('The page on Google Play does not say its version');
  return {live, since: Date.parse(page.match(/Updated on<\/div><div[^>]*>([A-Z][a-z]{2} \d{1,2}, \d{4})</)?.[1]) || null};
};
