---
section: Added
---

- **Connections:** a person's own Connections in chats others read (SPC-2). In a team chat, an
  agent run the sender started themself is offered the operations of their own Connections that
  answer only status and ids, such as saving a draft in their own mailbox. Each call asks with
  the confirmation card, which only the sender decides; "Always allow" does not apply there, and
  the call sets no personal-data mark on the chat. Reading operations stay limited to chats one
  person reads. Each own Connection gets "In shared chats" ("Show me first" or "Not used") on
  "My connections", and a holder of `connection.write` at instance scope sets an upper limit per
  catalogue entry or connector type on the Manage tab, audited as
  `connection.shared_chat_limit_set`. A call kept out answers `shared_chat_not_used` with who
  set it. A connector catalog in the release marks such operations `answersStatusOnly`; the own
  mailbox's `create_draft` and `create_folder` do.
