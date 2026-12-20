---
section: Fixed
---

- You can save a Workflow even if an older revision no longer meets the current file or format requirements. That revision keeps the previous files in history, or starts empty if it was the first revision. If cleanup discarded an unfinished save while preparing the history, the next save can retry immediately.
- A save that cleanup gives up while it is still waiting for its commit now answers at once that it should be saved again, instead of waiting on.
