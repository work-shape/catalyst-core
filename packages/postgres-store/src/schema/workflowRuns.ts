import { WORKFLOW_RETENTION_VERSION } from "../workflow-retention-version";
import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex
} from "drizzle-orm/pg-core";
import type {
  ClientInstanceId,
  JsonObject,
  JsonValue,
  OperationEffect,
  OperationRunActor,
  OperationRunId,
  OperationTarget,
  ServicePrincipalId,
  UserId,
  WorkflowManifest,
  WorkflowConditionOutput,
  WorkflowDatasetReference,
  WorkflowDataSource,
  WorkflowCodeOutcome,
  WorkflowRunBounds,
  WorkflowRunStartedFrom,
  WorkflowRunError,
  WorkflowStagedCode,
  WorkflowStepRunLog,
  WorkflowOutputPreview,
  WorkflowPinnedStep,
  WorkflowRunRerun,
  WorkflowRunId,
  WorkflowRunMode,
  WorkflowRunStatus,
  WorkflowStep,
  WorkflowStepRunId,
  WorkflowStepRunStatus,
  WorkflowTriggerEvent,
  WorkflowTriggerKind
} from "@work-shape/catalyst-core";

/**
 * Who started a run, as its run key is held for: the person or Service Principal, and the API
 * key a person started it with. A child run carries its root's starter. The label is left out,
 * because it changes when the person or the key is renamed.
 */
export function workflowRunStarter(startedBy: AnyColumn | SQL) {
  return [
    sql`(${startedBy} ->> 'kind')`,
    sql`(${startedBy} ->> 'id')`,
    sql`coalesce(${startedBy} -> 'delegatedActor' ->> 'kind', '')`,
    sql`coalesce(${startedBy} -> 'delegatedActor' ->> 'id', '')`
  ];
}

/** The terms of `workflowRunStarter` that name this starter, as the key's index reads them. */
export function workflowRunStarterIs(startedBy: AnyColumn | SQL, starter: OperationRunActor) {
  const values = [
    starter.kind,
    starter.id,
    starter.delegatedActor?.kind ?? "",
    starter.delegatedActor?.id ?? ""
  ];
  return workflowRunStarter(startedBy).map((term, index) => sql`${term} = ${values[index]}`);
}

