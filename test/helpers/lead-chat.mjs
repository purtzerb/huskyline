import {appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {listen} from '../../src/talk.mjs';

export const LEAD_ID = '0197a000-1111-7000-8000-000000000001';
const at = n => new Date(Date.UTC(2027, 0, 5, 9) + n * 1000).toISOString();

/** A made-up lead chat: the file omp would write in a home folder, and the inbox it reads. */
export const leadChat = async (home, inbox, id = LEAD_ID) => {
  const folder = join(home, '.omp/agent/sessions/-lead');
  mkdirSync(folder, {recursive: true});
  const file = join(folder, `2027-01-05T09-00-00-000Z_${id}.jsonl`);
  let n = 0;
  let parent = null;
  writeFileSync(file, `${JSON.stringify({type: 'session', version: 3, id, timestamp: at(0), cwd: join(home, 'lead')})}\n`);
  const add = entry => {
    const own = `e${++n}`;
    appendFileSync(file, `${JSON.stringify({id: own, parentId: parent, timestamp: at(n), ...entry})}\n`);
    parent = own;
  };
  const message = m => add({type: 'message', message: {timestamp: Date.parse(at(n)), ...m}});
  await listen(id, inbox);
  return {
    file, id, add,
    said: text => message({role: 'user', attribution: 'user', content: [{type: 'text', text}]}),
    answers: (text, stopReason = 'stop') => message({role: 'assistant', model: 'claude-test', stopReason, content: [{type: 'text', text}]}),
    calls: (call, name, args) => message({role: 'assistant', model: 'claude-test', stopReason: 'toolUse', content: [{type: 'toolCall', id: call, name, arguments: args}]}),
    result: (call, name, text) => message({role: 'toolResult', toolCallId: call, toolName: name, content: [{type: 'text', text}], isError: false}),
    note: (customType, content) => add({type: 'custom_message', customType, content, display: true, attribution: 'agent'}),
    /** What omp does every three seconds: takes what lies in the inbox. */
    takes: () => readdirSync(join(inbox, id)).filter(f => f.endsWith('.txt')).sort().map(f => {
      const text = readFileSync(join(inbox, id, f), 'utf8');
      rmSync(join(inbox, id, f));
      return text;
    }),
    /** …and gives it to the model, beside a turn. */
    reads(texts = this.takes()) {
      for (const text of texts) this.note('huskyline.message', text);
      return texts;
    },
    closes: () => rmSync(join(inbox, id, 'pid'), {force: true}),
  };
};
