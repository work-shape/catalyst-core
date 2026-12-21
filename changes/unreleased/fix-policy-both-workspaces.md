---
section: Fixed
---

- Agent and App calls across workspaces follow the stricter policy and the guardrails of both workspaces. When a resource has no workspace, a module page can only tighten the policy of a direct call. Where the owning workspace has no setting of its own, the default applies: an `allow` set only for the agent's workspace no longer covers a resource of another one. Set it for the owning workspace or for the instance.
