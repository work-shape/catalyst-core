import type { ConnectorEventsStore } from "./connector-events";
import type { WorkflowNoticesStore } from "./workflow-notices";
import type { UserOperationSettingStore } from "./user-operation-settings";
import type { CentralPolicySettingStore } from "./central-policy-settings";
import type { NoticeMailStore } from "./notice-mail";
import type { ConversationFollowUpStore } from "./follow-up-store";
import type { ScheduledStartsStore } from "./scheduled-starts";
import type { AgentProposalStore } from "./agent-proposals";
import type { AgentTryConversationStore } from "./agent-try-conversations";
import type { AgentRunDecisionStore } from "./agent-run-decision";
import type { AgentRunStore, RunObservationStore } from "./agent-runtime";
import type { ChildAgentRunStore } from "./child-agent-runs";
import type { AuditEventStore } from "./audit";
import type {
  ConversationRetentionStore,
  ConversationStore,
  ModelProviderContinuationStore
} from "./conversation";
import type { CollaborationWorkspaceStore } from "./collaboration-workspace";
import type { ApprovalDecisionStore, ApprovalRequestStore } from "./approval-requests";
import type { ConfigAssetStore } from "./config-assets";
import type { ConnectionsStore } from "./connections";
import type { DataStoreRecordsStore } from "./data-stores";
import type { GuardrailStore } from "./guardrails";
import type { KnowledgeBaseStateStore } from "./knowledge";
import type {
  ExecutionWorkspaceCleanupStore,
  ExecutionWorkspaceFileStore,
  ExecutionWorkspaceMetadataStore,
  WorkspaceCommandStore
} from "./execution-workspace";
import type { FileSearchStore } from "./file-search";
import type { ConversationRecallStore } from "./conversation-recall";
import type { PlatformFileStore } from "./files";
import type { AccessAdministrationStore } from "./access-administration-store";
import type { RoleStore } from "./roles";
import type { JobsStore } from "./jobs";
import type { LiveOnceSwitchStore } from "./draft-calls";
import type { WorkflowStepPinsStore } from "./workflow-step-pins";
import type { WorkflowWebhookStore } from "./workflow-webhooks";
import type { CapabilityRecordStore } from "./capability-records";
import type { OperationRunStore } from "./operation-runs";
import type { InfrastructureCheckStore } from "./infrastructure-checks";
import type { PagesStore } from "./pages";
import type { ProjectStore } from "./project";
import type { ProjectFileStore } from "./project-files";
import type { ModelUsageEventStore } from "./usage";
import type { UserStore } from "./user";
import type { ApiAccessStore } from "./api-access";
import type { PersonalApiKeyStore } from "./personal-api-keys";
import type { FeedbackStore } from "./feedback";
import type { PlatformReportStore } from "./platform-reports";
import type { StructuredDataStore } from "./structured-data";
import type { RuntimeUnitsStore } from "./runtime-units";
import type { ExecutionProfilesStore } from "./execution-profiles";
import type { ToolCodeCallsStore } from "./tool-code-calls";
import type { WorkflowRunDatasetsStore } from "./workflows";
import type { WorkflowRunsStore } from "./workflow-runs";

export interface ConversationsStore
  extends
    ConversationStore,
    ConversationRetentionStore,
    ModelProviderContinuationStore,
    FileSearchStore,
    ConversationRecallStore {}

export interface AgentRunsStore extends AgentRunStore, RunObservationStore, AgentRunDecisionStore {}

export interface ApprovalsStore extends ApprovalRequestStore, ApprovalDecisionStore {}

export interface ExecutionWorkspacesStore
  extends
    ExecutionWorkspaceMetadataStore,
    ExecutionWorkspaceFileStore,
    WorkspaceCommandStore,
    ExecutionWorkspaceCleanupStore {}

/**
 * Whether the database can serve this release: it answers, and it holds every migration the
 * release was built with. A database ahead of the release is ready. `migration` is the newest
 * migration of the release, which a ready database has applied. The value names migrations
 * only: no host, no account and nothing the driver reported.
 */
