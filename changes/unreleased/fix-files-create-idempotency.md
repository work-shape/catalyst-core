---
section: Fixed
---

- **One conversation per first message with files:** sending the first message of a new chat with files attached again no longer creates a second conversation, uploads the files a second time or starts a second run. The start page makes the conversation for the files under the draft's idempotency key, the same key its message starts under, so the server answers a repeat with the conversation the first send made. A send made while one is on its way joins it and sends nothing again. A draft whose files have already gone into the conversation counts as the same draft.
- **`POST /api/v1/conversations` takes `idempotencyKey`:** a repeat under the same key by the same person answers the conversation the first call created and creates none. A call that failed leaves the key free.
