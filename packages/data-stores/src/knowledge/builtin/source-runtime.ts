import {
  AppError,
  KNOWLEDGE_BASE_ASSET_KIND,
  KNOWLEDGE_FILE_MAX_BYTES,
  type ConnectorContext,
  type DataStoreRecord,
  type DocumentSourceCapability,
  type KnowledgeFiles,
  type PlatformStores,
  type KnowledgeDocumentFormat,
  type KnowledgeSyncJobPayload
} from "@work-shape/catalyst-core";
import { requireSourceUse, type SourceAuthority } from "../source-principal";
import type { DataStoreRuntime } from "../../runtime";
import { knowledgeBaseDefinitionSchema } from "../definition";
import type { SourceDefaultsByType } from "../source-schedule";

// A deadline covers opening credentials and consuming the stream, not just its first byte.
const SOURCE_CALL_TIMEOUT_MS = 60_000;
/** The source calls of the serving process, opened afresh for each outside request. */
export interface KnowledgeSourceJobsInput {
  files: KnowledgeFiles;
  documentFormats: readonly KnowledgeDocumentFormat[];
  maxDocuments: number;
  /** `knowledge.maxFileBytes` of release config; `KNOWLEDGE_FILE_MAX_BYTES` unless given. */
  maxFileBytes?: number;
  withdrawShareConfirm?: number;
  /** What a source sets nothing for takes, by connector type (`SourceDefaultsByType`). */
  sourceDefaults?: SourceDefaultsByType;
  /** The zone `schedule.full` is read in: the instance's, UTC unless set. */
  timeZone?: string;
  /** The clock of the source tick, which a test sets. */
  now?: () => Date;
  /**
   * Where a first pass stops for its confirmation: `KNOWLEDGE_FIRST_PASS_STOP` unless a test
   * sets a smaller one to cross it with a small fixture. Release config never sets it.
   */
  firstPassStop?: number;
  /**
   * The fetch window of a Knowledge Base: `KNOWLEDGE_FETCH_WINDOW_ITEMS` and
   * `KNOWLEDGE_FETCH_WINDOW_BYTES` unless a test sets a smaller one to fill it with a small
   * fixture (KB-ISO-3b). Release config never sets it.
   */
  fetchWindow?: { items: number; bytes: number };
  openSource(
    connection: string,
    signal: AbortSignal
  ): Promise<{ capability: DocumentSourceCapability; context: ConnectorContext }>;
}
/** The largest file a source's item may be: `knowledge.maxFileBytes`, the default unless set. */
export function sourceMaxFileBytes(input: Pick<KnowledgeSourceJobsInput, "maxFileBytes">): number {
  return input.maxFileBytes ?? KNOWLEDGE_FILE_MAX_BYTES;
}

export interface SourceJobRuntime {
  data: DataStoreRuntime;
  input: KnowledgeSourceJobsInput;
  authority?: SourceAuthority;
}
export async function sourceTarget(
  runtime: Pick<SourceJobRuntime, "data">,
  payload: KnowledgeSyncJobPayload,
  stores: PlatformStores = runtime.data.stores,
  lock?: "share"
) {
  const record = await stores.dataStores.getDataStore({
    clientInstanceId: runtime.data.clientInstanceId,
    id: payload.knowledgeBaseId
  });
  if (record?.status !== "ready") return undefined;
  return publishedSource(runtime, payload, record, stores, lock);
}

/** A publish can replace a source even while its database is still being made. */
export async function publishedSource(
  runtime: Pick<SourceJobRuntime, "data">,
  payload: KnowledgeSyncJobPayload,
  record: DataStoreRecord | undefined,
  stores: PlatformStores = runtime.data.stores,
  lock?: "share"
) {
  if (!record?.ownerKnowledgeBaseId || record.status === "retired") return undefined;
  const asset = await stores.configAssets.getConfigAsset({
    clientInstanceId: runtime.data.clientInstanceId,
    kind: KNOWLEDGE_BASE_ASSET_KIND,
    name: record.ownerKnowledgeBaseId,
    ...(lock ? { lock } : {})
  });
  if (!asset || asset.id !== payload.knowledgeBaseId || asset.status !== "active") return undefined;
  const definition = knowledgeBaseDefinitionSchema.safeParse(asset.publishedConfig);
  if (!definition.success || "backend" in definition.data) return undefined;
  const source = definition.data.sources?.find((source) => source.id === payload.sourceId);
  return source && { source, name: asset.name, scope: asset.scope };
}
export async function sourceCall<T>(
  runtime: SourceJobRuntime,
  connection: string,
  knowledgeBaseId: string,
  parent: AbortSignal,
  call: (opened: Awaited<ReturnType<KnowledgeSourceJobsInput["openSource"]>>) => Promise<T>
): Promise<T> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(SOURCE_CALL_TIMEOUT_MS)]);
  signal.throwIfAborted();
  // Race even a broken adapter against the deadline. Its context is aborted as well.
  let rejectAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = () =>
      reject(new AppError("TIMEOUT", "The source call ended before it completed"));
    signal.addEventListener("abort", rejectAbort, { once: true });
  });
  try {
    const work = (async () => {
      const opened = await runtime.input.openSource(connection, signal);
      if (runtime.authority) await runtime.authority.require();
      else
        await requireSourceUse(
          runtime.data.stores,
          runtime.data.clientInstanceId,
          knowledgeBaseId,
          connection
        );
      signal.throwIfAborted();
      const result = await call(opened);
      if (runtime.authority) await runtime.authority.require();
      else
        await requireSourceUse(
          runtime.data.stores,
          runtime.data.clientInstanceId,
          knowledgeBaseId,
          connection
        );
      signal.throwIfAborted();
      return result;
    })();
    return await Promise.race([work, aborted]);
  } finally {
    if (rejectAbort) signal.removeEventListener("abort", rejectAbort);
  }
}
