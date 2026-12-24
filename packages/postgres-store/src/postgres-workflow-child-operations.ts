import { countWorkflowFailures } from "./postgres-workflow-failure-counts";
import { and, asc, eq, sql } from "drizzle-orm";
import type {
  WorkflowDataSource,
  WorkflowRunId,
  WorkflowRunsStore,
  WorkflowTriggerKind
} from "@work-shape/catalyst-core";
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
    // The columns travel with the recursion, so nothing is joined to the whole table after it.
    const columns = (run: string) =>
      sql.raw(
        [
          "id",
          "workflow",
          "definition_revision_id",
          "trigger",
          "starter_run_id",
          "starter_app_name",
          "starter_app_revision_id",
          "parent_run_id",
          "data_sources"
        ]
          .map((column) => `${run}.${column}`)
          .concat(
            `${run}.continuation->>'previousRunId' as previous_run_id`,
            `${run}.rerun_of->>'runId' as rerun_run_id`
          )
          .join(", ")
      );
    // A child is found by the step that owns it, one row by its index. By `parent_run_id` Postgres
    // reads the whole table for each run once one parent has most of the children. An earlier
    // history of a child follows from the last one. The runs that started linked ones differ by
    // their revision and trigger alone where nothing started them and they took nothing over:
    // one stands for all, or a feed's start would ask every earlier run of the feed. A run that
    // keeps its data sources names all it holds there, so the walk ends at it.
    const rows = await db.transaction(async (tx) => {
      // Postgres guesses far too many rows for the recursion where runs have many children, and
      // then compiles the query for 300 ms to read a handful.
      await tx.execute(sql`set local jit = off`);
      return tx.execute<{
        id: WorkflowRunId;
        workflow: string;
        revision: string;
        trigger: WorkflowTriggerKind;
        starter_run_id: WorkflowRunId | null;
        starter_app_name: string | null;
        starter_app_revision_id: string | null;
        outer_parent: WorkflowRunId | null;
        data_sources: WorkflowDataSource[] | null;
      }>(sql`
        with recursive held as (
          select ${columns("run")}
          from ${workflowRuns} as run
          where run.client_instance_id = ${ref.clientInstanceId} and run.id = ${ref.id}
          union
          select next.*
          from held
          cross join lateral (
            select ${columns("child")}
            from ${workflowStepRuns} as step
            join ${workflowRuns} as child
              on child.client_instance_id = ${ref.clientInstanceId}
                and child.parent_step_run_id = step.id and child.status <> 'continued'
            where step.run_id = held.id and step.step_type = 'workflow'
            union all
            select ${columns("linked")}
            from ${workflowStepRuns} as step
            join ${workflowRuns} as linked
              on linked.client_instance_id = ${ref.clientInstanceId} and linked.id = step.linked_run_id
            where step.run_id = held.id and step.linked_run_id is not null
            union all
            select ${columns("earlier")}
            from ${workflowRuns} as earlier
            where earlier.client_instance_id = ${ref.clientInstanceId}
              and earlier.id in (held.previous_run_id, held.rerun_run_id)
          ) as next
          where held.data_sources is null
        )
        select min(run.id) as id, run.workflow, run.definition_revision_id as revision, run.trigger,
          min(run.starter_run_id) as starter_run_id, run.starter_app_name,
          run.starter_app_revision_id, min(run.outer_parent) as outer_parent, run.data_sources
        from (
          select run.*, case when parent.id is null then run.parent_run_id end as outer_parent
          from held as run
          left join held as parent on parent.id = run.parent_run_id
        ) as run
        left join ${workflowRuns} as first
          on first.client_instance_id = ${ref.clientInstanceId}
            and first.id = coalesce(run.starter_run_id, run.outer_parent)
            and first.starter_run_id is null and first.starter_app_revision_id is null
            and first.parent_run_id is null and first.operation_run_id is null
            and first.rerun_of is null and first.continuation is null
        group by run.workflow, run.definition_revision_id, run.trigger, run.starter_app_name,
          run.starter_app_revision_id, run.data_sources, run.starter_run_id is null,
          run.outer_parent is null,
          first.definition_revision_id, first.trigger,
          case when first.id is null then run.starter_run_id end,
          case when first.id is null then run.outer_parent end`);
    });
    return [...rows].map((row) => ({
      id: row.id,
      workflow: row.workflow,
      definitionRevisionId: row.revision,
      trigger: row.trigger,
      ...(row.starter_run_id === null ? {} : { starterRunId: row.starter_run_id }),
      ...(row.starter_app_revision_id === null
        ? {}
        : {
            starterApp: {
              name: row.starter_app_name ?? undefined,
              revisionId: row.starter_app_revision_id
            }
          }),
      ...(row.outer_parent === null ? {} : { parentRunId: row.outer_parent }),
      ...(row.data_sources === null ? {} : { dataSources: row.data_sources })
    }));
  },
  async readRunDataSources(db, ref) {
    const [row] = await db
      .select({ dataSources: workflowRuns.dataSources })
      .from(workflowRuns)
      .where(runIs(ref));
    return row && (row.dataSources === null ? {} : { dataSources: row.dataSources });
  },
  async keepRunDataSources(db, { dataSources, ...ref }) {
    await db.update(workflowRuns).set({ dataSources }).where(runIs(ref));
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
    | "readRunDataSources"
    | "keepRunDataSources"
    | "readRunOutput"
    | "markChildWaiting"
    | "markApprovalWaiting"
    | "waitForOperation"
  >
>;
