import { sourceBoundary } from "./source-urls";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import {
  AppError,
  createPlatformId,
  defineJobHandler,
  defineJobKind,
  documentSourceErrorCodeOf,
  DocumentSourceError,
  KNOWLEDGE_JOB_KINDS,
  KNOWLEDGE_PAGE_CACHE_LIFETIME_MS,
  KNOWLEDGE_SOURCE_UNREACHABLE,
  knowledgePageCachePrefix,
  ObjectNotFound,
  raceSignal,
  subjectDedupeKey,
  type CallAudit,
  type BuiltinKnowledgeTarget,
  type KnowledgeDocumentStore,
  type KnowledgeFiles,
  type KnowledgePageCacheEntry,
  type PlatformStores
} from "@work-shape/catalyst-core";
import type { KnowledgeBaseDefinition } from "./definition";
import type { KnowledgePageSourcePort, KnowledgeRuntime } from "./runtime";

export type { KnowledgePageSourcePort };
import type { AuditablePageCache } from "./builtin/page-cache-store";
import { createSourceVisibility } from "./builtin/source-visibility";
import { sourceBoundaryKey } from "./source-boundary";
import { sourceAuthority } from "./source-principal";
import { sourceSpool } from "./builtin/source-spool";

// The page cache of a Knowledge Base (KB-13b; spec: "Originals stay in the DMS", and its
// assumptions on retention, audit, authorization and region). Opening a cited page of a synced
// document whose original was released after extraction fetches the original through the
// source's Connection: as the Knowledge Base's ingestion principal, which needs `connection.use`
// before and after the call, through the Connection's shared binding. The caller has checked the
// reader's `knowledge_base.use`. The bytes are kept for 7 days from the fetch, within the
// Knowledge Base's `knowledge.pageCacheBytes`, and never served for a withdrawn document.

/** How long one fetch through the source may take, credentials and the whole stream included. */
const PAGE_FETCH_TIMEOUT_MS = 60_000;
/** One budget for all reads that explain a discarded fetch. */
const PAGE_AUDIT_TIMEOUT_MS = 5_000;
/** How many expired entries one round of the expiry job deletes. */
const EXPIRE_BATCH = 200;

/** The audit of whoever opens the page, bound to them and their call, for the event of a fetch. */
export type KnowledgePageReader = CallAudit;

const expireJob = defineJobKind({
  kind: KNOWLEDGE_JOB_KINDS.expirePageCache,
  payloadSchema: z.strictObject({ knowledgeBaseId: z.string(), knowledgeBase: z.string() }),
  maxAttempts: 5,
  backoff: { baseMs: 30_000, maxMs: 600_000 },
  leaseMs: 120_000,
  concurrency: { global: 2, perKey: 1 }
});

function unreachable(): AppError {
  return new AppError(
    "CONFLICT",
    "The source of this document cannot be reached right now.",
    { reason: KNOWLEDGE_SOURCE_UNREACHABLE },
    { exposeMessage: true }
  );
}

function unavailable(): AppError {
  return new AppError("NOT_FOUND", "The source document is no longer available.", undefined, {
    exposeMessage: true
  });
}

/** Deletes objects one by one; answers the keys whose object stayed. */
async function deleteObjects(files: KnowledgeFiles, keys: readonly string[]): Promise<string[]> {
  const stayed: string[] = [];
  for (const key of keys) {
    try {
      await files.objects.delete(key);
    } catch (error) {
      if (!(error instanceof ObjectNotFound)) stayed.push(key);
    }
  }
  return stayed;
}

async function readCached(files: KnowledgeFiles, objectKey: string) {
  try {
    return (await files.objects.get(objectKey)).body;
  } catch (error) {
    if (error instanceof ObjectNotFound) return undefined;
    throw error;
  }
}

/** A synced document whose original was released, as a page open names it. */
export interface CachedPageInput {
  knowledgeBaseId: string;
  knowledgeBase: string;
  definition: KnowledgeBaseDefinition;
  store: KnowledgeDocumentStore;
  documentId: string;
  reader?: KnowledgePageReader;
}

