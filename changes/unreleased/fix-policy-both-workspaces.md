---
section: Fixed
---

- An agent's or App's call on a resource that another workspace owns follows the policy of the workspace it is made from, tightened by what the owning workspace set itself: a policy setting narrowed to that workspace, or one of its guardrails. Where the owning workspace set nothing, nothing changes, and its `allow` never loosens a call. "Always allow" and a Workflow's grant do not lower what the owner set, and a call that waited is asked again before it runs.
