---
title: Workflows, checks and lists
description: Call Workflow, guardrail, Data Store, instance and limit operations by name.
---

## Workflows, checks and lists

These commands call the existing API operations with the same key and checks. They print readable YAML by default; add `--json` for JSON. Paginated lists read every page and print the combined items.

```sh
catalyst workflow test month-end --from test-input.json  # {"input":{"month":"2026-10"}}
catalyst workflow runs month-end
catalyst workflow run <run-id>
catalyst workflow steps <run-id>
catalyst workflow cancel <run-id>
catalyst workflow start month-end --from input.json  # {"input":{"month":"2026-10"}}
catalyst guardrail hits no-iban
catalyst knowledge-base check accounts
catalyst data-store describe reporting
catalyst data-store used-by reporting
catalyst data-store rows reporting --table bookings --limit 20
catalyst data-store query reporting --sql "select id from bookings where id = 1"
catalyst data-store insert reporting --from rows.json  # {"table":"bookings","rows":[{"id":1}]}
catalyst knowledge-base query accounts --sql "select name from accounts"
catalyst app actions offers
catalyst keys list
catalyst instance workspaces
catalyst limits show
catalyst limits set --from limit.json  # {"level":"user","target":"<user id>","limits":{"monthly":50}}
```

`workflow test` tests the saved draft and simulates changing steps. Its optional `--from <file|->` reads the JSON request body (`{"input": {...}}`); without it, the body is `{}`. It starts a run and returns its current state; use `run` and `steps` to read progress. `cancel` cancels the run you name.

## Use commands

`workflow start`, `data-store rows`, `data-store query`, `data-store insert` and `knowledge-base query` use what a Workflow, Data Store or Knowledge Base holds, so a key reaches them only with the **Use** level (German: **Verwenden**) of Settings > API keys. The key `catalyst setup` creates has it ticked. Every call acts as you, with the rights you hold at that moment, and the key never adds one: a right you lose is gone from the key.

| Command | Calls | Needs on the key |
| --- | --- | --- |
| `workflow start <name> [--from <file\|->]` | `workflows.start` | `workflow.use` |
| `data-store rows <name> --table <t> [--limit <n>] [--after <cursor>]` | `data_stores.rows` | `data_store.read` and `data_store.execute` |
| `data-store query <name> --sql <statement>` or `--from <file\|->` | `data_stores.query` | `data_store.read` and `data_store.execute` |
| `data-store insert <name> --from <file\|->` | `data_stores.insert` | `data_store.insert` |
| `knowledge-base query <name> --sql <statement>` or `--from <file\|->` | `knowledge_bases.query` | `knowledge_base.use` |

Each right is limited by its scope. For example, `data_store.execute:<workspace>/<store>` lets a key run queries on that store alone. A key without the **Use** level is refused with exit code 1, and the refusal names the right the key lacks. Beyond these five commands the level opens no row operation. A key changes or removes no row, reads no preview, value or flagged record, and starts no re-index.

`knowledge-base query` is refused while the Knowledge Base reads data from a Connection that is closed to outside clients. A key cannot currently read documents or their metadata in any Knowledge Base. A synced source or a Workflow that brings in documents from a closed Connection also blocks these reads for all outside clients across the whole Knowledge Base.

`workflow start` starts the published Workflow, which acts as its own technical account, and answers the run; follow it with `workflow run` and `workflow steps`. Its `--from` file is `{"input": {...}, "key": "<run key>"}`; both fields are optional. The Workflow must be turned on for outside clients. `data-store rows` prints one page; pass the `next` it printed to `--after` for the following page. `data-store query` and `knowledge-base query` take one read-only statement, with `$1`-style placeholders and `parameters` in a `--from` file (`{"sql": "...", "parameters": [1]}`); `knowledge-base query` also takes a named query, `{"query": "<name>", "parameters": {...}}`. `data-store insert` takes `{"table": "...", "rows": [{...}], "onConflict": "fail"}`, at most 1,000 rows. These calls are recorded like the same calls in the app, without the values.

## Chat commands

These start chats with an agent and read their answers, as you. A key reaches them only with the **Chats** level of Settings > API keys (German: **Chats**), which you tick by hand on a key over the whole instance: its scope is `conversation.start`. The key `catalyst setup` creates never carries it, and a key limited to a workspace cannot.

```sh
catalyst chat start --from start.json  # {"message":{"text":"Summarize the open items"},"idempotencyKey":"run-1"}
catalyst chat show <conversation-id>
catalyst chat send <conversation-id> --from message.json  # {"message":{"text":"And by owner?"},"idempotencyKey":"run-2"}
catalyst chat cancel <conversation-id> <run-id>
catalyst chat create --from chat.json  # {"title":"Month end"}
```

| Command | Calls | Needs on the key |
| --- | --- | --- |
| `chat create [--from <file\|->]` | `conversations.create` | `conversation.start` |
| `chat start --from <file\|->` | `conversations.runs.create` | `conversation.start` |
| `chat send <conversation-id> --from <file\|->` | `conversations.runs.start` | `conversation.start` |
| `chat show <conversation-id>` | `conversations.thread.get` | `conversation.start` |
| `chat cancel <conversation-id> <run-id>` | `conversations.runs.cancel` | `conversation.start` |

