---
section: Fixed
---

- **Subagents:** a subagent that waits for a free worker slot shows "Waiting for a free slot" on its card, its row and the head of its thread, with Stop, instead of "Running" with nothing but its task below. It shows Running once a worker takes it up. A test now holds that a parent waiting for its subagents gives up its worker slot: two parents of four subagents each finish on two slots.
