import { enqueueDueWakes } from "./wakes";
import {
  AppError,
  FAILED_JOB_STATUSES,
  JOB_WITHDRAWN_ERROR_CODE,
  JOB_WORKER_SILENT_MS,
  LIVE_JOB_STATUSES,
  createPlatformId,
  scheduleDedupeKey,
  type ClientInstanceId,
  type EnqueueJobOptions,
  type Job,
  type JobId,
  type JobKind,
  type JobKindActivity,
  type JobSchedule,
  type JobStatus,
  type JobWorkerReport,
  type JobsStore,
  type JsonObject,
  type PruneEndedJobsResult
} from "@work-shape/catalyst-core";
import { and, asc, eq, gt, inArray, lt, lte, not, sql } from "drizzle-orm";
import { bindOperations, type StoreOperations } from "../bind-operations";
import type { PostgresConnection } from "../postgres-database";
import { jobWakes, jobWorkerReports, platformJobs } from "../schema/jobs";
import { productUsers } from "../schema/users";
import { collaborationWorkspaces } from "../schema/workspaces";
import { signalsOf } from "./signals";
import { listJobOverview, retryJob, summarizeJobsByKind } from "./admin-queries";

export type JobRow = typeof platformJobs.$inferSelect;

/** One attempt's hold on a job. A write is this attempt's only while the token still matches. */
export interface JobLease {
  jobId: JobId;
  token: string;
}

const COMPLETED_JOB_RETENTION_DAYS = 7;
const FAILED_JOB_RETENTION_DAYS = 30;
const WORKER_REPORT_RETENTION_DAYS = 1;
/** Failed onExhausted handlers and unreadable payloads are buried in batches of this size. */
const EXHAUSTED_BATCH_SIZE = 20;

const connections = new WeakMap<JobsStore, PostgresConnection>();

/**
 * The connection or transaction a jobs store is bound to. The worker reaches the executor's
 * queries through it, so they stay out of the store that the rest of the product sees.
 */
export function connectionOf(jobs: JobsStore): PostgresConnection {
  const connection = connections.get(jobs);
  if (!connection)
    throw new AppError("INTERNAL", "The job executor needs the stores of postgres-store");
  return connection;
}

const enqueueListeners = new WeakMap<PostgresConnection, Set<() => void>>();

/**
 * Calls `listener` after a job was enqueued through the stores of `connection`, in this process
 * or, through the database's signals, in another, and its transaction committed. A worker uses
 * it to poll at once instead of at its next second. Returns the function that ends the
 * subscription.
 */