/**
 * One row per run of a Workflow. It keeps the definition it executes and the id of that
 * revision, so a run that a worker picks up again after a restart never reads a newer one.
 */
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: text("id").$type<WorkflowRunId>().primaryKey(),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    workflow: text("workflow").notNull(),
    definitionRevisionId: text("definition_revision_id").notNull(),
    mode: text("mode").$type<WorkflowRunMode>().notNull(),
    trigger: text("trigger").$type<WorkflowTriggerKind>().notNull(),
    status: text("status").$type<WorkflowRunStatus>().notNull(),
    empty: boolean("empty").notNull().default(false),
    definition: jsonb("definition").$type<WorkflowManifest>(),
    input: jsonb("input").$type<JsonObject>().notNull(),
    checkpoint:
      jsonb("checkpoint").$type<import("@work-shape/catalyst-core").NewWorkflowRun["checkpoint"]>(),
    // The run's result, wrapped so that a result of `null` is kept.
    output: jsonb("output").$type<{ value: JsonValue }>(),
    // A code of the engine and a sentence that may be shown. Never a value of the run.
    error: jsonb("error").$type<WorkflowRunError>(),
    principalId: text("principal_id").$type<ServicePrincipalId>().notNull(),
    // The name the definition gives under `runAs`. A step reads the principal by it.
    principalName: text("principal_name").notNull(),
    principalLabel: text("principal_label").notNull(),
    // Minimized: kind, id and label of who started the run.
    startedBy: jsonb("started_by").$type<OperationRunActor>().notNull(),
    operationRunId: text("operation_run_id").$type<OperationRunId>(),
    // The Workflow run whose operation step or agent's tool started this run, copied to every
    // continuation. Null on every other run, and on runs opened before it was kept.
    starterRunId: text("starter_run_id").$type<WorkflowRunId>(),
    starterAppName: text("starter_app_name"),
    starterAppRevisionId: text("starter_app_revision_id"),
    // Where the data the run holds may come from (WF-OUT): names and ids of revisions. Null on
    // runs opened before it was kept, whose sources are found by the runs around them.
    dataSources: jsonb("data_sources").$type<WorkflowDataSource[]>(),
    parentRunId: text("parent_run_id").$type<WorkflowRunId>(),
    parentStepRunId: text("parent_step_run_id").$type<WorkflowStepRunId>(),
    rootRunId: text("root_run_id").$type<WorkflowRunId>(),
    depth: integer("depth").notNull().default(0),
    itemIndex: integer("item_index"),
    itemLabel: text("item_label"),
    // Nullable for runs finalized before this count existed. Written only by endRun.
    failedItemCount: integer("failed_item_count"),
    stepRunCount: integer("step_run_count").notNull().default(0),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
    // The bounds the run was opened under: its Workflow's limits within the ceilings. A run
    // an earlier release opens gets that release's constants and no concurrency.
    limits: jsonb("limits")
      .$type<WorkflowRunBounds>()
      .notNull()
      .default(sql`'{"durationMs":43200000,"stepRuns":20000,"loopItems":10000}'::jsonb`),
    // Since when every open step of the run waits for something outside it. Null while it works.
    waitingSince: timestamp("waiting_since", { withTimezone: true }),
    // The milliseconds the run spent waiting, which its deadline moved by.
    waitedMs: bigint("waited_ms", { mode: "number" }).notNull().default(0),
    correlationId: text("correlation_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    // Set by a cancel that ended the run: the person, where a person cancelled, and the moment.
    cancelledBy: text("cancelled_by").$type<UserId>(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    // The due time of the schedule that started the run. Null on every other run.
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    // The platform event that started the run: ids, names and counts (EW-4). Null on every
    // other run.
    triggerEvent: jsonb("trigger_event").$type<WorkflowTriggerEvent>(),
    // The run key a start gave the run (EW-13k). Text of a person or a step, never in an audit.
    runKey: text("run_key"),
    labels: jsonb("labels").$type<Record<string, string>>(),
    // The App draft action that started a test run (DP-1): names only. Null on every other run.
    startedFrom: jsonb("started_from").$type<WorkflowRunStartedFrom>(),
    // The steps of a test run that used a pinned output, and their source runs (EW-10): names
    // only. Null on every other run.
    pinnedSteps: jsonb("pinned_steps").$type<WorkflowPinnedStep[]>(),
    // The run this one re-runs from a chosen step, the step and the steps it reused (EW-11):
    // names only. Null on every other run.
    rerunOf: jsonb("rerun_of").$type<WorkflowRunRerun>(),
    continuation: jsonb("continuation").$type<{
      rootRunId: WorkflowRunId;
      previousRunId?: WorkflowRunId;
      successorRunId?: WorkflowRunId;
      number: number;
    }>(),
    // When the run's values and those of its step runs were removed. Null while it has them.
    dataPrunedAt: timestamp("data_pruned_at", { withTimezone: true }),
    // Version of the retention owner that cleared this run. Older marked rows need repair.
    dataPruneVersion: integer("data_prune_version").notNull().default(0)
  },
  (table) => [
    uniqueIndex("workflow_runs_operation_idx").on(table.clientInstanceId, table.operationRunId),
    uniqueIndex("workflow_runs_active_parent_step_idx")
      .on(table.clientInstanceId, table.parentStepRunId)
      .where(sql`${table.status} <> 'continued'`),
    // API projections visit only failure-bearing runs in the requested trees.
    index("workflow_runs_failures_idx")
      .on(table.clientInstanceId, table.rootRunId)
      .where(sql`${table.status} in ('failed', 'limit_reached') or ${table.failedItemCount} > 0`),
    index("workflow_runs_parent_idx").on(table.clientInstanceId, table.parentRunId),
    check("workflow_runs_depth_check", sql`${table.depth} between 0 and 2`),
    check(
      "workflow_runs_lineage_check",
      sql`(${table.parentRunId} is null and ${table.parentStepRunId} is null and ${table.depth} = 0) or (${table.parentRunId} is not null and ${table.parentStepRunId} is not null and ${table.rootRunId} is not null and ${table.depth} > 0)`
    ),
    check("workflow_runs_mode_check", sql`${table.mode} in ('live', 'test')`),
    check(
      "workflow_runs_status_check",
      sql`${table.status} in ('queued', 'running', 'waiting', 'done', 'failed', 'cancelled', 'limit_reached', 'continued')`
    ),
    // A constraint and not an index, so that the table has it before a row refers to it.
    unique("workflow_runs_client_id_key").on(table.clientInstanceId, table.id),
    // What the Usage page counts the runs of a period by (LU-3).
    index("workflow_runs_client_created_idx").on(table.clientInstanceId, table.createdAt),
    // The runs of one Workflow, newest first. Ascending and read backwards: see
    // `operation_runs_list_idx`.
    index("workflow_runs_workflow_list_idx").on(
      table.clientInstanceId,
      table.workflow,
      table.createdAt,
      table.id
    ),
    // One run per Workflow and due time of its schedule: a due time that is fired a second
    // time, by another worker or after a restart, starts nothing.
    uniqueIndex("workflow_runs_scheduled_for_idx")
      .on(table.clientInstanceId, table.workflow, table.scheduledFor)
      .where(sql`${table.scheduledFor} is not null`),
    // One run per Workflow and platform event: an event dispatched a second time, by a retried
    // job or another worker, starts nothing (EW-4).
    uniqueIndex("workflow_runs_trigger_event_idx")
      .on(table.clientInstanceId, table.workflow, sql`(${table.triggerEvent} ->> 'id')`)
      .where(sql`${table.triggerEvent} is not null`),
    // A run key exists once per Workflow, mode and starter among the runs that are open or
    // `done`: a start that meets it starts nothing and is answered that run. Another starter's
    // run with the same key is not met, so a key tells no one whether someone else holds it. A
    // run that ended `failed`, `cancelled` or `limit_reached` leaves the index and so gives its
    // key up.
    uniqueIndex("workflow_runs_active_starter_run_key_idx")
      .on(
        table.clientInstanceId,
        table.workflow,
        table.mode,
        ...workflowRunStarter(table.startedBy),
        table.runKey
      )
      .where(
        sql`${table.runKey} is not null and ${table.status} not in ('failed', 'cancelled', 'limit_reached', 'continued')`
      ),
    // Expiry and repair each have an indexed range, including an empty final pass.
    index("workflow_runs_retention_idx")
      .on(table.clientInstanceId, table.finishedAt, table.id)
      .where(
        sql`${table.dataPruneVersion} < ${sql.raw(String(WORKFLOW_RETENTION_VERSION))} and ${table.dataPrunedAt} is null and ${table.finishedAt} is not null`
      ),
    index("workflow_runs_retention_repair_idx")
      .on(table.clientInstanceId, table.finishedAt, table.id)
      .where(
        sql`${table.dataPruneVersion} < ${sql.raw(String(WORKFLOW_RETENTION_VERSION))} and ${table.dataPrunedAt} is not null and ${table.finishedAt} is not null`
      ),
    // Kept for the previous release while its workers drain.
    index("workflow_runs_data_prune_idx")
      .on(table.clientInstanceId, table.finishedAt)
      .where(sql`${table.dataPrunedAt} is null and ${table.finishedAt} is not null`)
  ]
);

