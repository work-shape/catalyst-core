---
section: Database
---

- **Conversations:** migration 0216 `private_parts` adds the table `conversation_private_parts`
  (one row per run with a private part: sender, state, opened and decided at) and a nullable
  `private_part_id` on `messages` and `agent_run_observations`. The table starts empty and the
  columns are null on every existing row, so nothing is rewritten and nothing changes for
  existing chats. Under a 5 s `lock_timeout`. A rollback leaves the table and columns unused.
