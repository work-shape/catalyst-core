---
section: Fixed
---

- The first publish of a team's agent at version 1 without a draft, direct or after its approval, no longer offers the agent in that team if it moved to another owner after the publish was checked. The publish fails with `CONFLICT` (`asset_owner_changed`) and the offering stays as it was. A publish with a draft already refused such a move when it wrote the revision.