export function onJobsEnqueued(connection: PostgresConnection, listener: () => void): () => void {
  const signals = signalsOf(connection);
  if (signals) return signals.subscribe("jobs", "", listener);
  const listeners = enqueueListeners.get(connection) ?? new Set();
  enqueueListeners.set(connection, listeners);
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells the workers of every process that the stores of `connection` committed a new job. */
export function notifyJobsEnqueued(connection: PostgresConnection): void {
  const signals = signalsOf(connection);
  if (signals) return signals.notify("jobs");
  for (const listener of enqueueListeners.get(connection) ?? []) listener();
}

/** `enqueued` is called for every job this store inserts, before its transaction commits. */
export function createPostgresJobsStore(db: PostgresConnection, enqueued: () => void): JobsStore {
  const store = bindOperations<JobsStore>(db, jobOperations(enqueued));
  connections.set(store, db);
  return store;
}

function jobOperations(enqueued: () => void) {
  return {
    async runAgainAfter(db, kind, payload, options) {
      await db
        .insert(jobWakes)
        .values({
          clientInstanceId: options.clientInstanceId,
          kind: kind.kind,
          dedupeKey: options.dedupeKey,
          payload: kind.payloadSchema.parse(payload),
          runAfter: options.runAfter,
          subject: options.subject ?? null,
          concurrencyKey: options.concurrencyKey ?? null,
          concurrencyLimit: options.concurrencyLimit ?? null,
          correlationId: options.correlationId ?? createPlatformId("corr")
        })
        .onConflictDoUpdate({
          target: [jobWakes.clientInstanceId, jobWakes.kind, jobWakes.dedupeKey],
          set: { runAfter: sql`least(${jobWakes.runAfter}, excluded.run_after)` }
        });
      enqueued();
    },
    async enqueue(db, kind, payload, options) {
      const job = await enqueueJob(db, kind, payload, options);
      enqueued();
      return job;
    },
    async hasten(db, kind, input) {
      const hastened = await db
        .update(platformJobs)
        .set({ runAfter: sql`now()` })
        .where(
          and(
            eq(platformJobs.clientInstanceId, input.clientInstanceId),
            eq(platformJobs.kind, kind.kind),
            eq(platformJobs.status, "queued"),
            sql`${platformJobs.runAfter} > now()`,
            eq(platformJobs.subject, input.subject),
            sql`${platformJobs.payload} @> ${JSON.stringify(input.payload)}::jsonb`
          )
        )
        .returning({ id: platformJobs.id });
      if (hastened.length > 0) enqueued();
      return hastened.length;
    },
    async withdraw(db, kind, options) {
      await db
        .delete(jobWakes)
        .where(
          and(
            eq(jobWakes.clientInstanceId, options.clientInstanceId),
            eq(jobWakes.kind, kind.kind),
            eq(jobWakes.dedupeKey, options.dedupeKey)
          )
        );
      await db
        .delete(platformJobs)
        .where(
          and(
            eq(platformJobs.clientInstanceId, options.clientInstanceId),
            eq(platformJobs.kind, kind.kind),
            eq(platformJobs.dedupeKey, options.dedupeKey),
            eq(platformJobs.status, "queued")
          )
        );
    },
    // What the claim counts against a key's limit: every running job of the key, live or not.
    countRunning(db, kind, input) {
      return db.$count(
        platformJobs,
        and(
          eq(platformJobs.clientInstanceId, input.clientInstanceId),
          eq(platformJobs.kind, kind.kind),
          eq(platformJobs.status, "running"),
          eq(platformJobs.concurrencyKey, input.concurrencyKey),
          ...(input.exceptSubject === undefined
            ? []
            : [sql`${platformJobs.subject} is distinct from ${input.exceptSubject}`])
        )
      );
    },
    readWorkerReport: readJobWorkerReport,
    readKindActivity: readJobKindActivity,
    pruneEndedJobs,
    summarizeByKind: summarizeJobsByKind,
    listOverview: listJobOverview,
    async retry(db, input) {
      const result = await retryJob(db, input);
      if (result.outcome === "requeued") enqueued();
      return result;
    },
    async listDead(db, kind, input) {
      const rows = await db
        .select()
        .from(platformJobs)
        .where(
          and(
            eq(platformJobs.clientInstanceId, input.clientInstanceId),
            eq(platformJobs.kind, kind.kind),
            eq(platformJobs.status, "dead"),
            ...(input.afterId === undefined ? [] : [gt(platformJobs.id, input.afterId)])
          )
        )
        .orderBy(asc(platformJobs.id))
        .limit(input.limit);
      return rows.map(mapJob);
    }
  } satisfies StoreOperations<JobsStore>;
}

export function mapJob(row: JobRow): Job {
  return {
    id: row.id,
    clientInstanceId: row.clientInstanceId,
    kind: row.kind,
    ...(row.subject === null ? {} : { subject: row.subject }),
    payload: row.payload,
    status: row.status,
    runAfter: row.runAfter.toISOString(),
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    ...(row.dedupeKey === null ? {} : { dedupeKey: row.dedupeKey }),
    ...(row.concurrencyKey === null ? {} : { concurrencyKey: row.concurrencyKey }),
    ...(row.errorCode === null ? {} : { errorCode: row.errorCode }),
    ...(row.errorMessage === null ? {} : { errorMessage: row.errorMessage }),
    correlationId: row.correlationId,
    createdAt: row.createdAt.toISOString(),
    ...(row.startedAt === null ? {} : { startedAt: row.startedAt.toISOString() }),
    ...(row.finishedAt === null ? {} : { finishedAt: row.finishedAt.toISOString() })
  };
}

/**
 * Inserts a job through `db`. A store that writes a subject record and its job in one
 * transaction of its own calls this with that transaction and reports the enqueue afterwards.
 */
export async function enqueueJob<Payload extends JsonObject>(
  db: PostgresConnection,
  kind: JobKind<Payload>,
  payload: Payload,
  options: EnqueueJobOptions & { delayMs?: number }
): Promise<Job<Payload>> {
  const validated = kind.payloadSchema.parse(payload);
  const live = and(
    eq(platformJobs.clientInstanceId, options.clientInstanceId),
    eq(platformJobs.kind, kind.kind),
    options.dedupeKey === undefined ? sql`false` : eq(platformJobs.dedupeKey, options.dedupeKey),
    inArray(platformJobs.status, LIVE_JOB_STATUSES)
  );
  // The live job of a dedupe key can end between the refused insert and the read of it, so the
  // pair is tried again. Each round needs another job to end at that exact moment.
  for (let round = 0; round < 5; round += 1) {
    const [inserted] = await db
      .insert(platformJobs)
      .values({
        id: createPlatformId<"JobId">("job"),
        clientInstanceId: options.clientInstanceId,
        kind: kind.kind,
        subject: options.subject ?? null,
        payload: validated,
        status: "queued",
        runAfter: options.runAfter ?? sql`now() + ${delay(options.delayMs ?? 0)}`,
        attempts: 0,
        maxAttempts: kind.maxAttempts,
        dedupeKey: options.dedupeKey ?? null,
        concurrencyKey: options.concurrencyKey ?? null,
        concurrencyLimit: options.concurrencyLimit ?? null,
        correlationId: options.correlationId ?? createPlatformId("corr"),
        createdAt: sql`now()`
      })
      .onConflictDoNothing({
        target: [platformJobs.clientInstanceId, platformJobs.kind, platformJobs.dedupeKey],
        where: sql`${platformJobs.dedupeKey} is not null and ${platformJobs.status} in ('queued', 'running')`
      })
      .returning();
    if (inserted) return { ...mapJob(inserted), payload: validated };
    const [existing] = await db.select().from(platformJobs).where(live).limit(1);
    if (existing)
      return { ...mapJob(existing), payload: kind.payloadSchema.parse(existing.payload) };
  }
  throw new AppError("CONFLICT", `Job of kind '${kind.kind}' could not be enqueued`);
}

const WITHDRAWN_MESSAGE = "The job was withdrawn before a worker claimed it";

/**
 * Ends the queued jobs of these dedupe keys as `cancelled` with the error class `WITHDRAWN`,
 * where `withdraw` removes the job: the row says that nobody ran it. A job an attempt has
 * claimed stays. A store that cancels subject rows calls this in the same transaction.
 */
export async function withdrawQueuedJobs(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId; kind: string; dedupeKeys: readonly string[] }
): Promise<void> {
  if (input.dedupeKeys.length === 0) return;
  await db
    .update(platformJobs)
    .set({
      status: "cancelled",
      finishedAt: sql`now()`,
      errorCode: JOB_WITHDRAWN_ERROR_CODE,
      errorMessage: WITHDRAWN_MESSAGE
    })
    .where(
      and(
        eq(platformJobs.clientInstanceId, input.clientInstanceId),
        eq(platformJobs.kind, input.kind),
        inArray(platformJobs.dedupeKey, [...input.dedupeKeys]),
        eq(platformJobs.status, "queued")
      )
    );
}

