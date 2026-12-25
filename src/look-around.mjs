import {readdir, readFile, stat} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {calendarAccess} from './apple-calendar.mjs';
import {expand, HOME, inBatches} from './util.mjs';

/**
 * What is on this Mac that could be of use, for somebody who has just begun. It looks whether things are there and never what
 * is in them: no program is started that signs in, no key is opened, nothing goes over the network. The one kind of file it
 * has to open is the list of servers for agents, which can hold keys, and of it only the names leave this module. Whether a
 * sign-in still works is tried after the person has switched the thing on, and not before.
 */

const there = path => stat(path).then(() => true, () => false);
/** "closed" when macOS keeps a folder from this program, which is not the same as empty. */
const inside = path => readdir(path).then(names => names, error => (error.code === 'EPERM' || error.code === 'EACCES' ? 'closed' : null));

/** Only names from here are shown: what a person called a server can be an address or a key. */
const SERVERS = [
  'Airtable', 'Asana', 'Atlassian', 'AWS', 'Azure', 'Brave', 'Canva', 'Cloudflare', 'Confluence', 'Context7', 'Datadog', 'Discord', 'Docker', 'Drive', 'Exa', 'Figma', 'Firebase', 'Gmail', 'GitHub', 'GitLab', 'Google', 'Grafana', 'HubSpot',
  'Intercom', 'Jira', 'Linear', 'Miro', 'MongoDB', 'MySQL', 'Notion', 'PayPal', 'Playwright', 'PostHog', 'Postgres', 'Puppeteer', 'Redis', 'Sentry', 'Shopify', 'Simdeck', 'Slack', 'Stripe', 'Supabase', 'Tavily', 'Telegram', 'Trello', 'Twilio', 'Vercel', 'Xcode', 'Zapier', 'Zendesk',
];
/** {names, others}: those known by name, and how many more there are. */
const serversIn = async home => {
  const found = new Set();
  const add = list => list.forEach(n => found.add(n));
  for (const file of ['.omp/agent/mcp.json', '.claude.json', '.cursor/mcp.json', 'Library/Application Support/Claude/claude_desktop_config.json']) {
    // What went wrong with a file could repeat a part of it, so it is not passed on.
    add(await readFile(join(home, file), 'utf8').then(text => Object.keys(JSON.parse(text).mcpServers ?? {})).catch(() => []));
  }
  add(await readFile(join(home, '.codex/config.toml'), 'utf8').then(text => [...text.matchAll(/^\[mcp_servers\.([\w-]+)\]/gm)].map(m => m[1])).catch(() => []));
  const known = [...found].map(n => SERVERS.find(s => n.length <= 40 && n.toLowerCase().split(/[^a-z\d]+/).includes(s.toLowerCase())));
  return {names: [...new Set(known.filter(Boolean))].sort(), others: known.filter(n => !n).length};
};

const NOT_CODE = /^(?:node_modules|Library|Applications|Pods|vendor|dist|build|target|venv|\..*)$/;
/** Folders with a git repository, four levels down. A repository inside another belongs to that one. */
export const repositories = async (folders, {most = 300} = {}) => {
  const found = [];
  let open = folders.map(expand);
  for (let depth = 0; depth < 4 && open.length && found.length < most; depth++) {
    const next = await inBatches(open, 16, async folder => {
      const names = await readdir(folder, {withFileTypes: true}).catch(() => []);
      if (names.some(n => n.name === '.git')) {
        const {mtimeMs} = await stat(join(folder, '.git', 'HEAD')).catch(() => ({mtimeMs: 0}));
        // A file in place of a folder is a second working copy of a repository that stands elsewhere.
        if (names.find(n => n.name === '.git').isDirectory()) found.push({path: folder, name: basename(folder), at: mtimeMs});
        return [];
      }
      return names.filter(n => n.isDirectory() && !NOT_CODE.test(n.name)).map(n => join(folder, n.name));
    });
    open = next.flat().slice(0, 4000);
  }
  return found.sort((a, b) => b.at - a.at).slice(0, most);
};

/** The agents use these as they do today. Nothing of them is read here, so nothing about them has to be allowed. */
const PROGRAMS = [
  {id: 'github', name: 'GitHub', command: 'gh', signedIn: ['.config/gh/hosts.yml']},
  {id: 'vercel', name: 'Vercel', command: 'vercel', signedIn: ['Library/Application Support/com.vercel.cli/auth.json', '.local/share/com.vercel.cli/auth.json']},
  {id: 'sentry', name: 'Sentry', command: 'sentry', signedIn: ['.config/sentry', '.sentry', '.sentryclirc']},
  {id: 'stripe', name: 'Stripe', command: 'stripe', signedIn: ['.config/stripe/config.toml']},
];
const QUICK = 'a few seconds, no AI';
const FIRST = 'counted and shown before it starts';

