---
title: Add your own MCP server
description: Add an MCP server for yourself under You > Connections, sign in to it or paste its token, choose its tools, and use them in your chats.
---

You can add an MCP server that only you use, such as a notes service you have an account with. Its tools then join your agents in your chats. Nobody else uses it or reaches your account there. In a chat others read, only you see what your agents read from it until you share it.

The German interface shows the labels in quotes.

## Before you start

- You need the address of the server's MCP endpoint, such as `https://notes.example.com/mcp`. Its service documents it.
- The server signs you in with OAuth and registers its clients itself (Dynamic Client Registration), or takes a token its service gives you, such as an API key. A server that asks for no sign-in at all cannot be added.
- The address must be public `https` on port 443. A server on a private network or on another port is refused unless the operator lists it.
- Your role holds **Add your own MCP server** (`connection.add_own`). The built-in role `user` holds it; an administrator can take it away.
- You are signed in to the instance in the browser. A key, the CLI and an embedding host cannot add a server.

## Add the server

1. Open **Settings**, then **You** ("Du") and **Connections** ("Verbindungen").
2. Under **Your MCP servers** ("Deine MCP-Server") click **Add MCP server** ("MCP-Server hinzufügen").
3. Where the instance offers services you can add this way, they show as tiles under **Services** ("Dienste") with their mark and one sentence. Click one: the address is filled in and fixed. **Other address** ("Andere Adresse") takes you back to typing your own. Otherwise enter the **Address** ("Adresse"). Click **Connect** ("Verbinden"). The instance saves the server and asks it, without any credential, what it needs.
4. The dialog shows **Sign in to …** ("Anmeldung bei …") with the host of the service. Click the button: the service's sign-in opens in another tab. Sign in there and allow the access it asks for. The tab closes and the dialog goes on.
5. The instance reads the server's tools with your sign-in. Each shows what it does: **reads** ("liest") or **changes** ("ändert"). Tools that only read start ticked. Tick what your agents may use. A tool the server does not mark as read-only always counts as changing; one it marks so you may set to **changes** yourself.
6. Change the **Name** if you like and click **Done** ("Fertig").

### With a token instead of a sign-in

A server that asks for a token shows **Token for …** ("Token für …") in place of the sign-in. A server that offers a sign-in may take a token too: click **Paste a token instead** ("Stattdessen Token einfügen").

1. Paste the token the service gave you into **Token** and click **Set token** ("Token setzen").
2. The token goes as `Authorization: Bearer …`. A service that wants it under a header of its own names that header: open **Technical details** ("Technische Details") and enter its name under **Header**.
3. The instance reads the server's tools with your token, and you go on at step 5 above.

A service tile that takes a token goes straight to this step. It says where you get the token, with a link to the service's own help, and sends it the way that service wants: you choose no header.

The token is stored encrypted and is never shown again, to you or anyone. It is sent only to the address you added: a redirect to another host never gets it. If the server refuses it, the dialog asks for it again. Your agents never see it.

The server now shows as a card with its host, its state and how many tools you chose. From your next message on, your agents can use those tools in your chats, in a group of their own.

If the address is refused, the dialog says why at the field: it is not a web address, holds a name or password, is not reached by the instance, or answers as no MCP server. A refused server is not kept.

## Let an agent start it in a chat

In a chat, you can ask any agent to set up your server, such as "add my notes service". The agent answers with a card **Add MCP server** ("MCP-Server hinzufügen") that names the server and its host. **Open** ("Öffnen") takes you to **Connections** with the add dialog filled with the name and address; while you watch the agent's answer, it opens by itself, with the chat beside it. From there you go on as above: nothing is saved before you click **Connect**, and the sign-in, the tools and **Done** are yours. Once you click **Done**, the chat gets a message from you with the server's name and the tools you chose, and the agent can use them from your next message. In a chat others read, the card also says that only you see what your agents read from the server there, and offers **Start private chat** ("Privaten Chat starten") with the agent.

