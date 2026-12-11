---
section: Fixed
---

- **One conversation per first message:** sending the first message of a new chat again, by an Enter and a click, a send after an answer that never arrived, or a send from a start page mounted again while the first was on its way, no longer creates a second conversation with the same title and its own run. The start page now keys the request by its draft rather than by each send, so the server answers a repeat with the conversation the first send created. Another draft, or the same text sent a minute after the first was answered, still starts a new conversation.
