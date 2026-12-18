---
section: Fixed
---

- **Postgres executor:** `change()` rejects statements after its callback ends. In a transaction it reports the first statement failure, including a failed batch type lookup, even if the callback returns successfully. With `transaction: false`, the callback can recover from statement failures. `stream()` now maps errors in later batches consistently with `query()`. For caller statements, SQLSTATE class 42 returns `query_rejected` and class 28 returns `failed`.