/** `work` are the folders the person named. Nothing is looked for elsewhere, and macOS is not made to ask about any other. */
export const lookAround = async ({home = HOME, work = [], path = `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin`, apps = '/Applications', calendar = calendarAccess, programs: all = true, now = Date.now()} = {}) => {
  // Whoever wants only their folders seen is told of the ways to mail and calendar without a look whether they are there.
  const seen = all ? home : '/var/empty';
  const places = all ? [...new Set([...path.split(':'), join(home, '.local/bin')])].filter(Boolean) : [];
  const has = async command => (await Promise.all(places.map(p => there(join(p, command))))).some(Boolean);
  const any = async files => (await Promise.all(files.map(f => there(join(seen, f))))).some(Boolean);
  const [programs, repos, servers, ompChats, claudeChats, mail, slack, dates, codex, gemini, claude] = await Promise.all([
    Promise.all(PROGRAMS.map(async p => ({...p, here: await has(p.command), signed: await any(p.signedIn)}))),
    repositories(work), serversIn(seen), inside(join(seen, '.omp/agent/sessions')), inside(join(seen, '.claude/projects')), inside(join(seen, 'Library/Mail')),
    all && there(join(apps, 'Slack.app')), all ? calendar().catch(() => 'refused') : 'not asked', there(join(seen, '.codex/auth.json')), there(join(seen, '.gemini/oauth_creds.json')), !all || there(join(home, '.claude')),
  ]);
  const list = (a, b) => (Array.isArray(a) ? a : []).concat(Array.isArray(b) ? b : []);
  const chats = list(ompChats, claudeChats).length;
  const recent = repos.filter(r => now - r.at < 90 * 86_400_000).length;
  const offers = [
    repos.length && {id: 'code', name: 'Your code folders', seen: `${repos.length} with git, ${recent} used in the last three months`, names: repos.slice(0, 60).map(r => (home && r.path.startsWith(`${home}/`) ? `~${r.path.slice(home.length)}` : r.path)), reads: 'names, addresses, authors and dates, the first lines of the read-me and your todo lists', youGet: 'your projects, and first todos', never: 'changes a file or sends code anywhere', cost: QUICK},
    ...programs.filter(p => p.here || p.signed).map(({command, signedIn, here, signed, ...p}) => ({
      ...p, seen: signed ? (here ? 'here, and probably signed in' : 'signed in once, but its command is gone') : 'here, not signed in', ready: here && signed, forAgents: true,
      reads: 'nothing by itself', youGet: 'your agents can look something up there when you ask them', never: 'uses it without an agent', cost: 'nothing',
    })),
    {
      id: 'calendar', name: 'Calendar', seen: 'your meetings', reads: 'when, what and with whom', youGet: 'what is coming up, who matters, your quiet hours', never: 'adds, moves or answers anything', cost: QUICK,
      ways: [
        {id: 'apple', name: 'The calendars this Mac shows', ready: dates === 'open', needs: dates === 'open' ? null : dates === 'refused' ? 'Access was refused in macOS. You can change that in System Settings.' : 'macOS asks you once, for calendars only.', onMac: true},
        claude && {id: 'claude', name: 'The Google Calendar you connected in Claude', ready: true, needs: 'Works only if you have connected it there. It checks first whose account it is.', cost: 'about a minute of your Claude plan'},
        {id: 'google', name: 'A Google sign-in of your own', ready: false, needs: 'You make a small Google project of your own. Half an hour, once.', onMac: true},
      ].filter(Boolean),
    },
    {
      id: 'mail', name: 'Mail', seen: 'who wrote to you', reads: 'the last 30 days, without junk, drafts and ads', youGet: 'who waits for an answer, and the people you deal with', never: 'writes, sends, moves or deletes', cost: FIRST, company: true,
      // The one that opens least comes first, and none is chosen for the person.
      ways: [
        claude && {id: 'claude', name: 'The Gmail you connected in Claude', ready: true, needs: 'Works only if you have connected it there. It checks first whose account it is.', cost: 'a few minutes of your Claude plan'},
        {id: 'google', name: 'A Google sign-in of your own', ready: false, needs: 'You make a small Google project of your own. Half an hour, once.', onMac: true},
        mail && {
          id: 'apple', name: 'Apple Mail on this Mac', ready: Array.isArray(mail), onMac: true, cost: 'a few seconds, no AI',
          ...(Array.isArray(mail)
            ? {needs: 'Tern is already allowed to read all files on this Mac ("Full Disk Access"), Mail included. So there is nothing more to allow, but I read it only if you say yes.'}
            : {needs: 'macOS opens Mail only with "Full Disk Access". A small helper gets it, and can do nothing but copy the last 30 days of mail for me.', warning: 'Do not give it to Tern itself: then every program you start there can read all your files. And know that any program on this Mac can start the helper as well, and then read those 30 days of mail.'}),
        },
      ].filter(Boolean),
    },
    slack && {id: 'slack', name: 'Slack', seen: 'the app is here; it has to be connected first', ready: false, connect: true, onMac: true, reads: 'your direct chats and messages that mention you', youGet: 'what somebody asked of you', never: 'writes a message', cost: FIRST, company: true},
    chats && {id: 'chats', name: 'Your chats with omp and Claude', seen: `from ${chats} folders`, reads: 'what you wrote and what was answered, in the projects you confirm', youGet: 'the Chats tab, and what you decided', never: 'shows them to anybody else', cost: FIRST},
    servers.names.length + servers.others > 0 && {id: 'servers', name: 'Servers your agents know', seen: [...servers.names, ...(servers.others ? [`${servers.others} other${servers.others === 1 ? '' : 's'}`] : [])].join(', '), reads: 'nothing by itself', youGet: 'your agents can use them as they do today', never: 'opens their keys', cost: 'nothing', forAgents: true},
  ].filter(Boolean);
  const plans = !all ? [] : [list(ompChats).length || (await there(join(home, '.omp'))) ? 'omp' : null, claude ? 'Claude Code' : null, codex ? 'Codex' : null, gemini ? 'Gemini' : null].filter(Boolean);
  // Everything starts off, whatever was found.
  return {offers: offers.map(o => ({ready: true, ...o, on: false})), models: plans};
};
