---
section: Added
---

- **Connections:** the `imap` type saves attachments (MBX-P3). `save_attachments` (reading)
  saves one message's attachments, all of them or the named `parts`, as files of the calling
  chat, as if the person had attached them, and answers each one's `fileId`; `read_document`
  reads them and `create_draft` attaches them. At most 20 per call, each at most 25 MiB and 50
  MiB together; a larger one is answered under `skipped` with `attachment_too_large`, judged by
  the size the server reports before it is fetched, and the others are saved. Reading stays
  `BODY.PEEK`, in pieces, and changes no flag.
- **Connections:** `create_draft` takes `attachments`, up to 10 files of the chat by fileId or
  workspace path, and a forward carries the original's attachments along. A draft with files is
  `multipart/mixed` with RFC 2231 and RFC 2047 file names, and holds at most 25 MiB of
  attachments (`draft_too_large`, and nothing is written).
- **Connections:** a conversation file a Connection call is handed carries its name and media
  type where the conversation knows them, and a call whose input names no file through a marked
  field needs no conversation.
