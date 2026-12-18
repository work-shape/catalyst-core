import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryKey
} from "@tanstack/react-query";
import { ApiError, type ApiClient } from "@work-shape/catalyst-api-client";
import { loadFailure } from "../../admin/access/access-model";
import { useAssetGrantsQuery } from "../../admin/access/access-queries";
import { resourceHolders, type ResourceHolder } from "../../admin/access/principal-grants-model";
import {
  usePlatformContextQuery,
  useServicePrincipalsQuery,
  useWorkspaceUsersQuery
} from "../../shared/api/workspace-queries";
import { canManageServicePrincipals, canManageUsers } from "../../shared/governance";
import { useTranslation, type TranslationContextValue } from "../../shared/i18n";
import { useSettingsPage } from "../../shared/settings-page-context";
import { apiErrorCode } from "../../shared/workspace-utils";
import { instanceSentence, PendingApprovalError, readRefusalDetails } from "./build-refusals";
import type { DataFlows } from "./data-flows-model";
import { serviceFaceOf, type ServiceFace } from "./my-connections-model";
import { useOwnedChoices, type OwnedChoicesRead } from "./owned-choices";
import type { MoreRead, PagedItems } from "./paged-items";
import { useAvailabilityChoice, type AvailabilityFrame } from "./asset-availability";
import type { AvailabilityChoice } from "./asset-availability-fields";
import type { ConnectorTypeOffer } from "./connection-typed-model";
import { knowledgeSourcesFromConfig, type KnowledgeSourceForm } from "./knowledge-sources-model";
import { useInstance } from "../../shared/api/instance";

type Translate = TranslationContextValue["t"];

/**
 * The state of one published Knowledge Base, as `knowledge_bases.get` answers it, with the data
 * Workflows that fill or process it.
 */
export type KnowledgeBaseState = Awaited<ReturnType<ApiClient["knowledge_bases"]["get"]>> & {
  dataFlows?: DataFlows;
};
/** The embedding of a Knowledge Base that searches by meaning, as its state names it. */
export type KnowledgeEmbeddingState = NonNullable<KnowledgeBaseState["embedding"]>;
/** What a re-index answers: the state after the call, with the statement where one would start. */
export type KnowledgeReindexAnswer = Extract<
  Awaited<ReturnType<ApiClient["knowledge_bases"]["reindex"]>>,
  { status: "done" }
>["output"];
/** The rows a query answers, with the Knowledge Base and its tables as their source. */
export type KnowledgeQueryAnswer = Awaited<ReturnType<ApiClient["knowledge_bases"]["query"]>>;

/** The passages a search of a Knowledge Base that keeps documents answers, best first. */
export type KnowledgeSearchAnswer = Awaited<ReturnType<ApiClient["knowledge_bases"]["search"]>>;
export type KnowledgeSearchPassage = KnowledgeSearchAnswer["passages"][number];

/** The synced sources of a published Knowledge Base, as `knowledge_bases.sources` answers them. */
export type KnowledgeSources = Awaited<ReturnType<ApiClient["knowledge_bases"]["sources"]>>;
export type KnowledgeSourceStatus = KnowledgeSources["sources"][number];
/** Why items of a source failed, as the sources read counts them. */
export type KnowledgeSourceFailureCode = KnowledgeSourceStatus["failures"][number]["code"];

/**
 * Whether a source syncs or waits for its first sync, as right after a publish adds it: the
 * page then reads the sources again every few seconds.
 */
export function sourcesStillSyncing(sources: KnowledgeSources): boolean {
  return sources.sources.some(
    (source) => source.running !== undefined || source.last === undefined
  );
}

/**
 * What tells the syncs of one source apart: its last sync that ended. A sync that ends since,
 * done, failed or refused, puts another one there. Absent for a source no sync ended for yet.
 */
export function sourceSyncMark(status: Pick<KnowledgeSourceStatus, "last">): string | undefined {
  return status.last === undefined
    ? undefined
    : `${status.last.syncRunId}@${status.last.endedAt ?? ""}`;
}

/** The marks of the sources as one read names them, by the source's id. */
export function sourceSyncMarks(
  sources: readonly KnowledgeSourceStatus[]
): ReadonlyMap<string, string | undefined> {
  return new Map(sources.map((status) => [status.id, sourceSyncMark(status)]));
}

/**
 * Whether a sync of a source both reads name ended between them. The documents it synced then
 * changed, though none of the documents read so far said so.
 */
export function sourcesSyncEnded(before: KnowledgeSources, after: KnowledgeSources): boolean {
  const marks = sourceSyncMarks(before.sources);
  return after.sources.some(
    (status) => marks.has(status.id) && marks.get(status.id) !== sourceSyncMark(status)
  );
}

/**
 * Whether every sync started with the sources at `started` has ended: each of those sources
 * names another last sync, or is no longer among `sources`. Until then the page may say that
 * the sync runs; after it the source's own state says how it ended.
 */
export function startedSyncsEnded(
  started: ReadonlyMap<string, string | undefined>,
  sources: readonly KnowledgeSourceStatus[]
): boolean {
  const now = sourceSyncMarks(sources);
  return [...started].every(([id, mark]) => !now.has(id) || now.get(id) !== mark);
}

