import type { CompiledAppAction } from "@work-shape/catalyst-app-build";
import type { DataHandover, JobRetry, PlatformStores } from "@work-shape/catalyst-core";
import type {
  AccessResource,
  AgentAvailability,
  AppAudience,
  ApprovalFurtherRight,
  ConfigAssetRecord,
  JsonObject,
  LocaleCode
} from "@work-shape/catalyst-core";
import type {
  Asset as AssetRead,
  AssetSummary as AssetSummaryEntry
} from "@work-shape/catalyst-api-contract";
import type {
  ApiKeyAccessTokenExchange,
  HmacSessionTokenIssuer,
  StandaloneAuthRuntime
} from "@work-shape/catalyst-auth";
import type {
  AgentRuntime,
  AssetBuildClient,
  AssetKindRegistry,
  ClientInstanceId,
  ConfigAssetSource,
  ConfigAssetStore,
  DataToolSource,
  ExecutionWorkspaceCleanupStore,
  ManagedArtifactId,
  ModuleSnapshot,
  ModuleRecordResolver,
  ObjectStorage
} from "@work-shape/catalyst-core";
import type {
  AuditRecorder,
  ApprovalRequestHandlerRegistry,
  Authorizer,
  CentralPolicySetting,
  OperationRegistry,
  PlatformEventEmitter,
  RateLimiter
} from "@work-shape/catalyst-core";
import type {
  OperationApprovalRequests,
  RunOperationDeps
} from "@work-shape/catalyst-tool-execution";
import type { AuthAdapter } from "@work-shape/catalyst-auth";
import type { ClientInstanceConfig } from "@work-shape/catalyst-config-schema";
import type { CapturedMail, MailSender } from "@work-shape/catalyst-mail";
import type { ModelUsageGovernance } from "@work-shape/catalyst-usage-governance";
import type {
  AgentToolReference,
  ConfigAssetValidationRefs,
  PlatformInstructions,
  ShippedSkillReference,
  WorkflowAssetKind
} from "./asset-kinds/shared";
import type { ChatAttachmentService } from "./conversations/attachments";
import type { InfrastructureWorkflow } from "./platform/infrastructure-service";
import type { ConnectionManagementPort } from "./connections/connection-management-port";
import type { SystemModelGateway } from "./guardrails/system-model-call";
import type { ApprovalRequestWorkflowOptions } from "./approvals/approval-request-service";
import type { AssetRepoCommitClient } from "./assets/asset-repo-jobs";
import type { PublishNarrator } from "./publish-narrative/publish-narrator";
import type { AssetCall } from "./assets/asset-access";

export interface ConversationRetentionOptions {
  batchSize?: number;
  now?: () => Date;
}

export interface ExecutionWorkspaceCleanupJobOptions {
  batchSize?: number;
  /** Milliseconds between two runs of the `execution_workspace.cleanup` job. */
  checkIntervalMs?: number;
  now?: () => Date;
}

/**
 * The one call path of an instance's process: the registry every surface reaches its
 * operations through, what a call runs with, and the approval kinds with the one a waiting
 * call is decided on. The API and an Agent Run worker of the same process share it, so a tool
 * an agent calls and an operation a person calls are the same registered thing.
 */
export interface OperationCalls {
  registry: OperationRegistry;
  /** Check the last publisher and the reach of the whole revision before using an App. */
  checkAppReach(
    name: string,
    revisionId: string,
    actions: () => readonly CompiledAppAction[]
  ): Promise<void>;
  deps: RunOperationDeps;
  /** The approval kinds the caller gave, with `operation_call` added. */
  approvalRequestHandlers: ApprovalRequestHandlerRegistry;
  /**
   * The publish question's sentence and warnings (PUBQ-1), for an asset read and a held
   * publish's review alike. Absent where the call path was built without it.
   */
  publishNarrator?: PublishNarrator;
  /** The widening check of a publish (DS-13c). Absent where the stored-data module is off. */
  dataHandover?: DataHandover;
}

/** One capability's deletion past the audit retention, with the transaction's stores. */
type InstanceRetention = (input: {
  days: number;
  stores: PlatformStores;
}) => Promise<Readonly<Record<string, number>>>;

