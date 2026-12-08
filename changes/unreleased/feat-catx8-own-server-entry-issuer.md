---
section: Added
---

- **Own MCP servers on a managed client:** a catalogue entry's `ownServer` may name the authorization server (`issuer`) and further hosts of its token and revocation endpoints (`endpointHosts`), both only with `managedClient`. The sign-in then goes to that issuer without discovery, and the add dialog signs in for such an entry even where the server answered without asking for it, and offers no pasted token there. Every request still passes the own-server egress rule.
