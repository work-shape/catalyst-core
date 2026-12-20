---
section: Fixed
---

- **Code tools:** A chat with parallel subagents no longer keeps other chats' code tool calls waiting. Calls of one chat, its subagents included, and of one Workflow run, its agent steps included, take turns with others: where calls of several are waiting, a freed sandbox goes first to one that runs no handler yet, and a chat runs further handlers side by side only on sandboxes nobody else is waiting for. A call that waits 30 seconds without a sandbox still fails with `queued`. Job kinds can opt into this with `concurrency.perKeyYields`.
