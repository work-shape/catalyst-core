---
section: Added
---

- **Chat:** a person's message stores who sent it. In a chat more than one person reads (a Shared Workspace chat its members read, or a chat that names people) or more than one person wrote in, a small muted name tag stands above another person's message where the sender changes from the person message before. None on your own messages, none in a private chat. The agent reads one line before each person's turn there that names its sender ("The next message is from …"), so it answers the right person; the person's own words are unchanged. The thread's messages carry `author` (`userId`, `displayLabel`) in those chats alone, and the tags read it: `runAgents[].ownerUserId` and `ownerDisplayLabel` are gone from the thread, and the "You" label on your own messages is gone.
