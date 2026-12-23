---
section: Added
---

- **Continuous backup:** An operated instance can back up its whole Postgres server continuously instead of once a night, and its files every few minutes, encrypted on the host with a key only the operator holds, to one or two storages. `catalyst-deploy deploy --restore` rebuilds the instance on an empty server. It is off until an operator runs `continuous-backup.sh enable` on the host; the nightly dump stays as it is. It needs a Postgres image that contains pgBackRest, which the next pinned `catalyst-postgres` image does.
