import { lockAgentRunConversations } from "./postgres-agent-run-locks";
import { expireOperationRunsAndResumeAgents } from "./postgres-operation-run-expiry";
import {
  INTERRUPTED_RUN_ERROR,
  WAITING_OPERATION_RUN_STATUSES,
  type ClientInstanceId,
  type OperationRun,
  type OperationRunDecision,
  type OperationRunStatus,
  type OperationRunStore
} from "@work-shape/catalyst-core";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  notInArray,
  ne,
  or,
  sql,
  type SQL
} from "drizzle-orm";
import { resumeAgentRunAfterApproval } from "./postgres-agent-run-approval-resume";
import { wakeStepsWaitingFor } from "./postgres-workflow-operation-wake";
import { keysetFilter } from "./paging";
import type { StoreOperations } from "./bind-operations";
import { type PostgresConnection } from "./postgres-database";
import { conversations } from "./schema/conversations";
import { operationRuns } from "./schema/operationRuns";
import { approvalRequests } from "./schema/approvals";
import { agentRuns } from "./schema/agentRuns";
import { workflowRuns } from "./schema/workflowRuns";
import { callOfPrunedRun, jsonb } from "./postgres-pruned-run";

const OPEN_RUN_STATUSES = [
  "running",
  "pending_confirmation",
  "pending_approval"
] as const satisfies readonly OperationRunStatus[];

// Shared by candidate selection and deletion so a pending settlement cannot fill a prune batch.
const NO_PENDING_REQUEST = sql`not exists (
  select 1 from ${approvalRequests}
  where ${approvalRequests.clientInstanceId} = ${operationRuns.clientInstanceId}
    and ${approvalRequests.payload}->>'runId' = ${operationRuns.id}
    and ${approvalRequests.status} = 'pending'
)`;

type OperationRunRow = typeof operationRuns.$inferSelect;

// A call of a Workflow run whose values are pruned, such as one approved before the prune and
// executed after it, keeps what the prune left: a changing call's answer and a decider's
// comment are not written. The call itself runs as any other.

/** The answer of an ended call as written. */
const outputOf = (output: OperationRunRow["output"] | undefined) =>
  output === undefined
    ? undefined
    : sql`case when ${operationRuns.effect} <> 'reading' and ${callOfPrunedRun} then null
        else ${jsonb(output)} end`;

/** The error of an ended call as written: a denial's comment is a decider's comment. */
export function errorOf(error: OperationRunRow["error"]): OperationRunRow["error"] | SQL {
  if (typeof error?.denial !== "object" || !("comment" in error.denial)) return error;
  return sql`case when ${callOfPrunedRun} then ${jsonb(error)} #- '{denial,comment}'
    else ${jsonb(error)} end`;
}

/** A decision as written. */
export function decisionOf(decision: OperationRunDecision): OperationRunDecision | SQL {
  if (decision.comment === undefined) return decision;
  const { comment: _comment, ...kept } = decision;
  return sql`case when ${callOfPrunedRun} then ${jsonb(kept)} else ${jsonb(decision)} end`;
}
type Input<Method extends keyof OperationRunStore> = Parameters<OperationRunStore[Method]>[0];