export interface ChatServerOptions {
  logger: import("@work-shape/catalyst-core").Logger;
  /**
   * The approval kinds of the instance. The server adds `operation_call`, the kind a call that
   * waits for another person is decided on.
   */
  approvalRequests?: Pick<
    ApprovalRequestWorkflowOptions,
    "store" | "handlers" | "onDecided" | "checks" | "authorizer"
  >;
  /**
   * The call path the assembly built, where agents of this process call tools on it too.
   * Without one the server builds its own from the options below.
   */
  operationCalls?: OperationCalls;
  config: ClientInstanceConfig;
  /** Which modules are on, resolved once by the assembly for the API and every worker. */
  modules: ModuleSnapshot;
  recordResolvers?: readonly ModuleRecordResolver[];
  /**
   * What the instance runs on, with the checks of its providers. The routes and the scheduled
   * check share this one object. Absent on an API assembled without its providers.
   */
  infrastructure?: InfrastructureWorkflow;
  clientInstanceId: ClientInstanceId;
  authAdapter: AuthAdapter;
  stores: PlatformStores;
  usageGovernance: ModelUsageGovernance;
  /**
   * What the release decides about the execution profiles of agent step boxes: its images, its
   * limits and whether profiles may have network here. Absent where no sandbox runs boxes.
   */
  executionProfiles?: import("@work-shape/catalyst-core").ExecutionProfileRelease;
  auditRecorder: AuditRecorder;
  configAssets: {
    store: ConfigAssetStore;
    source: ConfigAssetSource;
    /** The registered asset kinds, assembled once with the instance. */
    kinds: AssetKindRegistry<InstanceAssetKind>;
    validationRefs: ConfigAssetValidationRefs;
    /** Live data tools, resolved by the same sources used when an agent runs. */
    dataTools?: DataToolSource;
    /**
     * The tools of `validationRefs.enabledToolNames` with what each tells people, for the agent
     * page. Asked on each read, because the assembly registers its tools after this is built.
     */
    tools?: () => readonly AgentToolReference[];
    /**
     * The skills the release ships to this instance, and those of its modules that are off,
     * for Studio's "Fähigkeiten" page. Asked on each read, like `tools`.
     */
    skills?: () => readonly ShippedSkillReference[];
    /**
     * What the platform tells its agents before their own instructions, shown read-only on an
     * agent's page: the rules every agent gets, and the orientation an agent gets whose
     * definition lists one of `toolNames`.
     */
    platformInstructions?: PlatformInstructions;
  };
  agentRuntime: AgentRuntime;
  /** The instance's Connections, where the module `connections` is on. */
  connections?: ConnectionManagementPort;
  attachments?: ChatAttachmentService;
  /**
   * How ended jobs of kinds that capabilities declare are retried by hand. The server brings
   * those of its own kinds.
   */
  jobRetries?: JobRetry[];
  /**
   * What the capabilities delete past the audit retention, in the transaction that deletes the
   * audit events. Each answers its counts by name, which the `audit.pruned` event records.
   */
  retention?: readonly InstanceRetention[];
  managedObjects?: {
    readArtifact(input: {
      clientInstanceId: ClientInstanceId;
      artifactId: ManagedArtifactId;
    }): Promise<{
      bytes: Uint8Array;
      mimeType: string;
    }>;
  };
  /**
   * The object store of the conversations' Execution Workspaces, where `conversations.create`
   * with `checkout` writes the App's files into a new conversation. Without it that start is refused.
   */
  workspaceObjects?: ObjectStorage;
  executionWorkspaceCleanup?: {
    store: ExecutionWorkspaceCleanupStore;
    objects?: {
      deleteObject(key: string): Promise<void>;
    };
    jobOptions?: ExecutionWorkspaceCleanupJobOptions;
  };
  /**
   * What Pages are stored in and served with. Present where the instance has the `files`
   * object store, whether the module `apps` is on or off: the Pages of a conversation are
   * removed with it either way.
   */
  pages?: {
    /** Dark SRV-1; absent unless the API explicitly enables its service. */
    previewCaptureService?: import("@work-shape/catalyst-core").PreviewCaptureService;
    /**
     * The renderer of HTML to PDF (PDF-1) a frame calls through `apps.sessions.render_pdf`.
     * Absent while the instance runs none; a call is then refused as `pdf_unavailable`.
     */
    htmlPdfService?: import("@work-shape/catalyst-core").HtmlPdfService;
    /** The `files` object store. File sets live below `pages/`. */
    objects: ObjectStorage;
    /**
     * Signs the token in the address a frame loads a Page from. See `deriveAppContentKey`.
     * Present when the module `apps` is on, which needs it.
     */
    contentKey?: Uint8Array;
    /**
     * Builds the files of an asset write. Without one the server queues the build itself, as
     * a save of a Page does. A test hands in one with a shorter wait.
     */
    assetBuilds?: AssetBuildClient;
    /**
     * Has the commit of a save to an asset's repository made. Without one the server queues
     * the commit itself. A test hands in one with a shorter wait.
     */
    assetRepo?: AssetRepoCommitClient;
  };
  /** What the server's own model calls go through, and what tells it what a model can do. */
  modelGateway: SystemModelGateway;
  allowedOrigins?: string | string[];
  standaloneAuth?: Pick<
    StandaloneAuthRuntime,
    | "handleRequest"
    | "routeKind"
    | "baseUrl"
    | "setPassword"
    | "setOrCreatePasswordSignIn"
    | "changePassword"
    | "deletePasswordSignIn"
    | "findPasswordSignIn"
    | "createPasswordSetupToken"
    | "completePasswordSetup"
    | "twoFactorEnrolled"
    | "resetTwoFactor"
  >;
  /**
   * The senders `mail.send` sends as on this instance (MAIL-1): `system` while release config
   * switches `infrastructure.mail.outbound` on, and none otherwise. A grant of
   * `mail_sender.use` names one of them, and only while it is registered.
   */
  mailSenders?: readonly string[];
  mail?: {
    sender: MailSender;
    /** Public URL of the chat UI; emailed links point here. */
    appUrl: string;
    /** Present only with the capture provider; backs the development inspection route. */
    listCaptured?(): CapturedMail[];
  };
  sessionToken?: {
    issuer: HmacSessionTokenIssuer;
    serverCredential: string;
  };
  serviceAccessToken?: {
    exchange: ApiKeyAccessTokenExchange;
  };
  /** Counts calls per operation and caller. Without one the server counts in its own process. */
  rateLimiter?: RateLimiter;
  /** Decides what a caller may do. Without one the evaluator over the instance's access store decides. */
  authorizer?: Authorizer;
  /** What the calls of registered operations run with beyond the server's own defaults. */
  operations?: {
    /**
     * The events of a call. Without one, the guardrails of release config answer at the
     * before-events and audited events become audit rows; one given here does both.
     */
    events?: PlatformEventEmitter;
    /** The admin's policy settings. Without them only the defaults apply. */
    centralPolicySettings?():
      readonly CentralPolicySetting[] | Promise<readonly CentralPolicySetting[]>;
    /** Files the request another person decides. Without it a call that needs one is refused. */
    approvals?: OperationApprovalRequests;
    now?: () => Date;
  };
}