/**
 * Reports that a worker serves these kinds, in one statement. A kind whose last report is
 * older than `JOB_WORKER_SILENT_MS` starts a new time of being alive.
 */
export async function reportJobWorker(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId; kinds: readonly string[] }
): Promise<void> {
  if (input.kinds.length === 0) return;
  // In one order for every worker, so two that report the same kinds never wait on each other.
  const kinds = [...input.kinds].sort();
  await db
    .insert(jobWorkerReports)
    .values(
      kinds.map((kind) => ({
        clientInstanceId: input.clientInstanceId,
        kind,
        aliveSince: sql`now()`,
        seenAt: sql`now()`
      }))
    )
    .onConflictDoUpdate({
      target: [jobWorkerReports.clientInstanceId, jobWorkerReports.kind],
      set: {
        aliveSince: sql`case
          when ${jobWorkerReports.seenAt} < now() - ${delay(JOB_WORKER_SILENT_MS)} then now()
          else ${jobWorkerReports.aliveSince}
        end`,
        seenAt: sql`now()`
      }
    });
}

async function readJobWorkerReport(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId; kind: string }
): Promise<JobWorkerReport | undefined> {
  const [row] = await db
    .select()
    .from(jobWorkerReports)
    .where(
      and(
        eq(jobWorkerReports.clientInstanceId, input.clientInstanceId),
        eq(jobWorkerReports.kind, input.kind)
      )
    );
  return row
    ? {
        kind: row.kind,
        aliveSince: row.aliveSince.toISOString(),
        seenAt: row.seenAt.toISOString()
      }
    : undefined;
}