export type DatabaseReadiness =
  | { status: "ready"; migration: string }
  | { status: "not_ready"; reason: "database_unreachable" }
  | { status: "not_ready"; reason: "database_behind"; missing: string[] };

/** Domain stores bound to the same persistence connection or transaction. */
export interface PlatformStores {
  conversations: ConversationsStore;
  followUps: ConversationFollowUpStore;
  scheduledStarts: ScheduledStartsStore;
  agentRuns: AgentRunsStore;
  childAgentRuns: ChildAgentRunStore;
  files: PlatformFileStore;
  audit: AuditEventStore;
  usage: ModelUsageEventStore;
  users: UserStore;
  /** A person's own confirmation settings (OP-6). */
  userOperationSettings: UserOperationSettingStore;
  /** The admin's central policy settings and "Always allow" locks (OP-2). */
  centralPolicySettings: CentralPolicySettingStore;
  workspaces: CollaborationWorkspaceStore;
  apiAccess: ApiAccessStore;
  personalApiKeys: PersonalApiKeyStore;
  access: AccessAdministrationStore;
  roles: RoleStore;
  configAssets: ConfigAssetStore;
  agentProposals: AgentProposalStore;
  agentTryConversations: AgentTryConversationStore;
  approvals: ApprovalsStore;
  noticeMail: NoticeMailStore;
  workflowNotices: WorkflowNoticesStore;
  executionWorkspaces: ExecutionWorkspacesStore;
  structuredData: StructuredDataStore;
  jobs: JobsStore;
  operationRuns: OperationRunStore;
  liveOnceSwitches: LiveOnceSwitchStore;
  capabilityRecords: CapabilityRecordStore;
  infrastructureChecks: InfrastructureCheckStore;
  pages: PagesStore;
  connections: ConnectionsStore;
  connectorEvents: ConnectorEventsStore;
  workflowRuns: WorkflowRunsStore;
  /** Pinned step outputs of Workflow drafts (EW-10): names of runs, never values. */
  workflowStepPins: WorkflowStepPinsStore;
  /** The nonces Workflows' webhook triggers accepted (EW-4): no body, no other header. */
  workflowWebhooks: WorkflowWebhookStore;
  workflowRunDatasets: WorkflowRunDatasetsStore;
  dataStores: DataStoreRecordsStore;
  knowledgeBases: KnowledgeBaseStateStore;
  guardrails: GuardrailStore;
  /** Written comments on agent messages (LU-4). */
  feedback: FeedbackStore;
  /** Who reported which failed run to the operator (PLATFORM-REPORT); never the note. */
  platformReports: PlatformReportStore;
  /** The audience of each project (PRJ-1); its definition is a config asset. */
  projects: ProjectStore;
  /** The files of each project with their versions (PRJ-2). */
  projectFiles: ProjectFileStore;
  /** The calls of code tools while they run (TOOL-2b): the input until the handler ended. */
  toolCodeCalls: ToolCodeCallsStore;
  /** The boxes of agent steps (agent-workspace.md): no command, output or file name. */
  runtimeUnits: RuntimeUnitsStore;
  /** The execution profiles an instance's admins added (agent-workspace.md): no secret. */
  executionProfiles: ExecutionProfilesStore;
  /** Resolves after commit; a rejected callback rolls back all domain writes. Nested calls use savepoints. */
  transaction<T>(fn: (stores: PlatformStores) => Promise<T>): Promise<T>;
  /**
   * Reads at one moment: every read of `fn` sees the same committed state, so a write that
   * commits meanwhile is seen by all of them or by none. It writes nothing. Inside a
   * transaction it reads as that transaction does.
   */
  readSnapshot<T>(fn: (stores: PlatformStores) => Promise<T>): Promise<T>;
  close?: () => Promise<void>;
  /** Absent, like `close`, on stores bound to a transaction. It never rejects. */
  readiness?: () => Promise<DatabaseReadiness>;
}

/** The readiness of the database behind `stores`. Stores that cannot say are not ready. */
export async function readDatabaseReadiness(stores: PlatformStores): Promise<DatabaseReadiness> {
  return (await stores.readiness?.()) ?? { status: "not_ready", reason: "database_unreachable" };
}
