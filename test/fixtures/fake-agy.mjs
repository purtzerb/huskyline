#!/usr/bin/env node
// Stands in for `agy`. What it does is set in `fake.json` beside the folder it is linked into.
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

const here = dirname(process.argv[1]);
const fake = JSON.parse(readFileSync(join(here, 'fake.json'), 'utf8'));
const say = event => console.log(JSON.stringify(event));
if (process.argv[2] === 'usage') {
  if (!fake.limits) {
    console.error('Error: Please sign in to view account usage.');
    process.exit(1);
  }
  // The wrapping of the real one. After a job `fake.cost` of each Gemini limit is gone.
  const cost = existsSync(join(here, 'ran.json')) ? (fake.cost ?? 0) : 0;
  const buckets = fake.limits.map(b => (b.remaining_fraction === undefined ? b : {...b, remaining_fraction: b.remaining_fraction - cost}));
  say({status: 'SUCCESS', response: 'a table', command: {name: 'usage', data: {groups: [{name: 'Gemini Models', buckets}, {name: 'Claude and GPT models', buckets: [{window: '5h'}]}]}}});
} else {
  writeFileSync(join(here, 'ran.json'), JSON.stringify({args: process.argv.slice(2), env: process.env}));
  say({event: 'step_update', step_update: {step_type: 'tool', tool_name: 'read_file', state: 'ACTIVE'}});
  if (fake.hang) setInterval(() => {}, 1000);
  else {
    if (!fake.unguarded) writeFileSync(process.env.WB_GEMINI_SEEN, '.');
    say({event: 'step_update', step_update: {step_type: 'tool', tool_name: 'read_file', state: 'DONE'}});
    say({event: 'result', result: {status: 'SUCCESS', response: fake.answer ?? 'One problem: a.js line 3.', usage: {total_tokens: 1200}}});
  }
}
