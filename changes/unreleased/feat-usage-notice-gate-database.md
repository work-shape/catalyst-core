---
section: Database
---

- **Usage notice:** migration 0217 `user_usage_notice` adds the nullable columns
  `usage_notice_version` and `usage_notice_accepted_at` to `product_users`: the version of the
  usage notice a person accepted last, and when. No default and no backfill, so no row is
  rewritten; it gives up after a 5 s `lock_timeout`. A rollback leaves the columns unused.
