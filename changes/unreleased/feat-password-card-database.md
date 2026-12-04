---
section: Database
---

- **Users:** migration 0213 `password_change_required` adds the column
  `password_change_required` (boolean, default `false`) to `standalone_auth_profiles`: set while
  a person's password is one an admin created for them. A constant default, so no row is
  rewritten and no existing account is asked to change anything. It locks the table briefly
  and gives up after a 5 s `lock_timeout`. A rollback leaves the column unused.
