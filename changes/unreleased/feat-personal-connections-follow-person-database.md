---
section: Database
---

- **Chats:** migration 0212 `conversation_personal_connections_off` adds the column
  `conversations.personal_connections_off` (`jsonb`, not null, default `'[]'`): the names of the
  creator's own Connections switched off for a chat. A constant default rewrites no row and it
  gives up after a 5 s `lock_timeout`. A rollback leaves the column unused.