Where the instance offers a tile for your service, the agent names that tile instead of an address, such as for "connect my notes service": the card shows the service's mark and **Connect …** ("… verbinden"), and the dialog opens at that tile. The address is then always the instance's, never one the agent wrote. When it is unclear which service you mean, the agent asks.

You can also ask any agent in a chat to connect something of your own, such as "connect my mailbox" or "connect my files account": it answers with a card in the chat that signs your own account in, opens the add dialog for your server, or holds the form for your own mailbox, and you never type a password or a token into a message.

The agent never sees a sign-in or a token, never saves the server and never chooses its tools. It offers this only where you may add a server yourself, never in a Workflow or a run started with a key. An agent whose publisher turned own servers off for it does not offer it.

## Each change asks first

A tool that only reads runs when an agent calls it. A tool that changes something asks you before each call, with the card you know from other tools. Choose **Always allow** ("Immer erlauben") on that card to let it run without asking, for you alone. In a chat others read, a changing tool asks every time, whatever you chose.

A chat in which a tool of another Connection ran asks again, whatever you chose. So does a tool whose description or input changed since you chose it, until you accept the new one under **Change tools**.

## Change tools, sign in again, remove

On the server's card:

- **Change tools** ("Tools ändern") shows its tools again. Tick or untick them and click **Save** ("Speichern"). **Read tools again** ("Tools neu lesen") asks the server for its current tools. A tool you always allow shows **Always allow** ("Immer erlauben"); **Ask again** ("Wieder fragen") takes it back. A tool the server changed shows **Needs review** ("Prüfung nötig") and **Accept new description** ("Neue Beschreibung akzeptieren"); it runs again once you accept it and save.
- **Sign in again** ("Neu anmelden") shows when the service ended your sign-in.
- **Replace token** ("Token ersetzen") takes a new token. **Token missing** ("Token fehlt") shows when the server refused yours, or after you moved the server to another address or changed how the token is sent: both delete it. **Set token** ("Token setzen") pastes a new one.
- **Remove** ("Entfernen") ends your sign-in or deletes your token, and deletes the server, after one question.

**Switched off** ("Abgeschaltet") means an administrator or the operator stopped the server. Its tools are not used, and nothing is contacted. You can still remove it.

## What others see

In a chat others read, your agents use the server only in a turn you sent yourself. What a tool reads there is shown to you alone, until you share or discard it; the chat's other readers do not see it. Under **In shared chats** ("In geteilten Chats") on the server's card, **Show me first** ("Erst mir zeigen") is the default and **Not used** ("Nicht verwenden") keeps the server out of such chats. An administrator can also turn own MCP servers off for shared chats.

An administrator sees that you added a server, with its host, and can switch it off or delete it. They never see what your agents sent to it or what it answered, and cannot use it. The audit log keeps what was decided, such as the adding, the sign-in, a token set or refused and your Always allow, never a token or what a call carried.

## For operators

`modules.connections.ownServers` in release config governs this:

```yaml
modules:
  connections:
    enabled: true
    ownServers:
      enabled: true # default; false stops every self-added server without deleting it
      perPerson: 25 # default; how many servers one person adds
      publicHttps: true # default; false admits only hosts a `public` entry of egress.allow names
```

A self-added server never reaches a private address, the Platform Store or the instance itself, whatever `egress.allow` lists.

### Own mailboxes

A person can add their own mailbox over IMAP the same way, with their own password, on the same right, switch and per-person limit. It reaches only the mail servers the operator names, on implicit TLS:

```yaml
modules:
  connections:
    ownMailboxes:
      hosts:
        - "*.mail.example.com:993" # one label in front of the domain, such as w0123.mail.example.com
        - imap.example.org:993
```

