import {createHash, randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {expand, run, SETTINGS, WB} from './util.mjs';
import {askForAddress} from './slack-push.mjs';
import {keychain} from './vault.mjs';

/**
 * The sign-ins Huskyline holds itself, so reading does not depend on which Claude account is active. They live in the
 * macOS Keychain, in no file, and are never logged or sent anywhere but to Google, Slack and PostHog.
 */
export const readAccounts = async (folder, vault = keychain) => ({google: {}, slack: {}, ...(await vault.read(folder))});
const change = async (folder, vault, edit) => {
  const accounts = await readAccounts(folder, vault);
  edit(accounts);
  await vault.write(folder, accounts);
};

/** Reading only: with these Google refuses to send, change or delete anything. */
export const GOOGLE_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/calendar.events.readonly', 'https://www.googleapis.com/auth/drive.readonly'];
/** The one account that may also give a right to look after its domain's groups (google-admin.mjs), as the settings name it. */
export const ADMIN_ACCOUNT = SETTINGS.googleAdmin?.account?.toLowerCase();
/** Users and their other names to read, groups to make and change. Nothing about passwords, roles, billing or security. */
export const ADMIN_SCOPES = ['https://www.googleapis.com/auth/admin.directory.user.readonly', 'https://www.googleapis.com/auth/admin.directory.group', 'https://www.googleapis.com/auth/apps.groups.settings'];
export const SLACK_SCOPES = ['channels:history', 'groups:history', 'im:history', 'mpim:history', 'channels:read', 'groups:read', 'im:read', 'mpim:read', 'users:read', 'users:read.email', 'search:read', 'files:read'];
const slackApp = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify({display_information: {name: 'Huskyline reader'}, oauth_config: {scopes: {user: SLACK_SCOPES}}, settings: {socket_mode_enabled: true, event_subscriptions: {user_events: ['message.channels']}}}))}`;

export const googleSteps = address => [
  'Once for all accounts, at console.cloud.google.com: make a project called Huskyline and enable the Gmail API, the Google Calendar API, the Google Drive API and the Google Sheets API.',
  'In Google Auth Platform: Get started, audience External. Then Audience, Publish app: without this Google ends the sign-in after 7 days.',
  'In Clients: Create client, Desktop app, Download JSON.',
  ...(address === ADMIN_ACCOUNT ? ['In the project Huskyline also enable the Admin SDK API and the Groups Settings API.'] : []),
  `Run: ${WB} syncConnect '{"type":"google","address":"${address}","client":"~/Downloads/<the file>.json"}' and approve in the browser as ${address}. For another account leave out "client". Google warns that the app is not verified: Advanced, Go to Huskyline.`,
];
/** For an account that is signed in already, from before Drive was read. */
export const driveSteps = address => [
  'Once, at console.cloud.google.com in the project Huskyline: enable the Google Drive API and the Google Sheets API.',
  `Run: ${WB} syncConnect '{"type":"google","address":"${address}"}', approve in the browser as ${address} and tick every box. Mail and calendar go on working meanwhile.`,
];
export const slackSteps = address => [
  `Open ${slackApp}, choose your workspace and press Create.`,
  'Press Install to Workspace and allow it. If Slack asks for an admin, an admin has to approve it.',
  'Under OAuth & Permissions copy the User OAuth Token (it starts with xoxp-).',
  `With it still on the clipboard run: ${WB} syncConnect '{"type":"slack","address":"${address}"}'. The clipboard is emptied afterwards.`,
];

const post = async (url, form, fetching) => {
  const res = await fetching(url, {method: 'POST', body: new URLSearchParams(form), signal: AbortSignal.timeout(30_000)});
  return {ok: res.ok, body: await res.json()};
};

const connectGoogle = async (folder, {address, client}, {fetching, show, vault}) => {
  if (client) {
    const {installed} = JSON.parse(await readFile(expand(client), 'utf8'));
    if (!installed?.client_id) throw new Error('That file is not for a "Desktop app" client. Make one of that type and download its JSON.');
    await change(folder, vault, a => (a.google.client = {id: installed.client_id, secret: installed.client_secret}));
  }
  const {google} = await readAccounts(folder, vault);
  if (!google.client) throw new Error('Give the file Google let you download as "client" the first time');

  const admin = address === ADMIN_ACCOUNT ? ADMIN_SCOPES : [];
  const [state, verifier] = [randomBytes(24).toString('base64url'), randomBytes(48).toString('base64url')];
  const server = createServer(async (req, res) => {
    const {pathname, searchParams} = new URL(req.url, 'http://127.0.0.1');
    if (pathname !== '/' || searchParams.get('state') !== state) return res.writeHead(404).end();
    let answer;
    try {
      if (!searchParams.get('code')) throw new Error('Google did not give access');
      const {ok, body} = await post('https://oauth2.googleapis.com/token', {
        grant_type: 'authorization_code', code: searchParams.get('code'), code_verifier: verifier, redirect_uri: redirect, client_id: google.client.id, client_secret: google.client.secret,
      }, fetching);
      if (!ok || !body.refresh_token) throw new Error(`Google refused: ${body.error_description ?? body.error ?? 'no lasting access was given'}`);
      const missing = GOOGLE_SCOPES.filter(s => !body.scope?.split(' ').includes(s));
      if (missing.length) throw new Error('Tick the boxes for Gmail, Calendar and Drive on the page where Google asks. Nothing was changed.');
      const profile = await fetching('https://gmail.googleapis.com/gmail/v1/users/me/profile', {headers: {authorization: `Bearer ${body.access_token}`}, signal: AbortSignal.timeout(30_000)}).then(r => r.json());
      if (profile.emailAddress?.toLowerCase() !== address) throw new Error(`You signed in as ${profile.emailAddress ?? 'someone else'}, not ${address}. Nothing was kept.`);
      // The admin right may be left unticked: reading works without it.
      const mayAdmin = admin.length > 0 && admin.every(s => body.scope.split(' ').includes(s));
      await change(folder, vault, a => ((a.google.accounts ??= {})[address] = {refresh: body.refresh_token, ...(mayAdmin && {admin: true})}));
      const right = !admin.length ? '' : mayAdmin ? ' It can also look after the groups.' : ' The admin right for groups was not given.';
      answer = `Huskyline can now read ${address}.${right} You can close this tab.`;
    } catch (error) {
      answer = `Not connected. ${error.message}`;
    }
    res.writeHead(200, {'content-type': 'text/plain; charset=utf-8'}).end(answer);
    stop();
  });
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const timer = setTimeout(() => stop(), 10 * 60_000);
  const stop = () => {
    clearTimeout(timer);
    server.close();
  };
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: google.client.id, redirect_uri: redirect, response_type: 'code', scope: [...GOOGLE_SCOPES, ...admin].join(' '), access_type: 'offline', prompt: 'consent',
    login_hint: address, state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  })}`;
  await show(url);
  return {next: `Approve in the browser as ${address}, within 10 minutes. The page then says whether it worked.`};
};

