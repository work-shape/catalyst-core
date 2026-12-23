---
title: Workflows
description: Let the platform do work by itself, step by step, on a schedule or when you start it; try it with a test run and publish it.
---

A Workflow is work the platform does by itself, step by step: every morning, or when someone starts it. It runs without a chat. Each step reads or changes something, for example in a connected system or a Data Store.

The German interface shows the labels in quotes.

## Find your Workflows

Click **Workflows** in the main rail. The row shows when the instance has Workflows switched on and you may see at least one, or may write Workflows. The list shows each Workflow with its last run.

Open one to see its page:

- The **Workflow** tab shows the steps as a canvas, from **Starts** ("Startet") at the top down to the last step. A step is marked **Reads data** ("Liest Daten") or **Changes data** ("Ändert Daten").
- The **Runs** tab ("Läufe") lists every run, with what each step did.
- The trigger says when it runs: **Started by hand only** ("Startet nur von Hand") or the schedule, such as "Every day, 07:00 AM" ("Jeden Tag, …").

You can also ask the Workshaper why a previous run failed or how long its steps took. It reads recent runs with `workflows.list_runs`, opens one with `workflows.get_run` and reads its steps with `workflows.list_step_runs`. It can inspect an existing run without starting another. Start and finish times show elapsed time for the run and each completed step; a run's error identifies the failing step when available.

The agent reads with your rights, through the same operations as the run page. Viewing history needs **View workflows**, without requiring edit rights. Run inputs and outputs appear only where those operations let you read them. A run started by someone else follows the same rules, including the restrictions on reads through API credentials described below. If access is refused, the agent explains that in a sentence.

## Make or change a Workflow

A new Workflow is created with the CLI (`catalyst workflow put <name> --from … --if-revision new`); see [the CLI](/configure/cli/). [The Workflow file](/automate/workflow-file/) says what it holds. After that, change it with **Edit with the agent** ("Mit dem Agenten bearbeiten") on its page. A chat opens that is about this Workflow: describe what should change, and every change the agent saves becomes the next draft.

A change is always a **draft** first. The banner over the canvas says **Draft · reads live data · changes are simulated** ("Entwurf · liest Live-Daten · Änderungen werden simuliert"). Where the draft writes to a Data Store's test copy, the banner names it, for example **Invoices: test copy**, with a link to the copy. Under that it names the live version, for example **Live: version 4, published by Anna on Oct 12**, or **Not published yet**, and counts the steps the draft adds, changes or removes. Runs keep using the published version until the draft is published. The publish dialog lists each step that changes something, marked **New** or **Changed**, and any outside host the Workflow calls for the first time.

The line **Runs as** ("Läuft als") under the heading names the active account by its display label. An unpublished draft shows the account configured in that draft too. No line is shown when that account is disabled or missing.

## Try it with a test run

1. On the draft banner, click **Test run** ("Testlauf").
2. Read the dialog and click **Start test run** ("Testlauf starten").

A test run reads real data, but only what both you and the Workflow may see. Steps that would change something are only simulated: each says what it would have done, and nothing is changed. Each step shows where its call went: **Live**, **Test** or **Simulated** ("Simuliert"). A test run writes no new draft and changes nothing about the published version. A step that starts another Workflow runs that Workflow's draft too, in the same test mode, where you may edit it; otherwise it runs its published version.

To try one changing step for real:

1. On the page of the test run, select the step.
2. In its panel, click **Run live once** ("Einmal live ausführen").
3. Click **Test again** ("Erneut testen"). That step runs for real once, under the instance's usual rules. The others stay simulated.

A step marked "A published run asks for approval here" needs someone's approval under the instance's rules. A published run stops at this step, because a run does not wait for the approval of a single call. Change the step before you publish.

## Publish it

Click **Publish** ("Veröffentlichen") on the draft banner. The revision becomes the version that runs, by hand and on its schedule. **Discard** ("Verwerfen") takes the draft back to the published version.

A Workflow runs with its own account, not with yours, so it can read and change what you cannot. That is why publishing is held tight: it takes a superadmin.

## Start it by hand

Click **Start now** ("Jetzt starten") on a published Workflow, fill in what it asks for, and click **Start** ("Starten"). The run appears under **Runs**. On a run's page, **Run again** ("Erneut starten") starts the published version once more.

## Start it from a tool outside the instance

A tool on your computer, such as Claude Code with an API key, starts a Workflow only when its **Settings** tab has **By outside clients (CLI, MCP)** ("Durch externe Clients (CLI, MCP)") turned on. It is off for every Workflow until someone who may publish it turns it on and publishes it in Catalyst. A tool's API key publishes no revision with the switch on, even where it was on before; it may publish one with the switch off. Nor does a key publish a Workflow that reads a Connection operation not open to outside clients or a Knowledge Base, through another Workflow too, or that a Connection's event starts, whatever the switch says: a person publishes that one in Catalyst. No event is open to outside clients. A person, an agent in the chat and an App start it as before.