const MINUTE_MS = 60_000;
/**
 * How long after a source's next sync is expected its state is read once more: the instance
 * looks every minute for what is due.
 */
const NEXT_SYNC_READ_MARGIN_MS = 75_000;

/**
 * When a source that fetches changes by itself is expected to sync next: one interval after its
 * last sync started. The instance gives each source its own minute, which the read does not
 * name, so after a sync a person started this is late by up to one interval. Absent for a
 * source that fetches no changes by itself, and for one that never synced.
 */
export function sourceNextSyncAt(
  status: Pick<KnowledgeSourceStatus, "last" | "schedule">
): Date | undefined {
  const changes = status.schedule?.changes;
  if (typeof changes !== "number" || status.last === undefined) return undefined;
  return new Date(new Date(status.last.startedAt).getTime() + changes * MINUTE_MS);
}

/**
 * In how many milliseconds the sources are read once more while none of them syncs: shortly
 * after the first of them is expected to sync by itself, so the page sees that sync start.
 * Absent once that time has passed: the page then reads nothing again by itself.
 */
export function sourcesReadAgainIn(sources: KnowledgeSources, now: Date): number | undefined {
  const waits = sources.sources
    .filter((source) => !("workflowId" in source) && source.running === undefined)
    .flatMap((source) => {
      const next = sourceNextSyncAt(source);
      const wait =
        next === undefined ? 0 : next.getTime() + NEXT_SYNC_READ_MARGIN_MS - now.getTime();
      return wait > NEXT_SYNC_READ_MARGIN_MS ? [wait] : [];
    });
  return waits.length > 0 ? Math.min(...waits) : undefined;
}

/** One document of a Knowledge Base that keeps documents, as `knowledge_bases.list_documents` answers it. */
export type KnowledgeDocument = Awaited<
  ReturnType<ApiClient["knowledge_bases"]["list_documents"]>
>["documents"][number];

/** A file the reader can open in a conversation of their workspace, which the Add dialog offers. */
export interface KnowledgeOpenableFile {
  conversationId: string;
  fileId: string;
  name: string;
  mimeType?: string;
  bytes: number;
  /** The title of the conversation the file is in. */
  conversationTitle: string;
}

/** The documents of a Knowledge Base, read a page at a time, newest first. */
interface KnowledgeDocumentPages {
  documents: readonly KnowledgeDocument[];
  /** Present while more documents follow. */
  more?: MoreRead;
  /** What the first page says of all of them, from an instance that sends it. */
  summary?: KnowledgeDocumentSummary;
}

/**
 * Whether a document is still being indexed: the page then reads the documents again every few
 * seconds, and stops once each is searchable or failed.
 */
export function documentsStillIndexing(
  documents: readonly Pick<KnowledgeDocument, "state">[]
): boolean {
  return documents.some((document) => document.state === "pending");
}

/**
 * Whether the state of a Knowledge Base is read again every few seconds: while its store is being
 * made, while its processing waits for a worker, so the page sees it recover, while it is being
 * re-indexed, so the page shows the progress and the switch, and always on the Documents section
 * of a Knowledge Base that keeps documents. There a sync from a source can be queued before any
 * document exists, so no document's state tells when no worker takes it.
 */
export function knowledgeStateStillChanging(
  state: Pick<KnowledgeBaseState, "status" | "processingWaiting" | "embedding">,
  watchProcessing: boolean
): boolean {
  return (
    watchProcessing ||
    state.status === "preparing" ||
    state.processingWaiting === true ||
    state.embedding?.state === "reindexing"
  );
}

/** How many documents one page of the Documents section asks the instance for. */
const DOCUMENTS_PAGE_SIZE = 50;
/** How often the documents are read again while one of them is still being indexed. */
const DOCUMENTS_POLL_MS = 3_000;
/** How many files one page of the Add dialog asks the instance for. */
const OPENABLE_FILES_PAGE_SIZE = 50;

/** How many Data Stores of each owner one page of the chooser asks the instance for. */
const DATA_STORE_CHOICE_PAGE_SIZE = 50;
/** How many Connections of each owner one page of the source chooser asks the instance for. */
const CONNECTION_CHOICE_PAGE_SIZE = 50;
/** How long the folders of a source read once count as current while a person chooses. */
const SOURCE_FOLDERS_STALE_MS = 60_000;
/** How many Knowledge Bases of each owner one page of an agent's chooser asks the instance for. */
const KNOWLEDGE_BASE_CHOICE_PAGE_SIZE = 50;

/** One answer of the instance, as the page asked for it. */
export type KnowledgeRead<Answer> =
  | { status: "loading" }
  /** The instance answered that this person may not read this. */
  | { status: "refused" }
  /** The read failed. The sentence is the instance's own, where it sent one. */
  | { status: "failed"; message: string | undefined; retry(): void }
  | { status: "ready"; data: Answer };

/** One asset a chooser offers: its id, its name and the line under it. */
export interface KnowledgeChoice {
  name: string;
  title: string;
  description?: string;
  /** A Knowledge Base that has no published revision yet, and so does not answer. */
  unpublished?: true;
  /** For a Connection: its Connector type, such as `box`. */
  connectorType?: string;
  /** For a Connection: a person can choose its folders by name. */
  browsesFolders?: true;
  /** For a Connection: the full pass its type gives a source that sets none (SRC-SYNC). */
  sourceFull?: string;
  /** For a Connection: the shortest `changes` poll its type allows, in minutes. */
  sourceMinChanges?: number;
  /** For a Connection: the service it was installed for, by name and mark, where it has one. */
  service?: ServiceFace;
  /** For a Connection: the reader may open its page. */
  opens?: true;
}

