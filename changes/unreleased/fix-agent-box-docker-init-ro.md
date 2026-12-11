---
section: Fixed
---

- **Agent box isolation check:** the check that a box of an agent step holds no file of the host now accepts Docker's own init at `/usr/sbin/docker-init`, which the box's `--init` mounts, and only when that mount is read-only. Docker 29 mounts it from the host's disk, so the check failed on every release run although the box was as isolated as before.
