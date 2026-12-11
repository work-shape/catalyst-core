---
section: Added
---

- **Chats started from outside (RUN-OUT-1):** a personal API key whose scopes name `conversation.start` (Settings > API keys, "Chats"; never on the key `catalyst setup` creates, never limited to a workspace) creates conversations, starts and cancels agent runs, uploads draft attachments and reads back threads, messages, files and artifacts, as its person. The key reads back only the conversations it created itself; any other answers 404. Its run counts as unattended, so a confirmation waits in the person's Inbox, and the key decides nothing. In its run a Connection tool is offered and called only where its operation is exposed to `outside`, and nothing is published or released: a skill write files a change request. A key starts no build or chat about an asset and queues no follow-up. New CLI commands `catalyst chat create|start|send|show|cancel`.