/**
 * One row per step a run reached, and inside a loop one per step and item. It is what a run is
 * taken up again from: a row exists once per run and path (`key`), so a worker that starts
 * after another died finds what ended and starts nothing of it again.
 */
export const workflowStepRuns = pgTable(
  "workflow_step_runs",
  {
    id: text("id").$type<WorkflowStepRunId>().primaryKey(),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    runId: text("run_id").$type<WorkflowRunId>().notNull(),
    stepId: text("step_id").notNull(),
    stepType: text("step_type").$type<WorkflowStep["type"]>().notNull(),
    key: text("key").notNull(),
    // The step run of the block that holds the step, and the branch of that block.
    containerStepRunId: text("container_step_run_id").$type<WorkflowStepRunId>(),
    branch: text("branch"),
    iteration: integer("iteration"),
    // What the loop's `itemLabel` field holds for the item, cut by the engine.
    iterationLabel: text("iteration_label"),
    status: text("status").$type<WorkflowStepRunStatus>().notNull(),
    attempt: integer("attempt").notNull().default(0),
    // Block execution state (loop items or a condition's decision), and cut input previews.
    input: jsonb("input").$type<{
      taken?: WorkflowConditionOutput["taken"];
      preview?: WorkflowOutputPreview;
      items?: JsonValue[];
      dataset?: WorkflowDatasetReference;
      total?: number;
      last?: string;
      first?: string;
      started?: number;
      ended?: number;
    }>(),
    // The step's output, wrapped so that an output of `null` is kept.
    output: jsonb("output").$type<{ value: JsonValue }>(),
    operationRunId: text("operation_run_id").$type<OperationRunId>(),
    // Of an `agent` step: the Agent Run the step waits for.
    agentRunId: text("agent_run_id"),
    // Of an `approval` step: the Approval Request the step waits for.
    approvalRequestId: text("approval_request_id"),
    // Of a `workflow` step whose start a run key answered: the run it waits for and does not own.
    linkedRunId: text("linked_run_id").$type<WorkflowRunId>(),
    // Of an operation step: what its operation does and the name of what it belongs to.
    effect: text("effect").$type<OperationEffect>(),
    source: text("source"),
    // Where its call went (ADR-0031): `live`, `test`, or `dry_run` for a simulated step of a
    // test run. Missing on a step run a release before EW-5t wrote.
    target: text("target").$type<OperationTarget>(),
    // Of a step of a test run: what a run of the published revision would ask for here, where
    // the tester's start satisfied a `confirm` (EW-5t). Only `approval`.
    publishedWouldAsk: text("published_would_ask").$type<"approval">(),
    // Of a code step: what its container is given while it waits for the sandbox, how its
    // script ended before the engine has read that, and what the script wrote beside its result.
    staged: jsonb("staged").$type<WorkflowStagedCode>(),
    codeOutcome: jsonb("code_outcome").$type<WorkflowCodeOutcome>(),
    log: jsonb("log").$type<WorkflowStepRunLog>(),
    error: jsonb("error").$type<WorkflowRunError>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true })
  },
  (table) => [
    check(
      "workflow_step_runs_status_check",
      sql`${table.status} in ('queued', 'running', 'waiting', 'done', 'failed', 'cancelled')`
    ),
    check(
      "workflow_step_runs_target_check",
      sql`${table.target} is null or ${table.target} in ('live', 'test', 'dry_run')`
    ),
    check(
      "workflow_step_runs_published_would_ask_check",
      sql`${table.publishedWouldAsk} is null or ${table.publishedWouldAsk} = 'approval'`
    ),
    check(
      "workflow_step_runs_iteration_check",
      sql`${table.iteration} is null or ${table.containerStepRunId} is not null`
    ),
    foreignKey({
      name: "workflow_step_runs_run_fk",
      columns: [table.clientInstanceId, table.runId],
      foreignColumns: [workflowRuns.clientInstanceId, workflowRuns.id]
    }).onDelete("cascade"),
    // One step run per place of a run: a step is never started twice for the same item.
    uniqueIndex("workflow_step_runs_key_idx").on(table.runId, table.key),
    // The step runs of a run in the order they were created.
    index("workflow_step_runs_list_idx").on(table.runId, table.createdAt, table.id),
    // The step runs of one block, by step and item: its counts, and the step an inner step
    // refers to.
    index("workflow_step_runs_container_idx")
      .on(table.containerStepRunId, table.stepId, table.iteration)
      .where(sql`${table.containerStepRunId} is not null`),
    // The steps that wait for an Operation Run, which its end wakes (EW-ASYNC).
    index("workflow_step_runs_waiting_operation_idx")
      .on(table.operationRunId)
      .where(sql`${table.status} = 'waiting'`),
    // The steps linked to a run, which its end wakes (EW-13k).
    index("workflow_step_runs_linked_run_idx")
      .on(table.linkedRunId)
      .where(sql`${table.linkedRunId} is not null`)
  ]
);
