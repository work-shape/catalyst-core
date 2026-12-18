---
section: Fixed
---

- **Postgres executor:** `change()` rejects statements after its callback ends and reports the first statement failure even if the callback returns successfully. `stream()` now maps errors in later batches consistently with `query()`. SQLSTATE class 42 returns `query_rejected`, and class 28 raised by the query returns `failed`.