/** One read of the queue of a kind, on the clock of the database, and the kind's report. */
async function readJobKindActivity(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId; kind: string }
): Promise<JobKindActivity> {
  const taken = sql`${platformJobs.status} in ('running', 'succeeded', 'failed', 'dead')`;
  const [[row], report] = await Promise.all([
    db
      .select({
        waitingSince: sql<Date | null>`min(${platformJobs.runAfter}) filter (
          where ${platformJobs.status} = 'queued' and ${platformJobs.runAfter} <= now()
        )`.mapWith(platformJobs.runAfter),
        running: sql<boolean>`coalesce(bool_or(
          ${platformJobs.status} = 'running' and ${platformJobs.leaseExpiresAt} > now()
        ), false)`,
        takenAt: sql<Date | null>`max(
          greatest(${platformJobs.startedAt}, ${platformJobs.finishedAt})
        ) filter (where ${taken})`.mapWith(platformJobs.runAfter)
      })
      .from(platformJobs)
      .where(
        and(
          eq(platformJobs.clientInstanceId, input.clientInstanceId),
          eq(platformJobs.kind, input.kind)
        )
      ),
    readJobWorkerReport(db, input)
  ]);
  return {
    ...(row?.waitingSince ? { waitingSince: row.waitingSince.toISOString() } : {}),
    running: row?.running ?? false,
    ...(row?.takenAt ? { takenAt: row.takenAt.toISOString() } : {}),
    ...(report ? { report } : {})
  };
}

/**
 * A dead job whose subject is a user or a Shared Workspace that is still marked for deletion
 * is the record of an erasure that stopped. It is kept, whatever its age, until the subject
 * is gone, which is when a later job for it succeeded.
 */
const deadJobOfSubjectInDeletion = sql`(
  ${platformJobs.status} = 'dead' and (
    exists (
      select 1 from ${productUsers}
      where ${productUsers.clientInstanceId} = ${platformJobs.clientInstanceId}
        and ${productUsers.id} = ${platformJobs.subject}
        and ${productUsers.deletionRequestedAt} is not null
    ) or exists (
      select 1 from ${collaborationWorkspaces}
      where ${collaborationWorkspaces.clientInstanceId} = ${platformJobs.clientInstanceId}
        and ${collaborationWorkspaces.id} = ${platformJobs.subject}
        and ${collaborationWorkspaces.deletionRequestedAt} is not null
    )
  )
)`;

async function pruneEndedJobs(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId }
): Promise<PruneEndedJobsResult> {
  const endedBefore = (statuses: readonly JobRow["status"][], retentionDays: number) =>
    db
      .delete(platformJobs)
      .where(
        and(
          eq(platformJobs.clientInstanceId, input.clientInstanceId),
          inArray(platformJobs.status, statuses),
          lt(platformJobs.finishedAt, sql`now() - make_interval(days => ${retentionDays})`),
          not(deadJobOfSubjectInDeletion)
        )
      );
  const completed = await endedBefore(COMPLETED_JOB_STATUSES, COMPLETED_JOB_RETENTION_DAYS);
  const failed = await endedBefore(FAILED_JOB_STATUSES, FAILED_JOB_RETENTION_DAYS);
  // One row per kind: it grows with the kinds of the product, not with time. The kinds of a
  // release that is gone would stay for good, so a report nobody renewed for a day is removed.
  await db
    .delete(jobWorkerReports)
    .where(
      and(
        eq(jobWorkerReports.clientInstanceId, input.clientInstanceId),
        lt(
          jobWorkerReports.seenAt,
          sql`now() - make_interval(days => ${WORKER_REPORT_RETENTION_DAYS})`
        )
      )
    );
  return { completedCount: completed.count, failedCount: failed.count };
}

