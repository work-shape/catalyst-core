---
section: Fixed
---

- A publish that moves the published pointer now fails with `CONFLICT` (`asset_owner_changed`) if its asset moved to another owner after the publish right was checked, for every kind, not only for kinds that publish one asset at a time. Publishing again asks the right at the new owner. Agents and skills publish by writing a revision, which refuses a moved asset with `invalid_scope`.
