---
section: Fixed
---

- **Personal Workspaces** are private to their owner, instance admins and superadmins included (ADR-0015): a right held on the whole instance no longer reads, writes, publishes, deletes or lists what another person's Personal Workspace owns, and no longer lets an admin grant a right on it or offer its agent. A person's own instance rights keep working in their own Personal Workspace, rights held inside a workspace or on one asset are unchanged, and a deny still refuses everywhere. Deciding a held request (`*.approve`), reviewing feedback an owner sent on their own agent, App or Workflow, and deleting an account are unchanged. The access store loads, with the holder's rights, the workspaces instance rights reach: every Shared Workspace and the holder's own Personal Workspace. A workspace id nobody made is now refused with `FORBIDDEN` before it is looked up, so no answer tells whether another person's Personal Workspace exists.
