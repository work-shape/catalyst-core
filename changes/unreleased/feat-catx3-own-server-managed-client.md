---
section: Added
---

- **Own MCP servers on a managed OAuth client:** a catalogue entry's `ownServer` part may name `managedClient: <id>` and optionally fixed `scopes`, for a vendor server that takes only clients registered with it. Each person then signs in with the operator's client from `infrastructure.oauthClients.<id>` instead of registering one, on the instance's one callback; the server's authorization server is discovered as before. Without that client the instance does not offer the entry, and a Connection names the client only at the address and scopes of an offered entry that asks for it. Where the entry later moves, goes or drops the client, the next start sets those sign-ins to reconnect and a new sign-in is refused; a save that keeps the Connection's settings (switch-off, tools, name) still goes through.
