import { countWorkflowFailures } from "./postgres-workflow-failure-counts";
import { and, asc, eq, sql } from "drizzle-orm";
import type { WorkflowRunId, WorkflowRunsStore } from "@work-shape/catalyst-core";
import type { StoreOperations } from "./bind-operations";
import { operationRuns } from "./schema/operationRuns";
import { workflowRuns, workflowStepRuns } from "./schema/workflowRuns";
import {
  runColumns,
  mapRun,
  mapPreview,
  previewOf,
  runIs,
  stepRunIs
} from "./postgres-workflow-run-mapping";

/**
 * Child lineage, output, and the waiting transitions of `workflow` steps and of `operation`
 * steps on an operation that ends later, used by the Workflow Runs store.
 */
export const childWorkflowRunOperations = {
  async lockDefinitionGraph(db, input) {
    const key = `workflow-definition-graph:${input.clientInstanceId}`;
    await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  },
  async lockRunLinks(db, input) {
    const key = `workflow-run-links:${input.clientInstanceId}`;
    await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  },
  async findRunByOperation(db, ref) {
    const [row] = await db
      .select({ ...runColumns, preview: previewOf(workflowRuns.output) })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.clientInstanceId, ref.clientInstanceId),
          eq(workflowRuns.operationRunId, ref.operationRunId)
        )
      );
    if (!row) return undefined;
    const counts = await countWorkflowFailures(db, {
      clientInstanceId: ref.clientInstanceId,
      runIds: [row.id]
    });
    return {
      ...mapRun(row),
      ...mapPreview(row.preview),
      failedDescendantCount: counts.get(row.id) ?? 0
    };
  },
  async findChildRun(db, ref) {
    const [row] = await db
      .select({ ...runColumns, preview: previewOf(workflowRuns.output) })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.clientInstanceId, ref.clientInstanceId),
          sql`${workflowRuns.parentStepRunId} = ${ref.id}`,
          sql`${workflowRuns.status} <> 'continued'`
        )
      );
    if (!row) return undefined;
    const counts = await countWorkflowFailures(db, {
      clientInstanceId: ref.clientInstanceId,
      runIds: [row.id]
    });
    return {
      ...mapRun(row),
      ...mapPreview(row.preview),
      failedDescendantCount: counts.get(row.id) ?? 0
    };
  },
  async listChildRuns(db, ref) {
    const rows = await db
      .select({ ...runColumns, preview: previewOf(workflowRuns.output) })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.clientInstanceId, ref.clientInstanceId),
          eq(workflowRuns.parentRunId, ref.id)
        )
      )
      .orderBy(asc(workflowRuns.createdAt), asc(workflowRuns.id));
    const counts = await countWorkflowFailures(db, {
      clientInstanceId: ref.clientInstanceId,
      runIds: rows.map((row) => row.id)
    });
    return rows.map((row) => ({
      ...mapRun(row),
      ...mapPreview(row.preview),
      failedDescendantCount: counts.get(row.id) ?? 0
    }));
  },
  async listHeldRuns(db, ref) {
    const rows = await db.execute<{
      id: WorkflowRunId;
      workflow: string;
      revision: string;
      starter_run_id: WorkflowRunId | null;
      starter_app_name: string | null;
      starter_app_revision_id: string | null;
      outer_parent: WorkflowRunId | null;
    }>(sql`
      with recursive held(id) as (
        select ${ref.id}::text
        union
        select next.id
        from held
        cross join lateral (
          select child.id
          from ${workflowRuns} as child
          where child.client_instance_id = ${ref.clientInstanceId} and child.parent_run_id = held.id
          union all
          select step.linked_run_id
          from ${workflowStepRuns} as step
          where step.run_id = held.id and step.linked_run_id is not null
          union all
          select earlier.id
          from ${workflowRuns} as run
          cross join lateral (
            values (run.continuation->>'previousRunId'), (run.rerun_of->>'runId')
          ) as earlier(id)
          where run.client_instance_id = ${ref.clientInstanceId}
            and run.id = held.id
            and earlier.id is not null
        ) as next
      )
      select min(run.id) as id, run.workflow, run.definition_revision_id as revision,
        run.starter_run_id, run.starter_app_name, run.starter_app_revision_id,
        case when parent.id is null then run.parent_run_id end as outer_parent
      from held
      join ${workflowRuns} as run
        on run.client_instance_id = ${ref.clientInstanceId} and run.id = held.id
      left join held as parent on parent.id = run.parent_run_id
      group by 2, 3, 4, 5, 6, 7`);
    return [...rows].map((row) => ({
      id: row.id,
      workflow: row.workflow,
      definitionRevisionId: row.revision,
      ...(row.starter_run_id === null ? {} : { starterRunId: row.starter_run_id }),
      ...(row.starter_app_revision_id === null
        ? {}
        : {
            starterApp: {
              name: row.starter_app_name ?? undefined,
              revisionId: row.starter_app_revision_id
            }
          }),
      ...(row.outer_parent === null ? {} : { parentRunId: row.outer_parent })
    }));
  },
  async readRunOutput(db, ref) {
    const [row] = await db
      .select({ output: workflowRuns.output })
      .from(workflowRuns)
      .where(runIs(ref));
    return row?.output ?? undefined;
  },
  async markChildWaiting(db, ref) {
    await db
      .update(workflowStepRuns)
      .set({
        status: "waiting",
        operationRunId: ref.operationRunId,
        effect: ref.call?.effect,
        source: ref.call?.source,
        target: ref.call?.target
      })
      .where(and(stepRunIs(ref), eq(workflowStepRuns.status, "running")));
  },
  async markApprovalWaiting(db, ref) {
    await db
      .update(workflowStepRuns)
      .set({ status: "waiting", approvalRequestId: ref.approvalRequestId })
      .where(and(stepRunIs(ref), eq(workflowStepRuns.status, "running")));
  },
  async waitForOperation(db, ref) {
    // The share lock waits for an end that is being written and holds off one that has
    // not started: the end then reads this step as waiting and wakes it.
    const [call] = await db
      .select({ status: operationRuns.status })
      .from(operationRuns)
      .where(
        and(
          eq(operationRuns.clientInstanceId, ref.clientInstanceId),
          eq(operationRuns.id, ref.operationRunId)
        )
      )
      .for("share");
    if (call?.status !== "running") return false;
    const waiting = await db
      .update(workflowStepRuns)
      .set({
        status: "waiting",
        operationRunId: ref.operationRunId,
        effect: ref.call?.effect,
        source: ref.call?.source,
        target: ref.call?.target
      })
      .where(and(stepRunIs(ref), eq(workflowStepRuns.status, "running")))
      .returning({ id: workflowStepRuns.id });
    return waiting.length > 0;
  }
} satisfies StoreOperations<
  Pick<
    WorkflowRunsStore,
    | "lockDefinitionGraph"
    | "lockRunLinks"
    | "findRunByOperation"
    | "findChildRun"
    | "listChildRuns"
    | "listHeldRuns"
    | "readRunOutput"
    | "markChildWaiting"
    | "markApprovalWaiting"
    | "waitForOperation"
  >
>;
