---
section: Added
---

- **Chat:** An agent can show its plan for work of three or more steps. The plan stands in the conversation as a quiet card with the steps done, the current one and those to come; it folds to its head and the current step while the run waits for the person, and becomes part of the work history line once the run has finished. After a stop or an error no step looks live. The agent keeps it with the new `update_plan` tool, which has no effect outside the conversation and needs no approval. Off by default: `modules.agentPlan.enabled: true` in the release config turns it on for an instance.
- **UI library:** `Steps` has a compact size, `Step` a still dot for the running step, and the states `skipped` and `stopped`.
