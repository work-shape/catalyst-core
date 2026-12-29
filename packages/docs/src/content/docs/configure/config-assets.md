---
title: Config assets
description: Agents, skills, Apps and guardrails live in the database; edit them in Studio, write them through the asset API, or synchronize them with the Catalyst CLI.
---

Agents, skills, and the default agent are **config assets**: they live in the client instance's database, not in config files. The server never reads agent or skill files — a release config that still contains `agents`, `agentFiles`, `skills`, `skillFiles`, or `defaultAgentName` fails validation with a pointer to this workflow.

This gives config assets a different lifecycle than release config:

- **Release config** (`app.yaml`) ships with a deployment and owns infrastructure: auth, model providers and bindings, usage budgets, tool enablement, workspaces.
- **Config assets** change at runtime — in [Studio](/configure/build/) or with a `catalyst config push` — without a deployment. A skill applies to new conversations as soon as it is saved, and one the instance or a Shared Workspace owns asks for the right to publish it ([Skills: a write is live](#skills-a-write-is-live)). A change of an agent that exists is its draft until someone publishes it ([Agents: a push writes a draft](#agents-a-push-writes-a-draft)). A running conversation keeps the agent snapshot it started with.

Skill content is read on demand by the `read_skill` tool, so edits are visible to reads after the edit even within an already-running conversation; the agent's system prompt, model selection, and tool list remain on the run's snapshot. A skill is one atomic package: its required `SKILL.md` root may include selectively readable UTF-8 text resources. The root read returns a compact resource manifest, and a second `read_skill` call can load one exact listed path.

Every mutation is validated against the full resulting asset set before it is stored (unknown tool or skill references, missing default agent, duplicate names, and skill use without the `read_skill` tool are all rejected), appended to a per-asset revision history, and audited. A fresh instance boots with zero assets; the chat UI shows a "not configured" notice until the first push.

## The CLI working copy

[The Catalyst CLI](/configure/cli/) says how the `catalyst` command is installed.

The repo's YAML and Markdown files are a **working copy**, not the live configuration. Nothing you edit locally is live until you push it:

```sh
catalyst config pull        # replace the working copy with the live assets
catalyst config diff        # show local changes, remote newer assets, and conflicts
catalyst config validate    # schema + cross-reference check without writing
catalyst config push        # merge changed local assets into the live instance
```

A `catalyst.yaml` manifest in the working-copy root names instances and the asset file globs. The database is the live authoring source; the folder is a pulled working copy. `.catalyst-state.json` (gitignored) records each pulled asset's revision and content hash, plus the default agent, and for an agent the draft revision it saw, or that it saw none. Agent and skill canonical forms retain authored schema fields, including subagents, Knowledge Bases and extra skill frontmatter. Explicit false values and authored empty collections are preserved. Server-carried skill fields (`files`, `icon`, `origin`) are excluded from comparisons and edits; clearing all extra frontmatter sends `frontmatter: {}`. Skill hashes cover the root and all resources. YAML formatting, map key order and provenance comments do not count as edits.

`push` sends only assets changed locally since their last pull, in one `assets.sync` call that is applied completely or not at all. Each asset names the revision of its last pull, and an asset the working copy never pulled names none: it is a creation, which the instance refuses when it holds the name. Unchanged files leave instance edits alone. Assets missing locally stay on the instance unless you use `--prune`, which deletes them at the revision of the last pull; an asset that appeared on the instance since is skipped as a conflict instead of being deleted. `--prune` cannot be combined with `--only`, and a push whose listing of the instance fails deletes nothing.

A working copy that never pulled from an instance pushes every asset as a creation, so a first release to an empty instance needs no pull. Each pulled asset is recorded with its revision and with the id of the asset on the instance, and a push names both. A working copy that was pulled from another database, or whose asset was deleted for good and made again on the instance, is skipped for that asset: the CLI finds it before anything is sent, and the instance refuses it with `409 CONFLICT` and `details.reason` `asset_replaced`: the revision numbers of two assets say nothing about each other. The CLI names the asset and the command that repairs it, `catalyst config pull --only <kind>:<name>`, which reads the asset again whenever its id differs. A `.catalyst-state.json` written by an earlier CLI holds no ids and is refused the same way until the assets are pulled once.

There is no `--force`. A push never overwrites a change it did not read: the flag is refused with the procedure below. A deleted asset keeps its name with its history. `pull` records the revision of a delete it sees, and the next push that creates the asset again names it; without that pull the creation is reported as a conflict with the delete.

The CLI reads with `assets.list` and `assets.get` and writes release batches with `assets.sync`, the operations under [The asset API](#the-asset-api). Each release batch is one Operation Run in the name of whoever the key belongs to: the person or the service principal. A push whose answer is lost on the way is sent again under the same idempotency key, so it is applied once. One push holds at most 2,000 assets and 20 MiB, and one asset in it at most 2 MiB; a larger release is pushed in parts with `--only`. `validate` asks `assets.sync_check` whether a push of the whole working copy would be accepted and writes nothing. On an instance whose policy holds a release for approval, `push` reports the waiting Operation Run and exits with 1; pull after the approval.

If a touched asset was updated, deleted, or created on the instance since its baseline, the push **skips that asset** and writes every other one. The instance checks each revision under its own lock and refuses a batch that names a changed asset; the CLI then sends the batch again without the assets it named, so a change it has not seen is never written over or deleted. A changed default agent is skipped the same way. After the push, the CLI lists every skipped asset with its current revision, whether that revision is its delete, who wrote it and when, then prints a scoped pull command, and exits with 1. A key that may not read an asset is told its name only:

```sh
catalyst config pull --only skill:support_review --only agent:assistant
```

Commit or stash local edits in git before running that command: pull overwrites the selected files and removes selected assets deleted on the instance. Merge your edits into the pulled content, review with `diff`, and push again. There is no automatic content merge or conflict resolution.

`diff` labels assets **changed locally**, **remote newer**, or **conflict** when both sides changed. Remote-newer assets are not local updates. A full pull refreshes all written asset baselines and the manifest's default agent; `pull --only` refreshes only the selected assets. The default-agent pointer is guarded only when you change it locally. Resolving a default-agent conflict requires a full pull.

Each asset baseline records its canonical-form version. Push refuses an older baseline before any write, even without a local edit: `<kind>:<name>: baseline uses an older canonical form. Run 'catalyst config pull' first, then push again.` Preserve local edits before pulling, since pull overwrites the selected files. Pull refetches an older baseline even when its revision and hash match, restoring fields older CLIs omitted. A scoped pull upgrades only the selected assets. State files from an older CLI remain readable, but their global config version is not a per-asset baseline. Downgrading the CLI restores the field-loss risk.

### Agents: a push writes a draft

An agent has its live revision and at most one draft, which every writer shares: Studio's Save draft, the Build Agent, `catalyst agent put` and `catalyst config push`. Everyone outside Try is served the live revision. A push of a changed agent that exists writes its draft and leaves the live revision, and every conversation that starts, as they were:

```text
agent:assistant: draft revision 4; live revision 2 is unchanged until it is published.
```

A new agent is the exception: its creation is revision 1, live at once and offered as its availability says. Deleting an agent, its availability and the default agent are not drafted either.

Each agent in a push names the live revision and the draft revision its last pull or push saw, or that it saw no draft. When somebody wrote, published or discarded the draft since, the push skips that agent, and the CLI names who changed it and when:

```text
agent:assistant: its draft changed since the last pull: draft revision 5, written by Kai Weber at 2026-10-17T09:12:00.000Z. A pull records it, and the push after it writes over that draft
```

`pull` writes each agent's live revision into the working copy, records the draft revision it saw, and lists every pending draft with its revision, its author and when it was written. The push after that pull writes over that draft, so read it first, in Studio or with `catalyst agent show <name>`. `diff` compares each agent with its live revision: an agent the last push wrote as a draft shows as **pushed as a draft, not live** with the difference to live, and each pending draft is named with its author.

A `.catalyst-state.json` written before agents had drafts does not say which draft revision an agent was pulled at. A push that changes an agent refuses before it sends anything and asks for one `catalyst config pull`; commit or stash local edits in git first, since the pull overwrites the files.

Publishing is a step of its own:

```sh
catalyst config push --publish                        # push, then publish each draft it wrote
catalyst agent publish assistant --revision 4         # publish one draft revision
catalyst agent discard assistant --revision 4         # drop the draft; live stays
```

Publishing needs `agent.publish` on the agent and, for a key, the scope `config_assets:publish`, which `config_assets:write` does not include. A personal key of an instance admin carries both. An agent is published without a question, also without a terminal, and is live at once, whoever owns it, unless a guardrail on `agent.before_publish` asks for an approval: then the push prints the waiting Operation Run and ends with exit code 3, and the draft goes live when the approval is given. With the platform's publish guardrail switched on ([Guardrails](/manage/guardrails/#publishing-needs-an-instance-admins-approval)), a workspace's agent's revision that widens what it reaches (its first publish, or a new tool, skill, Knowledge Base, subagent or model) waits in the Inbox as an "Agent to publish" item until a holder of `agent.approve` on it approves; by default that is an instance admin, whose own Publish on the agent page is the approval. A workspace's agent made by someone without `agent.approve` there starts offered nowhere; its first publish offers it in its own workspace, unless an instance admin set where it is offered meanwhile. Offering it anywhere else, or again after an admin hid it, stays an instance admin's step. `catalyst agent publish <name> --revision 1` asks for its first version as it was made, without a draft. An approver who may not read the agent decides without seeing its instructions. A service principal holds no publish right, so a release key writes drafts and publishes none; `push --publish` with such a key writes the drafts, says why nothing was published, and ends with exit code 1. A draft the push left unpublished is listed with the `catalyst agent publish` command for it.

### Skills: a write is live

A skill has no draft. Studio's Save, `catalyst skill put`, `catalyst skill revert`, `catalyst config push` and the API write a new live revision, with every changed file in that one revision, and the agents that use the skill read it from their next run, Try included. Revision history and a restore in one click on the skill page are the safety net. A new skill is live at its first revision. A skill of a Personal Workspace ("Nur ich") is live on its owner's save.

Where the instance or a Shared Workspace owns the skill ("Alle", "Team"), going live needs `skill.publish` on it, a person's right that an instance admin holds, and for a key the scope `config_assets:publish`. Such a write passes the guardrails on `skill.before_publish`; none is bound by default.

Anyone else who holds `skill.write`, and every service principal, a release key among them, files a `skill_change` request instead: the page's button says **Submit for approval** ("Zur Freigabe einreichen"), and the answer of `assets.put`, `assets.revert` or an applied item of `assets.sync` names it in `approvalRequestId`, with `revision` the live one, unchanged. The request lands in the **Inbox** ("Eingang") with the changes file by file, decided by `skill.approve`. Its approval runs the same guardrails and goes live at once. A request names the revision it was made from and can no longer be approved once the live skill moved. Filing the same change again answers the same request.

`catalyst config push` prints each request and that the live revision is unchanged, ends with exit code 3, and keeps the change in the working copy as not yet written:

```text
skill:form-filler: not live. Filed for approval as request apr_..., because this key or account may not publish it; live revision 5 is unchanged until a holder of skill.approve approves it in the Inbox.
```

After the approval, `catalyst config pull --only skill:form-filler` records the new revision.

A draft from before this rule loses nothing. It stays readable, and can be published or discarded on the skill page or from the command line; no new one appears. While one is pending, a write of that skill is refused with `409 CONFLICT` and `details.reason` `skill_draft_pending`, so it never falls behind a new live revision:

```sh
catalyst skill publish form-filler --revision 6       # publish the old draft
catalyst skill discard form-filler --revision 6       # drop it; live stays
```

### Releasing agents to an operated instance

An operated instance pushes with its release key, which publishes nothing. A changed skill in a release waits in the Inbox as a request ([Skills: a write is live](#skills-a-write-is-live)), and the push ends with exit code 3 once the rest is written. A release of changed agents has two steps per instance:

1. `catalyst config push` with the release key writes each changed agent as its draft.
2. A person publishes: an admin on the agent page, after trying the draft, or with `catalyst agent publish <name> --revision <n>` and a personal key. `catalyst config diff` and `catalyst config pull` name every draft still waiting.

A draft written by a release sync is checked at publish against the editable agent fields as that release sync was, not as the publisher's own save would be. The release key needs to see the drafts its push writes over: its listing names each agent's pending draft, and its pull records the draft revision.

Agent tool validation checks every `toolNames` entry and dotted tool names in agent `instructions`, with or without backticks. The scan recognizes tool name prefixes from the full registered tool inventory, including tools this instance does not enable, plus `connection.`, `app.` and `data_store.` and names with further dotted segments. A reference to a tool the instance does not enable is refused. URLs, paths, e-mails, filename extensions and domain endings are ignored, and trailing punctuation is stripped. Skills are not scanned. Errors name the agent, the unavailable tool and either the zero-based `toolNames` index or the one-based line within the instructions string. A Connection operation must exist in the stored assets and be exposed to agents; an App action must exist in stored assets or the same push batch. Existing, exposed tools that are disabled, lack a readable secret or await discovery produce warnings in validate and push output. The same check runs through `assets.validate`, release preflight and writes. Connections cannot be written through a push batch.

CLI and server ship together. The addresses the CLI used before, `/api/v1/instance/config/export`, `/import` and `/validate`, are gone: an older CLI is answered `404` with the sentence to upgrade it. This CLI against an older server reports that the instance does not serve the asset operations it uses. `push` and `validate` need the instance on the release of this CLI or later: they send the batch to `assets.sync_check` first, where the instance checks it and writes nothing, and against an instance that has `assets.sync` without the check they say so and write nothing.

The canonical skill package layout is:

```text
skills/form/
├── SKILL.md
├── references/
│   ├── guide.md
│   └── schema.json
├── scripts/
│   └── fill_form.py
└── assets/
    ├── template.pdf
    └── logo.png
```

The CLI pulls and pushes every file beside `SKILL.md`, preserving its bytes. Text resources (`.md`, `.txt`, `.json`, `.yaml`, `.yml` outside `scripts/`) stay in the config; scripts and other files travel as the whole folder with `assets.put` when their hashes change. Text-only edits stay in the `assets.sync` batch. Folder writes need the key scope `config_assets:write` and the instance module `assetManagement`. They follow that batch, each against its pulled revision, so a later conflict, refusal or approval can leave earlier writes applied; the CLI records and reports those writes and prints a scoped pull command for conflicts. `validate` checks folders with `assets.validate` and files. `.catalyst-state.json` records each file's SHA-256; neither it nor `.catalyst-skill.json` is a skill file. UTF-8 files show text diffs; other files show `binary, <old size> → <new size>`. Before sending, the CLI checks the server's limits: 2 MiB per file, 500 files and 8 MiB per skill, with UTF-8 scripts and no compiled programs or Git LFS pointers. Errors name the path and reason. `catalyst skill put <name> --from <folder> --if-revision <n|new>` also sends every file, as text or base64. Paths stay within the folder without links. See [A skill as a folder of files](#a-skill-as-a-folder-of-files).

A working copy holds the instance's [guardrails](#guardrails-as-assets) where `catalyst.yaml` lists their files under `guardrails`, such as `guardrails/*/guardrail.yaml`; each is a folder with its `guardrail.yaml` and, for a `model_judge` check, its instruction in `check.md`. Without that list, pull, diff and `push --prune` leave the instance's guardrails alone. `pull` brings the draft and `--only guardrail:<name>` selects one. Guardrails are no part of a release: after the `assets.sync` batch of agents and skills, `push` writes each changed guardrail as its next draft with `assets.put` against the revision of its last pull, and `push --prune` deletes one with `assets.delete`, so the key needs `config_assets:write` and the instance the module `assetManagement`. `push` checks every changed guardrail with `assets.validate` and checks its pulled revision before starting the batch or any guardrail write. Invalid definitions stop the push without applying anything; diagnostics name paths and issue counts. The separate guardrail writes remain subject to concurrency checks, rights and approvals, so a later refusal can leave earlier writes applied; the CLI records and reports those writes. `validate` leaves guardrails to these push checks. Publishing stays a step of its own, and the guardrails of release config are never part of a working copy.

The front matter of `SKILL.md` holds `title`, `description` and, optionally, `name`, `summary` and `starters`. The two texts have different readers:

- `description` is for the agent. It says when to use the skill.
- `summary` is for people. It is one sentence on one line, at most 120 characters, that says what an agent with the skill knows how to do, such as "Knows how to write short, easy sentences in German and English." The agent editor and the Skills list show it under the title. A skill without a summary shows its title alone.

A skill is instructions the agent follows. It adds no tools, so a summary never names something only a tool can do.

`starters` are first requests the empty chat offers under the composer for an agent that has the skill. A skill carries at most two:

```yaml
starters:
  - title:
      en: Check an invoice
      de: Rechnung prüfen
    hint:
      en: Required details and tax rate
      de: Pflichtangaben und Steuersatz
    prompt:
      en: "Check this invoice for the required details and the right tax rate:"
      de: "Prüfe diese Rechnung auf Pflichtangaben und den richtigen Steuersatz:"
    tools:
      - workspace.read_file
```

- `title` and the optional `hint` are one line of at most 60 characters each. `prompt` is the text that fills the composer when the starter is chosen. Nothing is sent until the person sends it. Each of the three is one text or one text per language (`en`, `de`).
- `tools` is optional. A starter shows only for an agent that holds every tool it names, so it never offers what the agent cannot do.
- The chat shows at most twelve suggestions for an agent, nine before "More". An agent with its own `initialPrompts` shows those alone, up to twelve. An agent without any shows its skills' starters, up to nine, the skills in the order the agent lists them.
- Up to four suggestions look the same in one list: an icon, the title, and the prompt or hint as the line under it. More than four stand as short cards with the icon and the title only, in two columns and in three where the chat is wide. After the first nine, **More** (German: **Mehr**) shows the rest.
- One of the agent's own `initialPrompts` may name an `icon`. See [the agent file](/configure/release-config/) for the names.

The server URL can come from a named `catalyst.yaml` instance or directly from `--instance https://catalyst.example.com`. The CLI signs in one of two ways:

- **A person** runs `catalyst login --instance <url>` once and confirms the code in the browser, under **Settings > You > API keys** (German: **Einstellungen › Du › API-Schlüssel**). The CLI saves a personal key that acts as that person. This needs the module `personalApiKeys`. See [Log in](/configure/cli/#log-in).
- **Automation**, such as a CI job, sets `CATALYST_API_KEY`. The variable wins over a saved key.

```sh
export CATALYST_API_KEY='the-one-time-value-from-api-access'
catalyst config diff --instance production
```

Create the key for automation once, as a superadmin, under **Settings > All workspaces > API access**:

1. Create a service principal such as `Catalyst CLI` with `config_assets.read` and `config_assets.release`.
2. Create a key restricted to `config_assets:read` and `config_assets:release`. A push is a release only with both: the right on the principal and the release scope on the key. Under a key with `config_assets:write` instead, the same principal syncs as any writer does, within its rights and the editing limits.
3. Copy the secret when it is shown once and expose it as `CATALYST_API_KEY` in the operator environment or CI secret store.

For a local development instance, one script of the client repository does these steps:

```sh
pnpm config:local-key
```

The script calls `catalyst-local-key --instance <url>`, a command of the private `client-assembly` package. It is not part of the public `catalyst` tool, because it reads the release config and its secrets. It signs in as the seeded superadmin of the development config (`config/app.yaml`, or `--config <file>`), creates the service principal `Local config CLI` and a key with the two config scopes, and writes the key as `CATALYST_API_KEY` into `.env` (`--write-env <file>`, `--env-name <variable>`). The key is not printed. A later call reuses the principal and replaces the key in the file, so run it again after a database reset. The command takes the address of the instance as a URL and refuses any host other than `localhost`, `127.0.0.1` or `::1`, and any config whose environment is not `development`.

The CLI sends the API key only to `POST /api/v1/auth/access-token`, then uses the returned short-lived access token for config operations. It refuses to send an API key over plain HTTP except to `localhost`, `127.0.0.0/8`, or `::1`; remote instances must use HTTPS. A key belongs to a service principal but is independently named, audited, expirable, and revocable. Create separate keys for developer machines and CI jobs so they can be rotated without disrupting one another.

Do not pass the key on the command line or put it in `catalyst.yaml` or `.catalyst-state.json`. A key that `catalyst login` saved is kept in `~/.config/catalyst/credentials.json`, readable by you alone; [The key](/configure/cli/#the-key) says more.

The exchange needs `SERVICE_ACCESS_TOKEN_SECRET` set on the server; without it the instance has no API access and the exchange answers 404. A personal key is exchanged at the same address. A CLI with neither `CATALYST_API_KEY` nor a saved key stops before it sends a request and says to run `catalyst login` or set the variable; `CATALYST_SERVER_CREDENTIAL` and `CHAT_SERVER_CREDENTIAL` are not read.

## Skills that ship with the release

Some skills come with the release rather than with a working copy: the platform's documentation (`platform-docs`), `workflow-authoring` where Workflows are on, and the skills a capability of the deployment ships, such as `spreadsheets`, `documents`, `presentations` and `pdf` with the artifact helpers. The API process stores each at start as a read-only skill marked as the platform's, with its own icon, and only where the instance has the tools the skill names. No pull brings one, no diff shows one and no push writes or deletes one; an agent lists one in `skillNames` like any other skill.

The name of a shipped skill is reserved for new writes. If an upgrade finds an existing instance skill with that name, startup keeps the instance copy and its revisions intact and logs a warning. Agents continue reading that copy, and the admin API stays available. To adopt the shipped version, first preserve any instance changes under a different skill name through the asset API or a scoped config push, then remove the old instance copy through the product's asset workflow. Restart the API to seed the shipped version. Agents that should keep the instance content must reference its new name before the old copy is removed. Startup never overwrites or deletes a skill of the instance's own. For a workspace-owned copy, preserve or edit it under a different name as needed; deleting the old copy keeps its name with that workspace, so a restart cannot adopt the shipped version under that name.

## A skill as a folder of files

A skill folder is for instructions, small fixed reference files and offline calculators. A large or changing corpus, shared records and anything that calls a system with credentials belong elsewhere: see [Where data belongs](/configure/where-data-belongs/).

A skill follows the public Agent Skills convention, so a folder taken unchanged from a public skill library saves, reads and round-trips byte for byte: `SKILL.md` with YAML frontmatter and Markdown, and whatever lies beside it, commonly below `scripts/`, `references/` and `assets/`, and also files at the root such as `LICENSE.txt` or `reference.md`. The asset API writes and reads the whole folder: `assets.put` with `files` (each `{ path, text }` or `{ path, base64 }`, `SKILL.md` among them) and `assets.get` with `files=true`, which answers every file with its hash and its content as it was written.

**Frontmatter.** `name` and `description` are required; a file without a `name` takes the name of the asset. `title` is optional: where it is absent the skill is shown under the first Markdown heading of its content, or else under its name with spaces for hyphens and a capital first letter. `summary` and `starters` are read as fields of the skill, as before. Every other key (`license`, `metadata`, `allowed-tools`, `compatibility`, anything else) is kept as it is, returned as `frontmatter` of the config, and read by nothing; a `frontmatter` of a config that holds one of the skill's own fields is refused. The file is stored as its bytes, so nothing reorders or reformats it.

**Names.** Every name of the convention is accepted (lowercase letters, digits and hyphens), and so is what a skill here could always be named: letters, digits, dots, underscores and hyphens, starting with a letter or a digit. A write of a skill whose name is outside the convention or longer than 64 characters, or whose description is longer than 1,024, is answered with a warning (`skill_name_not_portable`, `skill_description_not_portable`) and is not refused.

**Files.** Any normalized relative path is a file of the skill. A file whose extension says script or text (`.py`, `.js`, `.mjs`, `.ts`, `.sh`, `.rb`, `.md`, `.txt`, `.json`, `.yaml`, `.yml`, `.xml`, `.html`, `.css`, `.csv`) is UTF-8; every other file is bytes.

The config of a skill stays where its text is read from: `content` from `SKILL.md`, and `resources` for every text file with a resource extension (`.md`, `.txt`, `.json`, `.yaml`, `.yml`) outside `scripts/`, at whatever path it lies. Every other file is kept in the file set of the revision, and the config names it in `files`, an index of `path`, `sha256`, `bytes` and `mediaType` without content. So a skill that is text alone has the config it always had, `read_skill` and a proposal of an agent work on it unchanged, and a write of the config alone (a release sync, the interface, an approved proposal) changes the text and leaves the other files and the further frontmatter of the skill where they are. Reverting to a revision brings its files back with it. What a caller sends as `files` in a config is not read; `frontmatter` is, and an empty one clears it.

A folder is refused with the path and a reason of its own:

| Reason                                                                                 | What is refused                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skill_manifest_missing`, `skill_manifest_invalid`                                     | no `SKILL.md`, or one whose frontmatter does not read or lacks a description                                                                                                                                                    |
| `skill_frontmatter_alias`, `skill_frontmatter_too_deep`, `skill_frontmatter_too_large` | a frontmatter that uses a YAML anchor with an alias or a merge key, nests deeper than 8 levels, or holds more than 8,192 characters beside the fields of the skill                                                              |
| `skill_path_invalid`, `skill_path_duplicate`                                           | a path that escapes the folder or is not normalized, is longer than 240 characters or has a segment longer than 100, a `SKILL.md` below the root; two paths that differ in case alone, a path that is the folder of another one |
| `skill_file_not_text`                                                                  | a file whose extension says script or text and whose bytes are no UTF-8                                                                                                                                                         |
| `skill_file_executable`                                                                | a compiled program by its first bytes (ELF, Mach-O, and PE by both of its headers), whatever its name                                                                                                                           |
| `skill_file_lfs_pointer`                                                               | a Git LFS pointer in place of the file                                                                                                                                                                                          |
| `skill_file_too_large`                                                                 | a file over 2 MiB                                                                                                                                                                                                               |
| `files_too_large`, a schema issue on `files`                                           | more than 8 MiB in all, more than 500 files: the limits of every write of files of the API, which are the skill's too                                                                                                           |
| `files_unavailable`                                                                    | a file the config cannot hold, on an instance without a `files` object store                                                                                                                                                    |

A write of the config alone is checked the same way: its `SKILL.md` and text resources, beside the files of its index that it keeps, are refused for the reasons above that a text can have, so a resource over 2 MiB, a Git LFS pointer or a resource below another file is refused by its path whichever way it is written.

The two limits of a whole folder are answered by the API's general limits of a write of files, before any file is decoded and for every kind alike, so a call over one costs nothing; the skill's own `skill_too_large` and `skill_too_many_files` name the same numbers and answer a caller that reaches the rule another way. A YAML anchor with an alias is refused outright in a frontmatter, as in `store.yaml`, `workflow.yaml`, `app.yaml` and an App's action files: a reader answers an alias as the object its anchor made, so a few lines of nested aliases are a value of any size, and no file the platform reads needs one.

An instance without a `files` object store holds skills as their text, as before. An agent's proposal stays with instruction text: it creates and changes no file below `scripts/` and no file that is not a text resource. The audit event of a write of a folder names each file by path, hash and size and holds no content. A root `read_skill` lists text resources under `resources`, readable with `resourcePath`. It also lists every entry of the `files` index, sorted by path, with `path`, `mediaType`, `bytes` and `opensIn: "workspace"`. Reading one of those paths through `resourcePath` answers `validation_failed` with reason `skill_file_in_workspace` and the path, never the file's content. An agent without `workspace.exec` is told that these files need a workspace it does not have.

**In the workspace.** Every `workspace.exec` command of an agent run finds the whole folder of each skill that run may read, `SKILL.md`, its resources and its other files, read-only at `/skills/<name>/`, so `python /skills/form/scripts/fill_form.py /skills/form/assets/template.pdf artifacts/out.pdf` runs a skill's script on its template and writes the result into the workspace. The skills are those `read_skill` reads for the run: the agent's (or its Try draft's) and the ones the conversation offers; no other skill is mounted, and `/skills` lists no other. The root `read_skill` of an agent with `workspace.exec` names the place as `folder: "/skills/<name>/"`. The folder is the revision that was live when the command was queued: a skill saved while a command waits shows at the next command, and the command records each skill's name, revision and version, never its content. Nothing below `/skills` can be written, and nothing there becomes a workspace file or an artifact unless a command copies it into `/workspace`. A Workflow's code step and a command outside an agent run mount no skill. A folder that cannot be read fails the command with `WORKSPACE_SKILL_MOUNT_FAILED`, the reason `skill_mount_failed` and the skill's name, before anything runs; `workspace.exec` tells the agent that the skill could not be made available and that it can try again or continue without it. See [Skill folders](/operate/execution-workspaces/#skill-folders) for the worker's side.

A write warns with `skill_file_secret_like` when a UTF-8 file contains a well-known key shape: a private-key block, an AWS access key, a GitHub or Slack token, or an `sk-` key with at least 20 following characters. Folder writes check every UTF-8 file; config writes check the manifest and text resources. The warning names only the path and line number, never the matched text. The write still saves.

## Interactive editing and field ownership

Agent `name` is the stable technical identifier used by config references and
agent selection. Use `displayName` for the user-facing name and an optional
localized `description` for the short explanation beneath it in the agent
selector. `displayName` and `description` accept a plain string or an `en`/`de`
map. Keep `welcomeMessage` and `welcomeSubtitle` for the conversation's empty
state.

Two boolean release-config settings decide what the chat shows of its agents.
`ui.showAgentName` is `true` by default and puts the selected agent's name
beside its icon on the start page; with `false` the start page shows the icon
alone. In a conversation the chat always shows the icon alone, which opens the
selector when the pointer is on it. `ui.showAgentDescriptions` is `true` by
default and lists each description in the selector; with `false`, or for an
agent without a description, the selector shows only the display name.

The **Agents** page, the row under New chat in the main rail, shows every agent
a person may use in the open workspace as a card: the agent mark, the display
name, the description in two lines at most, and **Start chat**. Start chat
opens a new conversation with that agent selected, where its starter prompts
wait. The card always shows the description, whatever
`ui.showAgentDescriptions` says, and it marks the workspace's default agent. A
person who may read agents in Studio also finds **Edit in Studio** on each card.
A person who may create one finds **New agent** in the page head, when
`allowAgentCreation` is on and the person holds the right to write one: it opens
the dialog that names the agent on the page itself, and **Continue** leads to the
new agent's page in Studio, where it is written. Cancel stays on the page.

People with the `config_assets.write` permission, or with a grant in a Shared Workspace or on one asset, edit assets in [Studio](/configure/build/). The module `assetManagement` turns that on, and release config decides how much of an agent is interactively editable:

```yaml
modules:
  assetManagement:
    enabled: true

administration:
  agentConfiguration:
    editableAgentFields:
      - displayName
      - description
      - welcomeMessage
      - welcomeSubtitle
      - instructions
```

Fields outside `editableAgentFields` are owned by the CLI workflow: the UI shows them read-only and the server rejects interactive writes that change them. `catalyst config push` requires the separate `config_assets.release` permission and may change everything.

Six agent fields are not governed by `editableAgentFields`: `modelBindingId`, `reasoningEffort`, `fastMode`, `useModelFallback`, `userSelectableModelBindingIds`, and `modelReasoningEfforts`. They are editable exactly when the caller holds `agent_models.manage`, and read-only otherwise. Listing `modelBindingId` or `reasoningEffort` in `editableAgentFields` is still accepted but has no effect.

One exception: a user who may write an agent a workspace owns picks its models among the bindings the workspace allows without holding `agent_models.manage`. That covers `modelBindingId`, `userSelectableModelBindingIds`, `reasoningEffort` and `modelReasoningEfforts`. The bindings a workspace allows are the list among its build limits, which an instance admin sets on All workspaces > Workspaces, or every binding of the instance where the workspace sets none. A binding that is not on the list is refused for every writer. An agent there that names a provider or no model is refused unless the writer holds `agent_models.manage`. `fastMode` and `useModelFallback` keep the rule above, and so does every field of an agent the instance owns.

With `administration.agentConfiguration.allowPersonalBuilding: true` (default `false`), every person builds agents and skills in their own Personal Workspace: they read, write, publish, use and delete the agents and skills it owns, and nothing else. The editing limits above bind them as everyone. Their agents never reach further than they do: a change that adds a tool of a Connection, an App, a Data Store, a Workflow, a Knowledge Base or a code tool is refused with `403` and the reason `tool_not_usable` unless the writer may use that asset themselves, a Knowledge Base the same way with `knowledge_base_not_usable`, and a model binding with `model_not_usable` unless an agent offered to them in their Personal Workspace already runs on it or they hold `agent_models.manage`. Such an agent hands no shared Connection's tool on: its person's own `connection.use` decides each call. Where it is offered, who may use it and its owner stay with whoever holds those rights on the instance.

`fastMode` (boolean, default `false`) runs the agent on the provider's priority tier, billed at the rate card's fast rates. It is valid only when the agent's model binding declares `supportsFastMode` in release config. The CLI writes `fastMode: true` to the agent YAML and omits the key when it is off.

`useModelFallback` (boolean, default `true`) lets a run switch to the fallback its model binding names in release config when that model is overloaded or cannot be reached (see [Fallback model](/configure/release-config/#fallback-model)). `useModelFallback: false` keeps the agent on its own model; the key is omitted while it is on.

### Models users may choose

`userSelectableModelBindingIds` (list of binding ids, default empty) names the models chat users may pick for this agent instead of its own:

```yaml
modelBindingId: primary
reasoningEffort: high
userSelectableModelBindingIds:
  - fast
modelReasoningEfforts:
  fast: low
```

- Every id must be a binding agents may use (`agentSelectable` not `false` in release config); anything else is a validation error when the list is saved or pushed. The binding-level `userSelectable` key has no effect. The agent's own `modelBindingId` is always available and need not be listed.
- Studio shows the models in the agent's **Model** section: **Default model** picks `modelBindingId`, and a tick per model under **Models people can choose in chat** fills this list. The default is always offered and has no tick of its own. Changing the default leaves the other ticks as they are, so tick the previous default to keep offering it.
- The composer shows a model picker with the agent's own model first, followed by the list. With an empty list there is no model to choose; the picker then appears only if the agent's own model offers a choice of reasoning effort, and to a person who may not write the agent only if the agent leaves that effort open (no `reasoningEffort`), see [what the model picker shows](/configure/release-config/#what-the-model-picker-shows). Switching the agent updates the options and falls back to the new agent's own model when it does not offer the current pick.
- The server rejects a run that requests a model the resolved agent does not offer.
- An id whose binding is later removed or set to `agentSelectable: false` is ignored instead of failing the agent. It stays in the stored config until the list is next changed.
- Reasoning effort is set per model. `reasoningEffort` is the effort of the agent's own model. `modelReasoningEfforts` maps a listed binding id to the effort for runs where a user picked that model; without an entry the binding's own default applies. The agent's `reasoningEffort` is never applied to a model the user picked instead. Every key must be in `userSelectableModelBindingIds`; anything else is a validation error.
- In Studio each model in use (the default and the ticked ones) has its own reasoning-effort select. When the default changes, each effort stays with its model.
- The CLI omits both keys from the agent YAML when they are empty.

Set `enabled: true`, leave `editableAgentFields` empty, and set all interactive mutation flags (including `allowSkillEditing`) to `false` for a readable, release-controlled Config tab. Agents, complete skill packages, and revision history remain inspectable while create, save, delete, default-change, and restore controls are hidden. Enabling skill editing later exposes the same atomic package through a root/reference editor; no storage migration is required.

Optimistic concurrency protects both surfaces, per asset: a save in Studio carries the revision the page loaded, and a save after somebody else's write of the same asset shows a notice that names who saved first and when, with "Load the newer version" and "Open history", instead of overwriting. A save of another asset never blocks it.

## Agent skill changes

Agents can propose small changes to their assigned skills through
`propose_skill_change`. Enable the policy in release config, enable the tool
in `tools`, and add it to the agent's `toolNames` alongside `read_skill`:

```yaml
administration:
  agentConfiguration:
    agentSkillChanges:
      enabled: true
      allowSkillCreation: true
```

Both switches default to `false`. Remove `propose_skill_change` from every agent's `toolNames` before setting `enabled` back to `false`. This policy is independent of interactive
skill editing and editable agent fields. Any user of an agent with the tool
can propose a change. Skills are shared by all users; proposals must never
include personal or customer-specific data.

A proposal stays pending until someone with `agent_skills.approve` approves it.
Admins and superadmins hold this permission by default; individual grants and
revocations also apply. Reviewers see whole paragraphs for replacements and
the added text for additions, as source text exactly as the agent will read it. Approval applies the operations to the current skill. A request becomes
superseded only when its operations no longer apply cleanly, or a proposed new
skill already exists. Independent changes to the same skill can both be approved. The original preview remains available in history.

Approval writes a skill revision with the approving user as actor and the
request ID and summary as provenance. Creating a skill adds it to the proposing
agent in the same atomic write. A proposal for a new skill may also carry its
supporting files, such as `references/checklist.md`, as `create_resource`
operations after `create_skill`. Proposals are limited to 20,000 characters per
operation text, 60,000 per root or resource, and 30 resources per skill.

The same permission allows reverting an approved request. Revert writes a new
revision restoring the previous content and records the reverting user. It is
blocked if the skill has newer revisions, and where a guardrail on
`asset.before_write` blocks the restored content; the request then stays
approved. Reverting a newly created skill
removes it and its agent reference together; other agents' references must be
removed first. Reverting retains the original approval and proposal history.

## The asset API

Every asset is read and written at one address, `/api/v1/assets/{kind}/{name}`, where `kind` is a registered kind such as `agent` or `skill`. Studio uses these operations, and so can a script or an outside editor. Each changing call is one Operation Run with its actor and outcome. A read is checked the same way and leaves a run only when it is refused or fails. The [API reference](/reference/api/) lists the fields.

| Operation                 | Address                                           | Right                |
| ------------------------- | ------------------------------------------------- | -------------------- |
| `assets.list`             | `GET /api/v1/assets/{kind}`                       | `<kind>.read`        |
| `assets.get`              | `GET /api/v1/assets/{kind}/{name}`                | `<kind>.read`        |
| `assets.put`              | `PUT /api/v1/assets/{kind}/{name}`                | `<kind>.write`       |
| `assets.delete`           | `POST /api/v1/assets/{kind}/{name}/delete`        | `<kind>.delete`      |
| `assets.revisions.list`   | `GET /api/v1/assets/{kind}/{name}/revisions`      | `<kind>.read`        |
| `assets.revert`           | `POST /api/v1/assets/{kind}/{name}/revert`        | `<kind>.write`       |
| `assets.validate`         | `POST /api/v1/assets/{kind}/validate`             | `<kind>.read`        |
| `assets.check_name`       | `POST /api/v1/assets/{kind}/check-name`           | `<kind>.write`       |
| `assets.publish`          | `POST /api/v1/assets/{kind}/{name}/publish`       | `<kind>.publish`     |
| `assets.discard_draft`    | `POST /api/v1/assets/{kind}/{name}/discard-draft` | `<kind>.write`       |
| `assets.sync`             | `POST /api/v1/assets/sync`                        | per item             |
| `assets.sync_check`       | `POST /api/v1/assets/sync/check`                  | per item             |
| `agents.draft.get`        | `GET /api/v1/agents/{name}/draft`                 | `agent.write`        |
| `agents.draft.discard`    | `POST /api/v1/agents/{name}/draft/discard`        | `agent.write`        |
| `skills.draft.get`        | `GET /api/v1/skills/{name}/draft`                 | `skill.write`        |
| `skills.draft.discard`    | `POST /api/v1/skills/{name}/draft/discard`        | `skill.write`        |
| `agents.give_tools`       | `POST /api/v1/agents/{name}/give-tools`           | `agent.write` and `agent.publish` |
| `platform.context.get`    | `GET /api/v1/context`                             | any signed-in caller |
| `platform.references.get` | `GET /api/v1/context/references`                  | a right on any kind  |
| `platform.capabilities.get` | `GET /api/v1/context/capabilities`            | a right on any kind  |

The right is decided for the one asset: an instance right, a grant in the workspace that owns it, or a grant on the asset. `assets.list` answers only the assets the caller may read, as summaries without content, in the order of their names. It filters by `prefix` (the start of a name, such as `tax-`) and by `text` (a part of the name, in any case), and pages with `limit` and `cursor`. It is built for up to 10,000 assets of a kind.

`assets.check_name` asks, before a fresh create (`expectedRevision: null`), whether a new asset could take a `name` in the owner `workspaceId` names, or the instance's own: it answers `available: true`, or `available: false` with `reason` `name_invalid` (creation's shared name validation, whose reason `message` states) or `name_taken`. It writes nothing and requires the kind's write right on the requested name; without it the caller gets 403. Names are unique per instance and kind, so a fresh create already reveals whether a name is occupied. The check's taken answer repeats only the submitted kind and name, using the generic refusal of a non-reader's create. It reveals no title, owner, workspace, revision or deleted state: active and deleted assets reserve their names and give identical answers to a non-reader. Reusing a deleted name requires its deletion revision, rather than a fresh create. The forms of Studio ask the check while the address is typed.

A write names the revision it was made against, for every asset it writes. `assets.put` with a number in `expectedRevision` replaces the asset at that revision; with `null` it creates the asset and is refused when the name is taken. `assets.delete` and `assets.revert` take a number. A write that leaves `expectedRevision` out is answered `428 PRECONDITION_REQUIRED` with `details.assets`, the assets it named no revision for, and changes nothing: no call overwrites what it did not read.

When the asset stands at another revision the call answers `412 REVISION_CONFLICT` and changes nothing; read the asset again and repeat the call. `details.conflicts` holds one entry per stale asset with its `kind` and `name`. A caller who may read the asset's history, the right `assets.revisions.list` asks, is also told `currentRevision` (`null` where the name was never stored), `deleted: true` where that revision is the delete of the asset, and `changedBy` and `changedAt` of that revision. Everyone else is told the name they sent and nothing more.

A write is refused for the first of these that applies, in this order: a right the caller lacks, on the asset and beside it (the right to manage model settings, the right on the instance for a change of its default agent); then the missing `expectedRevision` with `428`; then the stale revision with `412`. A caller without a right is told that and nothing of the revision.

A caller who may write or delete an asset and may not read it is told nothing the instance holds of it. A delete of an asset that is not there, of one that is deleted and of one at another revision are answered the same `412` with the name alone, where a reader is answered `404` for the first two. A name that another owner holds, such as a workspace, is answered that `412` too, where a reader of that asset is answered `422` with `details.reason` `invalid_scope`. That a stored asset takes no write at all (`read_only_origin`) is told only against the revision the asset is at. One thing cannot be kept back, since a name is unique on the instance: a create with `expectedRevision: null` of a name that is taken is refused with the name alone, so its caller learns that the name is used, and not by whom, at which revision, or whether it is active or deleted. An App's id is answered `409` `app_id_taken` in the same case.

The revision a write answers is the one that write was given, not what the asset is at when the answer is built. A write that was committed is answered as made even when its audit row could not be written: the failure is logged with the correlation id.

A deleted asset keeps its name, its history and the revision of its delete. `null` creates only a name that was never stored: creating a deleted asset again names the revision of its delete, which the conflict tells to who may read it. An App is the exception: deleting it removes it with its files, and its name is free again. A skill that an agent lists, in its live revision or its pending draft, is not deleted: the call answers `409 CONFLICT` with `details.reason` `skill_in_use` and the agents in `details.agents`. Publisher in a workspace deletes the skills the workspace owns; a key issued before its person became Publisher does not name `skill.delete`, and `catalyst login` issues one that does. The four writing operations answer the new `revision`, the configuration `version` and a list `warnings`, which is empty today.

`assets.sync` applies up to 200 puts and deletes to the assets one Shared Workspace owns, named by its id in `workspaceId`. Only a release, below, leaves it out. Each item is checked like the single call: the right on that asset, its revision, its content. An item may also carry `expectedAssetId`, the id of the asset its revision was read from; where the instance holds another asset under the name the batch is refused with `409 CONFLICT` and `details.reason` `asset_replaced`. Each applied item answers the `id` and the `revision` it wrote. One put item holds at most 2 MiB as JSON (`ASSET_SYNC_ITEM_MAX_BYTES`). Every item carries `expectedRevision` as the single call does, and the answers are the same two: `428` with `details.assets` when an item names none, `412` with `details.conflicts` when an item is stale. The rights are decided first, those beside the right on the item included, so a caller without a right learns nothing of a revision. The whole set is validated against what the transaction's lock protects: a write that another write made invalid between its check and its commit is refused. An asset the batch does not name is not read for its revision and never refuses the batch. The batch is applied completely or not at all, in one transaction: an agent may name a skill the same batch creates. A kind with a draft and a published revision has its draft moved by a put; the published revision and the version of the asset set stay. A skill's put by someone who may not publish it files a request beside the batch, in the same transaction, and answers its `approvalRequestId`. An App is refused as an item, since its files are built per write. Each put is also asked its kind's own write check, as the single put is: a tool whose input schema cannot be used and a workspace guardrail whose filter reaches beyond the workspace refuse the batch. That check reads the assets as stored, so a guardrail that names an agent the same batch creates is written after that batch. When any item is refused the answer carries `details.items` with one entry per item, `refused` with its error or `not_applied`, and nothing is written. The error of an item refused by its kind's write check carries that check's `reason`. The right on every item is decided before the instance's policy is asked, and a policy setting narrowed to a kind or a workspace applies to a batch that names an asset of that kind or in that workspace.

A holder of `config_assets.release` whose key carries the scope `config_assets:release` may send a batch without `workspaceId`. That batch is a release, which is what `catalyst config push` sends: it may name any agent or skill of the instance, holds up to 2,000 items, may carry `defaultAgentName` and `expectedDefaultAgentName`, is not bound by `editableAgentFields` or the right for model settings, and is checked against the whole stored set instead of what its key may read. A delete of an asset that is not there is answered `absent` and refuses nothing, unless the asset was created meanwhile. Every batch answers `hiddenAgentNames` for agents it wrote that no workspace offers.

An agent that exists is written as its draft by `assets.put`, `assets.revert` and every `assets.sync` item, a release included. Such a write names `expectedRevision`, the live revision, and `expectedDraftRevision`, the draft revision it read or `null` where it read none. A draft at another revision is refused with `412 REVISION_CONFLICT` and `details.reason` `draft_changed`, with the `kind` and `name` of the agent, `currentDraftRevision` and, while a draft is there, its `author` and `changedAt`. The applied write answers `draftRevision` and `publishedRevision`, the live revision, which it leaves as it was, and so does the configuration `version`. `assets.list` and `assets.get` of an agent carry `agentDraft` with the pending draft's `revision`, `baseRevision`, `author` and `updatedAt` for holders of `agent.write` and for a release key. An `author` holds `userId` and, while the account exists, its `displayLabel`; `conversationId` where the Build Agent wrote the draft; and `release: true` for a release sync. `assets.publish` of an agent names the draft revision in `revision` and answers `draftRevision`, `publishedRevision` and `replacedRevision`. A service principal is refused, since it holds no publish right.

`assets.sync_check` takes the body of a sync, runs every check of it and writes nothing. It answers `{ "valid": true }` or the refusal the sync would answer.

A request body over one megabyte is answered `400` with `details.reason` `body_too_large`. `assets.sync` and `assets.sync_check` take up to 20 MiB (`ASSET_SYNC_BODY_MAX_BYTES`).

A definition is checked against what its caller may read. A reference to an asset the caller may not read, such as a skill of another workspace, is answered like a reference to an asset that does not exist, by `assets.validate` and by a write. A reference an asset already carries is kept when somebody edits it who may not read its target. A name with a NUL byte is refused with `422`.

The writing operations and `assets.sync` belong to the module `assetManagement` and follow the same rules as edits in Studio: `editableAgentFields`, the build limits of the workspace, and the rights for the default agent and for model settings. Only a release, as described above, is exempt, so `catalyst config push` also works where interactive editing is narrowed or off.

`platform.context.get` tells a caller where it is: the instance, its release, the asset kinds with their rights, and the workspaces in which the caller may do something. It answers a person and a service principal. An action is named only when the credential's scopes allow it: `config_assets:read` for reading, `config_assets:write` for writing and deleting.

A new agent starts in the workspace it is made in. `assets.put` takes `availableIn`: `{ "workspaceId": "…" }`, a Shared Workspace the caller is a member of, or `"all"`, which needs the right to write agents on the whole instance. A call of an agent in a conversation is made in that conversation's workspace without naming it. A new agent made in no Shared Workspace is hidden everywhere, and the answer carries the warning `agent_hidden`. `assets.sync` without the release right is made in no workspace, so the agents it creates start hidden and its answer names them in `hiddenAgentNames`. A write of an agent that exists refuses `availableIn`: its availability is set with `assets.set_availability`.

`assets.list` and `assets.get` mark the instance's default agent with `isDefault: true` and leave the field out on every other asset. `assets.get` of an agent also carries its `availability`, the workspaces it is offered in, when one is stored.

`assets.set_default` (`POST /api/v1/assets/{kind}/default` with `{ "name": "…" }`) makes one asset the instance's default of its kind, and `assets.set_availability` (`PUT /api/v1/assets/{kind}/{name}/availability`) sets the workspaces one asset is offered in. Only the agent kind takes either today. Both are Operation Runs of the module `assetManagement`, and both need the right to write the kind on the whole instance: a grant in a workspace or on one asset does not answer it, and a deny on the named asset refuses. The default also needs `allowDefaultAgentChange`. A changed availability moves the version of the asset set, and the next run that starts reads it. Either call may name what it was decided against: `expectedAssetId`, the id of the asset as it was read, and for the availability `expectedAvailability`, the availability as it was read or `null` for none. Where the instance holds something else by then, the call answers `409` and writes nothing, which matters for a call that waited for an approval. Without the fields the call replaces what is stored. Its `mode` is `all`, `selected` with the Shared Workspaces in `collaborationWorkspaceIds`, or `all_except`: every Shared Workspace, those made later included, except the ones in `collaborationWorkspaceIds`. `personalWorkspaces` says whether Personal Workspaces offer the asset with `selected` and `all_except`; none is excluded one by one. The CLI sets it with `catalyst <kind> set-availability <name> --mode all_except [--personal] --except <workspace-id>`. A change that leaves a workspace without its default agent is refused with `VALIDATION_FAILED` and the reason `workspace_default_agent` or `instance_default_agent`, whichever mode it uses.

`platform.references.get` answers what a definition may refer to on this instance: the model providers and bindings, the reasoning efforts, the enabled tools, and the tools whose module is off. It answers a caller who holds at least one right on an asset kind, on the instance, in a workspace or on one asset, with a credential that carries `config_assets:read` and the scope of that right. It writes no Operation Run, so an editor may read it each time it opens a definition.

`platform.capabilities.get` answers Studio's Capabilities page under the same right: what agents can be given, one package per module, with the general skills and tools first and the instance's own tools last. Each package names its tools, its skills and the agents that use them, among the agents the caller may read. A module that is off is listed only to a caller with `users.manage`. The package of the own tools lists the tools a release brings; the page adds the [tools added without a release](#tools-as-assets) from the assets, and an agent that calls one counts among the package's agents.

### Apps: a draft and a published revision

An App is the asset kind `app`, on an instance with the module `apps` on. Two things set it apart from an agent or a skill, and the kind list of `platform.context.get` reports both: its `lifecycle` is `draft_published`, and its `representation` is `files`.

A write moves the draft and nothing else. The revision the members of the App's workspace are served is the published one, and only `assets.publish` moves it. `assets.list` and `assets.get` answer `draftRevision` and `publishedRevision`; the second is absent before the first publish. `assets.publish` names the revision number to publish. Publishing an earlier number is the way back, so `assets.revert` answers `use_publish` for such a kind. `assets.discard_draft` moves the draft back to the published revision. The discarded revision keeps its number and can still be published, and the next write takes the highest number plus one. A draft write leaves the configuration `version` as it is.

`assets.put` for an App carries `files`, the whole source set of the App with its `app.yaml`, and no `config`: `[{ "path": "index.html", "text": "..." }, { "path": "logo.png", "base64": "..." }]`. One call carries at most 8 MiB of decoded files (`ASSET_PUT_FILES_MAX_BYTES`). The instance builds the files as it builds a Page and waits up to 60 seconds. A set that does not build answers `422` with `details.issues`, each with its file and line. A build that did not end in time answers `504 TIMEOUT` with `build_timeout`; nothing was written, and the `Idempotency-Key` of that call is used up, so send the write again under a new key. In both cases the draft is the revision it was. The answer of a write names `fileSetId` and, for every source file, `path`, `sha256` and `bytes`. The Operation Run keeps those and never the contents. Without `expectedRevision` the call creates the App in the workspace named by `workspaceId`; an App belongs to one workspace, and a write without one answers `scope_unavailable`. `assets.sync` takes no App. Where a policy holds `assets.put` for an approval, a write whose input is above 256 KiB (`HELD_OPERATION_INPUT_MAX_BYTES`) cannot be held: it answers `422` with the reason `input_too_large_to_hold` before a file is stored or built. `assets.publish` answers `422` with `revision_files_removed` for a revision whose built files are not stored, and the published revision stays the one it was.

`assets.get` reads one revision of an App: `revision` is `draft` (the default), `published` or a revision number, and `contentRevision` in the answer names the revision that is shown, while `revision` stays the number of the draft that a write names. With `files=true` the answer carries the source files of that revision in the order of their paths, each with `path`, `contentType`, `sha256`, `bytes` and its content as `text` where the bytes are UTF-8 text and as `base64` otherwise, so the files of an answer can be put again as they are. One answer carries at most 8 MiB of files (`ASSET_GET_FILES_MAX_BYTES`); for a larger set it carries the index without contents and `filesOmitted: true`. The published revision needs `app.read`; the draft and a numbered revision need `app.write` or `app.publish`. A read that names no revision answers the draft to whoever may read it. Everybody else who holds `app.read` or `app.use` is answered the published view: the published revision's config, `revision`, `contentRevision` and `publishedRevision` all naming that revision, and no `draftRevision`. `assets.list` shows a holder of `app.use` alone the same view of every published App, with the title it was published under, and no App that has only a draft. Through `app.use` no files are read. `assets.revisions.list` holds every draft and needs `app.write` or `app.publish`. `published` before the first publish answers `404` with `not_published`, an unknown number `revision_unknown`, and a revision whose files are not stored `revision_files_removed`. For a kind without files `files=true` answers `422` with `no_files`, and any `revision` but `draft` answers `no_draft`.

`apps.create_from_page` (`POST /api/v1/apps`) saves the newest revision of a Page as an App with a draft. It copies the files, so the App stays when the conversation of the Page is deleted. The source files become the first commit of the App's git repository, and the audit event `app.created` names the asset, the revision and the commit. The commit is made by the workspace command worker with the git of the runner image: on a runner image older than the release the call is refused with `409` and `details.reason` `runner_image_outdated`, and without a worker with `commit_unavailable`. The revision records the Page as its `origin`: `{ "kind": "page", "conversationId", "pageId", "fileSetNumber" }`. The Page an App is updated from is the one its newest revision with such an origin names.

`apps.update_from_page` (`POST /api/v1/apps/{app}/update-from-page`) writes the newest revision of that Page as the next draft revision of the App. It needs `app.write` on the App and read access to the Page, and it names `expectedRevision`, the draft revision the caller last read. Nothing is published, and the App keeps its title. The update is the next commit of the App's repository, made as the commit of a save is and refused as one is. An App that is updated from another Page or from none answers `409` with `details.reason: "app_not_from_page"`; that includes every App saved before a release with this operation. With `"link": true` such an App is written too and is this Page's from then on; the audit event `config_asset.updated` of that write carries `pageLinked: true`. A draft that moved since answers `412 REVISION_CONFLICT`, and a call with the new number replaces it.

`apps.rename` (`POST /api/v1/apps/{app}/rename`) gives an App the name people read, with `title` and `workspaceId`. It needs `app.write` on the App, the right that edits it, and changes no revision: the name stands at once over the title of the draft and of what is published, and the id stays. A name a person gave by renaming is kept by every later write, from a Page, with `assets.put` or by an agent's `app.save`; the manifest's `name` does not replace it. The audit event `app.renamed` names the App, not the name. In the interface, Rename is in the "…" menu of an App's card and of its page.

`apps.get_from_page` (`GET /api/v1/conversations/{conversationId}/pages/{pageId}/app`) answers the App of a Page, or `null`: among the Apps updated from the Page that the caller may write, the one the caller wrote from it last, and otherwise the one created first. `draftFromPage` is `false` where the draft was last written another way than from this Page. With `?app=<id>` the answer also carries `candidate`: that App where the caller may write it, with `page` saying whether it is updated from `none`, `this` Page, an `other_page` of the conversation or one of an `other_conversation`; `null` otherwise. In the interface the header of a Page with an App offers Open app and Save to draft in place of Save as app, and Save as app under the id of an App the reader may write offers to save the Page to that App's draft.

With the module `apps` on, every conversation offers its agent `workspace.open`, `app.save` and the file tools an App's folder is written with (`workspace.write_file`, and `workspace.edit_file` and `workspace.read_file` where the release enables them), whatever the agent's `toolNames` list; without `workspace.write_file` in the release none of them is offered. The preview beside the chat opens when the first open starts, as what builds. `workspace.open` shows what it built and makes no App. Where the conversation is about an App, opening the App's folder also writes the App's next draft revision, and the answer's `draft` says so or why not. Where a policy setting asks for a confirmation or an approval of the save, the open writes nothing and the agent asks with `app.save`. `app.save` is the agent's Save as app and asks the person nothing: its first call saves the revision the preview shows of the path it names as an App of the conversation's workspace, with an id made from the name it is given and `app.created` as above, and makes the App what the conversation is about. It is refused in a conversation shared with its workspace, as an open is. From then on each `app.save` of that path in the conversation writes the next draft revision of the App, as `apps.update_from_page` does; its answer carries `saved: true`, `created: false`, the revision and the `warnings` of guardrails that warn about the draft, or `saved: false` with the reason where the draft was written another way since, another folder was put into the App, the person may not write it, a guardrail blocked it or asked for an approval, which this save cannot wait for (the person's Save to draft in the preview can), or the write failed. What an administrator sets on `assets.put` for an App holds for `app.save`, as it does for `platform.assets.put`; a setting on `apps.create_from_page` holds for its first call, and one on `apps.update_from_page` for each later one.

The former names `page.save` and `page.save_as_app` still start: a release config or a stored agent that names one logs a warning at startup with the name that replaced it, and a write of an agent that names one is accepted. Neither is offered to a model. A stored conversation with calls of the former names still shows them. A later release refuses the former names.

`apps.preview` (`POST /api/v1/apps/{app}/preview`) answers the address a frame loads, for the mode `published` or `draft`, and `interfacePath`, the path of the App in the interface. `assets.delete` removes an App with its revisions and its files; its Operation Runs and audit events stay.

The address `apps.preview` answers is the credential of the frame it is loaded in: the sandboxed frame has no origin and cannot send the session, so whoever holds the address is served its files. The address names the person it was made for and one file set, is valid for one hour, and that person's right is asked again at most every 30 seconds. A picture of the App's preview ends every address that person held of the App at once, because the picture may show one; the preview loads again on a new address. A browser keeps a file no longer than the address is valid. Treat the address as a secret of that person and do not pass it on; share the App by its path in the interface (`interfacePath`).

| Right                                 | Who holds it                        | What it allows                                                                                                                   |
| ------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `app.read`, `app.write`, `app.delete` | admin, superadmin                   | Read, write and delete Apps. A writer is shown the draft.                                                                        |
| `app.publish`                         | admin, superadmin                   | Move the published revision. A credential needs the scope `config_assets:publish`, which `config_assets:write` does not include. |
| `app.use`                             | every member of the App's workspace | Open the published revision, and see it in `assets.list` and `assets.get`. A member is never shown a draft.                      |

## Guardrails as assets

A guardrail is a check bound to a before-event, with the outcome of a hit, as in [release config](/configure/release-config/#guardrails). Beside the floor of release config, guardrails are written as assets of the kind `guardrail`. A working copy keeps one as `guardrails/<name>/guardrail.yaml`, with the instruction of a `model_judge` check in `check.md` beside it:

```yaml
# guardrails/no-iban/guardrail.yaml
name: no-iban
displayName: No IBAN in skills
on: asset.before_write
filter:
  kind: skill
check:
  kind: pattern
  pattern: "(?i)\\bDE\\d{2}(?:\\s?\\d{4}){4}\\s?\\d{2}\\b"
  reason: Skills hold no bank account.
outcome: block
```

A guardrail belongs to the instance or to one Collaboration Workspace (`--workspace <id>` on `catalyst guardrail put`). A write makes a draft, which checks nothing. `catalyst guardrail test <name> --text <content>` (or `--from <file>`, `--asset skill:<name>`) answers what the draft would say, and `catalyst guardrail dry-run <name>` counts what it would have blocked, asked an approval for or warned on in the last 14 days, by actions and by people, never naming anyone. A dry run checks again the writes and publishes of assets of that period, a `model_judge` at most the newest 200; calls of operations and requests for an approval are counted and not checked, since their content is not kept. Neither keeps a hit. Testing needs `guardrail.write`, and a judge's model usage counts for the guardrail's scope: a workspace guardrail's for its workspace.

`catalyst guardrail publish <name> --revision <n>` shows the dry run first. A first publish that would have blocked anything goes ahead only with `--confirm <n>` naming that number; publish a draft with the outcome `warn` first to watch it. Publishing takes `guardrail.publish` at the guardrail's scope. Administrators hold it at instance scope; an administrator grants it for one Shared Workspace (`permissions.grant`, scope `workspace`) to let someone set that workspace's rules. No workspace right carries it. `catalyst guardrail unpublish <name>` stops a guardrail; its draft stays. Publish and unpublish are audited as `guardrail.published` and `guardrail.unpublished` with the guardrail, the revision, its scope and who.

A workspace guardrail answers the events of its workspace, and those of a call an agent or an App makes from another workspace on something its workspace owns. Its filter may narrow them, by `kind`, `operation`, `origin`, `agent` and `workspace`, and a filter that names another workspace, an agent the workspace does not offer or an operation of an asset another workspace owns is refused at save. Every guardrail that applies runs, from the floor, the instance, the event's workspace and the workspace that owns what such a call touches, and the strictest answer wins. Guardrail assets never run on writes, publishes or deletes of guardrails, nor on their tests; only the floor does, so no published guardrail can stop the change of guardrails.

## Tools as assets

A tool an agent calls needs no release. It is an asset of the kind `tool`, written and published with the CLI. A tool of type `result` holds no code and hands the agent's finished result to the panel beside the chat. A tool of type `code` runs a handler of its own in a sandbox (see [Code tools](#code-tools)). Nothing uploaded runs on the host.

```yaml
# submit_review.tool.yaml
name: submit_review
type: result
title: { en: Submit review, de: Prüfung abgeben }
summary: { en: Hands the finished review to the panel. }
description: Call when the review is finished, with the verdict and every finding.
input:
  type: object
  properties:
    verdict: { type: string, enum: [complete, incomplete] }
    findings: { type: array, items: { type: string } }
  required: [verdict]
  additionalProperties: false
result:
  kind: review.document_check   # the display kind the panel draws it with
  title: Review
  reply: The review is in the panel.
```

```sh
catalyst tool put submit_review --from submit_review.tool.yaml --if-revision new
catalyst tool publish submit_review --revision 1
```

A published tool is the operation `tool.<name>.call`, which an agent lists in `toolNames`. The call checks the agent's input against `input` and refuses a mismatch with the schema's issues, writes it as the conversation's structured result of `result.kind` under `result.key` (the tool's name by default), and answers the agent with `result.reply` ("Done." by default). It reaches nothing outside the conversation. Its effect is `changing` with the default policy `allow`, so an admin can set it to `confirm` or `deny` like any operation. Only agents call it; it needs no right of its own. In an agent's Try conversation it runs for real, since it writes only that conversation.

A write checks that `input` describes an object, is at most 32 KiB and compiles in the platform's schema checker. A draft reaches no agent until a holder of `tool.publish` publishes it; a call that waited for a confirmation fails when the tool was published again in between. An agent can name only a tool that exists, and a tool an agent names cannot be deleted. The rights are `tool.read`, `tool.write`, `tool.publish`, `tool.approve` and `tool.delete`, on the instance or one workspace; Studio lists tools on **Capabilities** ("Fähigkeiten"), in the group **Own tools** ("Eigene Werkzeuge").

The panel draws the result with the release's widget for the display kind, and otherwise with the generic view. Widgets and connector types stay in a release.

### Code tools

A tool of type `code` holds a handler in Python or JavaScript among its files. A call runs it in the sandbox of Workflow `code` steps, on the workspace command worker: a container with no network, a read-only root, no capabilities, an empty environment and the limits of a code step (`workflows.codeSteps`). The handler has the runner image's `python3` or `node`, their standard libraries and the image's own packages. It reaches an outside system only through the Connection operations the tool declares (see [Calling a Connection](#calling-a-connection)).

```yaml
name: sum_figures
type: code
title: { en: Sum figures, de: Zahlen summieren }
description: Call with the figures to add; answers their total.
input:
  type: object
  properties: { numbers: { type: array, items: { type: number } } }
  required: [numbers]
runtime: python          # or node
entry: main.py           # the handler: one of files, ending in .py, or .js or .mjs for node
timeoutSeconds: 30       # default 30, at most 120
files:
  - path: main.py
    content: |
      import json, sys
      numbers = json.load(sys.stdin)["numbers"]
      print(json.dumps({"output": {"total": sum(numbers)},
                        "display": {"type": "data", "kind": "figures.total",
                                    "title": "Total", "data": {"total": sum(numbers)}}}))
```

The handler reads the agent's input as JSON on its input stream or from the file `$WORKFLOW_INPUT_FILE`, as a code step does. It answers one JSON object on its output stream, or in the file `$WORKFLOW_OUTPUT_FILE` when it prints anything else; what it writes to its error stream is its log. The answer is `{ "output": <JSON for the model>, "display"?: ... }`, and the display is one of:

- `{ "type": "data", "kind": "...", "title": "...", "data": { ... } }`: the conversation's structured result under the tool's name, drawn by the release's widget for the kind or by the generic view.
- `{ "type": "html", "title": "...", "html": "..." }`: the tool's own HTML in the sandboxed frame `show_view` uses. A personal conversation shows it without scripts.

`output` is at most 64 KiB as JSON, HTML at most 200,000 characters, and the whole answer at most 512 KiB. A handler that ends with an error, answers no such object, or does not end within `timeoutSeconds` fails the call: the last ends as `timed_out`, and so does a call that the agent's own tool deadline ends first. `timeoutSeconds` counts from the moment a worker starts the handler's container, not while the call waits for one; a call that waits 30 seconds, or until the agent's tool deadline, without a container fails with the reason `queued`, and nothing of it ran. Each command worker runs two code tool calls at a time. A slot that frees goes first to a waiting call of a chat or Workflow run that has none running; a call of a chat, with its subagents, or of a Workflow run that already has one running gets a slot only where no other call waits. A handler that ends with an error hands the model the end of its error stream; the call's Operation Run keeps only the reason. A tool holds at most 32 files, each at most 1 MiB and 1 MiB together; a write whose files do not hold `entry` is refused. A call that no worker takes fails with a message the agent can pass on.

#### Calling a Connection

A code tool lists in `connections` the Connection operations its handler may call, at most 32. A write that names an operation that does not exist is refused.

```yaml
connections:
  - connection.crm.find_contact
files:
  - path: main.py
    content: |
      import json, sys
      from catalyst_tool import connection
      email = json.load(sys.stdin)["email"]
      contact = connection("crm").call("find_contact", {"email": email})
      print(json.dumps({"output": contact}))
```

In Node the handler imports `{ connection }` from `"catalyst-tool"` and awaits `connection("crm").call(...)`. The call goes out of the sandbox as a request to the platform, which makes it as the tool's caller: with that person's rights, so it needs `connection.use` on the Connection, from the tool's call, and as an Operation Run of its own that the audit records without its input or output. The Connection's credential never enters the sandbox. In a draft agent's Try, the calls reach the Connection's test credential, as a Try call of the operation does.

The policy of the declared operations is asked once, on the tool's call, before the handler starts: the strictest of them is the call's floor, so a `confirm` asks the person to confirm the tool's call and a `deny` refuses it. An `approval` asked of a personal Connection's operation refuses the tool's call, as such a call is refused outside a tool. Nothing inside the handler waits for a person: a call the policy asks more of than it asked when the tool's call was admitted or as the handler started, because a floor rose meanwhile, a setting changed or a guardrail asks about its input, is refused with `connection_call_waits`. A call the handler makes that the tool does not declare is refused with `connection_not_declared`, and any refused or failed call raises `ConnectionCallError` with its `code`. One call of the tool makes at most 50 requests, each at most 256 KiB, and an answer is at most 1 MiB.

#### A tool's folder

The definition above is what the instance stores. Written by hand, it is a folder the CLI reads: `tool.yaml` beside a handler, `main.py` with one `@tool` function, or `index.ts` that exports one `defineTool`. The CLI reads the input schema and the description from the handler itself, on your computer, and the instance never runs the code to learn them.

```yaml
# find_contact/tool.yaml
title: Find contact
summary: Looks up a contact in the CRM
icon: users
connections: [crm.find_contact]   # connection.crm.find_contact
timeout: 20                       # seconds, timeoutSeconds
```

```python
# find_contact/main.py
from typing import Literal, Optional
from catalyst_tools import tool


@tool
def find_contact(ctx, email: str, kind: Literal["person", "company"] = "person",
                 limit: Optional[int] = None):
    """Finds a contact in the CRM by e-mail address.

    Args:
        email: The contact's address.
        kind: Which contacts to look at.
    """
    contact = ctx.connection("crm").call("find_contact", {"email": email, "kind": kind})
    ctx.display.data("crm.contact", contact, "Contact")
    return contact
```

`@tool` takes the tool's input from the function's parameters after `ctx`: their type hints give the schema (`str`, `int`, `float`, `bool`, `Literal`, `list`, `set`, `Optional`, an `Enum`, a `TypedDict` or a dataclass), a default makes a parameter optional, and the docstring gives the description and, under `Args:`, each parameter's. The function's name is the tool's, unless `tool.yaml` or `@tool(name=...)` names it. `catalyst_tools` is the platform's module, standard library only, beside the handler in the sandbox and in the CLI's local run.

```ts
// sum_figures/index.ts
import { z } from "zod";
import { defineTool } from "@work-shape/catalyst-tool-sdk/code";

export default defineTool({
  name: "sum_figures",
  title: "Sum figures",
  description: "Call with the figures to add; answers their total.",
  inputSchema: z.object({ numbers: z.array(z.number()).describe("The figures") }),
  async execute({ numbers }, ctx) {
    const total = numbers.reduce((sum, n) => sum + n, 0);
    ctx.display.html(`<b>${total}</b>`, "Total");
    return { total };
  }
});
```

A TypeScript tool installs `@work-shape/catalyst-tool-sdk` and `zod` in its folder. Its input schema is the Zod schema's JSON Schema, as for a tool of a release. `ctx` is the same in both languages: `ctx.connection(name).call(operation, input)` calls a declared Connection operation, `ctx.display.data(kind, data, title)` and `ctx.display.html(html, title)` set the display, the last one winning, and `ctx.log(...)` writes to the log. What the function returns is the `output`; a refused Connection call raises `ConnectionCallError`. In `tool.yaml`, `name`, `title`, `summary`, `icon`, `description`, `connections` and `timeout` are read; the handler's own name, title and description win over the file's.

```sh
catalyst tool run find_contact --input '{"email":"ada@example.com"}'
catalyst tool put find_contact
catalyst tool publish find_contact --revision 3
```

`put` and `run` execute the tool's code on your computer as you, outside any sandbox: `put` loads the handler to read its schema and description, and `run` runs it. Run them only on a tool whose code you trust.

`catalyst tool run <folder>` runs the handler with your `python3` or the CLI's Node, under the sandbox's bounds, and prints its `output` (`--json` prints the whole answer and `simulatedCalls`). It checks `--input` against the tool's input schema first, and the handler's answer, its requests and their answers against the sandbox's limits. A display is written to a page whose path the command prints, to open in a browser: an HTML display runs there in a frame without an origin that reaches no host, as in the chat, and a data display shows its kind and data, since its widget lives in the instance. The run's input, answer and bundle are removed when it ends. A Connection call goes to the instance with your key, as a call of a draft: to the Connection's test credential where it has one, live for a reading operation without one, and simulated for a changing one without one, which changes nothing and answers the operation's simulated output or `null`; each simulated call is named on stderr. An operation that cannot be called now is refused, not simulated. It is the operation's own call, so it needs the operation exposed to outside clients and a key that names `connection.use` on the Connection; a call the tool does not declare is refused before it leaves your computer. The run stops after the tool's timeout. Your key never enters the handler's environment.

`catalyst tool put <folder>` writes the tool as its next draft: a Python tool sends its folder's files, without `tool.yaml`, hidden files and caches; a TypeScript tool is bundled with its imports into one ES module, `tool.mjs`, which is why a tool's files may hold up to 1 MiB. It replaces the revision it reads before writing; `--if-revision <n|new>` names the one you read instead. `catalyst tool publish` makes the draft callable, and `list`, `show`, `history` and `delete` work as for any asset.

## Permissions

| Permission              | Grants                                                                       | Default roles              |
| ----------------------- | ---------------------------------------------------------------------------- | -------------------------- |
| `config_assets.read`    | View assets and revisions                                                    | admin, superadmin          |
| `config_assets.write`   | Interactive edits within `editableAgentFields`, skill editing, default agent | admin, superadmin          |
| `config_assets.release` | Release synchronization via `catalyst config push`                           | none (service tokens only) |
| `agent_models.manage`   | Interactive changes to an agent's model settings and user-selectable models  | superadmin                 |

Effective permissions resolve from role defaults plus the rights given to one person or service principal on the Users and API access pages, such as `config_assets.write`, or taken away, such as `!config_assets.write`. They are stored as instance-wide grant rows, one per action the key stands for: `config_assets.write` is `agent.write`, `agent.delete`, `skill.write` and `skill.delete`.

Beside these, an administrator can allow or deny one user read, write or delete on agents or skills in a Shared Workspace or on one asset, through the operations under `/api/v1/instance/access`. A deny on an asset belongs to its name: it stays until it is revoked, also when the asset is deleted and created again, and the grant list keeps showing it. Allow rows on an asset are removed when the asset is deleted.
