---
section: Changed
---

- **Postgres store:** A store method is written once, as an operation that takes the connection first. `bindOperations` makes the store of a module's operations, typed by the store interface in core. The conversations, workspaces and pages stores are bound this way; their methods and behaviour are unchanged.
