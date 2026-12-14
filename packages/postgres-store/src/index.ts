import { createPostgresRuntimeUnitsStore } from "./postgres-runtime-unit-operations";
import { createPostgresConnectorEventsStore } from "./postgres-connector-events";
import { createPostgresExecutionProfilesStore } from "./postgres-execution-profile-operations";
import { createPostgresToolCodeCallsStore } from "./postgres-tool-code-call-operations";
import { feedbackOperations } from "./postgres-feedback-operations";
import { createPostgresPlatformReportStore } from "./postgres-platform-report-operations";
import { createPostgresProjectStore } from "./postgres-project-operations";
import { bindOperations } from "./bind-operations";
import { conversationListOperations } from "./postgres-conversation-list-operations";
import { recallOperations } from "./postgres-conversation-recall";
import { privatePartOperations } from "./postgres-private-parts";
import { fileSearchOperations } from "./postgres-file-search-operations";
import { modelProviderContinuationOperations } from "./postgres-model-provider-continuation-operations";
import { workspaceDeletionOperations } from "./postgres-workspace-deletion";
import { createPostgresProjectFileStore } from "./postgres-project-file-operations";
import { createPostgresWorkflowNoticesStore } from "./postgres-workflow-notices";
import { createPostgresNoticeMailStore } from "./postgres-notice-mail";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  inspectCapabilityRecordsAccess,
  type CapabilityRecordsAccess
} from "./capability-records-access";
import postgres, { type Notice } from "postgres";
import type {
  AgentProposalStore,
  AgentRunsStore,
  AgentTryConversationStore,
  ApiAccessStore,
  ApprovalsStore,
  AuditEventStore,
  CapabilityRecordStore,
  ChildAgentRunStore,
  CollaborationWorkspaceStore,
  ConfigAssetStore,
  ConversationsStore,
  DatabaseReadiness,
  ExecutionWorkspacesStore,
  FeedbackStore,
  LiveOnceSwitchStore,
  Logger,
  ModelUsageEventStore,
  OperationRunStore,
  PagesStore,
  PersonalApiKeyStore,
  PlatformStores,
  StructuredDataStore,
  UserStore,
  WorkflowRunsStore
} from "@work-shape/catalyst-core";
import type { PostgresConnection } from "./postgres-database";
import { assertDatabaseMigrated } from "./migrations";
import { PostgresSignals, registerSignals } from "./jobs/signals";
import { createDatabaseReadinessCheck } from "./readiness";
import { schema } from "./schema";
import { createPostgresFollowUpStore } from "./postgres-follow-up-operations";
import { createPostgresScheduledStartsStore } from "./postgres-scheduled-starts";
import { conversationOperations, lockActiveConversation } from "./postgres-conversation-operations";
import { conversationExpiryOperations } from "./postgres-conversation-expiry";
import { agentRunOperations } from "./postgres-agent-run-operations";
import { childAgentRunOperations } from "./postgres-child-agent-run-operations";
import { createPostgresFilesStore } from "./postgres-file-store";
import { auditOperations } from "./postgres-audit-usage-operations";
import { usageOperations } from "./postgres-usage-ledger";
import { userOperations } from "./postgres-user-operations";
import { workspaceOperations } from "./postgres-collaboration-workspace-operations";
import { apiAccessOperations } from "./postgres-api-access-operations";
import { personalApiKeyOperations } from "./postgres-personal-api-key-operations";
import { createPostgresAccessStore } from "./postgres-access-operations";
import { createPostgresRoleStore } from "./postgres-role-operations";
import { configAssetOperations } from "./postgres-config-asset-operations";
import { configAssetPageOperations } from "./postgres-config-asset-page";
import { configAssetOriginOperations } from "./postgres-config-asset-origins";
import { agentAvailabilityOperations } from "./postgres-agent-availability";
import { agentUseOperations } from "./postgres-agent-use";
import { personalChatSkillOperations } from "./postgres-personal-chat-skills";
import { approvalOperations } from "./postgres-approval-request-operations";
import type { TransactWithStores } from "./postgres-approval-request-operations";
import { executionWorkspaceOperations } from "./postgres-execution-workspace-operations";
import { structuredDataOperations } from "./postgres-structured-data-operations";
import { createPostgresJobsStore, notifyJobsEnqueued } from "./jobs/store";
import { operationRunOperations } from "./postgres-operation-run-operations";
import { liveOnceSwitchOperations } from "./postgres-live-once-switch-operations";
import { createPostgresWorkflowStepPinsStore } from "./postgres-workflow-step-pin-operations";
import { createPostgresWorkflowWebhookStore } from "./postgres-workflow-webhooks";
import { capabilityRecordOperations } from "./postgres-capability-record-operations";
import { createPostgresUserOperationSettingsStore } from "./postgres-user-operation-settings";
import { createPostgresCentralPolicySettingsStore } from "./postgres-central-policy-settings";
import { agentProposalOperations } from "./postgres-agent-proposal-operations";
import { agentTryConversationOperations } from "./postgres-agent-try-conversation-operations";
import { createPostgresInfrastructureChecksStore } from "./postgres-infrastructure-check-operations";
import { pageOperations } from "./postgres-page-operations";
import { createPostgresConnectionsStore } from "./postgres-connection-operations";
import { createPostgresDataStoreRecordsStore } from "./postgres-data-store-operations";
import { createPostgresGuardrailsStore } from "./postgres-guardrail-operations";
import { createPostgresKnowledgeBaseStateStore } from "./postgres-knowledge-base-operations";
import {
  createPostgresWorkflowRunDatasetsStore,
  workflowRunOperations
} from "./postgres-workflow-run-operations";

