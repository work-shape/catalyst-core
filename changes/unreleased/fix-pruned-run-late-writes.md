---
section: Fixed
---

- **Workflow run retention** removes decision comments, including reasons for declining tool calls, and the answers of changing calls even when a decision or call finishes while the run's values are pruned. An approval decision waits for a Workflow step or prune to release the run. A competing decision on the same request still returns 409 immediately.
