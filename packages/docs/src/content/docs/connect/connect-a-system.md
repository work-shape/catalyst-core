---
title: Connect a system
description: Connect an outside system through its MCP server, enter its key, test it, and let an agent use it.
---

A Connection lets agents work in another system, such as your CRM or ticket tool. You set it up once in Studio. After that, every agent you give its tools can read or change things there, with the rights of the person it works for.

The German interface shows the labels in quotes.

## Before you start

- The system needs an **MCP server** reachable over HTTPS, which this page sets up. A system with a REST interface that is read by GET is connected with its operations declared, as [Connecting an outside system](/configure/build/#connecting-an-outside-system) shows; one that must be written to needs a [custom tool](/extend/custom-tools/).
- An agent that sets up a Connection with you first checks which kinds of Connection this instance can make. For a system you sign in to with the provider's own sign-in (OAuth), such as a mailbox, it uses the provider's MCP server where there is one. Otherwise it proposes a REST API, and you choose the OAuth sign-in in the dialog and enter the provider's addresses and the client of an app you registered with the provider.
- You need the address of its MCP endpoint, such as `https://crm.example.com/mcp`, and its key or token if it asks for one.
- You need to be an administrator. Creating a Connection, entering its key and testing it are rights of the administrator role.
- The operator must allow the instance to reach the server's host. If it does not, the test says **Network denied** ("Netzwerk gesperrt"); ask the operator.
- The operator must have set up a key store for credentials (a Secret Store key). Without it the key you enter is not kept, and **Credential** shows **Not set** ("Nicht gesetzt"). If that happens, ask the operator.

## Prepared services

The Connections page ("Verbindungen") starts with **Services** ("Dienste"): one card per service the instance has prepared, with its mark, one sentence and what it brings. Each card says where it stands:

- **Set up now** ("Einrichten") starts the setup of the service in a dialog: its checklist, its fields and Connect.
- **Set up** ("Eingerichtet") opens the Connection made from it.
- **You're connected** ("Du bist verbunden") means your own account is connected; the card opens where you manage it.
- **Ask the technical team** ("Frag das technische Team") marks a service the instance has not been set up for yet.

Services each person adds for themselves show here too, marked **Only for you** ("Nur für dich"); their card opens Settings > You > Connections at that service. Your own Connections follow under **Your connections** ("Deine Verbindungen"). **New connection** is for a system that is not among the services.

## Create the Connection

1. Open **Studio** and choose **Connections** ("Verbindungen").
2. Click **New connection** ("Neue Verbindung"). Give it a name people will recognise, such as "CRM". Its id, under **Technical details** ("Technische Details"), follows the name and is checked while you type; keep it or change it now, as it cannot change later. Click **Continue** ("Weiter").
3. Under **Server** enter the **Server address** ("Serveradresse"): the https address of the MCP endpoint.
4. Under **Authentication** ("Authentifizierung") choose what the server expects:
   - **None** ("Keine"),
   - **Bearer token** ("Bearer-Token"), or
   - **Key in a header** ("Schlüssel in einem Header"), with the **Header name** the server documents.
5. Paste the key into **Key** ("Schlüssel").
6. Click **Create connection** ("Verbindung anlegen").

The key is stored encrypted and is never shown again, to anyone. Later you replace it on the Connection's page under **Credential** ("Zugangsdaten") with **Enter a new key** ("Neuen Schlüssel eingeben").

Never type a key into a chat. An agent cannot take it from there, and an agent that asks you for one is wrong.

### Let the agent set it up from the chat

You can also ask an agent in the chat to connect a system. An agent that may propose Connections answers with a card, **Connect …** ("… verbinden"), and opens the New connection dialog for you, filled with the name, the id and the address, with the chat beside it. You check the fields, enter the key or sign in there, and click **Connect** ("Verbinden"); nothing is saved before that. The card stays in the chat and opens the dialog again with **Set up connection** ("Verbindung einrichten").

When you have approved the tools, your chat gets a message from you that says what is connected and which tools you approved, such as "Brain ist verbunden (brain), 12 Werkzeuge freigegeben für Agenten: …". It holds no key and no address. The agent reads it and goes on with what you asked for.

## Choose what agents may do

The instance asks the server which tools it offers. On the Connection's page, **Discovered tools** ("Gefundene Tools") lists them. Each says whether it only reads or also changes something.

1. For each tool you want, check **What it does** ("Was es tut"): **Reading** ("Lesend") or **Changing** ("Ändernd").
2. **Agents can use it** ("Agenten dürfen es nutzen") is already ticked. Untick it if agents should not call this tool.
3. Click **Accept** ("Akzeptieren"). The tool moves to **Operations** ("Operationen").

Accept only what you need. You can **Remove** ("Entfernen") an operation later.

If the server adds tools later, click **Read tools again** ("Tools neu lesen").

## Test it

Click **Test connection** ("Verbindung testen"). The **Status** shows **Ready** ("Bereit") when the server answered with the key you gave. Any other status says on the page what to do. The most common:

| Status                                    | What to do                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| **Unauthorized** ("Nicht autorisiert")    | The server refused the key. Enter a new key under **Credential**, then test again. |
| **Not configured** ("Nicht konfiguriert") | No key yet. Enter it under **Credential**, then test again.                        |
| **Unavailable** ("Nicht erreichbar")      | The server did not answer. Check the address under **Settings** ("Einstellungen"). |
| **Network denied** ("Netzwerk gesperrt")  | The instance may not reach this host. Ask the operator to allow it.                |

[The page of a Connection](/configure/build/#the-page-of-a-connection) lists every status.

## Give an agent the tools

**Give to an agent** ("Einem Agenten geben") gives all the operations allowed for agents to one agent in one step. It is offered on the Connection's page after you approve operations, and as a card in a chat when an agent offers it: pick the agent and confirm. An agent that builds an App or a Workflow on the Connection offers you this card for itself first, so it can try the operations before it builds.

To give only some of the operations, open the agent in **Studio > Agents** ("Agenten"), go to **Tools** ("Werkzeuge"), tick the operations under **Connections** ("Verbindungen") and save. Only operations that are ready and allowed for agents appear there.

## Let people use it

An agent acts with the rights of the person it works for. So the person who chats needs the right to use the Connection too. Administrators have it. For anyone else:

1. Open **Settings > All workspaces > Access** ("Einstellungen › Alle Arbeitsbereiche › Zugriff").
2. Click **New right** ("Neues Recht"), choose **Connections** and the level **Use** ("Verwenden"): "Let agents this person builds or runs call the outside system through it." Pick the person and the Connection.

**Read connections** lets someone see the Connection and its status in Studio, never its key.

## Good to know

- One key serves everyone who may use the Connection. The outside system sees every call as that one account, and the instance records who asked for it.
- A Connection set up by the operator in the release config opens read-only. Changes to it go through the operator.
- A Connection cannot be deleted while an agent still has one of its tools or an App uses it. Take the tools off the agents and the Connection out of the Apps first.

## A test credential for drafts

A shared Connection that sends a bearer token or an API key header can hold a second key, for the outside system's test or sandbox account. When it is set, the drafts of Apps and the test runs of Workflows call the Connection with it, for real, reading and changing alike; their Operation Runs record the target `test`. Published Apps, live Workflow runs and agents never use it. Without it, a draft's changing calls are simulated and its reading calls use the live key.

A holder of `connection.write`, an administrator by default, sets it under **Test credential** ("Testzugang") on the Connection's page, or with `catalyst connection secret set <name> --test`, which reads the key from stdin or a hidden prompt. `--account <name>` names the test account for the page. Where the sandbox answers at another address, `--endpoint <url>` (the field **Test address**) sends the draft's calls there; the address must be on [`egress.allow`](/configure/release-config/#egress), or the write is refused with `egress_denied`. The API is `connections.set_test_credential` and `connections.remove_test_credential`.

The key is stored encrypted, for that address only, and is never answered, logged or audited. A new one replaces it as the next version. **Remove test credential** ("Testzugang entfernen") or `catalyst connection secret remove <name> --test` deletes it, and drafts are simulated again. The audit events `connection.test_credential_set` and `connection.test_credential_removed` name the Connection, the version and the host of a test address, never the key or the account.

A draft's call never falls back to the live key. If the test credential no longer fits, because the Connection's address or auth scheme changed after it was set, the page shows **No longer fits** ("Passt nicht mehr") and each draft call is refused with `test_target_missing` until the credential is entered again or removed. Such a refusal leaves the Connection's own status unchanged. A personal Connection, and one that signs in with OAuth, has no test credential yet.

## Person context on a shared REST key

An HTTP API Connection can set `settings.personContextHeader` to the header its outside system uses to select a person's data. This is off by default. The name must not carry credentials or collide with a fixed, authentication or transport header.

On the Connection page, an administrator maps each person and each service principal to its outside value. A call sends the acting identity's mapping, including when a chat agent works for a person. A live Workflow sends its own service principal's value; a live child Workflow sends its own principal's value. The publisher and the person starting a live run contribute no mapping. A test run sends the tester's own mapped value on both the root and child runs. A Workflow with an unmapped principal cannot be published. Every call checks again, so removing a mapping stops subsequent calls. A missing mapping is refused as `person_context_unmapped` before any request reaches the outside system; the header is never omitted.

Mappings are bound to the Connection's origin and header. Changing either requires mapping again. Only `connection.write` holders may read or change them; `connection.use` remains required for calls. Mapping values are runtime data in `connection_bindings`, with no token or secret handle, and are not exported as config. They remain until the Connection is deleted; removing one revokes it and clears its value while preserving its version. The audit event `connection.person_context_set` names the identity and Connection and whether it was mapped, never the value. Operation Runs keep no mapping value. Mapping values leave only for the configured outside origin, whose retention and region follow the customer's provider agreement. Returned data follows the existing retention and model-region rules for Connection results.

Person context is not available in Apps yet. App exposure (`bridge`) is refused while a Connection has person context enabled: remove App exposure before setting the header, or remove the header before enabling App exposure. Release config that sets both stops the instance at startup. Any call an App action makes of such a Connection is refused as `person_context_app_unavailable` before any request reaches the outside system, also when an agent calls the action as its tool. An agent's own call of the Connection still sends the mapped value.

This selects data at the source. It does not retract copied data or replace App data-isolation guards. Enable it for a real provider only after confirming that the shared key may send that header and that the source enforces the intended rights.

## Personal OAuth bindings

A runtime Connection can select `credentialMode: user` with `authScheme: oauth` on a Connector type that takes a personal sign-in (`personalSignIn`), such as `http_api` and `mcp`. Its operations accept exposure `agent` only. The mode is fixed when the Connection is created; a change returns `credential_mode_fixed`. Release-config Connections remain `shared`.

The Connection's own secret is the OAuth client secret. Each person with `connection.use` starts their own sign-in through `POST /api/v1/connections/:name/oauth/start` and completes it in the same first-party browser session. Neither endpoint takes a credential subject or another person's user id. `catalyst connection connect` refuses personal Connections with `personal_connect_in_browser`; the refusal directs the person to Settings > You > Verbindungen.

`GET /api/v1/me/connections` returns the personal Connections the caller may use, each with only their own sign-in state. `GET /api/v1/connections/:name/people` requires `connection.write` and lists each binding's owner, state, account label, connection time and last-used day. `DELETE /api/v1/connections/:name/people/:userId` requires the same right and revokes that binding locally. These display responses carry no tokens or scope lists. An account label comes only from the token response's OpenID display claims; it never authorizes access.

A call selects `user:<actor id>` and never falls back to a shared binding or a person-context mapping. An absent or revoked binding returns `connection_not_connected`; a refused grant returns `connection_needs_reconnect`. Both include Connection display metadata for the Connect card. Personal refresh happens only in the owner's call under that binding's lease; keep-alive refreshes shared bindings only.

Owner Disconnect deletes the token set and asks the provider to revoke its grant. Administrative revoke, deactivation, Connection deletion and origin changes delete personal token sets without opening them or contacting the provider. The person's grant can remain at the provider until they remove it or it expires. Tokens remain encrypted in the instance's Secret Store until one of those ends or the binding needs reconnect. Setup sessions expire within 15 minutes and are single use. Binding audit events identify the owner and reason without account labels, tokens or consent text.

The personal sign-in lifecycle is separate from the conversation isolation gate and Settings interface.

### Every agent in the person's chats

A person's connected personal Connections follow the person, not the agent. A run the person starts themself in a chat only they read is offered the agent-exposed, switched-on operations of every switched-on personal Connection they connected at its current address and hold `connection.use` on, whether or not the agent lists them. A person's own MCP server keeps its own agent field `ownServers`.

In a chat others read, a turn the person sent themself is offered the same, except a Connection that they or the administration set to **Not used** ("Nicht verwenden") under **In shared chats** ("In geteilten Chats"). A reading call there runs in the turn's private part: what it brings back is shown to that person alone until they share or discard it. Every changing call there asks them first, also where they chose Always allow. Another person's turn, a scheduled start in such a chat, a subagent, a Workflow step, a key and a service principal get none of them beyond the tools an agent lists, and a changing operation still asks.

An agent's `personalConnections` sets what it lets in: `all` (the default when unset), `none`, or a list of Connection names. It governs only this offer: a tool the agent lists is offered as before. The person's list under Settings > You > Verbindungen names as using a Connection the agents that list it or let it in.

Each person keeps a Connection out of their own chats with the switch "Use in my chats" on their own Connections list, also for their own MCP servers. It is on by default, kept per person and Connection across a disconnect and a reconnect, and set only by that person in their signed-in session (`connections.set_in_my_chats`). Switched off, the Connection's tools are withheld from every run for that person, also where an agent lists them; the sign-in and the Connection stay as they are.

## A functional mailbox over IMAP

The connector type `imap` reads one shared mailbox, such as a team's service address, with its password, and can put drafts into it, move, mark and flag messages. It sends and deletes nothing. Its operations:

- `list_folders` (reading) answers the Connection's folders with how many messages each holds and how many are unread.
- `search_messages` (reading) searches one folder, newest first, by sender, recipient (`to`), subject, text, day, `unread`, `flagged` and `hasAttachments`, and answers date, sender, first recipient, subject, size, attachment count and whether a message was read and is flagged. `hasAttachments` narrows on the server to `multipart/mixed` and is confirmed from each message's structure, so a page may hold fewer messages than `limit`; `nextCursor` still reads on exactly.
- `get_message` (reading) answers one message's folder, headers, thread ids (`references`, at most 20: the first and the latest), flags (`seen`, `flagged`, `answered`, `draft`), up to 20,000 characters of its text and each attachment's `part`, name, type and size. It downloads no attachment.
- `save_attachments` (reading) saves one message's attachments, all of them or the named `parts`, as files of the calling chat, as if the person had attached them, and answers each one's `fileId`. They go through the instance's attachment handlers and show with the chat's files; `read_document` reads them, and `create_draft` or another Connection's file tools take them. A type the chat does not read is kept as `unsupported` and can still be attached or filed; on an instance that keeps no such file it is answered under `skipped` with `output_file_unavailable`. A call saves at most 20 attachments, each at most 25 MiB decoded and 50 MiB together; a larger one is answered under `skipped` with `attachment_too_large`, judged by the size the server reports before it is fetched, and the others are saved. Bytes are read with `BODY.PEEK` in pieces and decoded from base64 or quoted-printable; they never pass through the model, the input or an Operation Run. It runs only in an agent's chat.
- `create_draft` (changing) adds one plain-text draft to the drafts folder, flagged `\Draft` and `\Seen`: a new message, a reply or a forward. A reply (`inReplyToId`) sets `In-Reply-To` and `References`, so it stays in its thread; left out, `to` is the original's `Reply-To`, else its sender, and the subject is `Re:` and the original's. `replyAll` adds the original's other To and Cc recipients without the mailbox's own address. A forward (`forwardId`) quotes the original's header block and text below the draft's text, with the subject `Fwd:` and the original's where left out, and carries the original's attachments along. `attachments` adds up to 10 files of the chat, each a `fileId` or a workspace path, checked as every Connection file field is. A draft with files is `multipart/mixed`, with each file name in RFC 2231 and RFC 2047 where it is not plain ASCII; it holds at most 25 MiB of attachments, forwarded ones included, and a larger one is refused with `draft_too_large` before anything is written. It sends nothing: a person opens the draft in their mail program and sends it.
- `move_message` (changing) moves one message to another folder of the Connection with `UID MOVE` and answers its new id where the server says it. A server without `MOVE` gets `UID COPY` and a `UID EXPUNGE` of that one message (`UIDPLUS`); a server with neither answers `move_unsupported` and nothing moves.
- `mark_read` and `flag_messages` (changing) set or remove `\Seen` or `\Flagged` on up to 50 messages of one folder and answer how many changed.
- `create_folder` (changing) is for a Connection whose boundary is the whole mailbox; a Connection limited to its `folders` refuses it at save.

The reading operations open folders read-only and read bodies with `BODY.PEEK`, so a message read here stays unread for everyone else. A changing operation opens its folder to change it and touches only the messages it names.

```yaml
connections:
  service-mailbox:
    connectorType: imap
    displayName: Service mailbox
    settings:
      host: imap.example.com
      port: 993
      username: service@example.com
      folders: [INBOX]
    authScheme: password
    secret: SERVICE_MAILBOX_PASSWORD
    operations:
      - { name: list_folders, effect: reading, exposure: [agent] }
      - { name: search_messages, effect: reading, exposure: [agent] }
      - { name: get_message, effect: reading, exposure: [agent] }
      - { name: save_attachments, effect: reading, exposure: [agent] }
      - { name: create_draft, effect: changing, exposure: [agent] }
egress:
  allow:
    - { protocol: imaps, host: imap.example.com, port: 993 }
```

- The connection is IMAP over implicit TLS only, on 993 unless `port` says otherwise; plain IMAP and STARTTLS are not offered, and port 143 is refused. The certificate must be valid for `host` under the system's trusted authorities. `egress.allowPublicHttps` does not open a mail server: it needs an `imaps` entry.
- `folders` is the boundary, one to twenty folder names, `INBOX` by default. A folder or message id outside it is refused before the server is contacted, and a test opens each folder.
- `draftsFolder` names where drafts go. Left out, it is the folder the server marks as `\Drafts` (RFC 6154); a server that marks none answers `folder_not_found` to `create_draft`. A test opens a named drafts folder too. Drafts are written there, not read from there, unless it is also one of `folders`.
- The login uses `AUTHENTICATE PLAIN` where the server offers it, with the password in UTF-8, so a password with characters outside ASCII works.
- `create_draft`, `move_message`, `mark_read` and `flag_messages` are changing operations: the setup of a shared mailbox never ticks them, and with the instance default each call asks the person in the chat first. The draft's sender is the user name where it is an address. Addresses, subject and text are checked before the server is contacted, so nothing the agent writes adds a header.
- The password is the Connection's own secret and bound to `host`, `port` and the user name: a change of any of them deletes it. A change of `folders` keeps it.
- What a mailbox answers is one person's to read, though the password is shared. Every call is a personal call: it runs only in the caller's own agent chat, which it marks, never from the CLI, a Workflow, an App or a chat others can read. The operations accept exposure `agent` only, its Operation Runs keep no input or output, and the caller needs `connection.use`. Mail text is untrusted input to the agent.

In Studio, New connection shows the card **Mailbox (IMAP)** beside MCP server and REST API. It asks for the server, the user name, the password or app password and the folders, with the drafts folder and the port under Technical details. Connect saves the Connection, sets the password as its secret and tests it; the password is not shown again. The next step lists the reading operations ticked and `create_draft` unticked, and "May use them" offers Agents only. Installing gives nobody `connection.use`: everyone who is given it on the Connection's page reads every mail in its folders. An agent can propose the Connection with `platform.connections.propose`, naming `connectorType: imap` and `settings` with `host`, `port`, `username` and `folders`, never the password, which the person types in the dialog.

**Later** leaves them under **Tools to approve** on the Connection's page, which approves them the same way; for each approved operation the page offers Agents only.

A skill change an agent proposes in a conversation marked as holding private data, such as one that read this mailbox, a personal Connection or a person's own skill, shows "Prompted in a chat with private data, such as mail from outside" in the Inbox. The request holds the agent's edit and its reason, and no mail.

## Catalogue OAuth parts and result shapers

A catalogue tools part may declare `authScheme: oauth`, the provider endpoints under `oauth`,
`credentialModes: [user, shared]`, and `defaultCredentialMode`. Its fields fill
`oauth.clientId` and the one client secret, which is stored through `connections.set_secret`.
An entry never contains that secret. A source part always uses shared credentials.
Every OAuth endpoint and issuer must appear on the part's own `egress` list.

The redirect URI is one per instance, `<publicUrl>/api/v1/connections/oauth/callback`. Register
it once with the provider's app, and every Connection that uses the app signs in through it.
The callback finds the Connection by the sign-in's state. The install form and the
Connection's page show the address to copy. Only a client the instance registers by Dynamic
Client Registration keeps an address of its own Connection,
`<publicUrl>/api/v1/connections/<name>/oauth/callback`; nobody needs to enter it. That address
also completes sign-ins started before the instance-wide one.

### Managed OAuth clients

A part may name `managedClient`, the id of an app the operator registered once at the provider
and declared under `infrastructure.oauthClients` in release config. Where the instance has
that client and its secret is set on the host, the install asks for no field: the Connection
stores `settings.oauth.managedClient` and no client id, and each person just connects. The
client id comes from release config and the client secret from the host each time a token is
exchanged, refreshed or revoked. It is never stored in the Secret Store or the database, and
no answer, log line or audit record carries it. The connection's detail shows the registration
as `managed`.

The managed client signs in only the Connection installed from that part, under the part's
name. Any other Connection
that names it, a second install included, is refused with `managed_client_unavailable` and
uses its own app registration. A Connection on the managed client keeps the part's settings:
its endpoints, base address and headers cannot be changed, since the client secret and each
person's token go to them. In the install dialog, **More** keeps the own app registration for
an admin. Without the client the part asks for its fields as before.

A release ships one version of each entry, so a Connection on the managed client installed
from an earlier version cannot be changed: any write is refused with
`catalogue_update_required`. Its page offers **Update to version N**, which writes the current
version's settings and the link to that version, and keeps the Connection's tools as they are.
The people stay signed in where the new version keeps the endpoints and base address; where it
moves one, their sign-ins end and each person connects again. A Connection from release config
is expanded from the current version at each start and needs no update.

When release config no longer has the client, or its `clientId` or `tenant` changes, the next
start sets each connected sign-in of those Connections to `needs_reconnect` and deletes its
token set. A secret that is missing on the host, or that the provider refuses (expired, or
rotated there first), keeps the sign-ins: calls fail until the secret is set, and then work
again without a new connect. A Connection on a client the instance does not have is not
configured until the client is back.

### Admin consent

Some organisations let only an administrator approve an app that reads people's data. The
provider then refuses a person's sign-in with an error code. `oauth.adminConsent` names where
an administrator approves the app and which codes mean that approval is missing:

```yaml
oauth:
  authorizationUrl: https://login.example.com/{tenant}/authorize
  tokenUrl: https://login.example.com/{tenant}/token
  pathParams: { tenant: organizations }
  adminConsent:
    url: https://login.example.com/{tenant}/adminconsent
    errorCodes: [CODE1, CODE2]
```

The address lies on the origin of `authorizationUrl`, has no query, and may use the same path
parameters. A code matches as the callback's `error` or as one word of its
`error_description`. Such a refusal lands as `oauth_admin_consent_required`, and the sign-in
step and the Connect card say that the organisation's IT has to approve once, with the link
to copy. The link is the address with `client_id`, the Connection's current `scope`, its
`redirect_uri` and `state=admin_consent`. It holds the public client id only. The start's
answer and the Connection's detail carry it as `adminConsentUrl`; the Connection's page shows
it to who may change the Connection. After the administrator approves, the provider sends
their browser back to the same callback, which lands on `admin_consented` without a sign-in on
the instance and changes nothing. The person then connects again. When a further group widens
the scopes, the link names them too.

A part can declare `groups` with `id`, localized `title`, and `scopes`. When groups are
present, every operation names one and an `identity` group is required. Installation and
later operation edits derive `settings.oauth.scopes` from identity plus all groups with an
enabled operation. Enabling a further group keeps the current sign-in; the next sign-in
requests the wider set. A provider's insufficient-scope refusal asks the person to sign in
again. Release `fromEntry` expansion also derives scopes and remains shared; personal parts
are installed at runtime.

An assembly registers synchronous `resultShapers` on `defineClientInstance`. Each named
function receives only the parsed JSON answer and returns JSON, with no context, network
access supplied by the connector, or retained state. An HTTP operation's optional `shaper`
names one of those functions. An unknown name is refused at save, and a catalogue part
requiring an unregistered name is unavailable. The connector shapes the response before
size, secret-echo, and output-schema checks. A throwing shaper returns `output_invalid`;
operations without a shaper retain the normal response shape.

A declared query parameter may use `sendAs` for its wire name, including a leading `$`.
For example, `top: { schema: { type: integer }, sendAs: $top }` exposes `top` to the model
and sends `$top` to the server. Path parameters cannot use `sendAs`, and two query parameters
cannot use the same wire name. Shapers run in the server process on data already received,
keep nothing, and add no processor or region. Returned data follows the Connection's
existing retention and model-region rules.

## Propose a Connection in chat

The agent reads `catalogue.entries` in `platform.context` before proposing a Connection. This lists only offered entry ids, titles, categories, parts and credential modes, and whether an installed Connection has its client secret set. It includes no example prompts, operation descriptions or setup checklists.

If an entry fits, `platform.connections.propose` takes only `entry: { id, part }`. Its result tells the card whether setup is needed, whether the viewer may write Connections and, for a personal Connection, the viewer's own binding state. The dialog opens at that entry's setup.

Otherwise the proposal fills the custom Connection's address, auth scheme, OAuth endpoints and scopes, public client id, credential mode and GET read declarations. Mail, calendar and personal files use `user` mode. Custom addresses covered by an offered entry are refused with `entry_covers_host`, naming the entry.

Proposals call no provider and save nothing. Keys and client secrets are entered only by the person in the dialog; secret fields and addresses containing credentials, queries or fragments are refused. Audit records name only an entry or Connection id and its type. Never ask a question in the same turn as an approval card.
