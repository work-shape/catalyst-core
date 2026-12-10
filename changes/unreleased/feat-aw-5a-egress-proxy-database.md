---
section: Database
---

- **Execution profiles:** migration `20261210142346_execution_profiles` adds the table
  `execution_profiles`, one row per profile an instance admin wrote: its name, definition
  (image key, limits, network rules, package mirrors), revision, who changed it last and when.
  A new table, so no row is rewritten. A rollback leaves the table unused, and every box runs in
  `standard` again.
