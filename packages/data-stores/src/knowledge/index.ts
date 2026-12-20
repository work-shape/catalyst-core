import type { KnowledgeCaller } from "./outside-reach";
import { openKnowledgeDocument } from "./open-document";
import {
  createPageCacheExpiryHandler,
  pageCacheExpiryJob,
  type KnowledgePageReader,
  type KnowledgePageSourcePort
} from "./page-cache";
import { knowledgeHitDocument } from "./hit-document";
import { FIELD_OUTPUT_MIN_TOKENS } from "./field-budget";
import {
  confirmKnowledgeProcessing,
  knowledgePublishReview,
  createKnowledgeReprocessHandler,
  type KnowledgeProcessingCost
} from "./processing-publish";
import { createKnowledgeReindexHandler } from "./reindex";
import { sourceBoundaryKey, type SyncedSource } from "./source-boundary";
import { sourcePolicyJob } from "./builtin/source-policy-job";
import { knowledgePublishQuestion } from "./publish-question";
import type { KnowledgeSources } from "./source-port";
import type { SourceDefaultsByType } from "./source-schedule";
import { publishSourcePrincipal } from "./source-principal";
import { enqueueSourceSync, initialSyncIds } from "./builtin/source-lifecycle";
import {
  AppError,
  ASSET_OWNER_KINDS,
  defineAssetKind,
  KNOWLEDGE_BASE_ACTIONS,
  KNOWLEDGE_FILE_MAX_BYTES,
  KNOWLEDGE_BASE_ASSET_KIND,
  type ActorAccess,
  type KnowledgeWorkflowSourcesOutput,
  type AuditRecorder,
  type AuthenticatedIdentity,
  type AssetScope,
  type ClientInstanceId,
  type DataToolSource,
  type KnowledgeBackend,
  type KnowledgeDocumentFormat,
  type KnowledgeFiles,
  type KnowledgeQueryEmbedder,
  type Logger,
  type LocaleCode,
  type OperationSource,
  type PlatformStores,
  type JobRetry,
  type JobSchedule,
  type RegisteredAssetKind,
  type RegisteredJobHandler
} from "@work-shape/catalyst-core";
import {
  KNOWLEDGE_BASE_NAME_MAX_LENGTH,
  KNOWLEDGE_BASE_NAME_PATTERN,
  KNOWLEDGE_BASE_NAME_RULE,
  knowledgeBaseDefinitionSchema,
  knowledgeTargetOf,
  embeddingBindingIssue,
  semanticSearchIssue,
  type KnowledgeEmbedding
} from "./definition";
import { createKnowledgeRemovalJobs, enqueueKnowledgeRemoval } from "./removal";
import { createKnowledgeFileCleanupJobs } from "./file-cleanup";
import {
  createKnowledgeExtractRecoveryHandler,
  knowledgeExtractRecoverySchedule
} from "./extract-recovery";
import { createKnowledgeIndexJobHandler, type KnowledgeEmbed } from "./index-job";
import { createKnowledgeOperationSource, createKnowledgeToolSource } from "./operations";
import { keepKnowledgeCheck, type KnowledgeRuntime } from "./runtime";

export { knowledgeOperationName } from "./operations";

