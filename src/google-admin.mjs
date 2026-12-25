import {appendFile, mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {ADMIN_ACCOUNT, googleSteps, readAccounts} from './accounts.mjs';
import {NotConnected} from './claude.mjs';
import {googleAccess} from './routes.mjs';
import {CONFIG, DATA_DIR, OWNER} from './util.mjs';
import {keychain} from './vault.mjs';

/**
 * The little of Google's admin that the lead may use for the domain of one account, named in the settings: look at users, aliases and groups, and make and change
 * groups. What is not named here is refused; users, passwords, roles, billing and security are not named. Nothing changes
 * without "go":true, and every change is written down with its way back.
 */
const DOMAIN = ADMIN_ACCOUNT?.split('@')[1];
const DIRECTORY = 'https://admin.googleapis.com/admin/directory/v1';
const SETTINGS = 'https://www.googleapis.com/groups/v1/groups';

const ACTIONS = {show: [], groupCreate: ['group', 'name', 'description'], groupMember: ['group', 'member', 'role', 'remove'], groupSettings: ['group', 'settings']};
const ROLES = ['MEMBER', 'MANAGER', 'OWNER'];
const YES_NO = ['true', 'false'];
const MEMBERS_UP = ['ALL_MEMBERS_CAN_VIEW', 'ALL_MANAGERS_CAN_VIEW'];
/** The settings that can be changed, each with what it may become. Nothing here makes a group's mail public. */
const SETTABLE = {
  whoCanPostMessage: ['ANYONE_CAN_POST', 'ALL_MEMBERS_CAN_POST', 'ALL_IN_DOMAIN_CAN_POST', 'ALL_MANAGERS_CAN_POST', 'ALL_OWNERS_CAN_POST'],
  whoCanViewGroup: [...MEMBERS_UP, 'ALL_OWNERS_CAN_VIEW'],
  whoCanViewMembership: MEMBERS_UP,
  whoCanJoin: ['INVITED_CAN_JOIN', 'CAN_REQUEST_TO_JOIN'],
  whoCanDiscoverGroup: ['ALL_MEMBERS_CAN_DISCOVER', 'ALL_IN_DOMAIN_CAN_DISCOVER'],
  whoCanContactOwner: ['ALL_MEMBERS_CAN_CONTACT', 'ALL_MANAGERS_CAN_CONTACT', 'ANYONE_CAN_CONTACT'],
  whoCanLeaveGroup: ['ALL_MEMBERS_CAN_LEAVE', 'ALL_MANAGERS_CAN_LEAVE', 'NONE_CAN_LEAVE'],
  messageModerationLevel: ['MODERATE_NONE', 'MODERATE_NON_MEMBERS', 'MODERATE_NEW_MEMBERS', 'MODERATE_ALL_MESSAGES'],
  spamModerationLevel: ['MODERATE', 'SILENTLY_MODERATE', 'REJECT'],
  replyTo: ['REPLY_TO_SENDER', 'REPLY_TO_LIST', 'REPLY_TO_IGNORE'],
  allowExternalMembers: YES_NO,
  allowWebPosting: YES_NO,
  membersCanPostAsTheGroup: YES_NO,
  isArchived: YES_NO,
  includeInGlobalAddressList: YES_NO,
  enableCollaborativeInbox: YES_NO,
};

const words = (value, name, most) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > most) throw new Error(`"${name}" is text of at most ${most} characters`);
  return value;
};
const emailOf = (value, name) => {
  const email = typeof value === 'string' ? value.toLowerCase() : '';
  if (!/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(email)) throw new Error(`Give "${name}" as an email address`);
  return email;
};
const groupOf = value => {
  const group = emailOf(value, 'group');
  if (!group.endsWith(`@${DOMAIN}`)) throw new Error(`Only groups of ${DOMAIN}`);
  return group;
};
const command = given => `googleAdmin '${JSON.stringify({address: ADMIN_ACCOUNT, ...given, go: true}).replaceAll("'", "'\\''")}'`;

