---
section: Fixed
---

- **Knowledge Bases** wait for their store and schema before the first source sync without using up retries. If the store is still unavailable after an hour, the job and its Operation Run fail. Republishing clears a previous store failure so new sources can sync once setup succeeds. If a publish removes the source before that sync starts, the job finishes without reading the source or writing documents. An exhausted job now ends its Operation Run even if the sync never started.
- **Job logs** include the Postgres executor's fixed error kind as the error code. Query text and values stay out of the log.