/** What the Knowledge Bases of one process are made of, for the assembly to put in place. */
export interface KnowledgeBases {
  /**
   * The kind `knowledge_base`: a definition that describes tables of a Data Store, or keeps
   * documents in a store of its own, with a draft and a published revision. A workspace or the
   * instance owns one.
   */
  readonly assetKind: RegisteredAssetKind<typeof KNOWLEDGE_BASE_ASSET_KIND>;
  /**
   * What a publish does beside moving the published pointer, with `stores` bound to the
   * transaction of the publish: the backend is asked to serve the revision, `replaced` being
   * the revision published before, and what its check found is kept. On a Data Store the
   * publisher must be let to hand its rows on and every described table must be readable; the
   * built-in backend makes the store the Knowledge Base owns. A throw refuses the publish.
   */
  publish(
    stores: PlatformStores,
    input: {
      access: ActorAccess;
      assetId: string;
      revision: number;
      config: unknown;
      replaced: unknown;
      confirmProcessing?: string;
      /** Who publishes: a re-index the publish starts is counted for them. */
      actor: AuthenticatedIdentity;
    }
  ): Promise<void>;
  /**
   * What deleting the asset does: its last check goes, and what the backend held for it: on a
   * Data Store its access with the role it read as, and no table or row; on the built-in
   * backend the store it owned, which a job drops with every row.
   */
  retire(stores: PlatformStores, assetId: string, published: unknown): Promise<void>;
  /**
   * The operations of every Knowledge Base, with where added files come from and their copies
   * go, and how the query of a search is embedded: what the process has once its call path is
   * built.
   */
  operationSource(
    files: KnowledgeFiles | undefined,
    embedQuery?: KnowledgeQueryEmbedder,
    fieldExtractor?: import("@work-shape/catalyst-core").KnowledgeFieldExtractor
  ): OperationSource;
  /**
   * The jobs of the documents of Knowledge Bases, where the process keeps files: the one that
   * removes the copies a call of `add_files` left without documents, and the index job
   * (`knowledge_base.index`), which embeds through `embed`. The extract job is the document
   * worker's.
   */
  fileJobs(
    files: KnowledgeFiles | undefined,
    auditRecorder: AuditRecorder,
    embed: KnowledgeEmbed
  ): {
    handlers: RegisteredJobHandler[];
    retries: JobRetry[];
    /** The tick that queues again dead extract jobs of contents still pending. */
    schedules: JobSchedule[];
  };
  /**
   * Original bytes of a live document. The operation checks knowledge_base.use and passes
   * its caller for the outside exposure check. A synced document's released original is
   * fetched through its source for `reader`, whose fetch is audited (KB-13b).
   */
  openDocument(
    files: KnowledgeFiles | undefined,
    knowledgeBase: string,
    documentId: string,
    signal?: AbortSignal,
    reader?: KnowledgePageReader,
    caller?: KnowledgeCaller
  ): Promise<{
    filename: string;
    contentType: string;
    body: AsyncIterable<Uint8Array>;
    inline?: boolean;
  }>;
  /**
   * The document a search hit names by its file id. The tool passes its caller for the
   * outside exposure check and checks `knowledge_base.use` on the returned resource (KB-7c).
   */
  hitDocument(
    files: KnowledgeFiles | undefined,
    fileId: string,
    signal?: AbortSignal,
    caller?: KnowledgeCaller
  ): ReturnType<typeof knowledgeHitDocument>;
  /**
   * What deleting a Workflow ends: the Knowledge Bases it feeds, with their documents. The
   * caller checks `workflow.delete`; one the reader may not open is only counted (KBW-2c).
   */
  workflowSources(
    workflow: string,
    access: ActorAccess,
    signal?: AbortSignal
  ): Promise<KnowledgeWorkflowSourcesOutput>;
  /** Describes the one knowledge tool to an agent that lists Knowledge Bases. */
  readonly toolSource: DataToolSource;
  publishQuestion(input: {
    assetId: string;
    scope: AssetScope;
    config: unknown;
    /** The reader's language. English without it. */
    locale?: LocaleCode;
  }): Promise<string[]>;
  /**
   * The same for a publish dialog: the lines without the one on how to confirm, and the
   * confirmation its publish passes as `confirmProcessing`, where it asks one that can be given.
   */
  publishReview(input: {
    assetId: string;
    scope: AssetScope;
    config: unknown;
    locale?: LocaleCode;
  }): Promise<{
    lines: string[];
    confirmation?: string;
    /**
     * Of a publish that processes contents again, the count and cost its sentence states, as
     * fields, and the index among `lines` of that sentence, which a reader that words them
     * in its own language replaces.
     */
    processing?: { count: number; line: number; cost: KnowledgeProcessingCost };
  }>;
}