export interface PostgresStoresOptions {
  databaseUrl: string;
  /** Connections the pool keeps at most. Left out, the driver's own default applies. */
  poolSize?: number;
  logger?: Logger;
  /**
   * Told the text of every statement the stores send, as it is sent. For a test that holds a
   * path to a number of statements; nothing in an assembled instance sets it.
   */
  onStatement?(statement: string): void;
  /**
   * Whether the record of a platform event a Workflow trigger may name queues the job that
   * starts its runs (EW-4): only where the module `workflows` is on. Off by default.
   */
  workflowEvents?: boolean;
  /**
   * Whether every person may build in their own Personal Workspace (PERSONAL-BUILD-1): the
   * holder's load then names it (`PersistedAccess.personalBuildWorkspaceId`). Off by default;
   * the API and the workers set it from the same release config.
   */
  personalBuilding?: boolean;
}

/** What the stores of one connection and of its transactions are bound with. */
interface BindFlags {
  /** False for the stores of the connection itself; a transaction's stores hold its locks. */
  inTransaction: boolean;
  workflowEvents: boolean;
  personalBuilding: boolean;
}

export interface PostgresStores extends PlatformStores {
  close(): Promise<void>;
  readiness(): Promise<DatabaseReadiness>;
}

export { createPostgresJobWorker, type CreatePostgresJobWorkerInput } from "./jobs/worker";
export {
  createPostgresAgentRunSignals,
  type PostgresAgentRunSignal,
  type PostgresAgentRunSignals
} from "./postgres-agent-run-signals";
export { DatabaseBehindError, migrateDatabase, type MigrateDatabaseInput } from "./migrations";
export {
  inspectCapabilityRecordsAccess,
  type CapabilityRecordsAccess
} from "./capability-records-access";
export { READINESS_DATABASE_TIMEOUT_MS } from "./readiness";
export { ERASED_PERSON_COPIES, KEPT_LABEL_COLUMNS } from "./postgres-account-erasure";

function handlePostgresNotice(notice: Notice, logger?: Logger): void {
  if (
    (notice.code === "42P07" || notice.code === "42P06") &&
    notice.message?.includes("already exists, skipping")
  )
    return;
  logger?.warn({ notice }, "Postgres notice");
}