/** One folder of a source, as a person chooses it. */
interface KnowledgeSourceFolder {
  id: string;
  name: string;
}

/** The folders inside one folder of a source, read so far, and the way to the rest. */
export interface KnowledgeSourceFolders {
  /** The folder listed, with its path from the top; `/` for the top. */
  folder: KnowledgeSourceFolder & { path: string };
  folders: readonly KnowledgeSourceFolder[];
  more?: MoreRead;
}

/**
 * What a call that may fail answers: its result, or the sentence of why it did not run with the
 * reason the instance named, where it named one.
 */
type KnowledgeCall<Answer> =
  | { ok: true; data: Answer }
  | {
      ok: false;
      refused: boolean;
      message: string | undefined;
      reason?: string;
      /**
       * No answer of the instance arrived, or none it wrote (a proxy's): whether the call ran
       * is unknown, so a retry sends it under the same idempotency key.
       */
      unanswered?: true;
    };

/**
 * Everything the Knowledge Base page and the agent's Knowledge section read and call beyond
 * the asset the frame hands them. The page is handed this and reads nothing else, so a test
 * hands it answers of its own. The page's definition itself is saved and published by the
 * frame.
 */
export interface KnowledgeBaseSource {
  /**
   * A hook: what the last check of the published revision found, and whether its processing
   * waits for a worker. With `watchProcessing` the state is read again every few seconds, as the
   * Documents section of a Knowledge Base that keeps documents does. Without a published
   * revision it reads nothing and stays loading.
   */
  useState(
    knowledgeBase: string,
    publishedRevision: number | undefined,
    watchProcessing?: boolean
  ): KnowledgeRead<KnowledgeBaseState>;
  /** Checks the published revision now. */
  check(knowledgeBase: string): Promise<KnowledgeCall<KnowledgeBaseState>>;
  /**
   * Re-indexes with the embedding model the Knowledge Base is set to. Without `confirm` it
   * answers what that embeds and costs and starts nothing; with the statement's confirmation it
   * starts. Absent where the page offers no re-index.
   */
  reindex?(knowledgeBase: string, confirm?: string): Promise<KnowledgeCall<KnowledgeReindexAnswer>>;
  /** Runs one read-only statement on the published revision. */
  query(knowledgeBase: string, sql: string): Promise<KnowledgeCall<KnowledgeQueryAnswer>>;
  /** Searches the documents of the published revision, as an agent does. */
  search(knowledgeBase: string, query: string): Promise<KnowledgeCall<KnowledgeSearchAnswer>>;
  /**
   * Opens the chat beside the page with a new conversation and this question in its composer,
   * for the person to send to an agent that has the Knowledge Base. Absent where the page has no
   * chat beside it.
   */
  askInChat?(question: string): void;
  /**
   * A hook: the Data Stores the reader may read whose name or id holds `search`: those of the
   * workspace `owner` names first, then the instance's own, a page of each at a time.
   */
  useDataStores(
    search: string,
    owner: string | undefined
  ): KnowledgeRead<PagedItems<KnowledgeChoice>>;
  /** A hook: the tables of one Data Store. Without a store it reads nothing and stays loading. */
  useStoreTables(store: string | undefined): KnowledgeRead<readonly string[]>;
  /**
   * A hook: the Knowledge Bases the reader may see whose name or id holds `search`: those of
   * the workspace `owner` names first, then the instance's own, a page of each at a time. It
   * reads nothing while `enabled` is false, as where the instance has no Knowledge Bases.
   */
  useKnowledgeBases(
    search: string,
    enabled: boolean,
    owner: string | undefined
  ): KnowledgeRead<PagedItems<KnowledgeChoice>>;
  /**
   * A hook: the documents of a published Knowledge Base that keeps documents. While one of them
   * is still being indexed, they are read again every few seconds. It reads nothing while
   * `enabled` is false, as while the Knowledge Base's store is still being made.
   */
  useDocuments(knowledgeBase: string, enabled?: boolean): KnowledgeRead<KnowledgeDocumentPages>;
  /** Indexes failed documents again: each goes back to being indexed. */
  retry(knowledgeBase: string, documentIds: readonly string[]): Promise<KnowledgeCall<unknown>>;
  /**
   * Removes documents: they leave search at once, and the Knowledge Base deletes its copies
   * later. The files stay in their conversations.
   */
  remove(knowledgeBase: string, documentIds: readonly string[]): Promise<KnowledgeCall<unknown>>;
  /**
   * Sets or clears where the original of a document added by hand lives (DS-6b). Absent where
   * the page offers no editing of it.
   */
  setOriginLink?(
    knowledgeBase: string,
    documentId: string,
    originLink: string | null
  ): Promise<KnowledgeCall<unknown>>;
  /** Adds files the reader can open to the Knowledge Base; it keeps a copy of each. */
  addFiles(
    knowledgeBase: string,
    files: readonly { conversationId: string; fileId: string }[]
  ): Promise<KnowledgeCall<{ count: number }>>;
  /**
   * Uploads one file from the reader's device; the Knowledge Base keeps a copy. A call sent
   * again under the same `idempotencyKey` is answered by the first, never added twice.
   */
  uploadFile(
    knowledgeBase: string,
    file: File,
    idempotencyKey: string
  ): Promise<KnowledgeCall<{ count: number }>>;
  /**
   * A hook: the uploaded files of the conversations in the reader's workspace whose name or
   * conversation holds `search`, a page at a time. It reads nothing while `enabled` is false.
   */
  useOpenableFiles(
    search: string,
    enabled: boolean
  ): KnowledgeRead<PagedItems<KnowledgeOpenableFile>>;
  /**
   * A hook: where agents can use it, for a reader who may change what belongs to the whole
   * instance. Absent where the page offers no availability.
   */
  useAvailability?(frame: AvailabilityFrame): AvailabilityChoice | undefined;
  /**
   * A hook: who was given `knowledge_base.use` on this Knowledge Base itself, by its asset id,
   * for a reader who is shown rights. A Knowledge Base not yet created has none and reads
   * nothing. Absent where the page shows no holders.
   */
  useHolders?(assetId: string | undefined): KnowledgeHoldersRead;
  /**
   * A hook: how many documents a Knowledge Base that keeps documents holds, their state and the
   * last ingestion, as the first page of its documents says, read with one document only.
   * `null` from an instance that sends no summary. It reads nothing while `enabled` is
   * false, as for one that answers from tables.
   */
  useDocumentSummary?(
    knowledgeBase: string,
    enabled: boolean
  ): KnowledgeRead<KnowledgeDocumentSummary | null>;
  /**
   * A hook: the Connector types of the instance a Knowledge Base of documents can sync from, such
   * as Box, whether or not a Connection of them exists yet. Undefined until read, and where the
   * reader may not read them.
   */
  useSourceTypes?(): readonly ConnectorTypeOffer[] | undefined;
  /**
   * A hook: the Connections a source of the Knowledge Base can sync documents through whose name
   * or id holds `search`, those of the workspace `owner` names first. Absent where the page
   * offers no synced sources.
   */
  useSourceConnections?(
    search: string,
    owner: string | undefined
  ): KnowledgeRead<PagedItems<KnowledgeChoice>>;
  /**
   * A hook: the folders inside one folder of a Connection whose type lets a person choose them,
   * the top where `parent` is absent. It reads nothing while `enabled` is false.
   */
  useSourceFolders?(
    connection: string,
    parent: string | undefined,
    enabled: boolean
  ): KnowledgeRead<KnowledgeSourceFolders>;
  /**
   * A hook: the state of each synced source of the published revision, read again every few
   * seconds while one syncs, once more shortly after one is expected to sync by itself, and anew
   * once another revision is published. Without a published revision it reads nothing and stays
   * loading.
   */
  useSources?(
    knowledgeBase: string,
    publishedRevision: number | undefined
  ): KnowledgeRead<KnowledgeSources>;
  /**
   * A hook: the synced sources as the published revision of the Knowledge Base of `owner` names
   * them, for a page whose draft is ahead of it: what syncs now, beside what the draft sets. It
   * reads nothing without a revision.
   */
  usePublishedSources?(
    knowledgeBase: string,
    owner: string | undefined,
    publishedRevision: number | undefined
  ): KnowledgeRead<KnowledgeSourceForm[]>;
  /** Syncs the changes of one source now; a sync that runs already is joined. */
  syncSource?(knowledgeBase: string, source: string): Promise<KnowledgeCall<unknown>>;
  /**
   * Lets the first import of one source that stopped at 10,000 items go on (KB-ISO-1b), as a
   * holder of `knowledge_base.publish`.
   */
  confirmSource?(knowledgeBase: string, source: string): Promise<KnowledgeCall<unknown>>;
  /** Fetches and indexes again the failed items of one source that failed for `failureCode`. */
  retrySource?(
    knowledgeBase: string,
    source: string,
    failureCode: KnowledgeSourceFailureCode
  ): Promise<KnowledgeCall<unknown>>;
}