The Workflow runs with its own account, which may read what you cannot, and its result is copied to that computer. So a tool may start it only while every Connection the Workflow reads, through another Workflow too, allows outside clients on the Connection's page. Publishing with the switch on is refused while one does not, and names it; a start is refused if one stops allowing it later. A Workflow that reads a Knowledge Base, calls an App's action or calls the platform's own API is never started from outside; a Data Store and sending mail are allowed. A tool reads the result of a run only when a tool started that run, not of runs a person, a schedule or an App started.

A start can carry a run key, such as `2026-09/1402`: a repeat of the start with the same key answers the run that is open or done instead of starting another. A key is held per starter, so a rotated API key, or a person signed in versus their own API key, is another starter, and a retry under it starts a new run.

## Who may do what

An administrator gives these rights under **Settings > All workspaces > Access** ("Einstellungen › Alle Arbeitsbereiche › Zugriff"), for one Workflow:

| Right             | What the Access page says                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| View workflows    | See the Workflow, its steps and its runs.                                                                            |
| Use workflows     | Start the Workflow. It then runs with the Workflow's own rights, not with this person's.                             |
| Edit workflows    | Change the draft of the Workflow. A draft does not run until it is published.                                        |
| Publish workflows | Make a draft the version that runs. Publishing also needs every right of the service principal the Workflow runs as. |

Administrators hold every right. A test run needs the right to edit the Workflow.

## Let a person decide

An `approval` step asks a person and waits. The run goes on when they have decided, also after a restart of the instance, and waiting uses none of its run time.

- **Who is asked** is what `to` names: one person, `{ user: { value: <user id> } }`, or everyone who holds a right, such as `{ right: workflow.use }` on this Workflow, `{ right: data_store.records, on: contacts }` on another asset, or `{ right: release, module: orders }` for a right a business module declares. Only they find the item in their **Inbox** ("Eingang"), open it and decide it. An administrator without the right does not see it.
- **What they see** is the step's `text` and every field of its `input`.
- **Approve** and **Reject** each take one click; a reason is optional. The first decision counts.
- A rejection does not fail the run. The step's output is `{ decision, decidedBy, decidedAt, comment }`, with `decision` as `approved` or `rejected`. Test it with a `condition` after the step: what follows an approval stands under `then`, the rejection path under `else`. An approval whose decision nothing reads cannot be saved.
- Without a decision within 7 days the run fails at this step and the item leaves the Inbox. Cancelling the run takes it back too.

```yaml
- id: release
  name: Release the order
  type: approval
  to: { right: release, module: orders }
  text: { value: Are the details right? }
  input:
    Customer: { ref: { step: order, path: customer } }
- id: released
  name: Released?
  type: condition
  when: { ref: { step: release, path: decision }, op: equals, value: approved }
  then: [] # what follows an approval
  else: [] # what follows a rejection
```

The page of the run shows who is asked and since when. In a test run the person testing is asked, whoever the step names.

A decision counts for its run only. **Run again from here** is therefore not offered from any step after an approval, nor after a block or a called Workflow that contains one: run again from the approval or an earlier step, and the person is asked again.

:::caution[Two limits to plan for]
- **The person who starts a run can also approve it**, if they hold the right, or if they can write the field `to.user` reads. Where two people must be involved, name a fixed person who does not start the run.
- **An approval by right does not consider data scopes yet.** Everyone who holds the right sees the item, also if they may not read the rows it is about.
:::

### Ask or tell the person responsible for a record

The person can come from an earlier step: `user: { ref: { step: order, path: responsible } }` on an `approval`, and `users: [{ ref: { step: order, path: responsible } }]` on a `notify`, where the field may also hold a list. The field holds user ids of the instance.

Such a step also says what it is `about`: a record of a business module, `about: { module: orders, type: order, id: { ref: { step: order, path: id } } }`, or a Data Store with the scope value the row lies in, `about: { dataStore: orders, scope: { region: { ref: { step: order, path: region } } } }`. Whoever may not see it is neither asked nor told. The check is repeated when the person opens or decides the item: once they may no longer see the record, the item is gone for them, and without another decision the run fails after the 7 days. You can add `about` for a fixed person too. A `notify` tells the others and returns how many it left out; if nobody is left, or an `approval` has nobody to ask, the step fails and its message names neither the person nor the record.

## Process rows in batches

An operation marked `batch: true` takes a list or dataset and returns `{ done, failed, failures }`.
`failures` is a dataset of `{ item, code, message }` for retrying individual items. The operation
step completes when the call succeeds, even when some items failed. Messages name the field and
error code, without repeating item values or provider responses.