async function createOperationRun(
  db: PostgresConnection,
  run: Input<"create">
): Promise<OperationRun | undefined> {
  const startedAt = new Date(run.startedAt);
  const [row] = await db
    .insert(operationRuns)
    .values({
      id: run.id,
      clientInstanceId: run.clientInstanceId,
      operation: run.operation,
      effect: run.effect,
      actorKind: run.actor.kind,
      actorId: run.actor.id,
      actor: run.actor,
      ownerUserId: run.ownerUserId,
      collaborationWorkspaceId: run.workspaceId ?? conversationWorkspace(run),
      originKind: run.origin.kind,
      origin: run.origin,
      target: run.target,
      conversationId: run.conversationId,
      idempotencyKey: run.idempotencyKey,
      inputHash: run.inputHash,
      status: "running",
      correlationId: run.correlationId,
      createdAt: startedAt,
      startedAt,
      updatedAt: startedAt
    })
    // The key is taken. A failed run of the same call is handed out again, as its next attempt,
    // only where it is a read, failed before its implementation started, or was interrupted
    // and its operation is one that is called again under its key. Every other holder
    // of the key leaves this statement without a row: a changing call that failed or was
    // interrupted may have changed something, and running it again would repeat it.
    .onConflictDoUpdate({
      target: [
        operationRuns.clientInstanceId,
        operationRuns.actorKind,
        operationRuns.actorId,
        operationRuns.idempotencyKey
      ],
      targetWhere: sql`${operationRuns.idempotencyKey} is not null`,
      set: {
        status: "running",
        attempt: sql`${operationRuns.attempt} + 1`,
        error: null,
        // The next attempt asks for its own place within the operation's limits.
        admittedAt: null,
        correlationId: run.correlationId,
        startedAt,
        finishedAt: null,
        updatedAt: startedAt
      },
      setWhere: and(
        eq(operationRuns.status, "failed"),
        eq(operationRuns.operation, run.operation),
        eq(operationRuns.inputHash, run.inputHash),
        or(
          eq(operationRuns.effect, "reading"),
          sql`${operationRuns.error}->>'unexecuted' = 'true'`,
          // An operation that is called again under the key of a call that was cut off.
          run.takesInterrupted
            ? sql`${operationRuns.error}->>'code' = ${INTERRUPTED_RUN_ERROR.code}`
            : undefined
        )
      )
    })
    .returning();
  return row ? mapOperationRun(row) : undefined;
}

/**
 * Takes a place within the windows of an operation's limits. One lock for the instance and the
 * operation orders every taker, so a call counts each place taken before it, in this process or
 * another. A place is the moment its call took it; a call that ended as changing nothing, such
 * as a mail whose provider could not be reached, gives its place back.
 */
