---
section: Fixed
---

- **Postgres executor:** Await every statement and promise chain inside the `change()` callback. Statements issued after it ends are refused. Detection of late chained statements is best-effort. A refusal while pending statements settle prevents commit. Refusing a statement after commit does not undo the change. In a transaction, `change()` rolls back and reports the first refusal or statement failure even if the callback catches it and returns successfully. With `transaction: false`, the callback can recover. `run()` and `script()` return rejected promises on refusal. Failed batch type lookups give the callback a `PostgresExecutorError` without internal catalog text. `stream()` now maps errors in later batches consistently with `query()`. For caller statements, SQLSTATE class 42 returns `query_rejected` and class 28 returns `failed`. A transactional `change()` whose connection passes its read limit now fails and rolls back instead of reporting success.
- **Data Stores:** When a statement failure prevents commit after the callback returns, Data Stores report the original failure. A failed commit still leaves the outcome unknown.
