---
section: Fixed
---

- **Asset sync** now runs each asset kind's own write check, as a single put does, when checking or applying a batch: a tool whose input schema cannot be used or a workspace guardrail whose filter reaches beyond the workspace refuses the batch, and nothing is written. The refused item's error carries the check's `reason`.