/**
 * `enqueued` hears of every job the stores insert. Outside a transaction (`flags.inTransaction`
 * false) the connection's `transaction` tells the workers of this process once it committed.
 * The other flags are the `PostgresStoresOptions` of the same name.
 */
function bindStores(
  db: PostgresConnection,
  enqueued: () => void,
  flags: BindFlags
): PlatformStores {
  const { inTransaction, workflowEvents } = flags;
  const inside = { ...flags, inTransaction: true };
  const transact: TransactWithStores = async (fn) => {
    // A nested transaction reports to the outermost one: nothing is visible before that commits.
    if (inTransaction) return db.transaction((tx) => fn(tx, bindStores(tx, enqueued, inside)));
    let enqueuedInside = false;
    const noteEnqueued = () => {
      enqueuedInside = true;
    };
    const result = await db.transaction((tx) => fn(tx, bindStores(tx, noteEnqueued, inside)));
    if (enqueuedInside) notifyJobsEnqueued(db);
    return result;
  };
  return {
    conversations: bindOperations<ConversationsStore>(db, {
      ...conversationOperations,
      ...conversationListOperations,
      ...fileSearchOperations,
      ...recallOperations,
      ...privatePartOperations,
      ...modelProviderContinuationOperations,
      ...conversationExpiryOperations
    }),
    followUps: createPostgresFollowUpStore(db, { lockActiveConversation, enqueued }),
    scheduledStarts: createPostgresScheduledStartsStore(db),
    agentRuns: bindOperations<AgentRunsStore>(db, agentRunOperations(enqueued)),
    childAgentRuns: bindOperations<ChildAgentRunStore>(db, childAgentRunOperations(enqueued)),
    files: createPostgresFilesStore(db, enqueued),
    audit: bindOperations<AuditEventStore>(
      db,
      auditOperations(workflowEvents ? enqueued : undefined)
    ),
    usage: bindOperations<ModelUsageEventStore>(db, usageOperations),
    users: bindOperations<UserStore>(db, userOperations),
    userOperationSettings: createPostgresUserOperationSettingsStore(db),
    centralPolicySettings: createPostgresCentralPolicySettingsStore(db),
    workspaces: bindOperations<CollaborationWorkspaceStore>(db, {
      ...workspaceOperations,
      ...workspaceDeletionOperations
    }),
    apiAccess: bindOperations<ApiAccessStore>(db, apiAccessOperations),
    personalApiKeys: bindOperations<PersonalApiKeyStore>(db, personalApiKeyOperations),
    access: createPostgresAccessStore(db, {
      inTransaction,
      personalBuilding: flags.personalBuilding
    }),
    roles: createPostgresRoleStore(db),
    configAssets: bindOperations<ConfigAssetStore>(db, {
      ...configAssetOperations,
      ...configAssetPageOperations,
      ...configAssetOriginOperations,
      ...agentAvailabilityOperations,
      ...agentUseOperations,
      ...personalChatSkillOperations
    }),
    agentProposals: bindOperations<AgentProposalStore>(db, agentProposalOperations),
    agentTryConversations: bindOperations<AgentTryConversationStore>(
      db,
      agentTryConversationOperations
    ),
    approvals: bindOperations<ApprovalsStore>(db, approvalOperations(transact)),
    noticeMail: createPostgresNoticeMailStore(db),
    workflowNotices: createPostgresWorkflowNoticesStore(db),
    executionWorkspaces: bindOperations<ExecutionWorkspacesStore>(db, executionWorkspaceOperations),
    structuredData: bindOperations<StructuredDataStore>(db, structuredDataOperations),
    jobs: createPostgresJobsStore(db, enqueued),
    operationRuns: bindOperations<OperationRunStore>(db, operationRunOperations(enqueued)),
    liveOnceSwitches: bindOperations<LiveOnceSwitchStore>(db, liveOnceSwitchOperations),
    capabilityRecords: bindOperations<CapabilityRecordStore>(db, capabilityRecordOperations),
    infrastructureChecks: createPostgresInfrastructureChecksStore(db),
    pages: bindOperations<PagesStore>(db, pageOperations),
    connections: createPostgresConnectionsStore(db),
    workflowRuns: bindOperations<WorkflowRunsStore>(db, workflowRunOperations),
    workflowStepPins: createPostgresWorkflowStepPinsStore(db),
    workflowWebhooks: createPostgresWorkflowWebhookStore(db),
    connectorEvents: createPostgresConnectorEventsStore(db, inTransaction),
    workflowRunDatasets: createPostgresWorkflowRunDatasetsStore(db),
    dataStores: createPostgresDataStoreRecordsStore(db),
    knowledgeBases: createPostgresKnowledgeBaseStateStore(db),
    guardrails: createPostgresGuardrailsStore(db),
    feedback: bindOperations<FeedbackStore>(db, feedbackOperations),
    platformReports: createPostgresPlatformReportStore(db),
    projects: createPostgresProjectStore(db),
    projectFiles: createPostgresProjectFileStore(db),
    toolCodeCalls: createPostgresToolCodeCallsStore(db),
    runtimeUnits: createPostgresRuntimeUnitsStore(db),
    executionProfiles: createPostgresExecutionProfilesStore(db),
    transaction: (fn) => transact((_tx, stores) => fn(stores)),
    // Under read committed every statement reads its own moment; repeatable read gives the
    // whole transaction the moment of its first read. Only the outermost transaction sets it.
    readSnapshot: (fn) =>
      db.transaction(async (tx) => {
        if (!inTransaction)
          await tx.setTransaction({ isolationLevel: "repeatable read", accessMode: "read only" });
        return fn(bindStores(tx, enqueued, inside));
      })
  };
}

