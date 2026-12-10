---
section: Added
---

- Shared Connection events can start Workflows after a quiet period and an optional completion marker. Connector types declare their event schemas, boundary check, polling cursor and inspection; core preserves shared watches through publication, records subject tombstones, and dispatches each event once per Workflow with its payload as input.
- Workflow pages show watch status in English and German. Owners receive Inbox notices when settling times out, a start is refused, or a watch has failed for an hour. Terminal subject payloads expire after 30 days; audit records contain identifiers only.
