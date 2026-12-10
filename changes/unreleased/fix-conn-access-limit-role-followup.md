---
section: Fixed
---

- **"Available in" never widens by itself (CONN-ACCESS-1):** a Connection whose "Available in" was never set is still available everywhere, but once set it is read as it stands: unticking every workspace, or deleting the last selected one, leaves it available nowhere until an admin chooses again, instead of everywhere. A call made in no workspace (a key, an instance's Workflow) is refused a Connection kept to some workspaces, and a Workflow's steps, its agent steps included, are asked for the workspace that owns the Workflow.
- **Workspace mailboxes stay chat-only:** a shared mailbox released for a workspace is still refused to Workflows (their agent steps included), Apps, keys, the CLI and MCP; being a team resource relaxes only the private-chat rules.
- **Role spend limits fall back per period (LIMIT-ROLE-1):** a period none of a person's roles sets now follows the user default for that period instead of meaning no limit; per period the highest value among the roles that set one applies. The admin limits page says so beside the role fields.
