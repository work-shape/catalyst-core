---
section: Database
---

- **Conversations of a key:** migration `20261211105250_conversation_created_by_key` adds the nullable column `conversations.created_by_key_id`, the personal API key that created the conversation. No row is rewritten. A rollback leaves the column unused; a key's conversations then stay with their person and are no longer read through a key.
