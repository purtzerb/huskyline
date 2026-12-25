// Claude Code runs this around every tool call of a fetch. It lets through only the calls the code planned, with the
// planned input whatever the model typed, and puts each answer in a private file instead of in front of the model.
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const folder = process.argv[2];
const answer = value => console.log(JSON.stringify({hookSpecificOutput: value}));
const claim = (calls, event) => {
  for (const [i, call] of calls.entries()) {
    if (call.tool !== event.tool_name) continue;
    try {
      writeFileSync(join(folder, `${i}.claim`), event.tool_use_id, {flag: 'wx', mode: 0o600});
      return call;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  return null;
};

let input = '';
for await (const chunk of process.stdin) input += chunk;
const event = JSON.parse(input);
const calls = JSON.parse(readFileSync(join(folder, 'plan.json'), 'utf8'));
if (event.hook_event_name === 'PreToolUse') {
  const call = claim(calls, event);
  if (call) answer({hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: call.input});
  else answer({hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Not planned. Stop here.'});
} else {
  const i = calls.findIndex((_, n) => {
    try {
      return readFileSync(join(folder, `${n}.claim`), 'utf8') === event.tool_use_id;
    } catch {
      return false;
    }
  });
  const failed = event.hook_event_name === 'PostToolUseFailure';
  if (i >= 0) writeFileSync(join(folder, `${i}.json`), JSON.stringify(failed ? {error: String(event.error)} : {value: event.tool_response}), {mode: 0o600});
  if (!failed) answer({hookEventName: 'PostToolUse', updatedMCPToolOutput: [{type: 'text', text: 'Saved.'}]});
}
