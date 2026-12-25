// Claude Code runs this before a shell command that mentions a release, a test or a build. Anything unexpected lets the command
// through: a broken guard must never stop all work.
import {heavyRefusal} from './heavy-guard.mjs';
import {refusal} from './release.mjs';

try {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const command = JSON.parse(input).tool_input?.command ?? '';
  const reason = (await refusal(command)) ?? (await heavyRefusal(command));
  if (reason) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason}}));
} catch (error) {
  console.error(`release guard: ${error.message}`);
}
