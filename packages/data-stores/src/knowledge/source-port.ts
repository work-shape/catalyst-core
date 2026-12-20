import type {
  KnowledgeFiles,
  KnowledgeSyncResult,
  KnowledgeSyncJobPayload,
  KnowledgeSourcesOutput,
  KnowledgeSourceItemsInput,
  KnowledgeSourceItemsOutput,
  KnowledgeLocateOutput,
  KnowledgeRetryInput,
  KnowledgeWorkflowSourcesOutput,
  ActorAccess,
  KnowledgeDocumentFormat,
  KnowledgeFirstPassConfirmation,
  WorkflowDatasetReference
} from "@work-shape/catalyst-core";
import type { FirstPassStop } from "./first-pass";
export type KnowledgeListingMode = Exclude<KnowledgeSyncResult["mode"], "ingest">;

/** One call of `knowledge.<id>.ingest`: who called, and what it hands in (KBW-1). */
/** A Workflow by the revision that created it, after its last delete, and when that was. */
export interface KnowledgeWorkflowIncarnation {
  workflowId: string;
  revision: number;
  createdAt: string;
}

export interface KnowledgeIngestCall {
  knowledgeBaseId: string;
  /**
   * The calling Workflow, by the revision that created it: its source is
   * `workflow:<workflowId>@<revision>` (KBW-2c).
   */
  workflow: KnowledgeWorkflowIncarnation;
  workflowRunId: string;
  stepRunId: string;
  operationRunId: string;
  /** The items as handed in, each checked on its own by the pass; or the dataset that holds them. */
  items: { inline: readonly unknown[] } | { dataset: WorkflowDatasetReference };
  complete: boolean;
}

/** One document `pending` hands out, before its pages are read (PROC-W). */
export interface KnowledgePendingDocument {
  id: string;
  contentSha256: string;
  fileId: string;
  format: KnowledgeDocumentFormat;
  type: string;
  /** The id of the source it came from; null for a file added by hand. */
  source: string | null;
  path: string;
  name: string;
  /** When its pages last changed, to the millisecond, as an ISO date and time. */
  changedAt: string;
}

/** One call of `knowledge.<id>.pending` from a Workflow step: the step's datasets hold the answer. */
export interface KnowledgePendingCall {
  knowledgeBaseId: string;
  workflowRunId: string;
  stepRunId: string;
  type?: string;
  since?: string;
  limit: number;
  /** The page text of one document, or nothing where none can be read. */
  pages(
    document: KnowledgePendingDocument,
    signal: AbortSignal
  ): Promise<readonly { page: number; text: string }[] | undefined>;
}

/** A first pass that stopped at its stop, with what the store holds now. */
export interface FirstPassWaiting {
  syncRunId: string;
  stop: FirstPassStop;
  storeBytes: number;
}

/** The source engine port used by operations, on the owned database's pools. */
export interface KnowledgeSources {
  start(
    payload: KnowledgeSyncJobPayload,
    mode: KnowledgeListingMode,
    signal: AbortSignal,
    supersedePending?: boolean
  ): Promise<string>;
  sources(
    id: string,
    sources: readonly { id: string; connection: string }[],
    signal: AbortSignal,
    /** The estimate a first pass that waits for confirmation shows (KB-ISO-1b). */
    confirmation?: (waiting: FirstPassWaiting) => KnowledgeFirstPassConfirmation
  ): Promise<KnowledgeSourcesOutput>;
  /**
   * Lets the running first pass of a source that stopped at 10,000 items go on, and wakes it
   * (KB-ISO-1b). Answers the pass, whether this call confirmed it, and what it holds; nothing
   * where no pass of the source stopped.
   */
  confirmFirstPass(
    id: string,
    source: string,
    signal: AbortSignal
  ): Promise<(FirstPassWaiting & { operationRunId: string; confirmedNow: boolean }) | undefined>;
  items(
    id: string,
    input: KnowledgeSourceItemsInput,
    signal: AbortSignal
  ): Promise<KnowledgeSourceItemsOutput>;
  locate(id: string, itemId: string, signal: AbortSignal): Promise<KnowledgeLocateOutput>;
  /** Visible documents to fetch again from a Connection or reindex from a retained copy. */
  retryDocumentIds(
    id: string,
    name: string,
    ids: readonly string[],
    signal: AbortSignal
  ): Promise<{ synced: string[]; independent: string[] }>;
  /** Records the pass and queues it; its Operation Run ends when every item has ended. */
  ingest(call: KnowledgeIngestCall, signal: AbortSignal): Promise<void>;
  /**
   * The indexed documents of a type whose pages changed after `since`, oldest change first, each
   * with its pages as a dataset of the calling step run, and the list as another (PROC-W).
   * Answers the list and how many documents had no readable text and were left out.
   */
  pending(
    call: KnowledgePendingCall,
    signal: AbortSignal
  ): Promise<{ documents: WorkflowDatasetReference; unreadable: number }>;
  /** Withdraws items of a Workflow-fed source by their ids at the Workflow; answers how many. */
  withdraw(
    input: {
      knowledgeBaseId: string;
      workflow: KnowledgeWorkflowIncarnation;
      itemIds: readonly string[];
    },
    signal: AbortSignal
  ): Promise<number>;
  /**
   * Lifts the hold on items of a Workflow-fed source a person removed by hand: by their ids,
   * or every held item. Answers how many; the next pass that names one takes it (KBW-2b).
   */
  release(
    id: string,
    input: { source: string; sourceItemIds?: readonly string[] },
    signal: AbortSignal
  ): Promise<number>;
  /** A live Workflow-fed source or a document still held from an ended one. */
  hasWorkflowSource(id: string, signal: AbortSignal): Promise<boolean>;
  /**
   * The delete question of a Workflow: the Knowledge Bases its live sources feed, each with its
   * documents there; one the reader may not open is counted, never named (KBW-2c).
   */
  workflowSources(
    workflow: string,
    access: ActorAccess,
    signal: AbortSignal
  ): Promise<KnowledgeWorkflowSourcesOutput>;
  retry(
    id: string,
    input: KnowledgeRetryInput,
    payload: KnowledgeSyncJobPayload,
    signal: AbortSignal,
    files: KnowledgeFiles,
    reprocess?: boolean
  ): Promise<number>;
}
