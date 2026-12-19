---
section: Fixed
---

- **Held requests from a Personal Workspace** can be decided again. A held publish of an App that carries a Data Store from the requester's own Personal Workspace was filed but nobody could decide it, because the store's `data_store.publish`, which the request asks of its decider, no longer reached into another person's Personal Workspace. `data_store.publish`, asked beside an `*.approve` right, is now read as that deciding right is: an instance-wide allow counts for deciding that one request, a deny and a key's scopes still refuse, and the right opens, shows or changes nothing in the workspace by itself. A store an App binds lies in the App's workspace or above it, so this reaches only the requester's own Personal Workspace. The approved call still runs as its requester. Every other further right, such as `connection.write` on a source a held call hands data on from, and the further rights of moves and grant requests, is asked as before.