A chat the key starts is yours: it appears in your chat list, its agent is one you may use (`agentName`, or the default), and it works with the rights you hold at that moment. The key reads back only the chats it started itself, not your other chats, another key's or one shared with you; any other is "not found". `chat start` creates the chat and sends its first message; its `conversation` field takes a `title` and a `collaborationWorkspaceId`, and a key starts no build and no chat about an asset (`subject`, `creationTarget`). `chat send` sends to a chat the key started once its last run ended; while one runs it is refused, and a key queues no follow-up. `chat show` prints the messages and the state of the run.

To send files, create the chat, upload each file with `catalyst call conversations.draft_attachments.upload` and the input `{"params":{"conversationId":"<id>"},"file":"<path>"}`, then `chat send`: the message takes the uploaded files. `catalyst call conversations.files.get_content` and `conversations.artifacts.get_content` download a file or artifact of the chat. Answers and files the key reads are copied to the computer that holds the key.

What the agent does in such a chat is narrower than in the app. It calls a tool of a Connection only where an admin turned on outside clients for that operation; any other Connection tool is not offered, and a call of one is refused without naming the Connection. It publishes nothing: a skill it writes waits as a change request. An action it must confirm waits in your Inbox; the key confirms or declines nothing, and neither lists nor decides anything in the Inbox. A key without the level is refused with exit code 1, and the refusal names `conversation.start`. The chat is recorded in the audit log as one you started, with the key that started it, without its content.

## Instance commands

These read the instance and change nothing. A key reaches them only with the **instance level** of Settings > API keys (German: **Alle Arbeitsbereiche**), which you tick by hand for a key over the whole instance. The key `catalyst setup` creates never carries it, and a key limited to a workspace cannot. Every call acts as you, with the rights you hold at that moment, and the key never adds one: a right you lose is gone from the key, and you cannot issue a key with a right you do not hold.

```sh
catalyst usage show
catalyst usage breakdown --start 2026-10-01 --end 2026-11-01 --group-by model
catalyst audit events --limit 100
catalyst audit activities
catalyst jobs summary
catalyst jobs list --status failed,dead
catalyst operation runs --effect changing --since 2026-10-28T00:00:00Z
catalyst operation show <run-id>
catalyst modules list
catalyst infrastructure show
```

| Command | Calls | Needs on the key and on you |
| --- | --- | --- |
| `usage show` | `usage.get_summary` | `usage.view` |
| `usage breakdown --start <day> --end <day> --group-by <dimension>` | `usage.breakdown.get` | `usage.view` |
| `audit events`, `audit activities` | `audit_events.list`, `audit_activities.list` | `audit.view` |
| `jobs summary`, `jobs list` | `instance.jobs.summary`, `instance.jobs.list` | `system.view` |
| `operation runs` | `operations.list_runs` | `system.view`; `audit.view` as well to list another person's runs |
| `operation show <run-id>` | `operations.get_run` | none for your own call; `audit.view` for another person's |
| `modules list` | `instance.modules.list` | `system.view` |
| `infrastructure show` | `instance.infrastructure.get` | `system.view` |

A key that names none of the three rights, or not the one a command needs, is refused with exit code 1, and the refusal names the right. The level opens no decision, no retry of a job, no change and no right: it does not reach users, rights, technical accounts, credentials, spend limits, usage by named person or the Inbox. `catalyst models check` runs on `system.view` as before.

`audit events` shows the instance's audit events, which record who did what to which subject and never the content of a request, a reply, a file or a secret. `operation runs` and `operation show` name an input by its hash and hold neither the input nor the result. `jobs list` leaves out a job's payload. Reading the audit events is itself an audit event, attributed to you and to the key. `audit events`, `jobs list` and `operation runs` print one page of 50 entries, or `--limit` up to 200, with the `nextCursor` to pass to `--cursor` for the next; the other commands print the whole answer. `jobs list --status` takes one status or several separated by commas: `queued`, `running`, `succeeded`, `failed`, `dead` or `cancelled`. Without `audit.view` on the key, `operation runs` lists only your own runs, and `--actor` with another person finds none. It also takes `--operation`, `--effect reading|changing`, `--status`, `--actor`, `--origin` and `--workspace`.

## Account and workspace commands

These change your own account and the Shared Workspaces you belong to. A key reaches them only with the **account and workspaces level** of Settings > API keys (German: **Konto und Arbeitsbereiche**), which you tick by hand on a key you issue there; the page that confirms a `catalyst setup` or `catalyst login` code does not offer it. It has two parts: `account.manage` for your account, and `collaboration_workspace.manage` for the workspaces. The key `catalyst setup` creates carries neither. No key issues a key, changes a password or deletes an account.

