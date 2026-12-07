---
section: Database
---

- **Connections:** migration 0215 `connection_shared_chats` adds two tables:
  `connection_shared_chat_opt_outs`, one row per person and Connection they set to "Not used" in
  shared chats, and `connection_shared_chat_limits`, the administration's limit per catalogue
  entry or connector type. Both start empty, so nothing changes for existing chats. New tables
  only, under a 5 s `lock_timeout`. A rollback leaves the tables unused.