export const createGoogleAdmin = ({folder = join(DATA_DIR, 'sync'), log = DATA_DIR, fetching = fetch, vault = keychain, now = Date.now} = {}) => {
  const open = async () => {
    const {google} = await readAccounts(folder, vault);
    const account = google.accounts?.[ADMIN_ACCOUNT];
    if (!account?.admin) throw new NotConnected(`${ADMIN_ACCOUNT} has not given the admin right`, googleSteps(ADMIN_ACCOUNT));
    const access = await googleAccess({client: google.client, account, address: ADMIN_ACCOUNT, fetching});
    /** Null for what is not there, where `missing` allows it. */
    return async (url, {method = 'GET', body, missing = false} = {}) => {
      const res = await fetching(url, {method, headers: {authorization: `Bearer ${access}`, ...(body && {'content-type': 'application/json'})}, ...(body && {body: JSON.stringify(body)}), signal: AbortSignal.timeout(30_000)});
      if (res.status === 404 && missing) return null;
      if (!res.ok) throw new Error(`Google: ${(await res.json().catch(() => ({}))).error?.message ?? `error ${res.status}`}`);
      return res.status === 204 ? {} : res.json();
    };
  };
  const all = async (api, url, key) => {
    const found = [];
    let pageToken;
    do {
      const answer = await api(`${url}${url.includes('?') ? '&' : '?'}maxResults=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
      found.push(...(answer[key] ?? []));
      pageToken = answer.nextPageToken;
    } while (pageToken);
    return found;
  };
  const groupUrl = group => `${DIRECTORY}/groups/${encodeURIComponent(group)}`;
  const settingsUrl = group => `${SETTINGS}/${encodeURIComponent(group)}?alt=json`;

  const write = async entry => {
    await mkdir(log, {recursive: true, mode: 0o700});
    await appendFile(join(log, 'google-admin.jsonl'), `${JSON.stringify({at: new Date(now()).toISOString(), ...entry})}\n`, {mode: 0o600});
  };
  /** A dry run says what would happen; with `go` it is written down, done, and written down again. */
  const change = async ({go, from, what, group, will, wayBack, apply}) => {
    if (!go) return {dryRun: true, would: will, wayBack, next: 'The same with "go":true does it'};
    const entry = {from, do: what, group, change: will, wayBack};
    await write(entry);
    try {
      await apply();
    } catch (error) {
      await write({...entry, failed: error.message});
      throw error;
    }
    await write({...entry, done: true});
    return {done: will, wayBack};
  };

  const RUN = {
    show: async ({api}) => {
      const [users, groups] = await Promise.all([all(api, `${DIRECTORY}/users?domain=${DOMAIN}`, 'users'), all(api, `${DIRECTORY}/groups?domain=${DOMAIN}`, 'groups')]);
      const shown = [];
      // One after the other: the settings API allows few calls at once.
      for (const g of groups) {
        const members = await all(api, `${groupUrl(g.email)}/members`, 'members');
        const settings = await api(settingsUrl(g.email)).then(s => Object.fromEntries(Object.keys(SETTABLE).map(k => [k, s[k]])), error => ({notRead: error.message}));
        shown.push({group: g.email, name: g.name, ...(g.aliases && {aliases: g.aliases}), members: members.map(m => ({member: m.email, role: m.role})), settings});
      }
      return {
        users: users.map(u => ({user: u.primaryEmail, name: u.name?.fullName, aliases: [...(u.aliases ?? []), ...(u.nonEditableAliases ?? [])], ...(u.isAdmin && {admin: true}), ...(u.suspended && {suspended: true})})),
        groups: shown,
        catchAll: 'Google gives no program the catch-all. Look at admin.google.com, Apps, Google Workspace, Gmail, Default routing.',
      };
    },
    groupCreate: async ({api, go, from, group, name, description}) => {
      const body = {email: group, name: words(name, 'name', 73) || group.split('@')[0], ...(description !== undefined && {description: words(description, 'description', 300)})};
      if (await api(groupUrl(group), {missing: true})) throw new Error(`${group} is there already, as a group or as another name of one`);
      return change({
        go, from, what: 'groupCreate', group, will: body, wayBack: `Delete ${group} at admin.google.com, Directory, Groups (this command cannot delete)`,
        apply: () => api(`${DIRECTORY}/groups`, {method: 'POST', body}),
      });
    },
    groupMember: async ({api, go, from, group, member, role, remove = false}) => {
      const who = emailOf(member, 'member');
      if (typeof remove !== 'boolean') throw new Error('"remove" is true or false');
      if (role !== undefined && !ROLES.includes(role)) throw new Error(`"role" is ${ROLES.join(', ')}`);
      const url = `${groupUrl(group)}/members/${encodeURIComponent(who)}`;
      const held = await api(url, {missing: true});
      const back = given => command({do: 'groupMember', group, member: who, ...given});
      const wanted = role ?? held?.role ?? 'MEMBER';
      if (remove ? !held : held?.role === wanted) return {nothingToDo: remove ? `${who} is not in ${group}` : `${who} is ${wanted} of ${group} already`};
      const [will, wayBack, apply] = remove ? [{remove: who}, back({role: held.role}), () => api(url, {method: 'DELETE'})]
        : held ? [{member: who, role: wanted, before: held.role}, back({role: held.role}), () => api(url, {method: 'PATCH', body: {role: wanted}})]
          : [{add: who, role: wanted}, back({remove: true}), () => api(`${groupUrl(group)}/members`, {method: 'POST', body: {email: who, role: wanted}})];
      return change({go, from, what: 'groupMember', group, will, wayBack, apply});
    },
    groupSettings: async ({api, go, from, group, settings}) => {
      const asked = Object.entries(settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {}).map(([key, value]) => [key, String(value)]);
      if (!asked.length) throw new Error(`Give "settings", of these: ${Object.keys(SETTABLE).join(', ')}`);
      for (const [key, value] of asked) {
        if (!Object.hasOwn(SETTABLE, key)) throw new Error(`"${key}" cannot be changed here. Only: ${Object.keys(SETTABLE).join(', ')}`);
        if (!SETTABLE[key].includes(value)) throw new Error(`"${key}" can be ${SETTABLE[key].join(', ')}`);
      }
      const held = await api(settingsUrl(group));
      const differs = asked.filter(([key, value]) => held[key] !== value);
      if (!differs.length) return {nothingToDo: `${group} is set like that already`};
      const body = Object.fromEntries(differs);
      const before = Object.fromEntries(differs.map(([key]) => [key, held[key]]));
      return change({
        go, from, what: 'groupSettings', group, will: {settings: body, before}, wayBack: command({do: 'groupSettings', group, settings: before}),
        apply: () => api(settingsUrl(group), {method: 'PATCH', body}),
      });
    },
  };

  return async ({from, address, do: what = 'show', go = false, ...given} = {}) => {
    if (!ADMIN_ACCOUNT) throw new Error(`No account looks after a Google domain. Name it as "googleAdmin": {"account": "you@example.com"} in ${CONFIG}, then \`restart\``);
    if (String(address).toLowerCase() !== ADMIN_ACCOUNT) throw new Error(`Only for ${ADMIN_ACCOUNT}`);
    if (!Object.hasOwn(ACTIONS, what)) throw new Error(`"${what}" is not allowed. Only: ${Object.keys(ACTIONS).join(', ')}`);
    const beyond = Object.keys(given).filter(k => !ACTIONS[what].includes(k));
    if (beyond.length) throw new Error(`"${what}" takes no ${beyond.map(k => `"${k}"`).join(', ')}`);
    if (typeof go !== 'boolean') throw new Error('"go" is true or false');
    if (what !== 'show') given.group = groupOf(given.group);
    return RUN[what]({...given, go, from, api: await open()});
  };
};
