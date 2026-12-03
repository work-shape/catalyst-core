---
section: Changed
---

- **Chat:** A command the agent runs on the chat's files reads as what it does, such as "Create a PDF from the presentation", not as "Run command" and the command. `workspace.exec` takes a `summary` of a few plain words in the conversation's language, and the tool description tells the model to always set it. The command moves into the opened step. A call without a summary, such as one of an earlier chat, reads "Work on the files".
