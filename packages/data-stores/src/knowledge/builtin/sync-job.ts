import { createHash } from "node:crypto";
import {
  AppError,
  DocumentSourceError,
  JobDeferredError,
  NonRetryableJobError,
  defineJobHandler,
  documentSourceErrorCodeOf,
  isOperationRunId,
  knowledgeFetchJob,
  knowledgeSourceKey,
  knowledgeSyncJob,
  subjectDedupeKey,
  type ClientInstanceId,
  type DataStoreRecord,
  type JobControl,
  type KnowledgeSyncJobPayload,
  type PlatformStores,
  type RegisteredJobHandler
} from "@work-shape/catalyst-core";
import { PostgresExecutorError } from "@work-shape/catalyst-postgres-connector";
import { sourceBoundaryKey } from "../source-boundary";
import { sourceAuthority } from "../source-principal";
import { sourceSyncStarted } from "./source-lifecycle";
import { readSourcePages } from "./source-listing";
import { publishedSource, sourceTarget, type SourceJobRuntime } from "./source-runtime";
import { createSourceStore, sourceTransaction } from "./source-store";
import { dropExhaustedPass, isWorkflowSourceId, runIngestPass } from "./ingest";
import { firstPassStopOf } from "../first-pass";

// 100 ids keep queue rows bounded and limit the work lost with one lease to one batch.
const KNOWLEDGE_FETCH_BATCH_ITEMS = 100;

async function queueFetches(
  runtime: SourceJobRuntime,
  control: JobControl,
  payload: KnowledgeSyncJobPayload,
  ids: string[],
  runAfter?: Date
) {
  for (let start = 0; start < ids.length; start += KNOWLEDGE_FETCH_BATCH_ITEMS) {
    const sourceItemIds = ids.slice(start, start + KNOWLEDGE_FETCH_BATCH_ITEMS);
    await control.transaction((stores) =>
      stores.jobs.enqueue(
        knowledgeFetchJob,
        { ...payload, sourceItemIds },
        {
          clientInstanceId: runtime.data.clientInstanceId,
          subject: payload.knowledgeBaseId,
          concurrencyKey: knowledgeSourceKey(payload.knowledgeBaseId, payload.sourceId),
          dedupeKey: subjectDedupeKey(
            knowledgeFetchJob.kind,
            `${payload.syncRunId}:${createHash("sha256").update(JSON.stringify(sourceItemIds)).digest("hex")}`
          ),
          ...(runAfter ? { runAfter } : {})
        }
      )
    );
    // The queue commits first. A crash in this gap may enqueue a duplicate, which the
    // per-item fetch claim makes a no-op; a normal listing resume queues no item twice.
    await sourceTransaction(runtime.data, payload, control, (store) =>
      store.queued(payload, sourceItemIds)
    );
  }
}

class ListingFailure extends Error {
  constructor(
    readonly code: ReturnType<typeof documentSourceErrorCodeOf>,
    readonly retryAfterMs?: number
  ) {
    super("The source listing failed");
  }
}
async function listing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new ListingFailure(
      documentSourceErrorCodeOf(error),
      error instanceof DocumentSourceError ? error.retryAfterMs : undefined
    );
  }
}

const SOURCES_MIGRATION = 2;
// Deferrals return the attempt. Allow an hour for provisioning and migration retries
// even if a store job ends without recording its failure.
const SOURCE_STORE_WAIT_LIMIT_MS = 60 * 60_000;

// Provisioning marks the database ready before the schema job creates sync_runs.
// Later upgrades can be pending while existing sources continue to sync.
function hasSourceTables(owned: DataStoreRecord | undefined) {
  return (
    owned?.status === "ready" &&
    owned.ownerKnowledgeBaseId !== undefined &&
    owned.migrations.some(({ number }) => number === SOURCES_MIGRATION)
  );
}

