---
title: The Workflow file
description: What workflow.yaml holds, every step type with its fields, mappings, datasets and code step files, with complete examples.
---

A Workflow is a folder with a `workflow.yaml` and, where it has code steps, their scripts. This page says what the file may hold. Most people never write one: they [change a Workflow with the agent](/automate/workflows/#make-or-change-a-workflow).

Two commands save the folder as a draft and publish it:

```sh
catalyst workflow push workflows/nightly-check
catalyst workflow publish nightly-check
```

[The CLI](/configure/cli/) lists all of them. Saving checks the whole file and names the field that is wrong. [What a Workflow can do](/automate/workflow-capabilities/) lists the limits.

The rest of this page is the text the platform gives its own agent, in the skill `workflow-authoring`. That is why it says "the person" in places, and names operations such as `platform.assets.operations`. The release writes it from the same source as the skill.

<!-- workflow-file:start -->
## What a manifest is

`manifest` is the file `workflow.yaml` as an object. It holds these fields and no other:

- `id`: the id of the Workflow: lowercase letters, digits, `_` and `-`. It is the `name` of
  the config. Never change it.
- `name`: what a person calls the Workflow. `description`: one or two plain sentences, optional.
- `runAs`: optional. Leave it out of a new Workflow. The first publish then creates the
  Workflow's own account, which may use only what its steps call, and the publish question says
  so in one line. Set it only when the person asks the Workflow to run as an existing shared
  account: call platform.context and use a name from workflowPrincipals, never an invented
  name. Never use an integration, CLI or release account. Keep a `runAs` a definition already
  has unless the person asks to change it: a publish checks whether its publisher may let a
  Workflow act as that account.
- `kind`: `process` unless set. Use `data` for a Workflow that fills or processes a Knowledge Base or Data Store. Publishing Knowledge Base `ingest`, `withdraw`, `put_processed` or Data Store `records.propose` from a process Workflow is refused with `process_workflow_write_operation`. Publishing `ingest`, `withdraw` or `put_processed` needs `knowledge_base.ingest` on that Knowledge Base, which the Workflow's account then holds; `knowledge_base.write` does not stand for it. A copied data template keeps `kind: data`. `knowledge.<id>.pending({ type?, since?, limit })` hands a step the indexed documents whose pages changed after `since`, oldest first, as a dataset; each row's `pages` is a dataset of `{ page, text }` rows (an XLSX sheet per page, tables as Markdown), and its `changedAt` is the next call's `since`. It needs `knowledge_base.read`.
- `labels`: optional mapping of names to text or numbers, as literals such as
  `client: { value: acme }` or references such as `client: { ref: { step: start, path: input.client } }`.
  A reference must name the trigger. Labels are evaluated once at the start and kept by every successor.
- `onFailure`: optional. `notify`, the default, is the only value this engine runs: the failed
  descendants of one root produce one notice to the publisher of the root's revision when the
  root ends. `onFailure: workflow.<id>` is reserved for EW-13 and refused.
- `packages`: optional list of installed Python distribution names required by the code steps,
  for example `packages: [pypdf]`. Publish refuses any name outside the runner allow-list below.
- `inputs`: the JSON Schema of the input a run is started with. An object schema.
- `outputs`: the JSON Schema of the result of a run. An object schema.
- `steps`: the steps in the order they run, at most 200 with the steps of loops counted.
  The first is the `trigger`, the last the `output`.
- `limits`: optional, the bounds of each run where the defaults do not fit. Set only what the
  person needs, under the ceilings of the instance, which a publish names when it refuses:
  - `duration`: how long a run may work, such as `30h` or `7d`; 12h when left out.
    Time a run waits, for work that ends later or for a child, does not count.
  - `stepRuns`: how many step runs a run may create, 20000 when left out.
  - `loopItems`: how many items one loop's list may hold, 10000 when left out.
  - `concurrency`: how many steps the Workflow's runs and their children run at once, all
    together; every step slot of the instance when left out. A loop's `concurrency` stays
    the bound of that loop.
  - `datasetBytes`: not above its default yet. `pagedStepMinutes` may be raised within the operator ceiling.

  A publish that raises a limit names the raise in its question. Say so to the person.

Every step has an `id` (lowercase letters, digits, `_` and `-`, unique in the whole
definition), a `name` a person reads on the run's page, an optional `description` and a `type`.
A step holds the fields of its type and no other: a field the type does not have is refused.

There is no wiring between steps. They run from top to bottom, and a loop holds its own steps.

## The step types this engine runs

### `type: trigger`
Starts the run. It is always the first step, and a definition has exactly one. Its output is { input, startedAt, trigger, scheduledFor, event }, where `input` is the run's input, checked against the definition's `inputs`, and `event` is the platform event that started it ({ id, name, occurredAt, source: { kind, id, name }, data }, ids and counts only) or null.
- `triggers`: A nonempty list of { kind: manual } (a person, an agent or an App starts it), { kind: schedule, cron: "&lt;five fields>", timeZone: "&lt;IANA zone>" } (a wall-clock time in that zone), { kind: parent } (a workflow step starts it), { kind: outside } (an API key, the CLI or the platform MCP server starts it and reads its result; off unless named, and refused while any Connection operation the run calls, in child Workflows too, is not exposed to outside), { kind: webhook, perMinute: &lt;1 to 600, 60 unless set> } (an outside system posts the run's input as JSON to the Workflow's webhook address, signed with the secret a publisher creates on the Workflow's Settings; at most one), or { kind: platform_event, event: "&lt;knowledge_base.sync_finished>", filter: { knowledgeBase: "&lt;name>" } } (the event starts it, only where the Workflow's account may read the event's source; filter is optional). A connector_event trigger names connection, event and filter, with optional settle.quietSeconds, settle.marker and settle.maxWaitHours; only shared Connections with a declared event and a filter inside their boundary are accepted. Without an explicit manual trigger, a person may also start a connector-event Workflow by hand to recover a missed event: they need workflow.use and current connection.use on every connector-event source; a service principal cannot use this recovery path. An explicit manual trigger keeps the ordinary manual-start contract. A run started by a schedule, a webhook or an event has no person behind it. With parent alone, only another Workflow starts it. Values of missed and overlap other than last and skip are not run yet.

### `type: operation`
Calls one operation by its name, as the account the Workflow runs as. Its output is what the operation answered. `mail.send` sends one e-mail as the instance's system sender and exists only where the instance sends mail: ask `platform.assets.operations` for it by exact `name` before you use it. Its `to`, `cc` and `bcc` take addresses, { user: id } and { workspace: id }; `subject` is one line; `body` is Markdown, where HTML and images are shown as text or dropped. It mails people of the instance and addresses in the domains the instance allows; a literal address outside them is refused at save. Its output holds the counts and the message id, never an address.
- `operation`: The full name of the operation, such as `connection.<connection>.<operation>`. Ask `platform.assets.operations` for the names and input schemas; filter by exact `name` or a `prefix` such as `connection.crm.` or `data_store.orders.`. Each page has at most 200 operations: pass `nextCursor` as `cursor` with the same filters until it is absent before concluding an operation does not exist. Do not guess a name. To run another Workflow and wait for its result, use a `workflow` step, not `workflow.<name>.start` here.
- `input`: The mapping onto the operation's input: one entry per field of its input schema. See 'Mappings and references'.
- `dataset`: Use { at: &lt;dotted path> } to replace an object-row list in the answer with a dataset reference at the same path. Rows are streamed into the files store; the step record holds only the reference. See Datasets.
- `paginate`: Use true to take the reading Connection operation's paging, or an object to override its fields. Requires dataset.at. See Datasets.
- `timeout`: Only for an operation whose work ends after the call, such as the sync of a Knowledge Base: how long the step waits for it, such as `30m`, `6h` or `3d`; 6h when left out. The wait counts toward no limit of the run. At it the step fails with `operation_still_running` and the work goes on.

### `type: loop`
Runs its `steps` in order once for each item of a list or dataset of at most 10000 items, or the Workflow's `limits.loopItems`. Its output is the counts { total, done, failed } and never the results of its items: what an item produces is kept by a step inside the loop, such as a changing operation.
- `continueAsNew`: { position: &lt;input field>, after?: &lt;items per history>, cursor?: &lt;item field path> }: continue on the published revision at a complete item boundary, carrying the next offset as that input field. Without after, continue at the run budget or deadline. Declare the position field in inputs; successors validate it again. With cursor, carry that field of the last completed item instead of an offset; a nonempty page continues after its loop and an empty page ends normally. Labels and onFailure stay those of the first run.
- `items`: A reference to the list or dataset: { step, path }, without `ref:` around it. The list is a field of the output of an earlier step.
- `steps`: The steps of one item, at least one. Inside them the id of the loop names the current item: { ref: { step: &lt;loop id>, path: &lt;field of the item> } }.
- `itemName`: What one item is called in a sentence, such as `client`. Optional.
- `itemLabel`: The dotted path of the field of an item that names it for a person on the run's page. Optional.
- `batch`: Rows per iteration when items is a dataset. Each iteration receives a dataset view at the loop reference with an empty path; no rows are copied. The loop item limit counts batches. Omit itemLabel for batches. Use code or a batch operation to process the view.
- `onItemFailure`: What a failed item does: `stop` or `continue`. `stop`, the default, fails the loop and the run at the first failed item; `continue` goes on and counts it under `failed`.
- `concurrency`: How many items run at once, from 1 to 8. 1 when left out. It is an upper bound.
- `collect`: Reserved for EW-13. Leave it out.

### `type: code`
Runs one script of the Workflow's step files on its input as JSON and returns JSON. The step names an entry in its revision tree. See 'The step files of a code step' for what a file is, what a script is handed and how its issues come back.
- `entry`: The .py, .js or .mjs entry path from the Workflow tree root. The whole revision tree is available read-only, with the root on the module path.
- `file`: Deprecated for one release: the path relative to `steps/`. This alias keeps relative input.json/output.json in writable scratch and imports from the read-only revision tree. Use entry for new steps.
- `input`: The mapping onto the script's input. See 'Mappings and references'.
- `inputSchema`: The JSON Schema of the input the script is handed. Required.
- `outputSchema`: The JSON Schema of what the script returns. Required.

### `type: output`
The result of the run. It is the last step, and its mapped value is checked against the definition's `outputs`.
- `input`: The mapping onto the fields of `outputs`. See 'Mappings and references'.

### `type: agent`
Runs an AI step as the Workflow principal, with the Workflow tools, on the binding `model` names or the instance default model. It validates JSON output and allows one repair turn without tools. Confirmation fails with confirmation_unattended, except for a call of a `tools` entry `{ operation, within: { ref: { step: <trigger>, path: input.<subject>.id } } }` in a Workflow started only by its `connector_event` trigger: publishing that entry confirms the call, which then acts only inside the container that started the run. A run its event did not start (by hand, or run again) gets no grant: the call fails with outside_run_container. A loop's continueAsNew.position may not be the field the grant reads. Approval pauses the run.
- `instructions`: What the agent should do with its input and return as JSON.
- `input`: A mapping onto inputSchema. A dataset is refused unless `workspace: true`, where the agent reads it as a file.
- `model`: Optional. The id of a model binding agents may select on the instance, such as a small model for sorting or extraction; leave it out for the instance default. Any other id is refused at save and publish with model_not_available.
- `agent`: Optional. The name of a published agent of the instance or of the Workflow's workspace. The step then runs that agent's live revision: its instructions come first and this step's file is the task, its skills are listed and readable (and under /skills/&lt;name> in the workspace), and its model is used unless `model` names one. Its own tools are not added: the step has the Workflow's `tools`. Publishing refuses an agent that does not exist or that the Workflow's account may not use.
- `workspace`: Optional, `true` or left out. The agent then works like a developer in a sandbox without network: its input is under /workspace/in/ (input.json, each dataset as JSON Lines, each long text and run file as a file), it has workspace.exec (Bash, Python), read_file, write_file, edit_file and list_files to inspect, parse, check and try again, and a dataset field of outputSchema (`type: dataset` with `row`) is answered with `{ path }` of a JSON Lines file it wrote. Use it where a fixed `code` step cannot know the shape of what comes in, such as odd tables in documents.
- `profile`: Optional, with `workspace: true` only. The execution profile its box runs in, by name: what the box may use and which hosts it reaches through its proxy (an instance admin sets profiles up). Left out, the box runs in `standard`, without network. Publishing a Workflow whose step names a profile with network shows those hosts in the publish question.
- `inputSchema`: The JSON Schema of its mapped input.
- `outputSchema`: An object, array, string, number or boolean schema with named properties, required fields and enums; no references or recursion. Use only the keys `type`, `properties`, `required`, `items`, `enum`, `additionalProperties`, `description`, `title`, `$schema` at every level: `minItems`, `maxItems`, `minLength`, `format`, `pattern`, `anyOf`, `oneOf`, `const`, `default` and `$ref` are refused, so say a bound or a format in `description` and check it in a later step. When the Workflow's result is shown in an App, return each thing the App shows as its own field (priorities, decisions, changes, sources and the like, with lists as `type: array`), not one text: the App lays out fields, it cannot take prose apart.

### `type: notify`
Leaves a notice in each active recipient's Inbox. With mail, queues a counts-only digest and a link; no title, text, client name or finding leaves by mail. Use notify to tell people of the instance that something needs them; for an e-mail with content, or to an address outside the instance, use an `operation` step on `mail.send` where the instance has it. A test simulates this changing step: its result shows wouldHaveDone with the intended recipients and frozen content; it sends no Inbox item or mail.
- `to`: Instance user ids under users and Shared Workspace ids under workspaces (their active members). A user may also be { ref: { step, path } } to a field of an earlier step that holds one user id or a list of them, such as the person responsible for a record; the step then needs about. For 'me', use platform.context caller.id. For a name or email, call platform.context with person and use the returned people match; ask which person if ambiguous, never ask the person to type an id. No free e-mail address.
- `about`: Required where a user comes from an earlier step: what the notice is about, { module, type, id: { ref } } for a record of a business module, or { dataStore: name, scope: { dimension: { ref } } } for a Data Store and the scope value the row lies in. Of the users, only who may see it is told; the step says how many were left out, never who.
- `channels`: [inbox], or [inbox, mail]. Every notice has an Inbox item.
- `title`: A mapping { value: text } or { ref: { step, path } }; Inbox only, one line.
- `text`: A mapping { value: text } or { ref: { step, path } }; Inbox only, one paragraph.
- `link`: { kind: run } (default), or { kind: app, workspaceId: id, app: id }. Ids only.

### `type: approval`
Asks a person and waits for their decision in the Inbox, for up to 7 days; the run holds no slot and spends no run time meanwhile. Its output is { decision: approved | rejected, decidedBy: user id, decidedAt, comment }. A rejection does not fail the step: put a `condition` on `decision` after it, with what follows an approval under then and the rejection path under else. A save refuses an approval whose decision nothing reads. Without a decision in 7 days the run fails at the step (approval_expired). In a test run the person testing is asked, whoever `to` names.
- `to`: Who decides, one of: { user: { value: user id } } or { user: { ref: { step, path } } } for one person, such as the one responsible for a record; { right: workflow.use } for whoever holds that right on this Workflow (workflow.approve asks the administrators); { right: data_store.records, on: contacts } for a right on another asset by its name; { right: name, module: name } for a right a business module declares. Only they see the item. A right does not consider which rows of a Data Store its holders may read. Whoever starts the run may decide it too if they hold the right or can write the field a ref reads: where two people must be involved, name a fixed person. For 'me', use platform.context caller.id.
- `text`: What they are asked: a mapping { value: text }, { ref: { step, path } } or { text: [parts] }. One paragraph of at most 1000 characters.
- `input`: Optional: what they need to decide, by names a person reads, each { value } or { ref: { step, path } }. The Inbox item shows every field.
- `about`: With to.user only, and required where the user comes from an earlier step: what the decision is about, { module, type, id: { ref } } for a record of a business module, or { dataStore: name, scope: { dimension: { ref } } } for a Data Store and the scope value the row lies in. A person who may not see it is not asked, and the step fails without naming them; one who loses sight of it later loses the item.

### `type: workflow`
Starts one child on its published revision, waits without a slot and returns its output.
- `workflow`: The child Workflow id; it lists the parent trigger.
- `input`: A mapping onto the child's inputs; its inputs and outputs supply the schemas.
- `key`: The child's run key: a list of literals and references, each a text or a number, which the engine joins with '/', such as [{ value: "2026-09" }, { ref: { step: each_client, path: number } }]. A run of the child under the same root starter that is open or done and has the key answers the step, which waits for it and does not own it; one that ended failed, cancelled or limit_reached gives its key up to a new run.

### `type: condition`
Tests an earlier output and runs only the chosen branch. Returns { taken: 'then' | 'else', result }, where result is the last step's output, or null for an empty branch.
- `when`: { ref: { step, path }, op, value }. equals and not_equals compare JSON structurally. greater_than, greater_than_or_equal, less_than and less_than_or_equal compare numbers without coercion. A missing reference fails the step.
- `then`: Steps run in order when the test holds. May be empty.
- `else`: Steps run in order when the test does not hold. Optional; an omitted branch is empty.

### `type: parallel`
Runs independent branches at once and joins after all end. Returns one field per branch id containing that branch's last output, or null for an empty branch. A failed branch skips its remaining steps; other branches finish before the parallel step fails. Cancelling the run stops further work.
- `branches`: A list of { id, name, steps }. Each branch id is unique here; every step id is unique in the whole definition. Steps inside each branch run in order and may reference earlier steps in that branch or before the block, never a sibling branch. Reference this block's output after the join.
- `concurrency`: Optional positive integer limiting active branches. Omit it to start all branches together, within the Workflow and instance step slots.

## Steps a person can follow, work done once

Give every step a `description` beside its `name`: one or two plain sentences that say where
its input comes from (the start form, an earlier step, a Connection), what the step does, and
what it hands on or where it stores it (only in the run, or kept in a Data Store, and who sees it
there). Write for the person who runs the Workflow, not for a developer: no ids, paths or code.
For example: "Takes the client number from the start form, loads that client's bookings from
the accounting system once, and hands them to the checks below. Keeps them only in this run."

Load data once and reuse it. Read what a source answers in one step near the top and refer to
that step's output in every later step; never call the same operation again for data a step
already has. Put independent analyses of the same loaded data into a `parallel` block;
map each branch's input to the load step's output. Reuse these values within this run, rather
than promising a cache across runs. Use a Data Store only when results need to persist,
and explain who can read them there. The step after the block waits for every analysis.
Where items do not depend on each other, such as one check per client or per
document, put them in a `loop` and set its `concurrency` so they run at once. Steps within
a branch still run one after the other.

## The step files of a code step

A Workflow folder holds workflow.yaml and its source tree: shared modules, SQL, tests and
other files. A code step names `entry: lib/run.py` (`.py`, `.js` or `.mjs`).
The deprecated `file: run.py` alias names `steps/run.py` for one more release.
It keeps its writable scratch cwd and relative input.json/output.json IO while importing from
the read-only tree, so published scripts continue to run unchanged.
Every entry must exist (`code_file_missing`); files no step names are accepted.
Paths are relative, with no traversal, .git component, symlink, submodule or executable mode.
The operator bounds file bytes, file count, tree bytes and history in `workflows.source.*`;
inspect the capability list for this instance's settings. A refusal names the setting.

The sandbox gets the whole tree of the run's immutable revision, read-only. Its cwd is the
root for entry steps, on PYTHONPATH and NODE_PATH, so Python can import from lib/. Node resolves relative modules normally and falls back to the root for bare module paths
in both CommonJS and ESM. Nothing reads git on a run.
A later publish or delete never changes that run's files. Source holds no run data or secrets.
The container has no network or platform credentials.

Input is JSON on stdin and at the absolute path in WORKFLOW_INPUT_FILE. Print the JSON result,
or write it to WORKFLOW_OUTPUT_FILE, a writable path outside the read-only tree. Do not write
output.json in the tree. Input and output are checked against inputSchema and outputSchema.
An exit code other than zero fails the step. Datasets use the declared input/output paths.

Folder writes carry the whole tree. Config writes preserve the draft's other tree files.
For one release, scripts under steps/ that fit the old bounds are also written to config.files
for rollback. Runs read that field only for a revision that has no file set yet.


## Runner package allow-list

The runner image of an instance decides which packages there are. `workflows.capabilities` lists
them with their versions.

Use distribution names here: `python-docx` imports as `docx`, `Pillow` as `PIL`.
Packages are installed and pinned when the release image is built. Nothing is installed at
publish or run time, and the container has no network. Imports are not restricted to declared
packages. Adding a package requires a runner image release. There is no package-count cap.

## Mappings and references

The `input` of a step is a mapping: one entry per field, and each entry is exactly one of

- `value: <any JSON>`: a literal, and
- `ref: { step: <id of an earlier step>, path: <dotted path into its output> }`: a field of
  what an earlier step answered, and
- `text: [<part>, ...]` for a field whose schema is a string: literal strings and
  `{ ref: { step, path } }` parts, joined in order, such as
  `subject: { text: ["Prüfergebnis ", { ref: { step: start, path: input.month } }] }`. A
  referenced part is a text, a number or a yes-or-no value; `null` joins as empty text. In a
  field whose schema has `format: markdown`, such as the body of a mail, a referenced list of
  strings joins as a bulleted list and a list of flat records as a table of at most 100 rows
  and 8 columns, every referenced value is escaped, and a dataset is refused. Such a field
  mapped as one `ref`, such as an agent's answer as a mail's body, keeps the value's
  Markdown, but each of its links shows its address after its label, and images are left out.

A mapping holds no expression, no template and no arithmetic; joining text only joins. What
needs computing is done by the operation a step calls or by a code step.

- A reference names a step that ran before the step it stands in. A step outside a loop cannot
  name a step inside it.
- The path is dotted, such as `rows` or `customer.address.city`. An empty path is the whole
  output.
- The run's input is read from the trigger: `{ step: <trigger id>, path: input.<field> }`.
- Inside a loop, the id of the loop is the current item: `{ step: <loop id>, path: <field> }`.
  After the loop the same id is its counts: `total`, `done`, `failed`.
- What an operation answers decides the path into its output. Where you do not know the shape,
  say so to the person instead of guessing a path: a wrong path fails the run, not the save.

An MCP Connection operation's output is the MCP result: `{ content, structuredContent }`.
Prefer `structuredContent` when present. Many tools instead put JSON text in
`content[0].text`, where the block is `{ type: "text", text }`. That text is a string,
not a record: a mapping cannot reach a field inside it. Use a code step to parse the JSON
before mapping its fields, and handle a tool that answers prose instead. Inspect the actual
answer first; an App action wraps this same MCP result in its `result` field.

The input and the output of one step may each be at most 262144 bytes as JSON. Dataset references count toward this bound; their rows do not.

## Datasets

For bulk object rows, set `dataset: { at: rows }` on an operation step when its answer has a list at `rows`. The step replaces that list with `{ $dataset, rowCount, bytes }`. Later mappings reference the same path. Never invent a dataset id or put its rows into a step record.

Declare a dataset field as `{ type: dataset, row: <JSON Schema of one object row> }`. A manifest may declare reusable row schemas under `types` and use `row: { $ref: "#/types/<name>" }`. A producer must guarantee the fields and types the consumer requires; extra fields fit. Each row is checked as it is written. A schema error names the line and field, never the value.

A loop may read a dataset as `items`, under the loop's item limit. With `onItemFailure: continue`, it returns counts and a `failures` dataset of index, optional label and error code. A loop does not return its item results inline. Keep bulk processing in operations rather than making a step run per data row.

Workflow inputs and outputs, including child inputs and results, may contain dataset references. A run reads only datasets it wrote, received as input or got from a child. A person passing a dataset into a root run needs `workflow.read_run_data` on its source Workflow. Dataset rows never reach an `agent` step in this release (EW-14b).

A step may answer files of its run as `{ $file, name, mimeType, bytes }`, such as the documents a person sent with an outside form. Map such a value on as it is: an `agent` step whose input holds one gets the file as an attachment of its task and reads it like an upload. Only steps of the same run use a file; never invent a `$file` or write one as a literal. The files go with the run's values.

A `code` step reads and writes datasets as files; its container still has no network. A dataset in its `inputSchema` reaches the script as `{ "path": "/work/in/<field>.jsonl", "rowCount": <n> }`: a read-only file of JSON Lines, one row per line. Read it line by line and never load it whole. To write a dataset, declare it in `outputSchema` as `{ type: dataset, row: ... }`, write one JSON object per line to a file directly in `/work/out/` and name that file in the result as `{ "path": "/work/out/findings.jsonl" }`. Write findings that way, not as a list in the result, which stays small:

```python
import json
data = json.load(open("input.json"))
with open(data["postings"]["path"]) as rows, open("/work/out/findings.jsonl", "w") as out:
    for line in rows:
        posting = json.loads(line)
        if posting["amount"] < 0:
            out.write(json.dumps({"client_id": posting["client_id"], "rule": "negative"}) + "\n")
json.dump({"findings": {"path": "/work/out/findings.jsonl"}}, open("output.json", "w"))
```

After the script ended, every line of a named file is checked against the row schema while it is stored. A line that is no JSON object of that schema fails the step with `dataset_row_invalid` and its line number, never its content. A path that is not one file directly in `/work/out/` fails with `code_dataset_path_invalid`; a link, a pipe, a folder or a missing file with `code_dataset_file_invalid`. The input files and what a script writes to `/work/out/` are bounded together by the release setting `workflows.codeSteps.diskBytes`, 2 GiB unless set; past it the step fails with `code_disk_limit`. A dataset the input names twice is one file.

Successful runs release intermediates. Failed runs retain datasets for their resume window; root output datasets default to seven days, or `retention: { datasets: <days> }`, bounded by step-data retention. Test roots keep no output datasets. Operator ceilings live under `workflows.datasets`; they are settings, not fixed customer limits. A producing step that reaches one fails with `dataset_limit` and its name. Deleted or unavailable parts answer `dataset_expired`.

A reading Connection operation may declare paging by page, offset, cursor or next_link. Use `paginate: true` with `dataset: { at: items }` to take its paging settings, or override fields with `paginate: { size: 100 }`. Other output fields come from the first page. One paged step keeps one Operation Run with counts only. A lost worker resumes at the last complete page. Rows, bytes, pageBytes and pages are operator ceilings under `workflows.datasets`. The minute ceiling is `workflows.limits.pagedStepMinutes`; the Workflow may set `limits.pagedStepMinutes` under it. A limit fails the step, so no consumer gets a partial dataset. A changing source can repeat or skip rows between pages; load with a key removes repeats.

A Data Store query with `dataset: { at: rows }` reads its full cursor into a dataset instead of the ordinary inline row cap. To put those rows into a table, call `data_store.<id>.load` with `{ table, dataset }`. Optional `columns` maps row fields to columns; `key` names a unique constraint, `onConflict: skip | update` needs that key, and `replace: { by: [columns] }` replaces the matching groups (each column of `by` is part of `key`). When a rerun may find no rows, name the group the step owns with `replace: { by: [client_id, month, rules_revision], values: { client_id, month, rules_revision } }`: `values` gives exactly the columns of `by` as non-null scalars, taken from the scope the step was asked for, not from its rows. An empty dataset then clears that group only, and a row outside it refuses the whole load. A mapping holds no template, so build the `replace` object in a `code` step from that scope and pass it with one reference. A retry of the same step returns the first load result. Loads need `data_store.insert`, plus `data_store.execute` for update or replace. The operator controls `dataStores.load` and `dataStores.queryTimeoutMs`; if a dataset exceeds one atomic load, produce smaller datasets upstream or ask the operator to raise its ceiling.

A dataset returned by the run can be downloaded as JSON Lines or CSV through `workflows.download_dataset`. Rows need `workflow.read_run_data`, or the caller must have started that run. Collection is still deferred; do not offer it.

## What this engine does not run yet

A definition that holds one of these is refused when it is saved, with the code
`not_supported_yet` and the path of the field:


- `onFailure: workflow.<id>` on the manifest;
- `collect` on a loop (EW-13);
- datasets in agent inputs (EW-14b).

Where the person asks for one of them, say that this release does not run it yet, and offer
what does: a loop for a list, a changing operation to keep what an item produces, a condition for a comparison and parallel branches for independent work.

## Examples

### Read from a Connection and return a part of the answer

```yaml
id: top-customers
name: Top customers
description: Reads the customers with the highest revenue from the sample system.
inputs:
  type: object
  properties:
    limit:
      type: integer
  required: [limit]
  additionalProperties: false
outputs:
  type: object
  properties:
    customers:
      type: array
  required: [customers]
steps:
  - id: start
    name: Start by hand
    type: trigger
    triggers:
      - kind: manual
  - id: top
    name: Read the top customers
    type: operation
    operation: connection.sample.top_customers
    input:
      limit:
        ref: { step: start, path: input.limit }
  - id: result
    name: Result
    type: output
    input:
      customers:
        ref: { step: top, path: structuredContent.rows }
```

### A loop that makes one changing call per item and returns its counts

```yaml
id: notify-clients
name: Notify clients
inputs:
  type: object
  properties:
    note:
      type: string
  required: [note]
outputs:
  type: object
steps:
  - id: start
    name: Start by hand
    type: trigger
    triggers:
      - kind: manual
  - id: clients
    name: Read the clients
    type: operation
    operation: connection.crm.echo
    input:
      text:
        ref: { step: start, path: input.note }
  - id: each_client
    name: For each client
    type: loop
    items: { step: clients, path: clients }
    itemLabel: id
    onItemFailure: continue
    steps:
      - id: send
        name: Send the note
        type: operation
        operation: connection.crm.write
        input:
          client:
            ref: { step: each_client, path: id }
          note:
            ref: { step: start, path: input.note }
  - id: result
    name: Result
    type: output
    input:
      sent:
        ref: { step: each_client, path: done }
      failed:
        ref: { step: each_client, path: failed }
```

### An agent step whose structured answer an App shows

```yaml
id: weekly-briefing
name: Weekly briefing
inputs:
  type: object
  properties:
    notes:
      type: string
  required: [notes]
outputs:
  type: object
  properties:
    priorities:
      type: array
    decisions:
      type: array
    sources:
      type: array
steps:
  - id: start
    name: Start by hand
    type: trigger
    triggers:
      - kind: manual
  - id: brief
    name: Write the briefing
    type: agent
    instructions: Read the notes and return the week's priorities, the decisions taken and the sources you used.
    input:
      notes:
        ref: { step: start, path: input.notes }
    inputSchema:
      type: object
      properties:
        notes:
          type: string
    outputSchema:
      type: object
      properties:
        priorities:
          type: array
          description: At most five, the most urgent first.
          items:
            type: object
            properties:
              title:
                type: string
              level:
                type: string
                enum: [high, medium, low]
            required: [title, level]
            additionalProperties: false
        decisions:
          type: array
          items:
            type: string
        sources:
          type: array
          items:
            type: object
            properties:
              title:
                type: string
              url:
                type: string
                description: The full address of the source.
            required: [title]
            additionalProperties: false
      required: [priorities, decisions, sources]
      additionalProperties: false
  - id: result
    name: Result
    type: output
    input:
      priorities:
        ref: { step: brief, path: priorities }
      decisions:
        ref: { step: brief, path: decisions }
      sources:
        ref: { step: brief, path: sources }
```

### A schedule and a literal value in a mapping

```yaml
id: nightly-check
name: Nightly check
inputs:
  type: object
outputs:
  type: object
  properties:
    month:
      type: string
steps:
  - id: start
    name: Every night at two, or by hand
    type: trigger
    triggers:
      - kind: schedule
        cron: "0 2 * * *"
      - kind: manual
  - id: read
    name: Read the open items
    type: operation
    operation: connection.crm.echo
    input:
      text:
        value: open-items
  - id: result
    name: Result
    type: output
    input:
      month:
        ref: { step: start, path: startedAt }
```
<!-- workflow-file:end -->
