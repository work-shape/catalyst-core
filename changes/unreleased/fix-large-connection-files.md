---
section: Fixed
---

- **A Connection files documents up to 256 MiB:** an operation that marks `streamsInputFiles` in its release catalog is handed conversation files of up to 256 MiB (`CONNECTION_STREAMED_INPUT_FILE_MAX_BYTES`) and reads them in pieces through `ConnectorInputFile.stream()`, so no call holds a file whole. Such a call may take up to 10 minutes (`CONNECTION_FILE_TRANSFER_TIMEOUT_MS`). A larger file is refused before anything is sent, with its own reason `input_file_over_transfer_limit` and a sentence that names the 256 MiB. Every other operation keeps 25 MiB, and `read()` stays bounded at 25 MiB for all. Chat attachments and workspace files are streamed from object storage (`streamConversationFile` on an attachment handler, `streamFile` on managed object access); a handler without it is read whole as before.
