---
section: Added
---

- **Connections:** a release catalog entry can declare `producesConversationFiles`; its call
  then gets `ConnectorContext.conversationFiles.save({ name, mediaType, bytes })`, which keeps
  the bytes as a file of the calling root conversation, as if the person had attached it: it goes
  through the instance's attachment handlers, belongs to the message that started the run, and
  shows with the conversation's files. A type no handler takes is kept as `unsupported`, which a
  Connection can still file or attach and the chat does not read. Only an agent's call in a
  conversation gets it (`output_file_unavailable` otherwise); a file is at most 25 MiB
  (`output_file_too_large`), and its name loses path parts and control characters. The bytes
  never enter the input, an Operation Run or audit (MBX-P3).
- **Connections:** a field of `conversationFileFields` may also be an array of strings, each one
  conversation file checked as a single field is, at most 10 (`ConnectorContext.inputFileLists`).
  A marked field left out names no file.
