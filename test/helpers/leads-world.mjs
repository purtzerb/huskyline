import {appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MAIN} from '../../src/lead.mjs';
import {HOME} from '../../src/util.mjs';
import {createWork} from '../../src/work.mjs';

export const MINUTE = 60_000;
export const temp = t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'huskyline-leads-')));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 5}));
  return dir;
};
export const lines = list => list.map(l => `${JSON.stringify(l)}\n`).join('');

/** Two leads as omp writes them down: the main one, and one made for Cards. */
export const world = (t, more = {}) => {
  const root = temp(t);
  const main = {...MAIN, folder: '/w/lead'};
  const cards = {id: 'cards', name: 'Cards', projects: ['Cards'], folder: '/w/leads/cards'};
  const w = {root, main, cards, leads: [main, cards], open: new Set(), told: [], minute: 0, now: () => Date.now() + w.minute * MINUTE, n: 0};
  const chatOf = (lead, id) => {
    const folder = join(root, 'sessions', lead.folder.replace(HOME, '').replaceAll('/', '-'));
    mkdirSync(folder, {recursive: true});
    const file = join(folder, `2030_${id}.jsonl`);
    const agents = file.slice(0, -'.jsonl'.length);
    mkdirSync(agents, {recursive: true});
    const write = (path, entry) => appendFileSync(path, lines([{timestamp: new Date(w.now()).toISOString(), ...entry}]));
    write(file, {type: 'session', id, cwd: lead.folder});
    w.open.add(id);
    return {
      id, file,
      kim: text => {
        const message = `m${++w.n}`;
        write(file, {type: 'message', id: message, message: {role: 'user', attribution: 'user', content: text}});
        return message;
      },
      says: text => write(file, {type: 'message', message: {role: 'assistant', stopReason: 'stop', content: [{type: 'text', text}]}}),
      orders: (name, task) => {
        const call = `c${++w.n}`;
        write(file, {type: 'message', message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'toolCall', id: call, name: 'task', arguments: {i: task, tasks: [{name, task}]}}]}});
        write(file, {type: 'message', message: {role: 'toolResult', toolCallId: call, content: [{type: 'text', text: `Spawned agent \`${name}\` (job \`${name}\`).`}], details: {progress: [{index: 0, id: name, status: 'pending'}]}}});
        write(join(agents, `${name}.jsonl`), {type: 'session', id: `id-${name}`, cwd: lead.folder});
        write(join(agents, `${name}.jsonl`), {type: 'session_init', task, context: '', agent: 'task'});
      },
      writes: (name, content) => {
        const call = `c${++w.n}`;
        write(file, {type: 'message', message: {role: 'assistant', stopReason: 'toolUse', content: [{type: 'toolCall', id: call, name: 'write', arguments: {path: `agent://${name}`, content, i: content.slice(0, 40)}}]}});
        write(file, {type: 'message', message: {role: 'toolResult', toolCallId: call, content: [{type: 'text', text: 'Delivered.'}], details: {}}});
      },
      ends: (name, report) => {
        write(join(agents, `${name}.jsonl`), {type: 'message', message: {role: 'assistant', stopReason: 'stop', content: [{type: 'text', text: report}]}});
        write(file, {type: 'custom_message', customType: 'fleet-receipt', content: '', details: {kind: 'agent', name, status: 'done', summary: report}});
      },
    };
  };
  w.mainChat = chatOf(main, 'main-1');
  w.cardsChat = chatOf(cards, 'cards-1');
  w.make = () => createWork({
    folder: join(root, 'data'), sessions: join(root, 'sessions'), leads: () => w.leads, now: w.now,
    areas: () => [{name: 'Cards', repos: ['/none/cards']}, {name: 'Pets', repos: ['/none/pets']}, {name: 'Personal', repos: []}], own: {name: 'Huskyline', repo: join(root, 'none')},
    held: async ids => new Set(ids.filter(id => w.open.has(id))), tickets: async () => [], releases: async () => [], room: async () => ({critical: false}), plans: async () => ({}), needs: async () => [],
    listening: async ({lead, only}) => {
      const chat = lead.id === 'cards' ? w.cardsChat : w.mainChat;
      return w.open.has(chat.id) ? chat : only || !w.open.has(w.mainChat.id) ? null : w.mainChat;
    },
    ...more,
    tellLead: async (text, {chat, lead}) => (w.told.push([chat?.id ?? (lead.id === 'cards' ? w.cardsChat : w.mainChat).id, text]), {file: 'x'}),
  });
  w.work = w.make();
  w.item = async what => (await w.work.items()).find(i => i.what.includes(what));
  return w;
};
