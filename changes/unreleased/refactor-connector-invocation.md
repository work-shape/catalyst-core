---
section: Changed
---

- **Connections:** a call, a test, the owner's probe of their own server, a discovery and the opening of a document source ask their Connector type the same way (`invokeConnector`): one time limit joined to the caller's signal, one context, one race against a type that ignores the signal, and one rule for the health a failure leaves (`connectionHealthAfter`). Where the five disagreed, the health now follows the rule: a call that finds no secret records `needs_configuration` as a test does; a call of a disabled Connection no longer records `failed`; a call refused by a person's own token leaves the Connection's health alone, as a discovery does; a test the caller stopped writes nothing; a source that cannot open records its reason as a call does; a test whose type answers `oauth_required` records `needs_configuration` as a probe does.
- **Core:** `withDeadline`, `raceSignal` and `sleep` replace the hand-written abort helpers of the OAuth refresh, the Postgres connector's socket, the web source, the workspace command client, the egress checker and the data tool lookup.
