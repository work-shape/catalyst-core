---
section: Fixed
---

- **Workspace commands:** an agent's command in the Docker sandbox now works in a volume in memory of a fixed size, its project folder included, so it can no longer fill the worker's disk past `maxWorkspaceBytes` before the scan after it. A command that writes more reads "No space left on device" while it runs; other workspaces keep working. A copier container fills the volume before the command and copies it back after it. See Operate > Runner security > Write quota.
- **Dependencies:** cross-spawn 7.1.2 and DOMPurify 3.5.1, for their security advisories.
