---
section: Fixed
---

- The runbook of the continuous backup now asks for an access key that cannot delete object versions or change the bucket. With the key it asked for before, someone who takes over the server could delete the backup for good, even from a versioned bucket.