/** What the first page of documents says of all of them. */
export type KnowledgeDocumentSummary = NonNullable<
  Awaited<ReturnType<ApiClient["knowledge_bases"]["list_documents"]>>["summary"]
>;

/** The action that lets a person make a Connection, and read what it can be made of. */
const CONNECTION_WRITE_ACTION = "connection.write";

/** The action that lets a person or a service principal search a Knowledge Base. */
const KNOWLEDGE_BASE_USE_ACTION = "knowledge_base.use";

/** Who was given one Knowledge Base by itself, as its page asked for it. */
export type KnowledgeHoldersRead =
  /** The reader is not shown who holds rights: the page has no such section. */
  | { status: "hidden" }
  | { status: "loading" }
  | { status: "failed"; retry(): void }
  | { status: "ready"; holders: ResourceHolder[] };

/** The Knowledge Base pages on the instance's own operations. */
export function useKnowledgeBaseSource(): KnowledgeBaseSource {
  const { t } = useTranslation();
  const { client, activeWorkspace, user, startDockedChat } = useSettingsPage();
  const { keys } = useInstance();
  const queryClient = useQueryClient();
  // The grant rows are read by who manages users; the names of principals by who manages them.
  // The same reads as the Connection page's holders.
  const seesHolders = canManageUsers(user);
  const context = usePlatformContextQuery({ enabled: seesHolders });
  const seesPrincipals = seesHolders && canManageServicePrincipals(context.data);
  return {
    useAvailability: (frame) => useAvailabilityChoice(frame, "knowledge_base"),
    useHolders(assetId) {
      const shown = seesHolders && assetId !== undefined;
      const grants = useAssetGrantsQuery({
        assetId: assetId ?? "",
        action: KNOWLEDGE_BASE_USE_ACTION,
        enabled: shown
      });
      const users = useWorkspaceUsersQuery({ enabled: shown });
      const principals = useServicePrincipalsQuery({ enabled: shown && seesPrincipals });
      const failure = loadFailure(grants.error);
      if (!shown || failure === "forbidden") {
        return { status: "hidden" };
      }
      if (grants.data) {
        return {
          status: "ready",
          holders: resourceHolders(grants.data, {
            action: KNOWLEDGE_BASE_USE_ACTION,
            users: users.data ?? [],
            principals: principals.data ?? []
          })
        };
      }
      return failure === "failed" && !grants.isFetching
        ? { status: "failed", retry: () => void grants.refetch().catch(() => undefined) }
        : { status: "loading" };
    },
    useState: (knowledgeBase, publishedRevision, watchProcessing = false) =>
      useRead(
        keys.knowledgeBase.stateAt(knowledgeBase, publishedRevision ?? ""),
        (signal) => client.knowledge_bases.get({ params: { knowledgeBase }, signal }),
        {
          enabled: publishedRevision !== undefined,
          pollWhile: (state) => knowledgeStateStillChanging(state, watchProcessing)
        }
      ),
    check: (knowledgeBase) =>
      called(t, async () => {
        const outcome = await client.knowledge_bases.check({ params: { knowledgeBase } });
        if (outcome.status !== "done") throw new PendingApprovalError();
        // Every read of the state shows what this check found. A check finds nothing about the
        // Workflows that fill it, so those stay as the last read named them.
        const checked: KnowledgeBaseState = outcome.output;
        queryClient.setQueriesData<KnowledgeBaseState>(
          { queryKey: keys.knowledgeBase.state(knowledgeBase) },
          (previous) =>
            checked.dataFlows === undefined && previous?.dataFlows !== undefined
              ? { ...checked, dataFlows: previous.dataFlows }
              : checked
        );
        return checked;
      }),
    reindex: (knowledgeBase, confirm) =>
      called(t, async () => {
        const outcome = await client.knowledge_bases.reindex({
          params: { knowledgeBase },
          body: confirm === undefined ? {} : { confirm }
        });
        if (outcome.status !== "done") throw new PendingApprovalError();
        // A start shows at once: the state reads the generation being built, and polls.
        if (outcome.output.started) {
          await queryClient.invalidateQueries({
            queryKey: keys.knowledgeBase.state(knowledgeBase)
          });
        }
        return outcome.output;
      }),
    query: (knowledgeBase, sql) =>
      called(t, () => client.knowledge_bases.query({ params: { knowledgeBase }, body: { sql } })),
    search: (knowledgeBase, query) =>
      called(t, () =>
        client.knowledge_bases.search({ params: { knowledgeBase }, body: { query } })
      ),
    ...(startDockedChat ? { askInChat: startDockedChat } : {}),
    useDataStores: (search, owner) =>
      knowledgeReadOf(
        t,
        useOwnedChoices(
          client,
          keys.knowledgeBase.choices("data_store", owner ?? "", search),
          { kind: "data_store", owner, search, limit: DATA_STORE_CHOICE_PAGE_SIZE },
          toKnowledgeChoice
        )
      ),
    useStoreTables: (store) =>
      useRead(
        keys.knowledgeBase.tables(store ?? ""),
        async (signal) =>
          (
            await client.data_stores.describe({ params: { store: store ?? "" }, signal })
          ).tables.map((table) => table.name),
        { enabled: store !== undefined }
      ),
    useKnowledgeBases: (search, enabled, owner) =>
      knowledgeReadOf(
        t,
        useOwnedChoices(
          client,
          keys.knowledgeBase.choices("knowledge_base", owner ?? "", search),
          { kind: "knowledge_base", owner, search, limit: KNOWLEDGE_BASE_CHOICE_PAGE_SIZE },
          (asset) => ({
            ...toKnowledgeChoice(asset),
            ...(asset.publishedRevision === undefined ? { unpublished: true as const } : {})
          }),
          enabled
        )
      ),
    useDocuments: (knowledgeBase, enabled = true) =>
      useDocuments(client, knowledgeBase, keys.knowledgeBase.documents(knowledgeBase), enabled),
    retry: (knowledgeBase, documentIds) =>
      called(t, async () => {
        const outcome = await client.knowledge_bases.retry_documents({
          params: { knowledgeBase },
          body: { documentIds: [...documentIds] }
        });
        if (outcome.status !== "done") throw new PendingApprovalError();
        await queryClient.invalidateQueries({
          queryKey: keys.knowledgeBase.documents(knowledgeBase)
        });
        return outcome.output;
      }),
    remove: (knowledgeBase, documentIds) =>
      called(t, async () => {
        const outcome = await client.knowledge_bases.remove_documents({
          params: { knowledgeBase },
          body: { documentIds: [...documentIds] }
        });
        if (outcome.status !== "done") throw new PendingApprovalError();
        await queryClient.invalidateQueries({
          queryKey: keys.knowledgeBase.documents(knowledgeBase)
        });
        return outcome.output;
      }),
    setOriginLink: (knowledgeBase, documentId, originLink) =>
      called(t, async () => {
        const outcome = await client.knowledge_bases.set_origin_link({
          params: { knowledgeBase },
          body: { documentId, originLink }
        });
        if (outcome.status !== "done") throw new PendingApprovalError();
        await queryClient.invalidateQueries({
          queryKey: keys.knowledgeBase.documents(knowledgeBase)
        });
        return outcome.output;
      }),
    addFiles: (knowledgeBase, files) =>
      called(t, async () => {
        const outcome = await client.knowledge_bases.add_files({
          params: { knowledgeBase },
          body: { files: files.map(({ conversationId, fileId }) => ({ conversationId, fileId })) }
        });
        if (outcome.status !== "done") throw new PendingApprovalError();
        await queryClient.invalidateQueries({
          queryKey: keys.knowledgeBase.documents(knowledgeBase)
        });
        return { count: outcome.output.count };
      }),
    uploadFile: (knowledgeBase, file, idempotencyKey) =>
      called(t, async () => {
        const outcome = await client.knowledge_bases.upload_file({
          params: { knowledgeBase },
          file,
          idempotencyKey
        });
        // An upload is never held for an approval: the instance refuses one that would wait.
        if (outcome.status !== "done") throw new PendingApprovalError();
        await queryClient.invalidateQueries({
          queryKey: keys.knowledgeBase.documents(knowledgeBase)
        });
        return { count: outcome.output.count };
      }),
    // Under the documents' key: an upload, a retry or a removal reads it again too.
    useDocumentSummary: (knowledgeBase, enabled) =>
      useRead(
        keys.knowledgeBase.documentSummary(knowledgeBase),
        async (signal) =>
          (
            await client.knowledge_bases.list_documents({
              params: { knowledgeBase },
              query: { limit: 1 },
              signal
            })
          ).summary ?? null,
        { enabled }
      ),
    useSourceTypes() {
      // The instance names them to whoever may make a Connection; nobody else asks.
      const known = usePlatformContextQuery({ enabled: true });
      const query = useQuery({
        queryKey: keys.connectorTypes(),
        queryFn: ({ signal }) => client.connections.connector_types({ signal }),
        enabled: known.data?.actions.includes(CONNECTION_WRITE_ACTION) ?? false,
        retry: false,
        staleTime: Infinity
      });
      return query.data?.types.filter((type) => type.documentSource);
    },
    useSourceConnections: (search, owner) => {
      const read = knowledgeReadOf(
        t,
        useOwnedChoices(
          client,
          keys.knowledgeBase.choices("connection", owner ?? "", search),
          { kind: "connection", owner, search, limit: CONNECTION_CHOICE_PAGE_SIZE },
          (asset) => (asset.attributes?.documentSource === true ? toSourceChoice(asset) : null)
        )
      );
      // Only a Connection whose type is a document source can be one.
      return read.status === "ready"
        ? {
            status: "ready",
            data: {
              ...read.data,
              items: read.data.items.filter((item): item is KnowledgeChoice => item !== null)
            }
          }
        : read;
    },
    useSourceFolders,
    useSources: (knowledgeBase, publishedRevision) => {
      const key = keys.knowledgeBase.sourcesAt(knowledgeBase, publishedRevision ?? "");
      return useRead(
        key,
        async (signal) => {
          const before = queryClient.getQueryData<KnowledgeSources>(key);
          const after = await client.knowledge_bases.sources({ params: { knowledgeBase }, signal });
          // A sync that ended added, changed or withdrew documents: the list, which reads again
          // by itself only while one of its documents is indexed, reads them anew.
          if (before !== undefined && sourcesSyncEnded(before, after)) {
            queryClient
              .invalidateQueries({ queryKey: keys.knowledgeBase.documents(knowledgeBase) })
              .catch(() => undefined);
          }
          return after;
        },
        {
          enabled: publishedRevision !== undefined,
          pollWhile: sourcesStillSyncing,
          readAgainIn: (sources) => sourcesReadAgainIn(sources, new Date())
        }
      );
    },
    usePublishedSources: (knowledgeBase, owner, publishedRevision) =>
      useRead(
        keys.knowledgeBase.publishedSources(knowledgeBase, owner ?? "", publishedRevision ?? ""),
        async (signal) =>
          knowledgeSourcesFromConfig(
            (
              await client.assets.get({
                params: { kind: "knowledge_base", name: knowledgeBase },
                query: {
                  ...(owner === undefined ? {} : { workspaceId: owner }),
                  revision: "published"
                },
                signal
              })
            ).config.sources
          ),
        { enabled: publishedRevision !== undefined }
      ),
    syncSource: (knowledgeBase, source) =>
      called(t, async () => {
        const outcome = await client.knowledge_bases.sync({
          params: { knowledgeBase },
          body: { source }
        });
        // A sync answers its Operation Run at once, still running: only one that waits for
        // somebody's decision has not started.
        if (outcome.status !== "done" && outcome.run.status !== "running") {
          throw new PendingApprovalError();
        }
        await queryClient.invalidateQueries({
          queryKey: keys.knowledgeBase.sources(knowledgeBase)
        });
        return outcome.status === "done" ? outcome.output : outcome.run;
      }),
    confirmSource: (knowledgeBase, source) =>
      called(t, async () => {
        const outcome = await client.knowledge_bases.sync({
          params: { knowledgeBase },
          body: { source, confirm: true }
        });
        if (outcome.status !== "done" && outcome.run.status !== "running") {
          throw new PendingApprovalError();
        }
        await queryClient.invalidateQueries({
          queryKey: keys.knowledgeBase.sources(knowledgeBase)
        });
        return outcome.status === "done" ? outcome.output : outcome.run;
      }),
    retrySource: (knowledgeBase, source, failureCode) =>
      called(t, async () => {
        const outcome = await client.knowledge_bases.retry_documents({
          params: { knowledgeBase },
          body: { source, failureCode }
        });
        if (outcome.status !== "done") throw new PendingApprovalError();
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: keys.knowledgeBase.sources(knowledgeBase) }),
          queryClient.invalidateQueries({ queryKey: keys.knowledgeBase.documents(knowledgeBase) })
        ]);
        return outcome.output;
      }),
    useOpenableFiles: (search, enabled) => {
      const workspaceId = activeWorkspace?.id;
      const read = useOpenableFiles(
        client,
        keys.knowledgeBase.openableFiles(workspaceId ?? "", search),
        workspaceId,
        search,
        enabled
      );
      // Outside a workspace there is no conversation whose files the reader could add.
      return workspaceId === undefined ? { status: "ready", data: { items: [] } } : read;
    }
  };
}

