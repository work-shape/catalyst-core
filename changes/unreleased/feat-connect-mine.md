---
section: Added
---

- **Connections:** Every agent gets `platform.connections.connect_mine` in a chat its person started themself (CHAT-CONN-3). Without an id it lists what the person may connect themself: the personal Connections they may use, their own servers and mailboxes, the own-server entries they have not added and a new own mailbox, each with whether it is connected, and no account. Own servers and mailboxes, which are named after what the person typed, are listed only in a chat no one else reads. With an id it answers the Connect card of that one, saying where a mailbox's password or a pasted token is asked for instead of a sign-in popup. The tool saves nothing, and its description tells the agent to show the card, never to ask for a password in chat or to send the person to Settings.
