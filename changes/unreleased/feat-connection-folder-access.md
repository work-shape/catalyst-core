---
section: Added
---

- **Shared folders on a Connection's page:** a Connector type can declare `folderAccess`, the setting that bounds its operations by folder ids and `exclude` patterns. For a shared Connection of such a type whose document source lists folders, whoever may change the Connection sees under "Shared folders" what agents see through it now, each folder by its path, and changes it there: folders chosen by name in the folder chooser of a Knowledge Base source, exceptions as a list of patterns with examples. One Save writes the definition through `assets.put`; only that setting changes, so the sign-in stays. `connections.get` answers the declaration as `folderAccess`.
