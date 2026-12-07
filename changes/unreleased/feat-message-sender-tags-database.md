---
section: Database
---

- **Chat:** migration 0214 `message_author` adds the nullable column `messages.author_user_id`, set on a person's message when they send it. It fills it for existing person messages from the owner of the run that took them (its input, the follow-ups dispatched with it, the steers it took in); a subagent's task and a Workflow step's input stay null. A rollback leaves the column unused.
