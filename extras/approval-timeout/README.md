# Approval timeout

An omp extension of 25 lines. When omp asks whether a command may run and nobody answers within five minutes, the answer is **no**, and the agent goes on
with everything else. Without it, one question at night holds the whole job until morning.

```sh
cp approval-timeout.ts ~/.omp/agent/extensions/
```

Chats opened from now on have it. `APPROVAL_WAIT_MS=600000` waits ten minutes. To take it off, delete the file.

It never says yes. Tell your agents in their rules that such a "no" means "not yet": leave that step, do not reach it another way, and name it at the end.

[MIT](LICENSE)
