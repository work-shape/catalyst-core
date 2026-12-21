---
section: Fixed
---

- A publish whose asset moved to another owner after the publish right was checked now fails with `CONFLICT` (`asset_owner_changed`) for every kind, not only for kinds that publish one asset at a time. Publishing again asks the right at the new owner.