async function exists(files: KnowledgeFiles, objectKey: string): Promise<boolean> {
  try {
    await files.objects.head(objectKey);
    return true;
  } catch (error) {
    if (error instanceof ObjectNotFound) return false;
    throw error;
  }
}

/**
 * Opens a cited page of a synced document whose original was released: from the page cache
 * where it holds the document's current content, else fetched through the source into it.
 */
export async function openCachedPage(
  runtime: KnowledgeRuntime,
  files: KnowledgeFiles,
  input: CachedPageInput,
  signal?: AbortSignal
): Promise<AsyncIterable<Uint8Array>> {
  const objectKey = await cachePageOriginal(runtime, files, input, signal);
  const body = await readCached(files, objectKey);
  // Evicted in the moment between: the next open fetches it again.
  if (!body) throw unavailable();
  return body;
}

/**
 * The object of the page cache that holds a released original's current content, fetched
 * through its source where none does (KB-13b). A page view reads it there (KB-14).
 */
export async function cachePageOriginal(
  runtime: KnowledgeRuntime,
  files: KnowledgeFiles,
  input: CachedPageInput,
  signal?: AbortSignal
): Promise<string> {
  const { store, documentId } = input;
  const port = runtime.pageSource;
  const cache: AuditablePageCache | undefined = store.pageCache;
  if (!port || !cache) throw unavailable();
  // A withdrawn or removed document reads nothing here, also from the cache.
  const found = await cache.read(documentId, signal);
  if (!found) throw unavailable();
  const item = found.source;
  // A source no longer published names no Connection to fetch through.
  const source = input.definition.sources?.find((candidate) => candidate.id === item.sourceId);
  if (!source) throw unavailable();
  // An entry whose object is gone is a miss: the fetch replaces it.
  if (found.cached && (await exists(files, found.cached.objectKey))) return found.cached.objectKey;

  const boundary = sourceBoundary(source);
  const started = Date.now();
  const audit = async (outcome: { bytes?: number; failure?: string }) => {
    if (!input.reader) return;
    await input.reader.record("knowledge_base.page_fetched", {
      status: outcome.failure === undefined ? "success" : "failed",
      ...(outcome.failure === undefined ? {} : { reason: outcome.failure }),
      subject: input.knowledgeBaseId,
      payload: {
        knowledgeBase: input.knowledgeBase,
        documentId,
        source: source.id,
        durationMs: Date.now() - started,
        ...(outcome.bytes === undefined ? {} : { bytes: outcome.bytes }),
        ...(outcome.failure === undefined ? {} : { failure: outcome.failure })
      }
    });
  };

  const classifyMiss = async (auditSignal: AbortSignal) => {
    // A miss alone cannot tell a withdrawal from a loss of access. Only the
    // audit needs to distinguish them. Never retry the open on this evidence.
    const visibility = await createSourceVisibility(
      runtime,
      input.knowledgeBaseId,
      input.knowledgeBase,
      {
        represented: new Set([source.id]),
        signal: auditSignal
      }
    );
    const allowed = visibility.sources.get(source.id);
    if (!allowed)
      return visibility.published(source.id) ? "source_unauthorized" : "source_not_found";
    if (sourceBoundaryKey(allowed) === sourceBoundaryKey(source)) return "source_not_found";
    // A changed boundary may still cover the item. Check for withdrawal
    // before attributing the miss to a narrower boundary.
    return (await cache.isLive?.(documentId, auditSignal)) === false
      ? "source_not_found"
      : "source_unauthorized";
  };

  // Classification uses a timeout independent of the reader's signal.
  // The preceding cache read and write still use the reader's signal and can
  // abort before we reach this audit.
  const auditDisappearance = async (classify: (auditSignal: AbortSignal) => Promise<string>) => {
    if (!input.reader) return;
    const auditSignal = AbortSignal.timeout(PAGE_AUDIT_TIMEOUT_MS);
    // The config store cannot take a signal, so also bound the wait for its answer.
    const failure = await raceSignal(
      classify(auditSignal),
      auditSignal,
      () => new AppError("TIMEOUT", "The page fetch audit timed out.")
    ).catch((error: unknown) => {
      runtime.logger.warn(
        {
          knowledgeBaseId: input.knowledgeBaseId,
          source: source.id,
          code: error instanceof AppError ? error.code : "INTERNAL"
        },
        "Could not determine why a cited page fetch was discarded"
      );
      return "source_unauthorized";
    });
    await audit({ failure });
  };

  const directory = await sourceSpool(runtime.clientInstanceId, input.knowledgeBaseId);
  const path = join(directory, "page");
  try {
    let size = 0;
    const hash = createHash("sha256");
    const deadline = AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS);
    const callSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      // Check the ingestion principal before and after opening credentials.
      const authority = await sourceAuthority(
        runtime.stores,
        runtime.clientInstanceId,
        input.knowledgeBaseId,
        source.connection
      );
      const { capability, context } = await port.openSource(source.connection, callSignal);
      await authority.require();
      async function* bytes() {
        for await (const chunk of capability.fetch(
          {
            itemId: item.itemId,
            version: item.version,
            maxBytes: runtime.maxFileBytes,
            boundary
          },
          context
        )) {
          callSignal.throwIfAborted();
          size += chunk.byteLength;
          if (size > runtime.maxFileBytes)
            throw new DocumentSourceError("over_limit", "The source item exceeds the file limit");
          hash.update(chunk);
          yield chunk;
        }
      }
      await pipeline(bytes(), createWriteStream(path), { signal: callSignal });
    } catch (error) {
      // The reader went away: nothing was fetched for them, and nothing is said.
      if (signal?.aborted) throw error;
      const code = documentSourceErrorCodeOf(error);
      runtime.logger.info(
        { knowledgeBaseId: input.knowledgeBaseId, source: source.id, code },
        "A cited page could not be fetched from its source"
      );
      await audit({ failure: `source_${code}` });
      throw unreachable();
    }
    // A publish can narrow the source while the provider is streaming. The cache
    // read checks the current boundary, grant and live document together.
    const current = await cache.read(documentId, signal);
    if (!current || current.source.contentSha256 !== item.contentSha256) {
      if (current) await audit({ failure: "source_changed" });
      else await auditDisappearance(classifyMiss);
      throw unavailable();
    }
    // Bytes other than the indexed content are not the page the passage cites.
    if (hash.digest("hex") !== found.source.contentSha256) {
      await audit({ bytes: size, failure: "source_changed" });
      throw unreachable();
    }
    const objectKey = `${knowledgePageCachePrefix(input.knowledgeBaseId, documentId)}${createPlatformId("kbpage")}`;
    await files.objects.put(objectKey, createReadStream(path), { size });
    let kept: Awaited<ReturnType<typeof cache.put>>;
    try {
      kept = await cache.put(
        {
          documentId,
          contentSha256: found.source.contentSha256,
          objectKey,
          byteSize: size,
          lifetimeMs: KNOWLEDGE_PAGE_CACHE_LIFETIME_MS,
          limitBytes: port.cacheBytes
        },
        (keys) => deleteObjects(files, keys),
        signal
      );
    } catch (error) {
      await deleteObjects(files, [objectKey]);
      throw error;
    }
    if (!kept.kept) {
      // The locked write checks liveness and content. A live replacement has a new hash.
      await deleteObjects(files, [objectKey]);
      await auditDisappearance(async (auditSignal) => {
        const replacement = await cache.read(documentId, auditSignal);
        return replacement ? "source_changed" : classifyMiss(auditSignal);
      });
      throw unavailable();
    }
    await audit({ bytes: size });
    await runtime.stores.jobs.runAgainAfter(
      expireJob,
      { knowledgeBaseId: input.knowledgeBaseId, knowledgeBase: input.knowledgeBase },
      {
        clientInstanceId: runtime.clientInstanceId,
        subject: input.knowledgeBaseId,
        concurrencyKey: input.knowledgeBaseId,
        dedupeKey: subjectDedupeKey(expireJob.kind, input.knowledgeBaseId),
        runAfter: new Date(kept.expiresAt)
      }
    );
    return objectKey;
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {
      runtime.logger.warn(
        { knowledgeBaseId: input.knowledgeBaseId },
        "Removing a page spool failed; the next source worker removes it"
      );
    });
  }
}

