---
section: Fixed
---

- The first publish of a team's agent no longer offers it in that team if the agent moved to another owner after the publish was checked. The publish fails with `CONFLICT` (`asset_owner_changed`) and the agent stays offered as it was.
