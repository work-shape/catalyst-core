---
section: Added
---

- Shared Connection events can start Workflows after a quiet period and an optional completion marker (a bare file name); a subject still settling after `maxWaitHours` (24 unless set) is abandoned and its Workflows' owners are told. Connector types declare their event schemas, boundary check, a paged polling cursor (`hasMore`) and an inspection that is told the watched container; core preserves shared watches through publication, starts a watch with a changed settle rule from the old one, records subject tombstones, and dispatches each event once per Workflow with its payload as input.
- A subject whose inspection fails keeps settling with its error while the rest of the watch goes on; one Workflow whose start fails is refused on its own, and the others of the watch start. A failing watch waits its poll interval before it tries again.
- The boundary check of a publish calls the outside system before the publish transaction opens.
- Workflow pages show watch status in English and German. Owners receive Inbox notices when settling times out, a start is refused, or a watch has failed for an hour. Terminal subject payloads expire after 30 days; audit records contain identifiers only.
