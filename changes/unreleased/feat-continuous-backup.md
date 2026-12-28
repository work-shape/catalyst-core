---
section: Added
---

- **Continuous backup:** An operated instance can back up its whole Postgres server continuously instead of once a night, and its files every few minutes, to one or two storages. Both are encrypted on the host with a key that never reaches the storage provider. `catalyst-deploy deploy --restore` rebuilds the instance on an empty server. It is off until an operator runs `continuous-backup.sh enable` on the host; the nightly dump stays as it is. It needs a Postgres image that contains pgBackRest, as the pinned `catalyst-postgres` image does from this release on.