/** Makes sure the one live tick of a schedule exists. A tick that had to be made is due at once. */
export async function ensureScheduleTick(
  db: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  schedule: JobSchedule
): Promise<void> {
  await enqueueJob(
    db,
    schedule.kind,
    {},
    { clientInstanceId, dedupeKey: scheduleDedupeKey(schedule.kind.kind) }
  );
}

/** Makes the waiting tick of a schedule due now. A tick that runs is left alone. */
export async function makeScheduleTickDue(
  db: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  schedule: JobSchedule
): Promise<void> {
  await db
    .update(platformJobs)
    .set({ runAfter: sql`now()` })
    .where(
      and(
        eq(platformJobs.clientInstanceId, clientInstanceId),
        eq(platformJobs.kind, schedule.kind.kind),
        eq(platformJobs.dedupeKey, scheduleDedupeKey(schedule.kind.kind)),
        eq(platformJobs.status, "queued"),
        gt(platformJobs.runAfter, sql`now()`)
      )
    );
}

/** The next tick of a schedule, due `every` after now. Called in the transaction that ends one. */
export async function enqueueNextScheduleTick(
  tx: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  schedule: JobSchedule
): Promise<void> {
  await enqueueJob(
    tx,
    schedule.kind,
    {},
    {
      clientInstanceId,
      dedupeKey: scheduleDedupeKey(schedule.kind.kind),
      delayMs: schedule.every
    }
  );
}

/** The kinds that have a due job or an expired lease. One read per poll decides who claims. */
export async function listKindsWithWork(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId; kinds: readonly string[] }
): Promise<Set<string>> {
  if (input.kinds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ kind: platformJobs.kind })
    .from(platformJobs)
    .where(
      and(
        eq(platformJobs.clientInstanceId, input.clientInstanceId),
        inArray(platformJobs.kind, [...input.kinds]),
        sql`(
          (${platformJobs.status} = 'queued' and ${platformJobs.runAfter} <= now())
          or (${platformJobs.status} = 'running' and ${platformJobs.leaseExpiresAt} < now())
        )`
      )
    );
  const wakes = await db
    .selectDistinct({ kind: jobWakes.kind })
    .from(jobWakes)
    .where(
      and(
        eq(jobWakes.clientInstanceId, input.clientInstanceId),
        inArray(jobWakes.kind, [...input.kinds]),
        lte(jobWakes.runAfter, sql`now()`)
      )
    );
  return new Set([...rows, ...wakes].map((row) => row.kind));
}

export interface JobClaimResult {
  jobs: JobRow[];
  availableSlots: number;
  globalRunning: number | null;
  candidateExhausted: boolean;
}

/**
 * Recovers the expired leases of a kind that have attempts left and claims up to `limit` due
 * jobs. Claims of one kind are serialized by an advisory lock held to the end of the
 * transaction, so the running counts read here are exact and both concurrency limits hold
 * across every worker of the instance: the kind's `global`, and per key the job's own
 * `concurrencyLimit` or the kind's `perKey`. A job whose key is full is passed over, and the
 * next due job of another key is claimed in its place.
 */
