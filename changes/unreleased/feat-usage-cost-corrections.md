---
section: Added
---

- **Usage cost corrections:** a superadmin adds a correction to one UTC month of the instance's
  usage: a signed amount in the Customer Rate Card's currency and a reason the customer reads,
  where the provider's bill differs from what the rate card settled per call (ADR-0035). The
  Usage page's monthly history shows each correction as a line of its own with its reason, and
  the month's billable total includes it; admins who are no superadmin read them, a superadmin
  adds them there (Add correction) and voids one (Void). A voided correction leaves the total and
  keeps its row; nothing is edited or deleted. `usage.get_summary` answers per month
  `corrections` (amount in micros, currency, month, reason, when it was added, never who) and
  `billableTotalMicros`, absent while the month's cost is incomplete. Two registered operations,
  `usage.corrections.add` (`POST /api/v1/instance/usage/corrections`) and
  `usage.corrections.void` (`POST /api/v1/instance/usage/corrections/:correctionId/void`), are
  refused to anyone but a superadmin in person. Each change is an audit event with the id, month,
  amount and currency, never the reason. Corrections count against no spend limit and change no
  usage event.
