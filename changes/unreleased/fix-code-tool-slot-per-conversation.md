---
section: Fixed
---

- **Code tools:** One conversation runs at most one code tool handler at a time, across all command workers. A busy chat, for example one with parallel subagents, can no longer hold every slot while other conversations' calls wait in the queue and fail after 30 seconds. Its own further calls queue behind its running one.