/**
 * Deletes the page cache of the named documents: their objects by prefix, including one a
 * killed open left without a row, then their rows. Answers the entries deleted and whether
 * every object went.
 */
export async function removeCachedPages(
  files: KnowledgeFiles,
  store: KnowledgeDocumentStore,
  knowledgeBaseId: string,
  documentIds: readonly string[],
  signal?: AbortSignal
): Promise<{ entries: number; objects: number; complete: boolean }> {
  if (!store.pageCache || !documentIds.length) return { entries: 0, objects: 0, complete: true };
  let objects = 0;
  const gone: string[] = [];
  for (const documentId of documentIds) {
    try {
      objects += (
        await files.objects.deletePrefix(knowledgePageCachePrefix(knowledgeBaseId, documentId))
      ).deleted;
      gone.push(documentId);
    } catch {
      // The row stays as the record of what is still there; the purge tries again.
    }
  }
  const entries = await store.pageCache.forgetDocuments(gone, signal);
  return { entries, objects, complete: gone.length === documentIds.length };
}

/** Deletes every object of a Knowledge Base's page cache: on its deletion, before its store goes. */
export async function removePageCache(
  files: KnowledgeFiles,
  knowledgeBaseId: string
): Promise<number> {
  return (await files.objects.deletePrefix(knowledgePageCachePrefix(knowledgeBaseId))).deleted;
}