```sh
catalyst me
catalyst me update --name "Kai Berger" --locale de
catalyst me model-preference
catalyst me set-model-preference --from preference.json
catalyst keys revoke <key-id>
catalyst workspace list
catalyst workspace create --name Finance --visibility private
catalyst workspace update <workspace-id> --description "Month end"
catalyst workspace delete <workspace-id> --confirm-name Finance
catalyst workspace members <workspace-id>
catalyst workspace members add <workspace-id> --email lena@example.com
catalyst workspace members role <workspace-id> <user-id> --role admin
catalyst workspace requests approve <workspace-id> <user-id>
```

| Command | Calls | Needs on the key |
| --- | --- | --- |
| `me`, `me model-preference` | `me.get`, `me.model_preference.get` | nothing beyond the key |
| `me update`, `me set-model-preference` | `me.update`, `me.model_preference.set` | `account.manage` |
| `keys revoke <key-id>` | `me.api_keys.revoke` | `account.manage` |
| `workspace list`, `workspace directory`, `workspace create` | `workspaces.list`, `workspaces.directory.list`, `workspaces.create` | `collaboration_workspace.manage` over every workspace |
| `workspace show`, `update`, `deletion-impact`, `delete` | `workspaces.get`, `workspaces.update`, `workspaces.deletion_impact.get`, `workspaces.delete` | `collaboration_workspace.manage` |
| `workspace members`, `members candidates`, `members add`, `members role`, `members remove`, `members leave` | `workspaces.members.*`, `workspaces.member_candidates.list` | `collaboration_workspace.manage` |
| `workspace requests`, `requests ask`, `requests approve`, `requests decline` | `workspaces.access_requests.*` | `collaboration_workspace.manage` |

In a workspace, the instance asks your role there exactly as the Members screen does: an Admin changes regular Members only, only an Owner makes someone an Owner or deletes the workspace, and a Member changes nothing. A Superadmin's key reaches only the workspaces they are a member of, as a member: it is not Owner of every Shared Workspace, as the Superadmin is in Catalyst. The refusal is the screen's, with exit code 1. A key that names `collaboration_workspace.manage:<workspace>` reaches that workspace only, and neither lists nor creates workspaces; `account.manage` cannot be limited to a workspace. A key without the level is refused with exit code 1, and the refusal names the right. Each change is recorded in the audit log as on the screen, with the key that made it. `keys revoke` can revoke the key that runs it; its next call is refused.

`workspace delete` needs `--confirm-name` with the workspace's name, as the screen does. `me update` takes `--name` and `--locale de|en`; `workspace create` and `update` take `--name`, `--description` and `--visibility discoverable|private`. Both also take `--from <file|->` with the JSON body, and a flag sets its field over the file's. `workspace members candidates` takes `--search`.

## Other commands

`app actions` without a name lists actions of the published Apps you may read; with a name it reads that App's draft if you may write it, otherwise its published revision. `keys list` lists your own key metadata, never secrets. `instance workspaces` uses `instance.workspaces.list`: the Shared Workspaces that agents, Knowledge Bases and Connections can be made available in, requiring `config_assets:write` and, on the whole instance, `agent.write`, `knowledge_base.write` or `connection.write`. It is not the list of your workspace memberships.

`limits show` and `limits set` read and change the spend limits of Settings, Instance, Limits through `usage.limits.get` and `usage.limits.set`; both require `limits.manage`. `--from` reads one change: a `level` (`instance`, `workspace_default`, `workspace`, `user_default` or `user`), a `target` id for `workspace` and `user`, and `limits` with `daily` and `monthly` amounts in the currency of the rate card, or `null` to remove the value. An instance value above the release config's limit is refused. Each change is recorded in the audit log with its old and new value.

`guardrail hits` preserves the API's counts and `hasMore`; `data-store used-by` preserves hidden counts and `truncated`, and `app actions` preserves `truncated`. These bounded responses are not paginated lists. All commands accept `--instance` and `--dir` as above, and use the same exit codes, including 3 for a held change.

## Data Store review

The fields of a store's records that wait for a person, as "Prüfen" on the store's page shows them, and a decision on one:

```sh
catalyst data-store review list findings --table objekt
catalyst data-store review decide findings --table objekt --key 1402 --field kaufpreis \
  --action correct --value 150 --knowledge-base <kb-id> --document <document-id>
```

`review list` prints one page of candidates, each with its reason (`conflict`, `not_evidenced`, `confirmation_required` or `key_unresolved`) and the document and page it cites. It shows only candidates from Knowledge Bases you may use. Pass `--cursor` with the `nextCursor` it printed for the next page, and `--limit` for a page size other than 200.

`review decide` confirms a candidate (`confirm`), corrects it to `--value` (`correct`), or assigns a document whose object was not known to the object `--key` (`assign`). `--value` is read as JSON, so `150` is a number and `'"150"'` is text; anything that is not JSON is text. Where the candidates of a field disagree, name the document you decide on with `--knowledge-base` and `--document`; `assign` always names it. A confirmed or corrected value stays through later syncs. Both need `data_store.records` on the store, and a decision needs `knowledge_base.use` on the Knowledge Base of every candidate it settles. A decision is a person's: run it with your own key, not a service principal's. The audit event names the table, field and action, never the value.
