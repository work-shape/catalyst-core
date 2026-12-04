---
section: Added
---

- **Connections:** the `imap` type gains mail operations (MBX-P2). `search_messages` filters by
  recipient, unread, flagged and attachments and answers the first recipient and whether a
  message is flagged; `get_message` answers its folder, thread ids and flags. New changing
  operations: `move_message` (`UID MOVE`, else `UID COPY` and a `UID EXPUNGE` of that one
  message; a server with neither answers `move_unsupported`), `mark_read`, `flag_messages`, and
  `create_folder` for a Connection whose boundary is the whole mailbox. `create_draft` writes
  replies (`to` from Reply-To or From where left out, `replyAll`, "Re:" subject) and forwards
  (`forwardId`, "Fwd:" subject, the original's header block and text quoted). Reading still
  changes no flag, and nothing is sent or deleted.
