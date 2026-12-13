---
section: Changed
---

- **Runs start and stream without waiting for a poll:** a queued job, an Agent Run's stored events and a cancellation request now reach the other processes on the same database through Postgres `LISTEN`/`NOTIFY`. An agent run worker in a process of its own picks up a run within milliseconds instead of at its next one-second poll, and the API streams each stored event at once instead of at its next half-second poll. Each process that waits on signals holds one more database connection, its listening connection, beside its pool. Polling stays as it was, so a lost signal or a lost listening connection only costs the old delay; a process that stops hearing its own signals listens again on a fresh connection.
- **Smaller config read per turn:** the runtime snapshot of agents and skills, read for every turn and tool call, no longer reads the instance's other config assets, Workflows among them.
