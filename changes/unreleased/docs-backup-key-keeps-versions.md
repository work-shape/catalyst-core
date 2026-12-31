---
section: Fixed
---

- The runbook of the continuous backup now asks for an access key that cannot delete object versions, change the bucket or open it to others. With the key it asked for before, someone who takes over the server could delete the backup for good, even from a versioned bucket. It also says when the server needs a user of its own, because a policy that names a user would lock out the operator's key as well, and how to go back when someone destroyed the backup.
- The continuous backup no longer overwrites one small object in the storage every two minutes. In a versioned bucket it gathered about 700 versions a day, and some providers allow only 1000 for an object.