export function createKnowledgeBases(input: {
  /** Instance content locale until Knowledge Bases support a content-language setting. */
  defaultLocale: LocaleCode;
  clientInstanceId: ClientInstanceId;
  /** The platform's rows, outside of any transaction. */
  stores: PlatformStores;
  /** Where the described tables are read and the owned stores made. */
  backend: KnowledgeBackend;
  sources?: KnowledgeSources;
  /** Where a released original of a synced document is fetched again for a reader (KB-13b). */
  pageSource?: KnowledgePageSourcePort;
  assertFieldBudgetPriced?(): void;
  documentSourceOffered?(config: unknown): boolean;
  /** The embedding model release config approves for Knowledge Bases (`knowledge`), if any. */
  embedding: KnowledgeEmbedding;
  /** The formats a file added to a Knowledge Base may be in on this instance. */
  documentFormats: readonly KnowledgeDocumentFormat[];
  /** `knowledge.maxDocuments` of release config. */
  maxDocuments: number;
  /** `knowledge.maxFileBytes` of release config; `KNOWLEDGE_FILE_MAX_BYTES` unless given. */
  maxFileBytes?: number;
  /**
   * What a source sets nothing for takes, by connector type: the type's own defaults and floor,
   * its `changes` replaced by `knowledge.sourcePollMinutes` of release config where that names it.
   */
  sourceDefaults?: SourceDefaultsByType;
  maxPages?: number;
  /** `knowledge.indexConcurrency` of release config. */
  indexConcurrency?: { perWorker: number; total: number };
  logger: Logger;
  now?: () => Date;
}): KnowledgeBases {
  const runtime: KnowledgeRuntime = {
    defaultLocale: input.defaultLocale,
    clientInstanceId: input.clientInstanceId,
    stores: input.stores,
    backend: input.backend,
    ...(input.sources ? { sources: input.sources } : {}),
    ...(input.pageSource ? { pageSource: input.pageSource } : {}),
    embedding: input.embedding,
    documentFormats: input.documentFormats,
    maxDocuments: input.maxDocuments,
    maxFileBytes: input.maxFileBytes ?? KNOWLEDGE_FILE_MAX_BYTES,
    ...(input.sourceDefaults ? { sourceDefaults: input.sourceDefaults } : {}),
    ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
    ...(input.indexConcurrency ? { indexConcurrency: input.indexConcurrency } : {}),
    logger: input.logger,
    now: input.now ?? (() => new Date())
  };
  // What publishing a draft raises: who finds what through its synced sources, and what it
  // processes or embeds again with its count and cost.
  const publishReview = async (question: {
    assetId: string;
    scope: AssetScope;
    config: unknown;
    locale?: LocaleCode;
  }) => {
    const asset = await input.stores.configAssets.getConfigAsset({
      clientInstanceId: input.clientInstanceId,
      kind: "knowledge_base",
      name: knowledgeBaseDefinitionSchema.parse(question.config).name
    });
    const review = await knowledgePublishReview(runtime, {
      config: question.config,
      previous: asset?.publishedConfig,
      assetId: question.assetId,
      embedding: input.embedding,
      draftOnly: true,
      ...(question.locale ? { locale: question.locale } : {})
    });
    return {
      sources: await knowledgePublishQuestion(input.stores, input.clientInstanceId, question),
      review
    };
  };
  return {
    hitDocument: (files, fileId, signal, caller) =>
      knowledgeHitDocument(runtime, files, fileId, signal, caller),
    workflowSources: async (workflow, access, signal) =>
      input.sources
        ? input.sources.workflowSources(workflow, access, signal ?? new AbortController().signal)
        : { knowledgeBases: [], hidden: { knowledgeBases: 0, documents: 0 } },
    async openDocument(files, knowledgeBase, documentId, signal, reader, caller) {
      const asset = await input.stores.configAssets.getConfigAsset({
        clientInstanceId: input.clientInstanceId,
        kind: KNOWLEDGE_BASE_ASSET_KIND,
        name: knowledgeBase
      });
      return openKnowledgeDocument(runtime, files, asset, documentId, signal, reader, caller);
    },
    publishQuestion: async (question) => {
      const { sources, review } = await publishReview(question);
      return [...sources, ...(review?.lines ?? [])];
    },
    publishReview: async (question) => {
      const { sources, review } = await publishReview(question);
      return {
        lines: [...sources, ...(review?.statement ?? [])],
        ...(review?.processing
          ? {
              processing: {
                count: review.processing.count,
                // The statement opens with the processing sentence, after the sources' lines.
                line: sources.length,
                cost: review.processing.cost
              }
            }
          : {}),
        // One the rate card cannot price is refused whatever is passed: its lines say why.
        ...(review?.priced ? { confirmation: review.confirmation } : {})
      };
    },
    assetKind: defineAssetKind({
      kind: KNOWLEDGE_BASE_ASSET_KIND,
      plural: "knowledge_bases",
      schema: knowledgeBaseDefinitionSchema,
      nameRule: {
        pattern: KNOWLEDGE_BASE_NAME_PATTERN,
        maxLength: KNOWLEDGE_BASE_NAME_MAX_LENGTH,
        description: KNOWLEDGE_BASE_NAME_RULE
      },
      actions: KNOWLEDGE_BASE_ACTIONS,
      lifecycle: "draft_published",
      owners: [...ASSET_OWNER_KINDS],
      validate: () => [],
      // Searching by meaning is the instance's to offer, so a stored definition that asks for it
      // is no reason to refuse a write to another.
      validateWrite: (context, knowledgeBases) =>
        knowledgeBases
          .filter((knowledgeBase) => context.changes(KNOWLEDGE_BASE_ASSET_KIND, knowledgeBase.name))
          .flatMap((knowledgeBase) =>
            [
              semanticSearchIssue(knowledgeBase, input.embedding),
              embeddingBindingIssue(knowledgeBase, input.embedding)
            ].filter((issue): issue is string => issue !== undefined)
          )
          .map((message) => ({ message })),
      summarize: (knowledgeBase) => ({
        name: knowledgeBase.name,
        title: knowledgeBase.title,
        description: knowledgeBase.description
      })
    }),
    async publish(
      stores,
      { access, assetId, revision, config, replaced, confirmProcessing, actor }
    ) {
      const definition = knowledgeBaseDefinitionSchema.parse(config);
      const maxTokens = definition.extraction?.budget.maxTokensPerDocument;
      if (maxTokens !== undefined && maxTokens < FIELD_OUTPUT_MIN_TOKENS)
        throw new AppError(
          "VALIDATION_FAILED",
          input.defaultLocale === "de"
            ? `extraction.budget.maxTokensPerDocument: ${maxTokens} ist kleiner als das Minimum ${FIELD_OUTPUT_MIN_TOKENS} für die Extraktion.`
            : `extraction.budget.maxTokensPerDocument: ${maxTokens} is below the extraction minimum ${FIELD_OUTPUT_MIN_TOKENS}.`,
          {
            reason: "knowledge_field_token_reserve",
            field: "extraction.budget.maxTokensPerDocument",
            value: maxTokens,
            minimum: FIELD_OUTPUT_MIN_TOKENS
          }
        );
      if (definition.extraction?.budget.perMonth !== undefined) input.assertFieldBudgetPriced?.();

      await confirmKnowledgeProcessing(
        runtime,
        stores,
        {
          assetId,
          revision,
          config,
          replaced,
          ...(confirmProcessing ? { confirmProcessing } : {}),
          actor
        },
        input.embedding
      );
      const target = knowledgeTargetOf(definition, assetId);
      const before = knowledgeBaseDefinitionSchema.safeParse(replaced);
      const previous = before.success ? knowledgeTargetOf(before.data, assetId) : undefined;
      // What the old backend holds would stay behind: the documents of a store the Knowledge
      // Base owns, or a role that reads a Data Store.
      if (previous && previous.backend !== target.backend) {
        throw new AppError(
          "VALIDATION_FAILED",
          `Knowledge Base '${target.name}' is published ${previous.backend === "builtin" ? "with documents in a store of its own" : "on a Data Store"}, and a published Knowledge Base keeps its backend. Make a new Knowledge Base for the other backend.`,
          { reason: "knowledge_backend_changed" },
          { exposeMessage: true }
        );
      }
      const audit = stores.audit.recorder({
        clientInstanceId: input.clientInstanceId,
        actor,
        correlationId: `${assetId}:${revision}`
      });
      const principal = await publishSourcePrincipal(stores, {
        clientInstanceId: input.clientInstanceId,
        assetId,
        name: definition.name,
        access,
        publisherId: actor.id,
        audit,
        sources: definition.sources ?? [],
        documentSourceOffered: input.documentSourceOffered,
        ...(input.sourceDefaults ? { sourceDefaults: input.sourceDefaults } : {}),
        previous: before.success ? (before.data.sources ?? []) : []
      });
      const result = await runtime.backend.publish(stores, { target, replaced: previous, access });
      await keepKnowledgeCheck(runtime, stores, { assetId, revision }, result);
      const changedSources = (before.success ? (before.data.sources ?? []) : []).filter((old) => {
        const next = definition.sources?.find((source) => source.id === old.id);
        return !next || sourceBoundaryKey(next) !== sourceBoundaryKey(old);
      });
      if (changedSources.length) {
        await stores.jobs.enqueue(
          sourcePolicyJob,
          {
            knowledgeBaseId: assetId,
            knowledgeBase: definition.name,
            revision,
            sourceIds: changedSources.map((source) => source.id)
          },
          { clientInstanceId: input.clientInstanceId, subject: assetId, concurrencyKey: assetId }
        );
        const changes = stores.audit.recorder({
          clientInstanceId: input.clientInstanceId,
          correlationId: `${assetId}:${revision}`
        });
        for (const old of changedSources)
          await changes.record(
            definition.sources?.some((source) => source.id === old.id)
              ? "knowledge_base.source_narrowed"
              : "knowledge_base.source_removed",
            { subject: assetId, payload: { source: old.id } }
          );
      }
      // A source kept with another schedule (SRC-SYNC). The tick reads it from the definition.
      for (const source of definition.sources ?? []) {
        const old = before.success
          ? before.data.sources?.find((candidate) => candidate.id === source.id)
          : undefined;
        if (!old || sameSchedule(old.schedule, source.schedule)) continue;
        await audit.record("knowledge_base.source_schedule_changed", {
          subject: assetId,
          payload: {
            source: source.id,
            ...(source.schedule?.changes === undefined ? {} : { changes: source.schedule.changes }),
            ...(source.schedule?.full === undefined ? {} : { full: source.schedule.full })
          }
        });
      }
      if (principal)
        for (const source of definition.sources ?? []) {
          if (before.success && before.data.sources?.some((old) => old.id === source.id)) continue;
          const payload = initialSyncIds(assetId, source.id);
          await stores.operationRuns.create({
            id: payload.operationRunId,
            clientInstanceId: input.clientInstanceId,
            operation: `knowledge.${definition.name}.sync`,
            effect: "changing",
            actor: { kind: "service_principal", id: principal.id, label: principal.displayLabel },
            origin: { kind: "user" },
            target: "live",
            inputHash: "initial",
            correlationId: payload.operationRunId,
            startedAt: runtime.now().toISOString()
          });
          await enqueueSourceSync(stores, runtime, payload);
          await stores.audit
            .recorder({
              clientInstanceId: input.clientInstanceId,
              correlationId: payload.operationRunId
            })
            .record("knowledge_base.source_added", {
              subject: assetId,
              payload: { source: source.id, connection: source.connection }
            });
        }
    },
    async retire(stores, assetId, published) {
      const principal = await stores.apiAccess.findServicePrincipalByOwner({
        clientInstanceId: input.clientInstanceId,
        owner: { kind: "knowledge_base", assetId }
      });
      if (principal) {
        await stores.apiAccess.updateServicePrincipal({
          clientInstanceId: input.clientInstanceId,
          servicePrincipalId: principal.id,
          status: "disabled"
        });
        await stores.apiAccess.deleteServicePrincipal({
          clientInstanceId: input.clientInstanceId,
          servicePrincipalId: principal.id
        });
      }
      await stores.knowledgeBases.deleteKnowledgeBaseState({
        clientInstanceId: input.clientInstanceId,
        assetId
      });
      const definition = knowledgeBaseDefinitionSchema.safeParse(published);
      // A Knowledge Base never published was never let to read anything.
      if (definition.success) {
        const target = knowledgeTargetOf(definition.data, assetId);
        await runtime.backend.retire(stores, target);
        if (target.backend === "builtin") await enqueueKnowledgeRemoval(stores, runtime, target);
      }
    },
    operationSource: (files, embedQuery, fieldExtractor) =>
      createKnowledgeOperationSource({
        ...runtime,
        ...(files ? { files } : {}),
        ...(embedQuery ? { embedQuery } : {}),
        ...(fieldExtractor ? { fieldExtractor } : {})
      }),
    fileJobs: (files, auditRecorder, embed) => {
      const cleanup = createKnowledgeFileCleanupJobs(runtime, files);
      const removal = createKnowledgeRemovalJobs(runtime, files, auditRecorder);
      return {
        handlers: [
          ...cleanup.handlers,
          ...removal.handlers,
          ...(files
            ? [
                createPageCacheExpiryHandler(runtime, files),
                createKnowledgeReprocessHandler({ ...runtime, files }),
                createKnowledgeReindexHandler(runtime, {
                  auditRecorder,
                  embedding: input.embedding,
                  embed
                }),
                createKnowledgeIndexJobHandler(runtime, {
                  files,
                  auditRecorder,
                  embedding: input.embedding,
                  embed
                }),
                createKnowledgeExtractRecoveryHandler(runtime)
              ]
            : [])
        ],
        schedules: files ? [knowledgeExtractRecoverySchedule] : [],
        retries: [
          ...cleanup.retries,
          ...removal.retries,
          ...(files ? [{ kind: pageCacheExpiryJob }] : [])
        ]
      };
    },
    toolSource: createKnowledgeToolSource(runtime)
  };
}

/** Whether two schedules of a source start the same passes: an absent field is the default. */
function sameSchedule(a: SyncedSource["schedule"], b: SyncedSource["schedule"]): boolean {
  return a?.changes === b?.changes && a?.full === b?.full;
}
