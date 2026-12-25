import {join} from 'node:path';
import {readJsonFile} from './files.mjs';
import {groupProcesses, IDLE_SERVER, kindOf, sessionAbove, toolOf} from './machine.mjs';
import {parseProcesses, sessionsOf} from './machine-probe.mjs';
import {leaveNote} from './talk.mjs';
import {ROOT, run} from './util.mjs';

/**
 * A dev server that a chat or its agent started ends by itself once nobody has used it for half a day, and its chat reads
 * how to start it again. Only a server with the chat that started it on itself or above it counts, so none of the owner's own is touched.
 */

const listProcesses = async () => parseProcesses(await run('/bin/ps', ['-Aww', '-o', 'pid=,ppid=,state=,rss=,time=,etime=,command='], {env: {LC_ALL: 'C'}}));

/** The ports these processes listen on, and whether anybody is connected to one: a browser, a phone or a simulator. */
export const portsOf = (listening, netstat) => {
  const ports = [...new Set([...listening.matchAll(/^n.*:(\d+)$/gm)].map(([, port]) => Number(port)))].sort((a, b) => a - b);
  const used = new Set([...netstat.matchAll(/^tcp\S*\s+\d+\s+\d+\s+\S+\.(\d+)\s+\S+\s+ESTABLISHED/gm)].map(([, port]) => Number(port)));
  return {ports, connected: ports.some(port => used.has(port))};
};
const readPorts = async pids => portsOf(...await Promise.all([
  run('/usr/sbin/lsof', ['-nP', '-a', '-p', pids.join(), '-iTCP', '-sTCP:LISTEN', '-Fn'], {allowFailure: true}),
  run('/usr/sbin/netstat', ['-an', '-p', 'tcp']),
]));

/** By the name its project gives it. The command itself is never repeated, as it may hold passwords. */
const startAgain = async (folder, tool) => {
  const {scripts = {}} = await readJsonFile(join(folder, 'package.json'), {}).catch(() => ({}));
  const starts = new RegExp(`(^|[\\s/])${tool.replace(/[.+]/g, '\\$&')}(\\s|$)`);
  const script = ['dev', 'start', ...Object.keys(scripts)].find(name => /^[\w:.-]+$/.test(name) && starts.test(String(scripts[name] ?? '')));
  const quoted = `'${folder.replaceAll("'", "'\\''")}'`;
  return `cd ${quoted} && node ${ROOT}/src/cli.mjs heavy '{"kind":"server","what":"${tool}"}' -- ${script ? `npm run ${script}` : `npx ${tool}`}`;
};

/** The chat that started this process, by the chat above it, or else by the ids it and what stands above it carry. */
const chatAbove = async (head, processes, sessions) => {
  const byPid = new Map(processes.map(p => [p.pid, p]));
  const chain = [];
  for (let p = head; p && p.pid > 1 && chain.length < 30; p = byPid.get(p.ppid)) chain.push(p);
  // Taken the same way round as by the monitor, or the two would never agree.
  const chat = chain.find(p => kindOf(p.command) === 'chat');
  return chat ? chat.command.match(/--resume[= ](\S+)/)?.[1] : sessionAbove(head, byPid, await sessions(chain.map(p => p.pid)))?.chat;
};

/** Gives a look, to be called every few minutes; it gives what it ended. `groups` are the monitor's, or null when it is not looking. */
export const createIdleServers = ({groups, list = listProcesses, sessions = sessionsOf, ports = readPorts, note = leaveNote, kill = process.kill, wait = 5000, now = Date.now}) => async () => {
  const idle = (await groups() ?? []).filter(g => g.kind === 'dev' && g.proven && g.chat && !g.queued && g.folder && g.listening && !g.connected && now() - g.quietSince >= IDLE_SERVER);
  if (!idle.length) return [];
  const processes = await list();
  const running = groupProcesses(processes);
  const ended = [];
  for (const seen of idle) {
    // The number may be another program's by now.
    const group = running.find(g => g.kind === 'dev' && g.head.pid === seen.pid && toolOf(g.head.command) === seen.tool && g.head.age >= IDLE_SERVER);
    if (!group) continue;
    const [chat, use] = await Promise.all([chatAbove(group.head, processes, sessions), ports(group.pids)]);
    if (chat !== seen.chat || use.connected) continue;
    const end = (pid, signal) => {
      try {
        kill(pid, signal);
      } catch {} // gone by itself
    };
    for (const pid of group.pids) end(pid, 'SIGTERM');
    await new Promise(done => setTimeout(done, wait));
    const commands = new Map((await list()).map(p => [p.pid, p]));
    for (const pid of group.pids) if (commands.get(pid)?.age >= wait && toolOf(commands.get(pid).command) === seen.tool) end(pid, 'SIGKILL');
    const where = use.ports.length ? `, port ${use.ports.join(' and ')}` : '';
    const text = `Huskyline ended the dev server this chat had started (${seen.name}${where}): nobody was connected to it for ${IDLE_SERVER / 3_600_000} hours. Nothing to do. To start it again:\n${await startAgain(seen.folder, seen.tool)}`;
    await note(chat, text);
    ended.push({...seen, text: `${seen.name} was ended after ${IDLE_SERVER / 3_600_000} idle hours (${seen.owner})`});
  }
  return ended;
};
