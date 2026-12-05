---
section: Changed
---

- **Conversations:** The read check of a Conversation answers a `CheckedConversation` that only `conversation-access.ts` makes, and what acts on a conversation the caller reads takes one: its artifacts and sent attachments are read by the conversation and their id (`conversationArtifact`, `sentConversationAttachment`), as its Pages are, and `workspaceOfConversation`, the project folder's room and landing of an upload and a draft attachment from bytes ask for it. `getManagedArtifact` and `getConversationAttachment` of the file store take an optional `conversationId`; given, a record of another conversation reads as none. The file routes no longer compare `conversationId` by hand. Behaviour is unchanged.
