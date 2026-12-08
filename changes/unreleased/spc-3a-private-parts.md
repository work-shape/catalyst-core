---
section: Added
---

- **Connections:** private parts in chats others read (SPC-3a). In a team chat, a turn its sender
  started themself may now also read the sender's own Connections. The run opens its private
  part before the first such call: that call, its result and everything the run writes after it
  are shown to the sender alone, in their own session. Everyone else, and the sender through a
  key or an embedding host, gets a placeholder in its place, live while the run streams; their
  runs' model input holds one line instead. The sender decides once with
  `conversations.private_parts.share` (everyone reads the answer text and its displays; the
  calls and results stay the sender's) or `conversations.private_parts.discard` (its messages,
  run events and the conversation's provider continuations are deleted), audited as
  `conversation.private_part_shared` and `conversation.private_part_discarded`. A sender who
  stops reading the chat, or whose account is deleted, has their pending parts discarded by the
  system. Search and recall never match an unshared part. Inside a part web access is off, model
  requests keep to the personal-data regions, a call that needs another person's approval is
  refused with `private_part`, and so are renaming the chat, subagents, Workflow and scheduled
  starts, workspace writes, `structured_data.publish` and operations that produce files. A run
  with a private part gives no feedback exchange copy, and only its sender reports it as a
  platform problem. The frame with Share and Discard in the chat follows (SPC-3b).
