---
section: Database
---

- **General feedback:** migrations `0220_general_feedback` and `0221_general_feedback_validate`
  widen the feedback subject constraints and add nullable screen, route and agent-provenance
  columns. Validation runs separately from the schema change. Existing asset feedback keeps
  its storage shape and retention.
