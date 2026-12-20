---
section: Fixed
---

- **Code tools:** A chat, together with its subagents, and a Workflow run, together with its agent steps, run one code tool handler at a time across all command workers. A chat with parallel subagents can no longer hold every sandbox while other chats' calls wait and fail with `queued` after 30 seconds. Its further calls wait behind its running one; that wait does not count against the 30 seconds a call may queue for a sandbox. A call held back for more than 120 seconds fails with the new reason `own_call_running`, and nothing of it ran. A code tool call can therefore take up to 120 seconds longer before it fails.
