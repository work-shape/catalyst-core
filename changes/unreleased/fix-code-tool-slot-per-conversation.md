---
section: Fixed
---

- **Code tools:** The waiting code tool calls of a busy chat, its subagents included, no longer go ahead of another chat's call. Each command worker runs two code tool calls at a time; a slot that frees goes first to a waiting call of a chat or Workflow run that has none running, and a chat's further calls run side by side only where no other call waits. A chat that already runs a call in every slot keeps them until one of its calls ends: another chat's call waits for that and still fails with `queued` if no slot frees within 30 seconds. Job kinds can opt into this order with `concurrency.perKeyYields`.