/**
 * The documents of one Knowledge Base, page after page as the reader asks for more. Every page
 * read is read again every few seconds while a document on it is still being indexed, so a
 * state changes on the page without a reload.
 */
/**
 * A hook: the folders inside one folder of a Connection whose type lets a person choose them
 * (`connections.source_folders`), the top where `parent` is absent. A Knowledge Base's source
 * and a Connection's own folders are chosen from the same read.
 */
export function useSourceFolders(
  connection: string,
  parent: string | undefined,
  enabled: boolean
): KnowledgeRead<KnowledgeSourceFolders> {
  const { t } = useTranslation();
  const { client } = useSettingsPage();
  const { keys } = useInstance();
  const query = useInfiniteQuery({
    queryKey: keys.sourceFolders(connection, parent ?? ""),
    queryFn: ({ pageParam, signal }) =>
      client.connections.source_folders({
        params: { name: connection },
        query: {
          ...(parent === undefined ? {} : { parent }),
          ...(pageParam ? { pageToken: pageParam } : {})
        },
        signal
      }),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextPageToken,
    enabled,
    retry: false,
    // Folders change rarely while a person chooses: going back shows them at once.
    staleTime: SOURCE_FOLDERS_STALE_MS
  });
  const first = query.data?.pages[0];
  return readStateOf(
    t,
    first === undefined
      ? undefined
      : {
          folder: first.folder,
          folders: query.data?.pages.flatMap((page) => page.folders) ?? [],
          ...(query.hasNextPage ? { more: moreOf(query) } : {})
        },
    query
  );
}

