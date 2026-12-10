---
section: Changed
---

- **Where, who and budget of a Connection (CONN-ACCESS-1):** a Connection's "Available in" decides the workspaces it can be used in, also through an agent's tool list; with nothing selected it is available everywhere. Who may use it is decided by `connection.use` grants alone: a Connection without any grant to a person, group or role stays open to the members where it is available and to agents carrying its tool; the first such grant closes it. A run is offered only the Connection tools its person can call in that workspace. A shared mailbox released for a workspace is a team resource there: no private part and no chat lock. Personal and own-server mailboxes stay private.
- **Role spend limits (LIMIT-ROLE-1):** a role can carry a daily and monthly spend limit, in the admin limits page and through `catalyst limits set` with `"level": "role"`. A person's own limit is their personal value, else the highest among their roles, else the default for users; workspace and instance limits still cap on top.
- **Connection sign-in landing:** a sign-in that came back to a browser where the person was not signed in, or to another session, now says what happened and offers "Connect again", which starts the same Connection's sign-in in that tab.
