---
section: Fixed
---

- **Postgres executor:** `change()` rejects statements after its callback ends. A late statement refused while earlier statements are settling rolls back the transaction. `run()` and `script()` return rejected promises on refusal. Failed batch type lookups give the callback a `PostgresExecutorError` without internal catalog text. In a transaction, `change()` reports the first statement failure even if the callback returns successfully. With `transaction: false`, the callback can recover from statement failures. `stream()` now maps errors in later batches consistently with `query()`. For caller statements, SQLSTATE class 42 returns `query_rejected` and class 28 returns `failed`.
- **Data Stores:** When a statement failure prevents commit after the callback returns, Data Stores report the original failure. A failed commit still leaves the outcome unknown.