function useDocuments(
  client: ApiClient,
  knowledgeBase: string,
  queryKey: QueryKey,
  enabled: boolean
): KnowledgeRead<KnowledgeDocumentPages> {
  const { t } = useTranslation();
  const query = useInfiniteQuery({
    queryKey,
    enabled,
    queryFn: ({ pageParam, signal }) =>
      client.knowledge_bases.list_documents({
        params: { knowledgeBase },
        query: { limit: DOCUMENTS_PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) },
        signal
      }),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor,
    retry: false,
    refetchInterval: ({ state }) =>
      documentsStillIndexing(state.data?.pages.flatMap((page) => page.documents) ?? [])
        ? DOCUMENTS_POLL_MS
        : false
  });
  return readStateOf(
    t,
    query.data === undefined
      ? undefined
      : {
          documents: query.data.pages.flatMap((page) => page.documents),
          ...(query.hasNextPage ? { more: moreOf(query) } : {}),
          ...(query.data.pages[0]?.summary ? { summary: query.data.pages[0].summary } : {})
        },
    query
  );
}

/**
 * The uploaded files of the conversations in one workspace whose name or conversation holds the
 * search, page after page as the reader asks for more.
 */
function useOpenableFiles(
  client: ApiClient,
  queryKey: QueryKey,
  workspaceId: string | undefined,
  search: string,
  enabled: boolean
): KnowledgeRead<PagedItems<KnowledgeOpenableFile>> {
  const { t } = useTranslation();
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      readOpenableFiles(client, workspaceId ?? "", search, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
    retry: false,
    enabled: enabled && workspaceId !== undefined,
    placeholderData: keepPreviousData
  });
  return readStateOf(
    t,
    query.data === undefined
      ? undefined
      : {
          items: query.data.pages.flatMap((page) => page.items),
          ...(query.hasNextPage ? { more: moreOf(query) } : {})
        },
    query
  );
}

