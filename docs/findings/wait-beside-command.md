# An agent waits although its command is over

**Versions:** seen with omp 19.8.9 to 19.8.11, Dec 22 to 24, 2026. Not tried with a later one. **State:** proven, workaround, not reported.

## What you see

An agent does nothing for up to half an hour. Its last step holds two calls side by side: a shell command and `wait`.

## What happens

1. The agent sends the command and `wait` in one step, expecting the command to go to the background.
2. The command is quick. Its answer comes back normally, and there is no background job.
3. `wait` has nothing left to wait for and sleeps until its limit or until a message arrives. What stands behind it in the queue does not run either: one
   test run began 30 minutes late.

## Measured

In 132 chats with 13,110 tool calls, `wait` stood beside a command 897 times. Most of these did no harm. The harmful ones are those where the command was over
first; we did not count them apart.

## Related

omp's changelog names two changes near this: repeated empty `wait` calls trigger a guard (19.8.3), and a parent and its agents that wait for each other are told
so (unreleased on Dec 24, [oh-my-pi#24146](https://github.com/can1357/oh-my-pi/issues/24146)). We found no report of this case.

## Workaround

Never put `wait` beside a command. Read the command's answer, and call `wait` by itself only when it says that the command went to the background. Huskyline also
looks every minute for agents that stand still while nothing of theirs runs, and tells the lead (`IDLE_AFTER` in `src/agents.mjs`).

A fix in omp could be that `wait` returns at once when every command of the same step has ended and nothing else is running.