const connectSlack = async (folder, {address}, {fetching, clipboard, vault}) => {
  const token = (await clipboard.read()).trim();
  if (!/^xoxp-[\w-]+$/.test(token)) throw new Error('The clipboard does not hold a User OAuth Token. Copy it (it starts with xoxp-) and run this again.');
  let allowed;
  const call = async (method, form = {}) => {
    const res = await fetching(`https://slack.com/api/${method}`, {method: 'POST', headers: {authorization: `Bearer ${token}`}, body: new URLSearchParams(form), signal: AbortSignal.timeout(30_000)});
    allowed ??= res.headers.get('x-oauth-scopes')?.split(',').map(s => s.trim()).filter(Boolean);
    return res.json();
  };
  // A token that was refused is a secret all the same.
  await clipboard.clear();
  const me = await call('auth.test');
  if (!me.ok) throw new Error(`Slack refused the token: ${me.error}`);
  if (!allowed) throw new Error('Slack did not say what this token may do. Nothing was kept.');
  const lacks = SLACK_SCOPES.filter(s => !allowed.includes(s));
  if (lacks.length) throw new Error(`That token lacks ${lacks.join(', ')}. Make the app again with the link in the guide. Nothing was kept.`);
  const beyond = allowed.filter(s => ![...SLACK_SCOPES, 'identify'].includes(s));
  if (beyond.length) throw new Error(`That token may do more than read (${beyond.join(', ')}), so it is not used. Copy the one of the app "Huskyline reader". Nothing was kept.`);
  const email = (await call('users.info', {user: me.user_id})).user?.profile?.email?.toLowerCase();
  if (email !== address) throw new Error(`That token belongs to ${email ?? 'someone else'}, not ${address}. Nothing was kept.`);
  await change(folder, vault, a => (a.slack[address] = {token}));
  return {connected: address, workspace: me.team};
};

/** The app token that lets Slack push messages. It can open that connection and do nothing else. */
const connectPush = async (folder, {address}, {fetching, clipboard, vault}) => {
  const token = (await clipboard.read()).trim();
  if (!/^xapp-[\w-]+$/.test(token)) throw new Error('The clipboard does not hold an app-level token. Copy it (it starts with xapp-) and run this again.');
  await clipboard.clear();
  const {scopes} = await askForAddress(token, fetching);
  const beyond = scopes?.filter(s => s !== 'connections:write') ?? [];
  if (beyond.length) throw new Error(`That token may do more than open the connection (${beyond.join(', ')}). Make one with only connections:write. Nothing was kept.`);
  await change(folder, vault, a => ((a.push ??= {})[address] = {token}));
  return {connected: address, next: 'It listens within a minute; `health` says so if not.'};
};