/**
 * What the workflow of the asset operations reads of a process: its stores, its asset kinds,
 * its modules, its audit and, for a kind whose revisions hold files, where those are built
 * and kept. The API process has all of it, and so has every process that runs agents, whose
 * tools read and save the draft of an asset through the same workflow.
 */
export type AssetWorkflowOptions = Pick<
  ChatServerOptions,
  | "logger"
  | "config"
  | "modules"
  | "clientInstanceId"
  | "stores"
  | "auditRecorder"
  | "configAssets"
  | "pages"
  | "authorizer"
  | "operationCalls"
  | "approvalRequests"
>;

/**
 * A kind as the instance registers it: the asset workflow's kind with what reads of its assets
 * answer beside what every kind's answer. `reads` is declared here and not in
 * `asset-kinds/shared.ts` because its hooks take these options, which hold the registry.
 */
export interface InstanceAssetKind extends WorkflowAssetKind {
  readonly reads?: AssetKindReads;
}

/** The query of a read of one asset beside its address. */
export interface AssetReadQuery {
  revision?: string;
  files?: boolean;
  audience?: AppAudience;
  availabilityMode?: AgentAvailability["mode"];
  availabilityPersonalWorkspaces?: string;
  availabilityWorkspaceIds?: string;
}

/** What a read of one asset asks its kind's `detail` with. */
interface AssetDetailInput {
  options: AssetWorkflowOptions;
  call: AssetCall;
  kind: InstanceAssetKind;
  asset: ConfigAssetRecord & { config: JsonObject };
  resource: AccessResource;
  /** The config of the revision the read answers. */
  config: JsonObject;
  query: AssetReadQuery;
  /** The reader is answered the published revision and nothing of the draft. */
  publishedOnly: boolean;
  /** The verbs the reader may use on the asset, as the read answers them. */
  allowed: readonly string[];
  /** The reader's language, where the read asks the publish question. */
  locale?: LocaleCode;
  /** The workspaces the asset is offered in, as the reader sees them. */
  availability?: AgentAvailability;
}

/** What a kind adds to the entries of one page of a list. */
interface AssetListPageReads {
  /** Fields of an entry, whether the reader is shown all of the asset or its published view. */
  entry?(record: ConfigAssetRecord): Partial<AssetSummaryEntry>;
  /** The attributes of an entry the reader is shown in full, in place of its summary's. */
  attributes?(
    record: ConfigAssetRecord,
    summary: AssetSummaryEntry["attributes"],
    allowed: readonly string[]
  ): AssetSummaryEntry["attributes"];
}

/**
 * What reads of a kind's assets answer that only the kind knows. A kind without it is read as
 * every kind is.
 */
export interface AssetKindReads {
  /** Asked once for each page of a list, with the records of the page. */
  listPage?(input: {
    options: AssetWorkflowOptions;
    call: AssetCall;
    records: readonly ConfigAssetRecord[];
  }): Promise<AssetListPageReads>;
  /**
   * The fields a read of one asset answers beside every kind's. Every kind's fields win over
   * one of the same name. An `appAudience` names the audience the publish question words.
   */
  detail?(input: AssetDetailInput): Promise<Partial<AssetRead>>;
  /**
   * Of a kind whose save a policy may hold for an approval: the right whose holders on the
   * stored asset decide the request too, beside the approvers the policy names.
   */
  heldSaveDecider?(stored: ConfigAssetRecord): ApprovalFurtherRight;
  /**
   * The Workflows one publish of the newest revision makes live with it, as its publish names
   * them: the data handover check asks about them with the asset.
   */
  publishesWith?(input: {
    options: AssetWorkflowOptions;
    asset: ConfigAssetRecord;
    config: JsonObject;
  }): Promise<{ name: string; revision: number }[]>;
}

/** The options as the server's own modules see them, with every default filled in. */
export type ResolvedChatServerOptions = ChatServerOptions &
  Required<Pick<ChatServerOptions, "rateLimiter" | "authorizer" | "operationCalls">>;
