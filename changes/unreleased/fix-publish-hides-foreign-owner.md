---
section: Fixed
---

- **Apps:** Publishing an older revision that references a Data Store moved to another workspace no longer reveals that workspace's name or ID. It is now refused with 404 `data_store_unavailable`, as is an older revision whose Data Store was deleted (previously 422 with the store named as missing).
