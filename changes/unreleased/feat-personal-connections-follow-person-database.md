---
section: Database
---

- **Connections:** migration 0212 `connection_chat_opt_outs` adds the table
  `connection_chat_opt_outs`: one row per person and personal Connection the person keeps out of
  their own chats (client instance, user id, Connection asset id, time). No row is on. The rows go
  with the Connection and with the person's account. A new, empty table: its foreign keys lock
  `config_assets` and `product_users` briefly, and it gives up after a 5 s `lock_timeout`. A
  rollback leaves the table unused.
