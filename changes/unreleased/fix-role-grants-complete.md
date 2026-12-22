---
section: Fixed
---

- **Settings, Access:** A change of a role's rights no longer brings back a right that was removed or refused meanwhile. The page sends what it started from as `baseGrants` on `roles.update`, and the server refuses a stale change with `CONFLICT` (`role_changed`); a call without `baseGrants` works as before. The rights of business modules are offered for every shared workspace the administrator may give them for, which `roles.list` now names in `moduleRights`, and a ticked right that cannot be saved is said instead of left out.
