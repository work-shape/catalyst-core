---
section: Fixed
---

- Kinds that publish one asset at a time now serialize moves with publishes. If the asset changed owner after the publish checked its scope, the publish fails with `CONFLICT` (`asset_owner_changed`).
