---
section: Fixed
---

- **Connection files in a Workflow agent step** now reach the step's thread: an operation that takes a conversation file can be handed a file of the step's own thread by its fileId, such as one an operation saved there, or of the step's workspace (`workspace: true`) by its path, and an operation that `producesConversationFiles` saves into the step's thread instead of failing with `output_file_unavailable`. The step is known by the run of the call, and only the actor that run calls as, its principal or in a test run the person testing, reaches it. `ConnectionConversationFiles.open` now receives the call's `agentRunId`.
