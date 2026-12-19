---
section: Fixed
---

- **Held requests from a Personal Workspace** can be decided again. A held publish of an App that carries a Data Store from the requester's own Personal Workspace was filed but nobody could decide it, because the store's `data_store.publish`, which the request asks of its decider, no longer reached into another person's Personal Workspace. A right a held request asks of its decider beside an `*.approve` right is now read as that deciding right is: an instance-wide allow counts for deciding that one request, a deny and a key's scopes still refuse, and the right opens, shows or changes nothing in the workspace by itself. The approved call still runs as its requester. Other requests, such as moves and grant requests, ask their further rights as before.