export async function claimJobs(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId; kind: JobKind; workerId: string; limit: number }
): Promise<JobClaimResult> {
  const { clientInstanceId, kind } = input;
  const ofKind = and(
    eq(platformJobs.clientInstanceId, clientInstanceId),
    eq(platformJobs.kind, kind.kind)
  );
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`platform_jobs:${clientInstanceId}:${kind.kind}`}, 0))`
    );
    await enqueueDueWakes(tx, clientInstanceId, kind, (kind, payload, options) =>
      enqueueJob(tx, kind, payload, options)
    );
    // Recovery counts the attempt: the job waits out its backoff like after a failure.
    await tx
      .update(platformJobs)
      .set({
        status: "queued",
        runAfter: sql`now() + ${backoff(kind)}`,
        errorCode: "LEASE_EXPIRED",
        errorMessage: "The lease expired without a heartbeat",
        ...noLease
      })
      .where(
        and(
          ofKind,
          eq(platformJobs.status, "running"),
          lt(platformJobs.leaseExpiresAt, sql`now()`),
          lt(platformJobs.attempts, platformJobs.maxAttempts)
        )
      );
    let free = input.limit;
    let globalRunning: number | null = null;
    if (kind.concurrency.global !== undefined) {
      globalRunning = await tx.$count(
        platformJobs,
        and(ofKind, eq(platformJobs.status, "running"))
      );
      free = Math.min(free, kind.concurrency.global - globalRunning);
    }
    const claimed: JobRow[] = [];
    let candidateExhausted = false;
    // One at a time, so each claim counts the ones before it against the limit per key.
    while (claimed.length < free) {
      const [candidate] = await tx
        .select({ id: platformJobs.id })
        .from(platformJobs)
        .where(
          and(
            ofKind,
            eq(platformJobs.status, "queued"),
            lte(platformJobs.runAfter, sql`now()`),
            // The limit of a key is the job's own where it carries one, the kind's otherwise.
            sql`(${platformJobs.concurrencyKey} is null or coalesce(${platformJobs.concurrencyLimit}, ${kind.concurrency.perKey ?? null}::integer) is null or (
                  select count(*) from platform_jobs running
                  where running.client_instance_id = ${clientInstanceId}
                    and running.kind = ${kind.kind}
                    and running.status = 'running'
                    and running.concurrency_key = ${platformJobs.concurrencyKey}
                ) < coalesce(${platformJobs.concurrencyLimit}, ${kind.concurrency.perKey ?? null}::integer))`
          )
        )
        .orderBy(asc(platformJobs.runAfter), asc(platformJobs.createdAt), asc(platformJobs.id))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!candidate) {
        candidateExhausted = true;
        break;
      }
      const [row] = await tx
        .update(platformJobs)
        .set({
          status: "running",
          attempts: sql`${platformJobs.attempts} + 1`,
          leaseOwner: input.workerId,
          leaseToken: sql`gen_random_uuid()::text`,
          leaseExpiresAt: sql`now() + ${delay(kind.leaseMs)}`,
          heartbeatAt: sql`now()`,
          startedAt: sql`now()`
        })
        .where(eq(platformJobs.id, candidate.id))
        .returning();
      if (row) claimed.push(row);
    }
    return { jobs: claimed, availableSlots: free, globalRunning, candidateExhausted };
  });
}

/**
 * Extends the lease. False when the lease is no longer this attempt's, which includes a lease
 * that ran out: an expired lease is never renewed, another worker may already count on it.
 * The times are the wall clock's, so a call inside a long transaction extends from now.
 */
export async function heartbeatJob(
  db: PostgresConnection,
  lease: JobLease,
  leaseMs: number
): Promise<boolean> {
  const rows = await db
    .update(platformJobs)
    .set({
      leaseExpiresAt: sql`clock_timestamp() + ${delay(leaseMs)}`,
      heartbeatAt: sql`clock_timestamp()`
    })
    .where(heldBy(lease))
    .returning({ id: platformJobs.id });
  return rows.length > 0;
}

/** Locks the job row for the transaction when this attempt still holds the lease. */
export async function lockLeasedJob(
  tx: PostgresConnection,
  lease: JobLease
): Promise<JobRow | undefined> {
  const [row] = await tx.select().from(platformJobs).where(heldBy(lease)).for("update");
  return row;
}

/**
 * Renews the lease of a row this transaction locked with `lockLeasedJob`. The lock kept every
 * other worker off the row since the lease was checked, so the lease is this attempt's even
 * when its time ran out meanwhile: the attempt's own heartbeat waits behind the same lock.
 */
export async function renewLockedJobLease(
  tx: PostgresConnection,
  lease: JobLease,
  leaseMs: number
): Promise<void> {
  await tx
    .update(platformJobs)
    .set({
      leaseExpiresAt: sql`clock_timestamp() + ${delay(leaseMs)}`,
      heartbeatAt: sql`clock_timestamp()`
    })
    .where(and(eq(platformJobs.id, lease.jobId), eq(platformJobs.leaseToken, lease.token)));
}

/** The running jobs of a kind whose lease expired on their last attempt. */
export async function listExhaustedJobIds(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId; kind: string }
): Promise<JobId[]> {
  const rows = await db
    .select({ id: platformJobs.id })
    .from(platformJobs)
    .where(
      and(
        exhausted,
        eq(platformJobs.clientInstanceId, input.clientInstanceId),
        eq(platformJobs.kind, input.kind)
      )
    )
    .limit(EXHAUSTED_BATCH_SIZE);
  return rows.map((row) => row.id);
}

/** Locks a job whose lease expired on its last attempt, if that is still so. */
export async function lockExhaustedJob(
  tx: PostgresConnection,
  jobId: JobId
): Promise<JobRow | undefined> {
  const [row] = await tx
    .select()
    .from(platformJobs)
    .where(and(exhausted, eq(platformJobs.id, jobId)))
    .for("update");
  return row;
}

export type JobEnding =
  | { status: "succeeded" }
  | { status: "failed" | "dead" | "cancelled"; errorCode: string; errorMessage: string }
  /** Another attempt after the kind's backoff. */
  | { status: "retry"; kind: JobKind; errorCode: string; errorMessage: string }
  /** Queued again after an optional source-requested wait, with the attempt given back. */
  | { status: "released"; delayMs?: number };

/** Ends an attempt on a row the transaction has locked. */
export async function endJobAttempt(
  tx: PostgresConnection,
  jobId: JobId,
  ending: JobEnding
): Promise<void> {
  const where = eq(platformJobs.id, jobId);
  switch (ending.status) {
    case "succeeded":
      await tx
        .update(platformJobs)
        .set({
          status: "succeeded",
          finishedAt: sql`now()`,
          errorCode: null,
          errorMessage: null,
          ...noLease
        })
        .where(where);
      return;
    case "failed":
    case "dead":
    case "cancelled":
      await tx
        .update(platformJobs)
        .set({
          status: ending.status,
          finishedAt: sql`now()`,
          errorCode: ending.errorCode,
          errorMessage: ending.errorMessage,
          ...noLease
        })
        .where(where);
      return;
    case "retry":
      await tx
        .update(platformJobs)
        .set({
          status: "queued",
          runAfter: sql`now() + ${backoff(ending.kind)}`,
          errorCode: ending.errorCode,
          errorMessage: ending.errorMessage,
          ...noLease
        })
        .where(where);
      return;
    case "released":
      await tx
        .update(platformJobs)
        .set({
          status: "queued",
          runAfter: sql`now() + ${delay(ending.delayMs ?? 0)}`,
          attempts: sql`greatest(${platformJobs.attempts} - 1, 0)`,
          ...noLease
        })
        .where(where);
  }
}

const noLease = { leaseOwner: null, leaseToken: null, leaseExpiresAt: null } as const;

const exhausted = and(
  eq(platformJobs.status, "running"),
  lt(platformJobs.leaseExpiresAt, sql`now()`),
  sql`${platformJobs.attempts} >= ${platformJobs.maxAttempts}`
);

/** The lease is this attempt's and has not run out, by the database's clock. */
function heldBy(lease: JobLease) {
  return and(
    eq(platformJobs.id, lease.jobId),
    eq(platformJobs.leaseToken, lease.token),
    eq(platformJobs.status, "running"),
    gt(platformJobs.leaseExpiresAt, sql`clock_timestamp()`)
  );
}

function delay(milliseconds: number) {
  return sql`make_interval(secs => ${milliseconds}::double precision / 1000)`;
}

/** The wait before the next attempt: `baseMs` doubled per attempt already made, up to `maxMs`. */
function backoff(kind: JobKind) {
  return sql`make_interval(secs => least(
    ${kind.backoff.maxMs}::double precision,
    ${kind.backoff.baseMs}::double precision * power(2, greatest(${platformJobs.attempts} - 1, 0))
  ) / 1000)`;
}

const COMPLETED_JOB_STATUSES = ["succeeded", "cancelled"] as const satisfies readonly JobStatus[];
