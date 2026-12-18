---
section: Fixed
---

- **Postgres executor** now rolls back a transactional `change()` even when the callback catches a statement failure or refusal and returns successfully. `change()` reports the first failure or refusal with `changeRolledBack` set to `true` on the error, indicating that the executor skipped `COMMIT`. With `transaction: false`, the callback can recover. A transactional change also fails and rolls back if the connection exceeds its read limit.
- **Postgres statements** must be awaited along with their promise chains inside the `change()` callback. `run()` and `script()` return rejected promises on refusal. The executor refuses statements issued after the callback ends. Detection of late chained statements is best-effort. A refusal while pending statements settle prevents commit. A later refusal cannot undo a commit.
- **Postgres batch reads** inside `change()` use the new `batches()` method. For caller statements, `batches()` and later batches of `stream()` now use the same SQLSTATE mapping as `run()`, `script()` and `query()`. Class 42 maps to `query_rejected` and class 28 to `failed`. Failed batch type lookups give the callback a `PostgresExecutorError` without internal catalog text. If closing a batch cursor fails, `change()` waits for pending statements before reporting the error.
