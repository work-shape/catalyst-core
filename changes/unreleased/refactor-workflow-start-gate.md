---
section: Changed
---

- **Workflows:** One start gate, `admitWorkflowStart(revision, starter, deps)`, applies both WF-OUT rules (exposure to outside clients, and the reach of a Workflow a credential published) for every kind of starter: outside, run, continuation, person and schedule. Every start asks it through the start check before its other checks; the outside start, a child's start, a call from a run and a continuation no longer combine the pieces themselves. A publish asks one `workflowPublishReachRefusal` beside the switch check. Refusals and their reasons are unchanged; where a start is refused for more than one reason, the WF-OUT refusal now comes first.