A pattern is `host:port` or `*.domain:port` in lower case, with the port, never 143; `*` stands for one whole label in front of a domain of at least two labels. The list holds at most 50 patterns and is empty by default, so nobody can add a mailbox until the operator names a provider. A pattern opens a server somebody types, and only who administers Connections (`connection.write` on the instance) types one: everyone else adds a mailbox on a named server, below. A `public` `imaps` entry of `egress.allow` admits its exact host too. The patterns admit no shared mailbox an administrator sets up, and every address a host resolves to must be public.

Where everyone's mailbox is on one known server, name it, so a person enters only their user name and password:

```yaml
modules:
  connections:
    ownMailboxes:
      servers:
        - id: company
          label: Company mailbox
          host: imap.example.com
          port: 993 # default
          usernameHint: example.com # optional
```

Each named server is admitted as its exact `host:port` pattern would be, to public addresses only. It shows under its label in "Add your own mailbox" and as its own row when a person asks an agent to connect their mailbox; the server and port are shown, not typed. The user name starts as the person's e-mail address where its domain is `usernameHint`, or always where the server names none. Once servers are named, a mailbox on any other server is offered only while `hosts` holds a pattern, and only to who administers Connections.

The server of a mailbox is the administration's. A person sees which mailbox it is, its label and host, and enters only their own user name and password. They cannot add a mailbox on a server that is not named, or move theirs to another host or port: the instance refuses that write with `own_mailbox_server_fixed`. A different provider is one more entry of `servers`.

### Services to pick

A catalogue entry with an `ownServer` part shows as a tile under "My connections" once `catalogue.entries` names it:

```yaml
id: notes
version: 1
service: notes
title: { en: Notes, de: Notizen }
description: { en: Your notes for your agents., de: Deine Notizen für deine Agenten. }
category: notes # the heading its tile stands under
examplePrompts:
  - { en: "What did I note yesterday?", de: "Was habe ich gestern notiert?" }
mark: { color: "#3a5f8a" }
ownServer:
  url: https://notes.example.com/mcp # public https on 443, no name, password, query or fragment
  signIn: token # oauth, or token
  token: # only with token
    help: { en: "Make one under Settings > Tokens.", de: "Erstell einen unter Einstellungen > Tokens." }
    link: https://notes.example.com/help/tokens
    header: X-Api-Key # left out: Authorization: Bearer
  tools: # optional
    - { name: delete_note, effect: changing }
```

`category` is one of `mail`, `files`, `notes`, `projects`, `crm`, `accounting`, `payments`, `databases` and `other`. "My connections" and "Add services" show the services under these headings, in this order, and from eight services on with a search that finds a service by its name, its description and its heading, in English and German.

A server that registers no clients itself takes a client registered with the vendor beforehand. The entry then names the operator's managed client, declared under `infrastructure.oauthClients` with its secret on the host, and may fix the scopes asked for:

```yaml
ownServer:
  url: https://drive.example.com/mcp
  signIn: oauth
  managedClient: drive # a key of infrastructure.oauthClients
  scopes: [drive.readonly] # optional; left out, those the server names
  issuer: https://accounts.example.com # optional; the sign-in goes there without discovery
  endpointHosts: [oauth2.example.com] # optional; further hosts of its token and revocation endpoints
```

Each person signs in with that client; the client's redirect URI is the instance's one callback, `<publicUrl>/api/v1/connections/oauth/callback`. An instance without the client does not show the tile. A person's server names the client only at the entry's address, scopes, issuer and hosts.

`issuer` is for a server that answers without asking for a sign-in, so nothing points to its authorization server: the person still signs in, at that issuer. The token and revocation endpoints must be on the server's host, the issuer's, or a host `endpointHosts` names. Both go only with `managedClient`, and every request still passes the egress rules.

The entry is a starting point for the person, nothing more. It holds no credential and adds no host to `egress.allow`: the rules above judge its address like any other. It grants no right and sets no **Always allow**. `effect: changing` makes a tool the server calls read-only start as changing and unticked. `effect: reading` never ticks a tool the server does not mark read-only: it stays changing and unticked, with a note, and the person chooses. Each server a person adds from a tile is still theirs alone, under every rule on this page.