/**
 * Connects to a migrated database. It runs no DDL: a database that lacks committed migrations
 * stops the caller with their names, and `migrateDatabase` is the step that applies them.
 */
export async function createPostgresStores(
  options: PostgresStoresOptions
): Promise<PostgresStores> {
  const sql = postgres(options.databaseUrl, {
    ...(options.poolSize === undefined ? {} : { max: options.poolSize }),
    idle_timeout: 30,
    onnotice: (notice) => handlePostgresNotice(notice, options.logger)
  });
  const { onStatement } = options;
  const db = drizzle(sql, {
    schema,
    ...(onStatement ? { logger: { logQuery: (statement) => onStatement(statement) } } : {})
  });
  // Jobs, stored run events and cancellation requests wake the waiters of every process.
  const signals = new PostgresSignals(options.databaseUrl, sql, options.logger);
  registerSignals(db, signals);
  const close = async () => {
    await signals.close();
    await sql.end();
  };
  const stores: PostgresStores = {
    ...bindStores(db, () => notifyJobsEnqueued(db), {
      inTransaction: false,
      workflowEvents: options.workflowEvents ?? false,
      personalBuilding: options.personalBuilding ?? false
    }),
    close,
    readiness: createDatabaseReadinessCheck(sql, options.logger)
  };
  try {
    await assertDatabaseMigrated(sql);
    return stores;
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * The capability records alone, on a connection of their own (ADR-0033): what a capability's
 * own process opens, such as the outside form's public host, which reaches no other store.
 * `access` says what the connection's role may reach besides the records of `capability`;
 * the process decides whether it starts with that.
 */
export async function createPostgresCapabilityRecords(
  options: Omit<PostgresStoresOptions, "onStatement"> & { capability: string }
): Promise<{
  records: CapabilityRecordStore;
  access: CapabilityRecordsAccess;
  close(): Promise<void>;
}> {
  const sql = postgres(options.databaseUrl, {
    max: options.poolSize ?? 4,
    idle_timeout: 30,
    onnotice: (notice) => handlePostgresNotice(notice, options.logger)
  });
  const db = drizzle(sql, { schema });
  try {
    const access = await inspectCapabilityRecordsAccess(sql, options.capability);
    return {
      records: bindOperations<CapabilityRecordStore>(db, capabilityRecordOperations),
      access,
      close: () => sql.end()
    };
  } catch (error) {
    await sql.end();
    throw error;
  }
}