export const POSTHOG_SCOPES = ['query:read', 'error_tracking:read'];
const connectPostHog = async (folder, {project}, {fetching, clipboard, vault}) => {
  if (!/^\d+$/.test(project ?? '')) throw new Error('Give the number of the PostHog project as "project"');
  const key = (await clipboard.read()).trim();
  if (!/^phx_\w+$/.test(key)) throw new Error('The clipboard does not hold a personal API key of PostHog. Copy it (it starts with phx_) and run this again.');
  await clipboard.clear();
  const res = await fetching('https://us.posthog.com/api/personal_api_keys/@current/', {headers: {authorization: `Bearer ${key}`}, signal: AbortSignal.timeout(30_000)});
  if (!res.ok) throw new Error(`PostHog refused the key (${res.status}). Nothing was kept.`);
  const {scopes, scoped_teams: projects} = await res.json();
  if (!Array.isArray(scopes)) throw new Error('PostHog did not say what this key may do. Nothing was kept.');
  const lacks = POSTHOG_SCOPES.filter(s => !scopes.includes(s));
  const beyond = scopes.filter(s => !POSTHOG_SCOPES.includes(s));
  if (lacks.length || beyond.length) throw new Error(`Give the key exactly ${POSTHOG_SCOPES.join(' and ')}. ${[lacks.length && `It lacks ${lacks.join(', ')}.`, beyond.length && `It also has ${beyond.join(', ')}.`].filter(Boolean).join(' ')} Nothing was kept.`);
  if (projects?.length !== 1 || String(projects[0]) !== String(project)) throw new Error(`Limit the key to project ${project} only. Nothing was kept.`);
  await change(folder, vault, a => ((a.posthog ??= {})[project] = {key}));
  return {connected: `PostHog project ${project}`};
};

const CLIPBOARD = {read: () => run('/usr/bin/pbpaste', []), clear: () => run('/bin/bash', ['-c', '/usr/bin/pbcopy </dev/null'])};

export const connect = (folder, {type, address, client, project}, {fetching = fetch, show = url => run('/usr/bin/open', [url]), clipboard = CLIPBOARD, vault = keychain} = {}) => {
  if (type === 'posthog') return connectPostHog(folder, {project: project && String(project)}, {fetching, clipboard, vault});
  const who = {address: address?.toLowerCase(), client};
  if (!who.address?.includes('@')) throw new Error('Give the address of the account');
  if (type === 'google') return connectGoogle(folder, who, {fetching, show, vault});
  if (type === 'slack') return connectSlack(folder, who, {fetching, clipboard, vault});
  if (type === 'slack-push') return connectPush(folder, who, {fetching, clipboard, vault});
  throw new Error('The type is "google", "slack", "slack-push" or "posthog"');
};

/** Forgets a sign-in here and tells Google or Slack that it is over. */
export const disconnect = async (folder, {type, address, project}, {fetching = fetch, vault = keychain} = {}) => {
  const accounts = await readAccounts(folder, vault);
  const other = {'slack-push': ['push', address, 'api.slack.com/apps, Huskyline reader, Basic Information, App-Level Tokens'], posthog: ['posthog', project, 'us.posthog.com, Settings, Personal API keys']}[type];
  if (other) {
    const [kind, name, where] = other;
    if (!accounts[kind]?.[name]) throw new Error(`Huskyline holds no ${type} sign-in for ${name}`);
    await change(folder, vault, a => delete a[kind][name]);
    return {forgottenHere: name, stillAllowed: `It still works until you delete it yourself at ${where}.`};
  }
  const held = type === 'google' ? accounts.google.accounts?.[address] : accounts.slack[address];
  if (!held) throw new Error(`Huskyline holds no ${type} sign-in for ${address}`);
  const signal = AbortSignal.timeout(30_000);
  const ended = await (type === 'google'
    ? fetching('https://oauth2.googleapis.com/revoke', {method: 'POST', body: new URLSearchParams({token: held.refresh}), signal}).then(r => r.ok)
    : fetching('https://slack.com/api/auth.revoke', {method: 'POST', headers: {authorization: `Bearer ${held.token}`}, signal}).then(r => r.json()).then(b => b.ok && b.revoked !== false)).catch(() => false);
  await change(folder, vault, a => delete (type === 'google' ? a.google.accounts : a.slack)[address]);
  if (ended) return {disconnected: address};
  const where = type === 'google' ? `myaccount.google.com/connections as ${address}, Huskyline, Delete all connections` : 'your Slack profile, Settings, Connected accounts, or api.slack.com/apps, Huskyline reader, Delete App';
  return {forgottenHere: address, stillAllowed: `${type === 'google' ? 'Google' : 'Slack'} did not confirm that the access ended. End it yourself at ${where}.`};
};
