---
section: Database
---

- **Execution profiles:** migration `20261210142942_execution_profiles` adds two tables.
  `execution_profiles` holds one row per profile an instance admin wrote: its name, definition
  (image key, limits, network rules, package mirrors), revision, who changed it last and when.
  `execution_profile_pins` holds, per published Workflow revision and profile, the network the
  publish confirmed: rules only, never a secret. New tables, so no row is rewritten. A rollback
  leaves them unused, and every box runs in `standard` again.