/**
 * The job that deletes the entries of a Knowledge Base whose 7 days are over, queued for the
 * moment the earliest one expires, and again for the next after it ran.
 */
export function createPageCacheExpiryHandler(runtime: KnowledgeRuntime, files: KnowledgeFiles) {
  return defineJobHandler({
    kind: expireJob,
    slots: 1,
    async run(job, control) {
      const { knowledgeBaseId, knowledgeBase } = job.payload;
      const record = await runtime.stores.dataStores.getDataStore({
        clientInstanceId: runtime.clientInstanceId,
        id: knowledgeBaseId
      });
      // A deleted Knowledge Base's cache goes with its store and its prefix.
      if (!record || record.ownerKnowledgeBaseId === undefined || record.status !== "ready") return;
      const target: BuiltinKnowledgeTarget = {
        backend: "builtin",
        assetId: knowledgeBaseId,
        name: knowledgeBase,
        methods: []
      };
      const cache = runtime.backend.documentStore(target)?.pageCache;
      if (!cache) return;
      let stayed = 0;
      for (;;) {
        const expired = await cache.expired(EXPIRE_BATCH, control.signal);
        const keep = new Set(
          await deleteObjects(
            files,
            expired.map((entry) => entry.objectKey)
          )
        );
        const gone: KnowledgePageCacheEntry[] = expired.filter(
          (entry) => !keep.has(entry.objectKey)
        );
        await cache.forget(gone, control.signal);
        stayed += keep.size;
        if (expired.length < EXPIRE_BATCH || keep.size === expired.length) break;
      }
      if (stayed)
        throw new AppError(
          "CONFLICT",
          `${stayed} expired cited pages of Knowledge Base '${knowledgeBase}' could not be deleted; the job tries again.`
        );
      const next = await cache.nextExpiry(control.signal);
      if (next)
        await control.transaction((stores: PlatformStores) =>
          stores.jobs.runAgainAfter(expireJob, job.payload, {
            clientInstanceId: runtime.clientInstanceId,
            subject: knowledgeBaseId,
            concurrencyKey: knowledgeBaseId,
            dedupeKey: subjectDedupeKey(expireJob.kind, knowledgeBaseId),
            runAfter: new Date(next)
          })
        );
    }
  });
}

export const pageCacheExpiryJob = expireJob;