/** One page of the files the Add dialog offers, from `cursor` on. */
async function readOpenableFiles(
  client: Pick<ApiClient, "workspaces">,
  workspaceId: string,
  search: string,
  cursor: string | undefined,
  signal: AbortSignal
): Promise<{ items: KnowledgeOpenableFile[]; nextCursor: string | undefined }> {
  const page = await client.workspaces.files.list({
    params: { collaborationWorkspaceId: workspaceId },
    query: {
      kind: "upload",
      limit: OPENABLE_FILES_PAGE_SIZE,
      ...(search ? { text: search } : {}),
      ...(cursor === undefined ? {} : { cursor })
    },
    signal
  });
  return {
    items: page.items.map((file) => ({
      conversationId: file.conversation.id,
      fileId: file.id,
      name: file.name,
      ...(file.mimeType ? { mimeType: file.mimeType } : {}),
      bytes: file.bytes,
      conversationTitle: file.conversation.title
    })),
    nextCursor: page.nextCursor
  };
}

/** A Connection a source can read through, with what its list says of its type. */
function toSourceChoice(asset: {
  name: string;
  title: string;
  description?: string;
  attributes?: Record<string, unknown>;
  allowed?: readonly string[];
}): KnowledgeChoice {
  const connectorType = asset.attributes?.connectorType;
  const sourceFull = asset.attributes?.sourceFull;
  const sourceMinChanges = asset.attributes?.sourceMinChanges;
  const service = serviceFaceOf(asset.attributes);
  return {
    ...toKnowledgeChoice(asset),
    ...(service === undefined ? {} : { service }),
    // A use holder is listed the Connection and may not read its page.
    ...(asset.allowed?.includes("read") === true ? { opens: true as const } : {}),
    ...(typeof connectorType === "string" ? { connectorType } : {}),
    ...(asset.attributes?.browsesFolders === true ? { browsesFolders: true as const } : {}),
    ...(typeof sourceFull === "string" ? { sourceFull } : {}),
    ...(typeof sourceMinChanges === "string" && /^[1-9]\d*$/u.test(sourceMinChanges)
      ? { sourceMinChanges: Number(sourceMinChanges) }
      : {})
  };
}