export function createKnowledgeSyncHandler(runtime: SourceJobRuntime): RegisteredJobHandler {
  return defineJobHandler({
    kind: knowledgeSyncJob,
    slots: 2,
    async run(job, control) {
      const { payload } = job;
      // A Workflow's `ingest` call (KBW-1) reads its own items, not a source.
      if (isWorkflowSourceId(payload.sourceId)) {
        await runIngestPass(runtime, job, control);
        return;
      }
      // Publish queues the ids before provisioning and the first schema migration.
      const { clientInstanceId } = runtime.data;
      const owned = await runtime.data.stores.dataStores.getDataStore({
        clientInstanceId,
        id: payload.knowledgeBaseId
      });
      if (!hasSourceTables(owned)) {
        if (!(await publishedSource(runtime, payload, owned))) {
          await control.transaction((stores) =>
            settleSkippedInitial(stores, clientInstanceId, payload.operationRunId)
          );
          return;
        }
        if (owned?.failure)
          throw new NonRetryableJobError("The Knowledge Base source store is unavailable");
        // The queue timestamps both creation and each claim on the same clock.
        const claimedAt = job.startedAt ? Date.parse(job.startedAt) : Date.now();
        if (claimedAt - Date.parse(job.createdAt) >= SOURCE_STORE_WAIT_LIMIT_MS)
          throw new NonRetryableJobError("Timed out waiting for the Knowledge Base source store");
        throw new JobDeferredError(knowledgeSyncJob.backoff.baseMs);
      }
      const store = createSourceStore(runtime.data, payload.knowledgeBaseId, control.signal);
      let run = await store.run(payload.syncRunId);
      if (!run) {
        run = await sourceTransaction(runtime.data, payload, control, async (bound, stores) => {
          // Hold the published revision through start so a removal cannot race the check.
          if (!(await sourceTarget(runtime, payload, stores, "share"))) {
            await settleSkippedInitial(stores, clientInstanceId, payload.operationRunId);
            return;
          }
          const started = await bound.start(payload, "initial");
          if (started.operationRunId !== payload.operationRunId) {
            await settleSkippedInitial(
              stores,
              clientInstanceId,
              payload.operationRunId,
              started.operationRunId
            );
            return;
          }
          if (started.created) await sourceSyncStarted(stores, runtime.data, payload);
          return bound.run(payload.syncRunId);
        });
      }
      if (!run || run.state !== "running" || run.mode === "ingest") return;
      const found = await sourceTarget(runtime, payload);
      if (!found || run.definitionKey !== sourceBoundaryKey(found.source)) {
        await sourceTransaction(runtime.data, payload, control, (store) =>
          found
            ? store.finish(payload, undefined, "superseded")
            : store.finish(payload, "knowledge_source_unreachable")
        );
        return;
      }
      // KB-ISO-1b: a first sync fetches up to the stop until a person confirms the rest. The
      // listing goes on, so the confirmation knows what the whole source holds.
      const at = firstPassStopOf(runtime.input);
      const stops = run.mode === "initial" && run.progress?.stop?.confirmed !== true;
      let budget = stops ? Math.max(0, at - (await store.enqueuedCount(payload))) : Infinity;
      const queue = async (ids: string[]) => {
        const now = ids.slice(0, budget);
        budget -= now.length;
        if (now.length) await queueFetches(runtime, control, payload, now);
      };
      try {
        const authorizedRuntime = {
          ...runtime,
          authority: await listing(() =>
            sourceAuthority(
              runtime.data.stores,
              runtime.data.clientInstanceId,
              payload.knowledgeBaseId,
              found.source.connection
            )
          )
        };
        // A `changes` pass lists only what its feed names, so it queues what a failed pass left
        // too: it could not finish while those wait. A listing names them itself.
        if (run.progress || run.mode === "changes") {
          // No fetch of this pass exists before its first page, so what holds an item is older.
          if (!run.progress) await store.releaseLeftovers(payload);
          // A crash between the owned page commit and the platform queue commit is recovered
          // here. Keyset pages never load a source's full inventory into the process.
          let after = "";
          while (budget > 0) {
            const ids = await store.pending(payload, after, KNOWLEDGE_FETCH_BATCH_ITEMS);
            if (!ids.length) break;
            await queue(ids);
            after = ids.at(-1) ?? after;
          }
        }
        try {
          await readSourcePages(
            authorizedRuntime,
            payload,
            control,
            found.source,
            run.mode,
            run.progress,
            queue
          );
        } catch (error) {
          if (documentSourceErrorCodeOf(error) !== "cursor_expired") throw error;
          await sourceTransaction(runtime.data, payload, control, (store) =>
            store.change((sql) =>
              sql.run(
                "update catalyst_kb.sync_runs set mode='full',reason='cursor_expired',cursor_after=null where id=$1::text",
                [payload.syncRunId]
              )
            )
          );
          await readSourcePages(
            authorizedRuntime,
            payload,
            control,
            found.source,
            "full",
            undefined,
            queue
          );
        }
        // Listed to the end with items left at the stop: the run waits for a confirmation.
        if (stops)
          await sourceTransaction(runtime.data, payload, control, (store) =>
            store.stopFirstPass(payload, at)
          );
      } catch (error) {
        control.signal.throwIfAborted();
        const code =
          error instanceof ListingFailure ? error.code : documentSourceErrorCodeOf(error);
        if (code === "rate_limited") {
          await control.transaction((stores) =>
            stores.jobs.enqueue(knowledgeSyncJob, payload, {
              clientInstanceId: runtime.data.clientInstanceId,
              subject: payload.knowledgeBaseId,
              concurrencyKey: knowledgeSourceKey(payload.knowledgeBaseId, payload.sourceId),
              runAfter: new Date(
                Date.now() +
                  ((error instanceof ListingFailure || error instanceof DocumentSourceError
                    ? error.retryAfterMs
                    : undefined) ?? knowledgeSyncJob.backoff.baseMs)
              )
            })
          );
          return;
        }
        // Credential and listing failures are terminal for this pass. They withdraw nothing.
        await sourceTransaction(runtime.data, payload, control, (store) =>
          store.finish(
            payload,
            code === "over_limit"
              ? "knowledge_source_limit_reached"
              : code === "unauthorized" || code === "forbidden"
                ? "knowledge_source_refused"
                : "knowledge_source_unreachable"
          )
        );
      }
    },
    async onExhausted(job, stores) {
      const owned = await stores.dataStores.getDataStore({
        clientInstanceId: runtime.data.clientInstanceId,
        id: job.payload.knowledgeBaseId
      });
      if (hasSourceTables(owned)) {
        const store = createSourceStore(
          runtime.data,
          job.payload.knowledgeBaseId,
          new AbortController().signal,
          stores
        );
        try {
          await store.finish(job.payload, "knowledge_source_unreachable");
          if (isWorkflowSourceId(job.payload.sourceId))
            await dropExhaustedPass(runtime.data, stores, job.payload);
        } catch (error) {
          // A store can be retired between the readiness check and the owned change.
          if (
            !(error instanceof PostgresExecutorError) &&
            !(error instanceof AppError && error.code === "CONFLICT")
          )
            throw error;
          runtime.data.logger.error(
            { jobId: job.id, code: error.code },
            "Could not end the owned source sync"
          );
        }
      }
      // A final lease can expire before start. finish only updates a still-running operation,
      // preserving the result of a pass that already ended in the owned store.
      const id = job.payload.operationRunId;
      if (isOperationRunId(id))
        await stores.operationRuns.finish({
          clientInstanceId: runtime.data.clientInstanceId,
          id,
          end: {
            status: "failed",
            finishedAt: new Date().toISOString(),
            error: {
              code: "knowledge_source_unreachable",
              message: "The Knowledge Base source store is unavailable"
            }
          }
        });
    }
  });
}

async function settleSkippedInitial(
  stores: PlatformStores,
  clientInstanceId: ClientInstanceId,
  candidate: string,
  joined?: string
) {
  if (!isOperationRunId(candidate)) return;
  await stores.operationRuns.finish({
    clientInstanceId,
    id: candidate,
    end: {
      status: "done",
      finishedAt: new Date().toISOString(),
      ...(joined ? { resultRef: `operation_run:${joined}` } : {})
    }
  });
}
