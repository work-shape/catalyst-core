---
section: Fixed
---

- **Workflow files** now count only once against a run's byte limit when a capability retries the same upload with the same key. Two files arriving at once can no longer take the run over its limit.
