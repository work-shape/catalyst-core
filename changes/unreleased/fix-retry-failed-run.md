---
section: Fixed
---

- **Chat:** The notice of a failed run offers "Try again" to the person whose run it was. It starts a new run on the same message, with its attachments, and adds no second message to the thread. The notice of a platform or model provider failure now says the reply could not be created and to try again, where it told the person to send the message again. `conversations.runs.start` takes `retryRunId` for this.
