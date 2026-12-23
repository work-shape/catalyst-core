import { keysetFilter } from "./paging";
import { and, count, desc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import {
  AppError,
  approvalRequestBusyError,
  createPlatformId,
  type ApprovalRequest,
  type ApprovalRequestStore,
  type JsonObject,
  type PlatformStores,
  type ApprovalsStore
} from "@work-shape/catalyst-core";
import { requireClaimedAgentRun } from "./postgres-agent-run-worker-operations";
import type { StoreOperations } from "./bind-operations";
import { type PostgresConnection } from "./postgres-database";
import { mapApprovalRequest } from "./rows";
import { approvalRequests, operationRuns } from "./schema";
import { appendApprovalDecision } from "./postgres-conversation-operations";
import { lockAgentRunConversations } from "./postgres-agent-run-locks";
import { wakeStepWaitingForApproval } from "./postgres-workflow-approval-wake";
import {
  heldCallRequest,
  jsonb,
  minimizedHeldCallResult,
  requestOfPrunedRun
} from "./postgres-pruned-run";

async function createApprovalRequest(
  db: PostgresConnection,
  input: Parameters<ApprovalRequestStore["createApprovalRequest"]>[0]
): Promise<ApprovalRequest> {
  const { runFence, pendingLimits, ...request } = input;
  const insert = async (tx: PostgresConnection) => {
    const now = new Date();
    const [row] = await tx
      .insert(approvalRequests)
      .values({
        ...request,
        id: createPlatformId("apr"),
        status: "pending",
        checks: request.checks ?? [],
        createdAt: now,
        updatedAt: now
      })
      .returning();
    if (!row) throw new AppError("INTERNAL", "Failed to create approval request");
    return mapApprovalRequest(row);
  };
  if (!runFence && !pendingLimits) return insert(db);
  return db.transaction(async (tx) => {
    if (runFence) await requireClaimedAgentRun(tx, request.clientInstanceId, runFence);
    if (pendingLimits) await requireBelowPendingLimits(tx, request, pendingLimits);
    return insert(tx);
  });
}

/**
 * Counts the pending requests of the kind under a lock that every filing of that kind on the
 * instance takes, held until the insert commits. Of two requests filed at the same moment the
 * second counts the first.
 */
async function requireBelowPendingLimits(
  tx: PostgresConnection,
  request: Pick<ApprovalRequest, "clientInstanceId" | "kind" | "requestedBy">,
  limits: NonNullable<Parameters<ApprovalRequestStore["createApprovalRequest"]>[0]["pendingLimits"]>
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`approval_requests:${request.clientInstanceId}:${request.kind}`}, 0))`
  );
  const [row] = await tx
    .select({
      own: sql<number>`count(*) filter (where ${requestedBy(request.requestedBy.id)})::int`,
      all: count()
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.clientInstanceId, request.clientInstanceId),
        eq(approvalRequests.kind, request.kind),
        eq(approvalRequests.status, "pending")
      )
    );
  if (limits.perRequester !== undefined && (row?.own ?? 0) >= limits.perRequester) {
    throw new AppError("RATE_LIMITED", "Too many of your requests of this kind are pending", {
      limit: "requester",
      max: limits.perRequester
    });
  }
  if (limits.perKind !== undefined && (row?.all ?? 0) >= limits.perKind) {
    throw new AppError("RATE_LIMITED", "Too many requests of this kind are pending", {
      limit: "kind",
      max: limits.perKind
    });
  }
}

async function getApprovalRequest(
  db: PostgresConnection,
  input: Parameters<ApprovalRequestStore["getApprovalRequest"]>[0]
): Promise<ApprovalRequest | undefined> {
  const [row] = await db
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.clientInstanceId, input.clientInstanceId),
        eq(approvalRequests.id, input.requestId)
      )
    )
    .limit(1);
  return row ? mapApprovalRequest(row) : undefined;
}

async function listApprovalRequests(
  db: PostgresConnection,
  input: Parameters<ApprovalRequestStore["listApprovalRequests"]>[0]
): Promise<ApprovalRequest[]> {
  if (listsNothing(input)) return [];
  const rows = await db
    .select()
    .from(approvalRequests)
    .where(
      and(
        listFilter(input),
        keysetFilter(input.page, [approvalRequests.createdAt, approvalRequests.id], true)
      )
    )
    .orderBy(desc(approvalRequests.createdAt), desc(approvalRequests.id))
    .limit(input.page?.limit ?? 2147483647);
  return rows.map(mapApprovalRequest);
}

async function countApprovalRequests(
  db: PostgresConnection,
  input: Parameters<ApprovalRequestStore["countApprovalRequests"]>[0]
): Promise<number> {
  if (listsNothing(input)) return 0;
  const [row] = await db.select({ count: count() }).from(approvalRequests).where(listFilter(input));
  return row?.count ?? 0;
}

type ListFilter = Parameters<ApprovalRequestStore["countApprovalRequests"]>[0];

/** Whether no kind could be listed at all, so nothing needs to be asked. */
function listsNothing(input: Pick<ListFilter, "kinds" | "reader" | "subjectKinds">): boolean {
  return (
    input.kinds.length === 0 &&
    (input.reader?.addressedKinds.length ?? 0) === 0 &&
    !(input.subjectKinds ?? []).some((entry) => entry.subjects.length > 0)
  );
}

/** The requests of the kinds a reader may review on some subjects only, addressed to nobody. */
function subjectKindsFilter(input: Pick<ListFilter, "subjectKinds">) {
  const kinds = (input.subjectKinds ?? []).filter((entry) => entry.subjects.length > 0);
  if (kinds.length === 0) return undefined;
  return and(
    isNull(approvalRequests.addresseeUserId),
    or(
      ...kinds.map((entry) =>
        and(
          eq(approvalRequests.kind, entry.kind),
          or(
            ...entry.subjects.map(
              (subject) => sql`${approvalRequests.payload} @> ${JSON.stringify({ subject })}::jsonb`
            )
          )
        )
      )
    )
  );
}

/**
 * Which kinds a list holds, and to whom: for a reader, a request addressed to somebody only
 * where it is addressed to them (OP-4b); for the instance itself, every request of the kinds.
 */
function audienceFilter(
  input: Pick<ListFilter, "kinds" | "reader" | "subjectKinds" | "othersSelfDecided">
) {
  const { reader } = input;
  if (!reader) {
    return or(
      input.kinds.length === 0 ? undefined : inArray(approvalRequests.kind, [...input.kinds]),
      subjectKindsFilter(input)
    );
  }
  return and(
    readerAudienceFilter(input, reader),
    selfDecidedFilter(reader.userId, input.othersSelfDecided ?? "hidden")
  );
}

/**
 * The pending requests their requester may decide themselves: to anyone else listed only when
 * asked for. A request no longer pending is listed as any other.
 */
function selfDecidedFilter(readerId: string, mode: NonNullable<ListFilter["othersSelfDecided"]>) {
  const othersPending = and(
    eq(approvalRequests.requesterDecides, true),
    eq(approvalRequests.status, "pending"),
    sql`not ${requestedBy(readerId)}`
  );
  return mode === "only" ? othersPending : sql`not coalesce(${othersPending}, false)`;
}

function readerAudienceFilter(
  input: Pick<ListFilter, "kinds" | "subjectKinds">,
  reader: NonNullable<ListFilter["reader"]>
) {
  return or(
    subjectKindsFilter(input),
    input.kinds.length === 0
      ? undefined
      : and(
          isNull(approvalRequests.addresseeUserId),
          inArray(approvalRequests.kind, [...input.kinds])
        ),
    reader.addressedKinds.length === 0
      ? undefined
      : and(
          eq(approvalRequests.addresseeUserId, reader.userId),
          inArray(approvalRequests.kind, [...reader.addressedKinds])
        )
  );
}

/** Which requests a list holds. The list and its count share it, so they cannot disagree. */
function listFilter(input: ListFilter) {
  return and(
    eq(approvalRequests.clientInstanceId, input.clientInstanceId),
    audienceFilter(input),
    input.status === undefined ? undefined : eq(approvalRequests.status, input.status),
    input.excludeStatus === undefined
      ? undefined
      : ne(approvalRequests.status, input.excludeStatus),
    input.requestedById === undefined ? undefined : requestedBy(input.requestedById),
    input.updatedSince === undefined
      ? undefined
      : gte(approvalRequests.updatedAt, input.updatedSince),
    input.conversationId === undefined
      ? undefined
      : sql`${approvalRequests.origin}->>'conversationId' = ${input.conversationId}`,
    input.payloadKey === undefined
      ? undefined
      : sql`jsonb_exists(${approvalRequests.payload}, ${input.payloadKey})`,
    input.endedRunOnly
      ? sql`exists (select 1 from ${operationRuns}
          where ${operationRuns.clientInstanceId} = ${approvalRequests.clientInstanceId}
            and ${operationRuns.id} = ${approvalRequests.payload}->>'runId'
            and ${operationRuns.status} not in ('running', 'pending_approval', 'pending_confirmation'))`
      : undefined,
    input.subjectContains === undefined
      ? undefined
      : sql`${approvalRequests.payload} @> ${JSON.stringify({ subject: input.subjectContains })}::jsonb`
  );
}

async function countPendingApprovalRequests(
  db: PostgresConnection,
  input: Parameters<ApprovalRequestStore["countPendingApprovalRequests"]>[0]
): Promise<number> {
  if (listsNothing(input)) return 0;
  const [row] = await db
    .select({ count: count() })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.clientInstanceId, input.clientInstanceId),
        audienceFilter(input),
        eq(approvalRequests.status, "pending")
      )
    );
  return row?.count ?? 0;
}

async function countOwnApprovalRequests(
  db: PostgresConnection,
  input: Parameters<ApprovalRequestStore["countOwnApprovalRequests"]>[0]
): Promise<{ pending: number; total: number }> {
  if (input.kinds.length === 0) return { pending: 0, total: 0 };
  const [row] = await db
    .select({
      pending: sql<number>`count(*) filter (where ${approvalRequests.status} = 'pending')::int`,
      total: count()
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.clientInstanceId, input.clientInstanceId),
        requestedBy(input.requestedById),
        inArray(approvalRequests.kind, [...input.kinds]),
        // What the requester's own list holds: a request addressed to somebody else is theirs.
        or(
          isNull(approvalRequests.addresseeUserId),
          eq(approvalRequests.addresseeUserId, input.requestedById)
        )
      )
    );
  return { pending: row?.pending ?? 0, total: row?.total ?? 0 };
}

/** The expression of `approval_requests_client_requester_idx`, so the planner can use it. */
function requestedBy(userId: string) {
  return sql`(${approvalRequests.requestedBy}->>'id') = ${userId}`;
}

/**
 * Runs `fn` in a transaction with the stores bound to it, and tells the workers of a job that
 * was enqueued inside once it committed.
 */
export type TransactWithStores = <Result>(
  fn: (tx: PostgresConnection, stores: PlatformStores) => Promise<Result>
) => Promise<Result>;

async function transitionPendingApprovalRequest(
  transact: TransactWithStores,
  input: Parameters<ApprovalRequestStore["transitionPendingApprovalRequest"]>[0]
): Promise<ApprovalRequest> {
  return transition(transact, input, "pending");
}
async function transitionApprovedApprovalRequest(
  transact: TransactWithStores,
  input: Parameters<ApprovalRequestStore["transitionApprovedApprovalRequest"]>[0]
): Promise<ApprovalRequest> {
  return transition(transact, input, "approved");
}

/** Postgres answers a `FOR UPDATE NOWAIT` on a locked row with this code. */
const LOCK_NOT_AVAILABLE = "55P03";

export function isLockNotAvailable(error: unknown): boolean {
  for (let cause = error, depth = 0; depth < 4; depth++) {
    if (typeof cause !== "object" || cause === null) return false;
    if ("code" in cause && cause.code === LOCK_NOT_AVAILABLE) return true;
    cause = "cause" in cause ? cause.cause : undefined;
  }
  return false;
}

function refuseBusyRequest(error: unknown): never {
  if (isLockNotAvailable(error)) throw approvalRequestBusyError();
  throw error;
}

async function transition(
  transact: TransactWithStores,
  input: Parameters<ApprovalRequestStore["transitionPendingApprovalRequest"]>[0],
  expectedStatus: "pending" | "approved"
): Promise<ApprovalRequest> {
  return transact(async (tx, stores) => {
    const identity = and(
      eq(approvalRequests.clientInstanceId, input.clientInstanceId),
      eq(approvalRequests.id, input.requestId)
    );
    const [initial] = await tx
      .select({ origin: approvalRequests.origin })
      .from(approvalRequests)
      .where(identity);
    if (!initial) throw new AppError("NOT_FOUND", "Approval request was not found");
    // Refuse competing decisions even while the first waits for a Workflow run or
    // conversation. A held call can link a request to a run even without an origin.
    const [lock] = await tx.execute(sql`
      select pg_try_advisory_xact_lock(hashtextextended(
        ${`approval_decision:${input.clientInstanceId}:${input.requestId}`}, 0
      )) as locked
    `);
    if (lock?.locked !== true) throw approvalRequestBusyError();
    // Wait for the Workflow step or prune before taking any other row locks.
    const [seen] = await tx
      .select({ pruned: requestOfPrunedRun })
      .from(approvalRequests)
      .where(identity);
    if (initial.origin) {
      // Stop owns the conversation before withdrawing the request. Follow that order
      // here, then let the handler take the agent run and operation run as in #200.
      await lockAgentRunConversations(tx, input.clientInstanceId, [initial.origin.agentRunId]);
    }
    // Refuse a busy request row without tying up a pool connection.
    const [row] = await tx
      .select()
      .from(approvalRequests)
      .where(identity)
      .for("update", { noWait: true })
      .limit(1)
      .catch(refuseBusyRequest);
    if (!seen || !row) throw new AppError("NOT_FOUND", "Approval request was not found");
    if (row.status !== expectedStatus)
      throw new AppError(
        "CONFLICT",
        `Approval request is ${row.status}; it is no longer ${expectedStatus}`
      );
    const outcome = await input.resolve(mapApprovalRequest(row), stores);
    const decision = outcome.decision
      ? { ...outcome.decision, ...(outcome.reversion ? { reversion: outcome.reversion } : {}) }
      : null;
    const [updated] = await tx
      .update(approvalRequests)
      .set({
        status: outcome.status,
        // A request of a Workflow run whose values are pruned, decided or carried out after the
        // prune, keeps what the prune left: no decider's comment, and of a held call's result
        // no more than which call it was and how it ended.
        decision:
          seen.pruned && decision?.comment !== undefined
            ? sql`${jsonb(decision)} - 'comment'`
            : decision,
        applyResult:
          seen.pruned && outcome.applyResult !== undefined
            ? sql`case when ${heldCallRequest}
                then ${minimizedHeldCallResult(jsonb(outcome.applyResult))}
                else ${jsonb(outcome.applyResult)} end`
            : (outcome.applyResult ?? null),
        ...(outcome.payload ? { payload: outcome.payload } : {}),
        updatedAt: new Date()
      })
      .where(and(identity, eq(approvalRequests.status, expectedStatus)))
      .returning();
    if (!updated) throw new AppError("CONFLICT", `Approval request is no longer ${expectedStatus}`);
    const request = mapApprovalRequest(updated);
    await appendApprovalDecision(tx, request);
    await wakeStepWaitingForApproval(stores, request);
    return request;
  });
}

async function endPendingApprovalRequest(
  db: PostgresConnection,
  input: Parameters<ApprovalRequestStore["endPendingApprovalRequest"]>[0]
): Promise<ApprovalRequest | undefined> {
  // The update waits for a decision that holds the row and then reads what it wrote.
  const [ended] = await db
    .update(approvalRequests)
    .set({ status: "superseded", applyResult: input.applyResult, updatedAt: new Date() })
    .where(
      and(
        eq(approvalRequests.clientInstanceId, input.clientInstanceId),
        eq(approvalRequests.id, input.requestId),
        eq(approvalRequests.status, "pending")
      )
    )
    .returning();
  return ended ? mapApprovalRequest(ended) : getApprovalRequest(db, input);
}

async function listApprovalSubjects(
  db: PostgresConnection,
  input: Parameters<ApprovalRequestStore["listApprovalSubjects"]>[0]
): Promise<JsonObject[]> {
  const rows = await db
    .selectDistinct({ subject: sql<JsonObject>`${approvalRequests.payload}->'subject'` })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.clientInstanceId, input.clientInstanceId),
        eq(approvalRequests.kind, input.kind),
        isNull(approvalRequests.addresseeUserId),
        sql`jsonb_typeof(${approvalRequests.payload}->'subject') = 'object'`
      )
    );
  return rows.map((row) => row.subject);
}

async function replaceEndedApprovalRequestPayload(
  db: PostgresConnection,
  input: Parameters<ApprovalRequestStore["replaceEndedApprovalRequestPayload"]>[0]
): Promise<boolean> {
  const rows = await db
    .update(approvalRequests)
    .set({ payload: input.payload })
    .where(
      and(
        eq(approvalRequests.clientInstanceId, input.clientInstanceId),
        eq(approvalRequests.id, input.requestId),
        ne(approvalRequests.status, "pending")
      )
    )
    .returning({ id: approvalRequests.id });
  return rows.length > 0;
}

export function approvalOperations(transact: TransactWithStores) {
  return {
    async appendApprovalDecision(db, request) {
      await db.transaction((tx) => appendApprovalDecision(tx, request));
    },
    createApprovalRequest,
    getApprovalRequest,
    listApprovalRequests,
    countApprovalRequests,
    countPendingApprovalRequests,
    countOwnApprovalRequests,
    transitionPendingApprovalRequest: (_db, input) =>
      transitionPendingApprovalRequest(transact, input),
    transitionApprovedApprovalRequest: (_db, input) =>
      transitionApprovedApprovalRequest(transact, input),
    endPendingApprovalRequest,
    listApprovalSubjects,
    replaceEndedApprovalRequestPayload
  } satisfies StoreOperations<ApprovalsStore>;
}