async function admitOperationRunWithinLimits(
  db: PostgresConnection,
  input: Input<"admitWithinLimits">
): Promise<Awaited<ReturnType<OperationRunStore["admitWithinLimits"]>>> {
  const at = new Date(input.at);
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["operation-limits", input.clientInstanceId, input.operation])}, 0))`
    );
    for (const [index, window] of input.windows.entries()) {
      const since = new Date(at.getTime() - window.seconds * 1000);
      const held = and(
        eq(operationRuns.clientInstanceId, input.clientInstanceId),
        eq(operationRuns.operation, input.operation),
        eq(operationRuns.target, "live"),
        ne(operationRuns.id, input.id),
        gt(operationRuns.admittedAt, since),
        sql`not (${operationRuns.status} = 'failed' and coalesce(${operationRuns.error}->>'unexecuted', 'false') = 'true')`,
        // The runs of one Workflow and their children: the call's run or one it descends from.
        window.workflow === undefined
          ? undefined
          : sql`exists (
              with recursive chain(id, parent_run_id, workflow) as (
                select step_run.id, step_run.parent_run_id, step_run.workflow
                from ${workflowRuns} as step_run
                where step_run.client_instance_id = ${input.clientInstanceId}
                  and step_run.id = ${operationRuns.origin}->>'workflowRunId'
                union all
                select parent.id, parent.parent_run_id, parent.workflow
                from ${workflowRuns} as parent
                join chain on parent.id = chain.parent_run_id
                where parent.client_instance_id = ${input.clientInstanceId}
              )
              select 1 from chain where chain.workflow = ${window.workflow}
            )`
      );
      const [counted] = await tx
        .select({ calls: sql<number>`count(*)::int` })
        .from(operationRuns)
        .where(held);
      const calls = counted?.calls ?? 0;
      if (calls < window.calls) continue;
      // One more call fits once the oldest places beyond the window's room have left it.
      const [freeing] = await tx
        .select({ admittedAt: operationRuns.admittedAt })
        .from(operationRuns)
        .where(held)
        .orderBy(asc(operationRuns.admittedAt))
        .offset(calls - window.calls)
        .limit(1);
      const taken = freeing?.admittedAt ?? at;
      return {
        admitted: false,
        window: index,
        roomAt: new Date(taken.getTime() + window.seconds * 1000).toISOString()
      };
    }
    const [row] = await tx
      .update(operationRuns)
      .set({ admittedAt: at })
      .where(
        and(
          eq(operationRuns.clientInstanceId, input.clientInstanceId),
          eq(operationRuns.id, input.id),
          eq(operationRuns.status, "running")
        )
      )
      .returning({ id: operationRuns.id });
    if (!row) throw new Error(`Operation run '${input.id}' is not running`);
    return { admitted: true };
  });
}

async function recordEndedOperationRun(
  db: PostgresConnection,
  run: Input<"recordEnded">
): Promise<OperationRun> {
  const { end } = run;
  const startedAt = new Date(run.startedAt);
  const finishedAt = new Date(end.finishedAt);
  const [row] = await db
    .insert(operationRuns)
    .values({
      id: run.id,
      clientInstanceId: run.clientInstanceId,
      operation: run.operation,
      effect: run.effect,
      actorKind: run.actor.kind,
      actorId: run.actor.id,
      actor: run.actor,
      ownerUserId: run.ownerUserId,
      collaborationWorkspaceId: run.workspaceId ?? conversationWorkspace(run),
      originKind: run.origin.kind,
      origin: run.origin,
      target: run.target,
      conversationId: run.conversationId,
      inputHash: run.inputHash,
      status: end.status,
      error: end.status === "denied" ? { ...end.error, denial: end.denial } : end.error,
      correlationId: run.correlationId,
      createdAt: startedAt,
      startedAt,
      finishedAt,
      updatedAt: finishedAt
    })
    .returning();
  if (!row) {
    throw new Error(`Operation run '${run.id}' was not written`);
  }
  return mapOperationRun(row);
}

/** A call a conversation caused happens in that conversation's workspace. */
function conversationWorkspace(run: Pick<Input<"create">, "clientInstanceId" | "conversationId">) {
  return run.conversationId === undefined
    ? undefined
    : sql`(select ${conversations.collaborationWorkspaceId} from ${conversations}
        where ${conversations.clientInstanceId} = ${run.clientInstanceId}
          and ${conversations.id} = ${run.conversationId})`;
}

async function finishOperationRun(
  db: PostgresConnection,
  input: Input<"finish">
): Promise<OperationRun | undefined> {
  const { end } = input;
  const finishedAt = new Date(end.finishedAt);
  const [row] = await db
    .update(operationRuns)
    .set({
      status: end.status,
      updatedAt: finishedAt,
      ...(end.status === "pending_approval"
        ? {
            approvalRequestId: end.approvalRequestId,
            inputRef: end.inputRef,
            expiresAt: new Date(end.expiresAt)
          }
        : end.status === "pending_confirmation"
          ? {
              inputRef: end.inputRef,
              expiresAt: new Date(end.expiresAt),
              // A confirmation that waits in its person's Inbox names its item.
              ...(end.approvalRequestId ? { approvalRequestId: end.approvalRequestId } : {}),
              ...(end.offersAlwaysAllow ? { offersAlwaysAllow: true } : {})
            }
          : { finishedAt }),
      ...(end.status === "done"
        ? {
            output: outputOf(end.output),
            resultBytes: end.resultBytes,
            resultRef: end.resultRef,
            // A run that was approved keeps the decision it was taken with.
            ...(end.decision ? { decision: decisionOf(end.decision) } : {}),
            usage: end.usage
          }
        : {}),
      ...(end.status === "failed" ? { error: end.error } : {}),
      ...(end.status === "denied" ? { error: errorOf({ ...end.error, denial: end.denial }) } : {})
    })
    .where(
      and(
        identity(input),
        eq(operationRuns.status, "running"),
        // The writer of an attempt that a later call took over ends nothing.
        input.attempt === undefined ? undefined : eq(operationRuns.attempt, input.attempt)
      )
    )
    .returning();
  return row ? mapOperationRun(row) : undefined;
}

async function findOperationRunByIdempotencyKey(
  db: PostgresConnection,
  input: Input<"findByIdempotencyKey">
): Promise<OperationRun | undefined> {
  const [row] = await db
    .select()
    .from(operationRuns)
    .where(
      and(
        eq(operationRuns.clientInstanceId, input.clientInstanceId),
        eq(operationRuns.actorKind, input.actor.kind),
        eq(operationRuns.actorId, input.actor.id),
        eq(operationRuns.idempotencyKey, input.idempotencyKey)
      )
    )
    .limit(1);
  return row ? mapOperationRun(row) : undefined;
}

async function getOperationRun(
  db: PostgresConnection,
  input: Input<"get">
): Promise<OperationRun | undefined> {
  const [row] = await db.select().from(operationRuns).where(identity(input)).limit(1);
  return row ? mapOperationRun(row) : undefined;
}

async function listOperationRuns(
  db: PostgresConnection,
  input: Input<"list">
): Promise<OperationRun[]> {
  const { filters = {} } = input;
  const rows = await db
    .select()
    .from(operationRuns)
    .where(
      and(
        eq(operationRuns.clientInstanceId, input.clientInstanceId),
        filters.operation === undefined
          ? undefined
          : eq(operationRuns.operation, filters.operation),
        filters.effect === undefined ? undefined : eq(operationRuns.effect, filters.effect),
        filters.status === undefined ? undefined : eq(operationRuns.status, filters.status),
        filters.actorId === undefined ? undefined : eq(operationRuns.actorId, filters.actorId),
        filters.originKind === undefined
          ? undefined
          : eq(operationRuns.originKind, filters.originKind),
        filters.workspaceId === undefined
          ? undefined
          : eq(operationRuns.collaborationWorkspaceId, filters.workspaceId),
        filters.since === undefined
          ? undefined
          : gte(operationRuns.createdAt, new Date(filters.since)),
        keysetFilter(input.page, [operationRuns.createdAt, operationRuns.id], true)
      )
    )
    .orderBy(desc(operationRuns.createdAt), desc(operationRuns.id))
    .limit(input.page?.limit ?? 2147483647);
  return rows.map(mapOperationRun);
}

async function resumeOperationRun(
  db: PostgresConnection,
  input: Input<"resume">
): Promise<OperationRun | undefined> {
  const startedAt = new Date(input.startedAt);
  const [row] = await db
    .update(operationRuns)
    .set({
      status: "running",
      decision: decisionOf(input.decision),
      startedAt,
      updatedAt: startedAt
    })
    // Only a run that still waits and whose time has not run out is taken, so an approval and
    // the expiry of the same run never both win. A confirmed call has had its decision in time
    // and waits only for the worker of its Agent Run.
    .where(
      and(
        identity(input),
        or(
          and(
            eq(operationRuns.status, "pending_approval"),
            or(
              isNull(operationRuns.expiresAt),
              sql`${operationRuns.expiresAt} > now()`,
              sql`${operationRuns.decision}->>'mode' = 'approved'`
            )
          ),
          and(
            eq(operationRuns.status, "pending_confirmation"),
            sql`${operationRuns.decision}->>'mode' = 'confirmed'`
          )
        )
      )
    )
    .returning();
  return row ? mapOperationRun(row) : undefined;
}

async function endWaitingOperationRun(
  db: PostgresConnection,
  input: Input<"endWaiting">
): Promise<OperationRun | undefined> {
  const { end } = input;
  const finishedAt = new Date(end.finishedAt);
  const [row] = await db
    .update(operationRuns)
    .set({
      status: end.status,
      finishedAt,
      updatedAt: finishedAt,
      error: errorOf(end.status === "denied" ? { ...end.error, denial: end.denial } : end.error),
      ...(input.decision ? { decision: decisionOf(input.decision) } : {})
    })
    .where(and(identity(input), inArray(operationRuns.status, WAITING_OPERATION_RUN_STATUSES)))
    .returning();
  return row ? mapOperationRun(row) : undefined;
}

async function markOperationRunsExpired(
  db: PostgresConnection,
  input: Input<"markExpired">
): Promise<OperationRun[]> {
  const rows = await expireOperationRunsAndResumeAgents(db, input);
  return rows.map(mapOperationRun);
}

async function listOperationRunsRunningSince(
  db: PostgresConnection,
  input: Input<"listRunningSince">
): Promise<OperationRun[]> {
  const rows = await db
    .select()
    .from(operationRuns)
    .where(
      and(
        eq(operationRuns.clientInstanceId, input.clientInstanceId),
        eq(operationRuns.status, "running"),
        lt(operationRuns.startedAt, new Date(input.startedBefore))
      )
    )
    .orderBy(asc(operationRuns.startedAt))
    .limit(input.limit);
  return rows.map(mapOperationRun);
}

/**
 * The Connection operations that ran in the conversation and its run threads, at any depth.
 * A refused, expired or waiting call did not run, nor did a failed one that was never carried
 * out. Read through the conversation index, one tree of threads at a time.
 */
async function connectionOperationsInConversation(
  db: PostgresConnection,
  input: Input<"connectionOperationsIn">
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ operation: operationRuns.operation })
    .from(operationRuns)
    .where(
      and(
        eq(operationRuns.clientInstanceId, input.clientInstanceId),
        sql`${operationRuns.conversationId} in (
          with recursive tree(id) as (
            select ${input.conversationId}::text
            union
            select thread.id
            from ${conversations} as thread
            join tree on thread.parent_conversation_id = tree.id
            where thread.client_instance_id = ${input.clientInstanceId}
          )
          select id from tree
        )`,
        sql`${operationRuns.operation} like 'connection.%'`,
        inArray(operationRuns.status, ["running", "done", "failed"]),
        sql`not (${operationRuns.status} = 'failed' and coalesce(${operationRuns.error}->>'unexecuted', 'false') = 'true')`
      )
    );
  return rows.map((row) => row.operation);
}

async function deleteOperationRunsOfConversations(
  db: PostgresConnection,
  input: Input<"deleteOfConversations">
): Promise<number> {
  if (input.conversationIds.length === 0) return 0;
  return deleteOperationRunsAndRequests(
    db,
    input.clientInstanceId,
    sql`${operationRuns.clientInstanceId} = ${input.clientInstanceId}
      and ${inArray(operationRuns.conversationId, [...input.conversationIds])}`
  );
}

async function deleteOperationRunsWithoutConversationOlderThan(
  db: PostgresConnection,
  input: Input<"deleteWithoutConversationOlderThan">
): Promise<number> {
  const old = db
    .select({ id: operationRuns.id })
    .from(operationRuns)
    .where(
      and(
        eq(operationRuns.clientInstanceId, input.clientInstanceId),
        isNull(operationRuns.conversationId),
        // A run that still runs or waits is not history yet, whatever its age.
        notInArray(operationRuns.status, [...OPEN_RUN_STATUSES]),
        NO_PENDING_REQUEST,
        // The cutoff is the database's: its clock stamped the rows.
        lt(operationRuns.createdAt, sql`now() - make_interval(days => ${input.days})`)
      )
    )
    .orderBy(asc(operationRuns.createdAt))
    .limit(input.limit);
  return deleteOperationRunsAndRequests(db, input.clientInstanceId, inArray(operationRuns.id, old));
}

/** A decided request is history of its call and leaves atomically with that Operation Run.
 * Conversation cleanup settles waiting calls first; age pruning selects only ended runs.
 * More than one request may name a run when a confirmation handed it to an approver.
 * Keep the run ids inside the statement: one conversation can have more than a batch of runs.
 */
async function deleteOperationRunsAndRequests(
  db: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  filter: SQL
): Promise<number> {
  // A settlement can lag the end of its run. Keep both for the next cleanup pass.
  const removed = db.$with("removed_runs").as(
    db
      .delete(operationRuns)
      .where(and(eq(operationRuns.clientInstanceId, clientInstanceId), filter, NO_PENDING_REQUEST))
      .returning({ id: operationRuns.id })
  );
  const requests = db.$with("removed_requests").as(
    db
      .delete(approvalRequests)
      .where(
        and(
          eq(approvalRequests.clientInstanceId, clientInstanceId),
          inArray(
            sql`${approvalRequests.payload}->>'runId'`,
            db.select({ id: removed.id }).from(removed)
          ),
          ne(approvalRequests.status, "pending")
        )
      )
      .returning({ id: approvalRequests.id })
  );
  const [row] = await db
    .with(removed, requests)
    .select({ count: sql<number>`count(*)::int` })
    .from(removed);
  return row?.count ?? 0;
}

/** Old releases and a conversation-deletion race can leave requests without their run. */
async function deleteOrphanedRequests(
  db: PostgresConnection,
  input: Input<"deleteOrphanedRequests">
): Promise<number> {
  const orphaned = db
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.clientInstanceId, input.clientInstanceId),
        inArray(approvalRequests.kind, [...input.kinds]),
        ne(approvalRequests.status, "pending"),
        sql`not (${approvalRequests.status} = 'approved' and
      coalesce(${approvalRequests.applyResult}->>'execution', '') = 'queued')`,
        sql`${approvalRequests.payload}->>'runId' is not null`,
        sql`not exists (select 1 from ${operationRuns}
      where ${operationRuns.clientInstanceId} = ${approvalRequests.clientInstanceId}
        and ${operationRuns.id} = ${approvalRequests.payload}->>'runId')`
      )
    )
    .orderBy(asc(approvalRequests.createdAt), asc(approvalRequests.id))
    .limit(input.limit);
  const rows = await db
    .delete(approvalRequests)
    .where(
      and(
        eq(approvalRequests.clientInstanceId, input.clientInstanceId),
        inArray(approvalRequests.id, orphaned)
      )
    )
    .returning({ id: approvalRequests.id });
  return rows.length;
}

async function markOperationRunInterrupted(
  db: PostgresConnection,
  input: Input<"markInterrupted">
): Promise<OperationRun | undefined> {
  const [row] = await db
    .update(operationRuns)
    .set({
      status: "failed",
      error: INTERRUPTED_RUN_ERROR,
      finishedAt: sql`now()`,
      updatedAt: sql`now()`
    })
    .where(
      and(
        identity(input),
        eq(operationRuns.status, "running"),
        input.recoverAfter !== undefined
          ? sql`${operationRuns.output}->'value'->>'recoverAfter' = ${input.recoverAfter}`
          : undefined
      )
    )
    .returning();
  return row ? mapOperationRun(row) : undefined;
}

function identity(input: Pick<Input<"get">, "clientInstanceId" | "id">) {
  return and(
    eq(operationRuns.clientInstanceId, input.clientInstanceId),
    // The id may be any text a caller named, so it is compared as text, not as a known id.
    eq(operationRuns.id, sql`${input.id}`)
  );
}

/** Take the Workflow run's share lock before locking any rows the prune also updates. */
export async function lockRunOfCall(
  tx: PostgresConnection,
  ref: Pick<Input<"get">, "clientInstanceId" | "id">
): Promise<void> {
  await tx.select({ pruned: callOfPrunedRun }).from(operationRuns).where(identity(ref));
}

export function mapOperationRun(row: OperationRunRow): OperationRun {
  return {
    id: row.id,
    clientInstanceId: row.clientInstanceId,
    operation: row.operation,
    effect: row.effect,
    actor: row.actor,
    ownerUserId: row.ownerUserId ?? undefined,
    ...(row.offersAlwaysAllow ? { offersAlwaysAllow: true as const } : {}),
    workspaceId: row.collaborationWorkspaceId ?? undefined,
    origin: row.origin,
    target: row.target,
    conversationId: row.conversationId ?? undefined,
    idempotencyKey: row.idempotencyKey ?? undefined,
    inputHash: row.inputHash,
    inputRef: row.inputRef ?? undefined,
    status: row.status,
    attempt: row.attempt,
    decision: row.decision ?? undefined,
    approvalRequestId: row.approvalRequestId ?? undefined,
    output: row.output ?? undefined,
    resultRef: row.resultRef ?? undefined,
    resultBytes: row.resultBytes ?? undefined,
    error: row.error
      ? {
          code: row.error.code,
          message: row.error.message,
          ...(row.error.reason === undefined ? {} : { reason: row.error.reason }),
          ...(row.error.unexecuted ? { unexecuted: true } : {})
        }
      : undefined,
    denial: row.error?.denial,
    usage: row.usage ?? undefined,
    correlationId: row.correlationId,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString(),
    finishedAt: row.finishedAt?.toISOString(),
    expiresAt: row.expiresAt?.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  };
}

/**
 * `enqueued` hears of every job the store queues: the job of a Workflow step that waited for a
 * run that ended.
 */
export function operationRunOperations(enqueued: () => void = () => undefined) {
  const settle = async (
    db: PostgresConnection,
    input: { clientInstanceId: OperationRun["clientInstanceId"]; id: string },
    write: (tx: PostgresConnection) => Promise<OperationRun | undefined>
  ) => {
    let woke = false;
    const settled = await db.transaction(async (tx) => {
      const seen = await getOperationRun(tx, input);
      // Lock in order: Workflow run -> conversation -> agent run -> operation run.
      if (seen?.approvalRequestId && seen.origin.kind === "agent") {
        if (seen.conversationId) await lockRunOfCall(tx, input);
        await lockAgentRunConversations(tx, input.clientInstanceId, [seen.origin.agentRunId]);
        await tx
          .select({ id: agentRuns.id })
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.clientInstanceId, input.clientInstanceId),
              eq(agentRuns.id, seen.origin.agentRunId)
            )
          )
          .for("update");
      }
      const run = await write(tx);
      if (run) await resumeApproval(tx, run);
      if (run) woke = await wakeStepsWaitingFor(tx, run);
      return run;
    });
    if (woke) enqueued();
    return settled;
  };
  return {
    create: createOperationRun,
    recordEnded: recordEndedOperationRun,
    finish: (db, input) => settle(db, input, (tx) => finishOperationRun(tx, input)),
    admitWithinLimits: admitOperationRunWithinLimits,
    checkpointReading: async (db, { clientInstanceId, id, ...counts }) => {
      const [row] = await db
        .update(operationRuns)
        .set({ output: { value: counts }, updatedAt: new Date() })
        .where(
          and(
            eq(operationRuns.clientInstanceId, clientInstanceId),
            eq(operationRuns.id, id),
            eq(operationRuns.status, "running"),
            eq(operationRuns.effect, "reading"),
            eq(operationRuns.originKind, "workflow")
          )
        )
        .returning({ id: operationRuns.id });
      return row !== undefined;
    },
    findByIdempotencyKey: findOperationRunByIdempotencyKey,
    get: getOperationRun,
    list: listOperationRuns,
    resume: resumeOperationRun,
    approveWaiting: async (db, input) => {
      let resumesAgent = false;
      // A confirmation in the Inbox waits `pending_confirmation`, an approval
      // `pending_approval`; each takes only the decision of its own kind.
      const waitingStatus =
        input.decision.mode === "confirmed" ? "pending_confirmation" : "pending_approval";
      const run = await settle(db, input, async (tx) => {
        const seen = await getOperationRun(tx, input);
        if (!seen || seen.status !== waitingStatus || !seen.expiresAt) return undefined;
        if (waitingStatus === "pending_confirmation" && !seen.approvalRequestId) return undefined;
        if (seen.origin.kind === "agent") {
          const [agent] = await tx
            .select({ status: agentRuns.status })
            .from(agentRuns)
            .where(
              and(
                eq(agentRuns.clientInstanceId, input.clientInstanceId),
                eq(agentRuns.id, seen.origin.agentRunId)
              )
            );
          // Older releases completed the agent turn while leaving its approval in the
          // Inbox. Those requests retain their standalone executor after an upgrade.
          if (
            agent?.status === "failed" ||
            agent?.status === "cancelled" ||
            agent?.status === "cancelling"
          )
            return undefined;
          resumesAgent = agent !== undefined && agent.status !== "completed";
        }
        // Agent attribution on a standalone call names no resumable run. It keeps the
        // standalone executor; only an actual Agent Run records its approval here. A
        // confirmation always records its decision: it is what lets the call be taken.
        if (!resumesAgent && waitingStatus === "pending_approval") return seen;
        const [row] = await tx
          .update(operationRuns)
          .set({ decision: decisionOf(input.decision), updatedAt: sql`now()` })
          .where(
            and(
              identity(input),
              eq(operationRuns.status, waitingStatus),
              isNull(operationRuns.decision),
              sql`${operationRuns.expiresAt} > now()`
            )
          )
          .returning();
        return row ? mapOperationRun(row) : undefined;
      });
      return run ? { run, resumesAgent } : undefined;
    },
    holdConfirmedForApproval: async (db, input) => {
      const [row] = await db
        .update(operationRuns)
        .set({
          status: "pending_approval",
          approvalRequestId: input.approvalRequestId,
          inputRef: input.inputRef,
          expiresAt: new Date(input.expiresAt),
          // The new wait is another person's to decide; the confirmation stays on its item.
          decision: null,
          updatedAt: sql`now()`
        })
        .where(
          and(
            identity(input),
            eq(operationRuns.status, "pending_confirmation"),
            sql`${operationRuns.decision}->>'mode' = 'confirmed'`,
            sql`${operationRuns.origin}->>'kind' <> 'agent'`
          )
        )
        .returning();
      return row ? mapOperationRun(row) : undefined;
    },
    endWaiting: (db, input) => settle(db, input, (tx) => endWaitingOperationRun(tx, input)),
    markExpired: markOperationRunsExpired,
    listRunningSince: listOperationRunsRunningSince,
    connectionOperationsIn: connectionOperationsInConversation,
    deleteOfConversations: deleteOperationRunsOfConversations,
    deleteWithoutConversationOlderThan: deleteOperationRunsWithoutConversationOlderThan,
    deleteOrphanedRequests,
    markInterrupted: (db, input) =>
      settle(db, input, (tx) => markOperationRunInterrupted(tx, input))
  } satisfies StoreOperations<OperationRunStore>;
}

/** Only held agent calls have a waiting Agent Run to wake. */
async function resumeApproval(tx: PostgresConnection, run: OperationRun): Promise<void> {
  if (
    run.origin.kind !== "agent" ||
    !run.approvalRequestId ||
    (run.status === "pending_approval" && run.decision?.mode !== "approved") ||
    (run.status === "pending_confirmation" && run.decision?.mode !== "confirmed") ||
    run.status === "running"
  )
    return;
  await resumeAgentRunAfterApproval(tx, {
    clientInstanceId: run.clientInstanceId,
    agentRunId: run.origin.agentRunId
  });
}
