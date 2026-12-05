---
section: Changed
---

- **Identity:** `callerPresence(identity)` in `@work-shape/catalyst-core` answers who stands behind a call (`person`, `personal_key`, `delegated` or `service`), and `asPersonWithoutKey(identity)` gives the person's own rights without their key's narrowing. Every place that told a person from a key, an embedding host or a service principal by reading `keyScopes` and `delegatedActor` asks them instead; `isPersonInOwnSession` moves to the identity module and replaces the server's second `isFirstPartyPerson`. Two answers change: a superadmin acting through an embedding host's session token is no longer Owner of every Shared Workspace, as through their personal API key, and a Workflow Run's service principal in the shape of a run's user is never taken for a person.
