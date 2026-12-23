---
title: Modules
description: Turn an optional feature on or off for a whole instance with one switch.
---

A module is one optional feature of the product together with everything it contributes: its operations, agent tools, job kinds and screens. Each module has one switch in release config, `modules.<name>.enabled`. The switch applies to the whole instance. It grants no rights: who may use an enabled feature is still decided by roles, permissions and workspace availability.

```yaml
modules:
  documents:
    enabled: true
  resources:
    enabled: true
  assetManagement:
    enabled: true
  userInvitations:
    enabled: false
```

## The Modules

| Module            | What it turns on                                                                                                                                                             | Needs                                                                                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `documents`       | Attached documents: preprocessing, the tools that read them and their page previews.                                                                                         | The document processing capability in the client assembly.                                                                                                     |
| `resources`       | The Resources panel of a conversation.                                                                                                                                       | Nothing.                                                                                                                                                       |
| `assetManagement` | Changing agents and skills in the interface. Running agents and `catalyst config push` work without it.                                                                      | Nothing. `administration.agentConfiguration` still says what a person may change.                                                                              |
| `userInvitations` | Inviting a user by an emailed link to set a password.                                                                                                                        | A mail sender under `infrastructure.mail` and standalone password sign-in.                                                                                     |
| `apps`            | Previews an agent opens in a conversation, and Apps: the asset kind `app`, Save as app, the Apps row in the main rail. See [Build an App](/apps/build/).                     | `executionWorkspaces.enabled`, a running workspace command worker and a runner image of the same release. See [Page builds](/operate/deployment/#page-builds). |
| `connections`     | Connections to outside systems: the asset kind `connection`, its rights and its list in Studio.                                                                              | `secretStore.keys` and `egress.allow` once `connections` names a Connection.                                                                                   |
| `workflows`       | Workflows: the asset kind `workflow`, its runs, schedules and code steps, and the Workflows row in the main rail.                                                            | Nothing for steps that call operations. Code steps run in the sandbox of the workspace command worker.                                                         |
| `dataStores`      | Data Stores: the asset kind `data_store`, one Postgres database per store, and the operations on its rows.                                                                   | A key under `secretStore.keys` and a platform database role with `CREATEDB` and `CREATEROLE`. See [Data Stores](/configure/release-config/#data-stores).       |
| `knowledge`       | Reserved for Knowledge Bases. It is registered and adds nothing.                                                                                                             | Nothing.                                                                                                                                                       |
| `personalApiKeys` | Keys a person issues that act as them, and `catalyst login`. See [the CLI](/configure/cli/).                                                                                 | Nothing. Off, no personal key signs in; stored keys stay.                                                                                                      |
| `feedback`        | Written feedback under an agent's answers, in published Apps and on Workflow results, and its review in the Inbox. See [Feedback](#feedback).                                | Nothing. A reviewer holds `feedback.review`.                                                                                                                   |
| `agentWorkspaces` | Execution profiles of agent step boxes: what a box may use and which hosts it reaches. See [Sandbox host](/operate/sandbox-host/).                                           | `workflows`, and a Docker sandbox that runs boxes. Off, every box runs in `standard`, without network.                                                         |
| `workshaper`      | Workshaper, the agent that ships with the platform, stored at start and refreshed by each release. See [Workshaper](/start/workshaper/).                                     | Nothing. It starts offered in no workspace. Off, the stored agent stays as it is.                                                                              |
| `agentPlan`       | The plan in the chat: for work of three or more steps an agent states its steps with the tool `update_plan`, and the chat shows them as one list with how far each has come. | Nothing. Off, no agent is offered the tool.                                                                                                                    |

The document processing capability is part of the paid capabilities and not in the open repository. The other modules ship with the open platform.

### Connections

A Connection is one configured access to an outside system, stored as an asset of kind `connection`. With the module on, **Studio > Connections** lists the Connections of the instance, and **Settings > All workspaces > Access** grants `connection.read` and `connection.use`. With the module off, the kind does not exist for any caller: `GET /api/v1/assets/connection` answers `404` with `details.reason: "module_off"`, and stored Connections stay as they are.

A Connection comes from release config: [`connections`](/configure/release-config/#connections) names each one, and the API process writes them into the store when it starts. Such a Connection is read-only on the instance. A put, a revert or a delete of it through the interface, the API or the CLI is refused with `403` and `details.reason: "read_only_origin"`; change it in release config and restart. A Connection can also be created on the instance, in **Studio > Connections** (German: **Studio › Verbindungen**) or with `assets.put`; [Studio](/configure/build/#connecting-an-outside-system) walks through it and names the rights. A Connection reaches a remote MCP server (connector type `mcp`) or a REST interface that it reads by GET (connector type `http_api`); a client assembly can register further connector types. Its address must be on [`egress.allow`](/configure/release-config/#egress), or the save is refused with `egress_denied`. Its key is entered once, on the Connection's page or with `connections.set_secret`, never in a chat, and is never shown again; a new key replaces it. Such a Connection is changed and deleted there too, and a delete is refused while an agent carries one of its tools.

A Connection never holds a credential. Its definition holds `secretHandle`, an opaque reference into the Secret Store, and the handle opens nothing by itself. A secret reaches a Connection in exactly one place, the field `secret` of its release config entry, and only as the name of a secret, never as a value. The settings are typed by the connector type: a key the type does not declare is refused, and the type never declares one for a credential. A header or query value that authenticates is produced from the stored secret when a call is made and is no setting.

As a second net, a definition that carries a credential anywhere else is refused: an address with a user name or a password, a header named like a credential, a setting named like a credential whatever stands under it (a text, a number, a list or an object; only a switch such as `requiresToken: true` is kept), an `Authorization` value. That check reads names and shapes and is not the boundary. `displayName` and `description` are free text and are stored and shown as written, so write no credential into them.

### Feedback

With the module on, every finished answer of an agent carries **Feedback** beside copy (German: **Feedback**). It opens a field for a written comment, with no rating, and a box that sends the person's question and this one answer along so the reviewer can read them. The box is ticked when the field opens. `feedback.exchangeSnapshot: false` in release config removes the box, and no comment then carries the exchange. A person leaves one comment per answer. Under the answer they read whether it was sent or handled, and they change or withdraw it until a reviewer marks it handled. They get no notification.

A comment reaches the Inbox of every holder of `feedback.review` for the agent, as an item that names the agent and its revision, the author, the date, the comment and the exchange where it was sent along. Instance administrators hold the right for the instance. Given for a workspace in **Settings > All workspaces > Access**, it covers the agents that workspace owns, and nothing else: in the Inbox, the API and the CLI. The Inbox filters its items by agent. A reviewer marks an item handled, with an optional note the author does not read, and opens the agent in Studio from it. Nothing of the comment opens the conversation: a reviewer who is not a member of its workspace cannot read it.

A published App offers feedback where it places the App Kit's `<AppFeedback />` (kit 1.9.0 and later): a field and a send button, shown only while the module is on. The interface names the App and its published revision; the App sends only the text, and a draft or a Page of a conversation sends none. A person may send more than one comment on an App.

A notice in a person's Inbox that reports a Workflow run offers **Feedback on this result** (German: **Feedback zu diesem Ergebnis**) to its reader. A person leaves one comment per run, and the notice then says whether it was sent or handled. Nothing of the run is copied into the comment; the reviewer opens the run from the item where they may read it.

A comment on an App or a Workflow reaches the holders of `feedback.review` for that App or Workflow, by the same reach as for an agent. Comments on Apps and Workflow results cannot be changed or withdrawn yet.

The operations are `feedback.send`, `feedback.update`, `feedback.withdraw`, `feedback.list_own`, `feedback.send_from_app`, `feedback.send_on_result` and `feedback.list_own_on_result` for the author, and `feedback.list`, `feedback.get`, `feedback.mark_handled` and `feedback.annotate` for a reviewer. `feedback.annotate` stores a summary and a category beside the comment, which the Inbox labels as machine-written. The audit events `feedback.received` and `feedback.handled` carry ids only, never the comment, the exchange or the note.

A comment is kept for `retention.feedbackDays` (365 days by default) after it was sent, also after its conversation is deleted, and then removed with its Inbox item. Deleting a person's account removes the comments they wrote.

A module that a later release adds is off until its entry says otherwise.

## What Off Means

A module that is off is off for every caller and on every surface:

- Each of its operations answers `404 NOT_FOUND` with `details.reason: "module_off"` and the module's name in `details.module`. The caller is authenticated first: a call without a valid credential gets `401` as on any route and learns nothing about modules. The module is checked before any right.
- Its agent tools are not offered to the model and cannot be called, also for an agent that still lists one. A write that adds or changes an agent that names such a tool is refused with a message that names the module. An agent stored before the module was turned off keeps its entry and runs without the tool: the instance starts, and a write to another agent or to a skill is not held up by it. The agent editor shows such an entry as not available, with the module, and lets it be removed.
- Its job kinds are not claimed. Jobs of such a kind that are already queued stay queued. **Settings > All workspaces > Jobs** shows each with the module it waits for, and `GET /api/v1/instance/jobs` names it in `waitingForModule`. They run when the module is on again.
- Its screens, panels and buttons are absent from the interface.

Turning a module off deletes nothing. Its stored data is there when the module is turned on again.

## Reading The Modules Of An Instance

**Settings > All workspaces > Modules** (German: **Einstellungen › Alle Arbeitsbereiche › Module**) lists every module the product knows with its state, what it adds and its config key. The page is shown to holders of `system.view` and changes nothing: the switch is release config. `GET /api/v1/instance/modules` returns the same list. A module whose code is not part of the build is listed as off with `shipped: false`.

## What Is Checked At Startup

The API and every worker resolve the same switches before they open the database or start a service. Startup stops with a message that names the module when:

- `modules` names a module the product does not know,
- a module is enabled but the build ships no code for it, for example `documents` without the document processing capability,
- a module is enabled and a module it requires is off. Nothing is turned on implicitly.

`GET /api/v1/instance/config` lists every module with its state under `modules`.

## Moving From The Old Switches

Before the `modules` section, the four modules were switched by other keys. For one release those keys keep working, and an instance whose config is not changed runs exactly what it ran before:

| Old key                                     | Without the old key the module was             | New key                           |
| ------------------------------------------- | ---------------------------------------------- | --------------------------------- |
| `capabilities.documentProcessing.enabled`   | off                                            | `modules.documents.enabled`       |
| `ui.resources.enabled`                      | on                                             | `modules.resources.enabled`       |
| `administration.agentConfiguration.enabled` | off                                            | `modules.assetManagement.enabled` |
| none                                        | on wherever mail and password sign-in were set | `modules.userInvitations.enabled` |

When only the new key is set, it applies. When both are set to the same value, the config loads. When they are set to different values, the config is refused with a message that names both keys; remove the old one.

The release after this one removes the old keys. From then on a module without an entry under `modules` is off. Before that upgrade, write the four switches into `modules` with the state the instance runs today and delete the old keys. The `features` object of `GET /api/v1/instance/config` is derived from `modules` during the same release and leaves with the old keys.
