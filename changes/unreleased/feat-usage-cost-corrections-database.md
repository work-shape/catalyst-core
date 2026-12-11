---
section: Database
---

- **Usage cost corrections:** migration `20261211070836_usage_cost_corrections` adds the table
  `usage_cost_corrections`: per row the instance, the month (`date`, its first day), the signed
  `amount_micros` (`bigint`, never 0), the currency, the reason, when and by whom (`user id`) it
  was added, and when and by whom it was voided. A new table, so no row is rewritten. A rollback
  leaves the table unused; the previous release's Usage page shows no correction.
