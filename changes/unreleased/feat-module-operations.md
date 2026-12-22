---
section: Added
---

- **Business modules** can offer functions to their pages and to personal keys with the new Business module functions permission. Workspace functions look up the owner of existing records or declare creation explicitly. Use `catalyst operation list` and `catalyst operation call` to find and run them.
- If a record moves or becomes unavailable while a module call waits for approval or Inbox confirmation, the call ends as refused and nothing runs.
- A refused module write holds its idempotency key and records the same denial whether the record is missing, belongs to another workspace or is unreadable.