function toKnowledgeChoice(asset: {
  name: string;
  title: string;
  description?: string;
}): KnowledgeChoice {
  return {
    name: asset.name,
    title: asset.title,
    ...(asset.description ? { description: asset.description } : {})
  };
}

/** A chooser's read in the page's states. */
function knowledgeReadOf<Item>(
  t: Translate,
  read: OwnedChoicesRead<Item>
): KnowledgeRead<PagedItems<Item>> {
  return readStateOf(t, read.choices, {
    error: read.error,
    isFetching: read.fetching,
    refetch: async () => read.retry()
  });
}

/** The next page of a read that pages, as the page asks for it. */
function moreOf(query: {
  isFetchingNextPage: boolean;
  fetchNextPage(): Promise<unknown>;
}): MoreRead {
  return {
    loading: query.isFetchingNextPage,
    load: () => void query.fetchNextPage().catch(() => undefined)
  };
}

/**
 * What was read, or why nothing is: what was read stays while it is read again, so the page
 * does not blink.
 */
function readStateOf<Answer>(
  t: Translate,
  data: Answer | undefined,
  query: { error: unknown; isFetching: boolean; refetch(): Promise<unknown> }
): KnowledgeRead<Answer> {
  if (data !== undefined) {
    return { status: "ready", data };
  }
  if (query.error && !query.isFetching) {
    if (apiErrorCode(query.error) === "FORBIDDEN") {
      return { status: "refused" };
    }
    return {
      status: "failed",
      message: instanceSentence(query.error, t),
      retry: () => void query.refetch().catch(() => undefined)
    };
  }
  return { status: "loading" };
}

async function called<Answer>(
  t: Translate,
  call: () => Promise<Answer>
): Promise<KnowledgeCall<Answer>> {
  try {
    return { ok: true, data: await call() };
  } catch (error) {
    const reason = readRefusalDetails(error).reason;
    const code = apiErrorCode(error);
    return {
      ok: false,
      refused: code === "FORBIDDEN",
      message: instanceSentence(error, t),
      ...(reason === undefined ? {} : { reason }),
      ...(error instanceof ApiError && code !== undefined ? {} : { unanswered: true as const })
    };
  }
}

function useRead<Answer>(
  queryKey: QueryKey,
  read: (signal: AbortSignal) => Promise<Answer>,
  options: {
    enabled?: boolean;
    /** Reads again every `DOCUMENTS_POLL_MS` while what was read says so. */
    pollWhile?: (answer: Answer) => boolean;
    /** While it is not polled: reads once more in as many milliseconds, where it names any. */
    readAgainIn?: (answer: Answer) => number | undefined;
  } = {}
): KnowledgeRead<Answer> {
  const { t } = useTranslation();
  const { pollWhile, readAgainIn } = options;
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(signal),
    retry: false,
    enabled: options.enabled ?? true,
    refetchInterval: ({ state }) => {
      if (state.data === undefined) return false;
      if (pollWhile?.(state.data)) return DOCUMENTS_POLL_MS;
      return readAgainIn?.(state.data) ?? false;
    }
  });
  return readStateOf(t, query.data, query);
}
