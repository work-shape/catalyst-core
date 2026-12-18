---
section: Fixed
---

- **Knowledge Bases** wait up to an hour for their store and schema before the first source sync without using up retries. Republishing clears the previous store failure. If the wait times out or the job exhausts its retries, its Operation Run ends in failure.
- **Source syncs** skip sources removed before the first sync starts, even during provisioning. If a source is added back, the queued job uses its current definition.
- **Job logs** include the Postgres executor's fixed error kind as the error code. Query text and values stay out of the log.
