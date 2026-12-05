---
section: Fixed
---

- **Event registry:** the check that every registered event is written again follows a class's own `this.record(…)` wrapper and the store's private `appendAuditEvent({ type })`. It runs only beside a capabilities checkout, and since the bound recorder it reported 12 written events as unused. A person's custom role changes name `user.role_assigned` and `user.role_removed` where they write them. The rows are the same.