Use `batch: 500` on a dataset loop to hand each iteration a dataset view: 1,200 rows become
500, 500 and 200 rows. Reference the loop with an empty path to pass that view to an operation,
code step or child Workflow. The loop item limit counts batches; `onItemFailure` still decides
what to do when an iteration itself fails. A batch loop requires a dataset, rather than an
inline list. It shares the parent's objects, permissions and expiry; it does not copy rows.
A view adds `offset` to the dataset reference and reports its own `rowCount`. Its `bytes` is
the parent's upper bound; consumers enforce byte limits against the rows actually read.

## Run independent work together

Load shared data once near the start, then reference that step's output in each analysis.
Use a `parallel` step with `branches: [{ id, name, steps }]` for independent analyses.
Steps within each branch still run in order. Omit `concurrency` to start all branches,
or set a positive integer to limit active branches; the Workflow and instance step slots
still apply. The following step waits for every branch.

The parallel output has one field per branch id containing the output of that branch's
last step. An empty branch returns `null`; an empty parallel returns `{}`. If one branch
fails, its remaining steps are skipped. Other branches, including those waiting for a
concurrency slot, finish before the parallel step fails. Cancelling the run prevents further
steps and branches from starting; calls already in flight finish and record their outcomes.

A `condition` step uses `when: { ref: { step, path }, op, value }`, a `then` step list and an
optional `else` step list. Only the chosen list runs. `equals` and `not_equals` compare JSON
values structurally. `greater_than`, `greater_than_or_equal`, `less_than` and
`less_than_or_equal` compare numbers without converting strings. A missing reference or
an ordered comparison on another type fails the step. Its output is `{ taken, result }`:
`taken` is `then` or `else`, and `result` is the chosen list's last output, or `null` when empty.

Loops, conditions and parallel blocks can nest up to 16 levels. Every step id is unique in
the definition, and branch ids are unique within their parallel block. A step can reference
earlier steps in its own list and in the lists containing it; it cannot reference a sibling
branch or a step inside a finished block. Read the block's output after it joins instead.

Every step should have a plain `description`: where the input comes from, what happens,
and what it hands on or where the result is kept. Step outputs are reused within that run;
a Data Store keeps results needed after it, under that store's access rules.

The existing run reads expose start and finish times for each reached step, including each
branch's steps and the enclosing block. Children name their `containerStepRunId` and
`branch`; parallel step runs include `bodyCounts` for every step directly in a branch,
including steps not yet reached. Branch layout on the canvas is a separate feature.

## Continue a long run

A long loop can continue in a fresh run when it reaches its step or duration budget.
Set `continueAsNew: { position: offset }` on the loop and declare `offset` as an optional
integer in the Workflow's inputs. The next run receives the next row offset. You can
request a smaller history with `after`, for example `{ position: offset, after: 1000 }`.

For a paged source, add `cursor: id` to pass the last completed row’s `id` as the
position input instead. A nonempty page continues and an empty page finishes the
loop. Map that position input into the source operation’s paging parameter.

The runs list groups these histories into one expandable run. Each part has its own
status and a numbered key. Work and usage count once across the parts. Labels and the
failure policy stay with the original run. A change published between parts applies
to the next part, and the list marks the version change. If the new version refuses
the carried input, that part fails and names the field that needs attention.

Until resume positions and finished-step outputs are carried between histories, publishing
and draft test runs refuse these shapes, naming the step and rule in English and German:

- A write, send, notify, approval, child Workflow start, or block containing one before a
  `continueAsNew` loop at the same or any enclosing level. Reads, triggers and code
  steps may precede it; those steps run again in every history.
- A loop, condition or parallel block after a `continueAsNew` loop at the same or any enclosing level.
- A loop with `concurrency` above 1 enclosing a `continueAsNew` loop, at any depth.
  The refusal names both loops: a checkpoint cannot record unfinished sibling items.
  Concurrency on the continuing loop itself remains allowed.
- A condition or parallel block enclosing a `continueAsNew` loop, or inside its body.
  The current checkpoint carries loop positions and cannot represent branch frontiers.
- A `limits.stepRuns` budget smaller than the steps before the loop, the loop containers,
  one item and the tail together. The refusal states the minimum count and the limit.

A `continueAsNew` loop can be the last loop, with non-loop steps after it. These are
publish-time restrictions pending EW-CAN-RESUME, which will resume at step boundaries
without repeating finished work.

Loop outputs `total`, `done` and `failed` cover the whole continuation chain (one Lauf),
including items finished in earlier histories. Later steps reading `each_x.done` or
`each_x.failed`, and a parent reading its child's output, receive these cumulative totals.
The checkpoint carries only fixed-size counts per loop level; it does not keep item results.
