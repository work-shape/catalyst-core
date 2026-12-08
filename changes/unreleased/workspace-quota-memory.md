---
section: Fixed
---

- **Workspace commands:** the command's container now copies its workspace into its write quota itself, from a read-only view, so the files count against the command's own memory limit and the host's memory budget for commands holds. In 0.8.0-rc.60 the copier held them outside that budget. A workspace that does not fit ends the command before it runs and keeps nothing; the copier copies back only a workspace that was copied in whole, and has 256 MiB of memory.
