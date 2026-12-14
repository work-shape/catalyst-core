---
section: Changed
---

- **A chat with personal data asks only where the data could leave the person:** once a chat read a person's own Connection, an agent's change is still at least a confirmation, with no "Always allow", where it can carry that data to other people or outside: a shared Connection, an outward change such as a mail, a shared Data Store or Knowledge Base, a publish or share. Writes into the chat's own workspace (`workspace.*`, not `web_download`) and changes of the person's own Connections follow the ordinary policy in a chat only that person reads, so an admin's `allow` runs them and the person's "Always allow" is offered and holds. An operation says so with `reachesOwnOnly` (on a tool definition too); a shared or functional mailbox's change, which this exemption used to cover, now asks. Where only this rule withholds "Always allow", the card says why in one line, and `tool_decision_requested` carries `alwaysAllowWithheld: "personal_data"`.
