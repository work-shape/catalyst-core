import { CONTRACT_REVISION, RELEASE_VERSION } from "@work-shape/catalyst-api-contract";
export { recordReader, withRecordOrigins } from "./conversations/record-reader";
export { skillSecretWarnings } from "./asset-kinds/skill-secret-warnings";
import { registerWorkflowUnpublishRoute } from "./workflows/workflow-unpublish";
import { registerScheduledStartRoutes } from "./routes/scheduled-start-routes";
export { SKILL_MAX_BYTES } from "./asset-kinds/skill-files";
import type { HttpRuntime, Logger } from "@work-shape/catalyst-core";
import { registerApprovalRequestRoutes } from "./routes/approval-request-routes";
import {
  AppError,
  alwaysAllowLockIssues,
  createAuthorizer,
  NO_BEFORE_ACTION_CHECK,
  normalizeAllowedOrigins
} from "@work-shape/catalyst-core";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import Fastify, { LogController, type FastifyInstance } from "fastify";
import { installErrorHandler } from "./errors";
import { rememberFramework } from "./http/framework";
import { createInProcessRateLimiter } from "./http/rate-limit";
import { createRoute, type ChatServerExtensions } from "./http/route";
export { registerModuleOperations } from "./http/route";

export type {
  ChatServerExtensions,
  ModuleRoutes,
  ResourceOperationBinding,
  ResourceOperationTarget,
  RouteRegistration
} from "./http/route";
export { resolveDefaultAgentName } from "./workspaces/agent-availability";
export { agentKnowledgeBases } from "./knowledge/agent-knowledge-bases";
export {
  createWorkflowLiveCheck,
  requireWorkflowRunAs,
  workflowRunAsPrincipal,
  type WorkflowRunAsOptions
} from "./workflows/workflow-run-as";
import { createHttpRuntime } from "./http/runtime";
import { registerAuditRoutes } from "./routes/audit-routes";
import { registerOperationRunRoutes } from "./routes/operation-run-routes";
import { registerOperationCallableRoutes } from "./routes/operation-callable-routes";
import { registerOperationDecisionRoutes } from "./routes/operation-decision-routes";
import { registerOperationSettingRoutes } from "./routes/operation-setting-routes";
import { registerPolicyRoutes } from "./routes/policy-routes";
import { registerPersonalChatSkillRoutes } from "./routes/personal-chat-skill-routes";
import { registerJobRoutes } from "./routes/job-routes";
import { registerInfrastructureRoutes } from "./routes/infrastructure-routes";
import { registerApiAccessAdministrationRoutes } from "./routes/api-access-administration-routes";
import { registerPersonalApiKeyRoutes } from "./routes/personal-api-key-routes";
import { registerFeedbackRoutes } from "./feedback/feedback-routes";
import { registerProjectRoutes } from "./projects/project-routes";
export { ProjectFileService } from "./projects/project-files";
export { ProjectSetupService } from "./projects/project-setup";
import { registerPlatformReportRoutes } from "./platform-report/platform-report-routes";
import { registerUsageCorrectionRoutes } from "./usage/usage-corrections-routes";
import { registerUsageLimitRoutes } from "./usage/usage-limits-routes";
import { registerExecutionProfileRoutes } from "./execution-profiles/execution-profile-routes";
import { registerConversationCostRoute } from "./usage/conversation-cost-route";
import { registerUsageReportRoutes } from "./usage/usage-report-routes";
import { registerWorkflowPrincipalRightsRoutes } from "./workflows/workflow-principal-rights";
import { registerAccessRoutes } from "./routes/access-routes";
import { registerRoleRoutes } from "./routes/role-routes";
import { registerAgentRunRoutes } from "./routes/agent-run-routes";
import { registerApiReferenceRoutes } from "./routes/api-reference-routes";
import { registerBetterAuthRoutes } from "./routes/better-auth-routes";
import { registerDevMailRoutes } from "./routes/dev-mail-routes";
import { registerConfigRoutes } from "./routes/config-routes";
import { registerPlatformRoutes } from "./routes/platform-routes";
import { registerViewRuntimeRoutes } from "./routes/view-runtime-routes";
import { registerViewShellRoutes } from "./routes/view-shell-routes";
import {
  createFrameworkErrorHandler,
  installAppContentBoundary,
  registerPageRoutes
} from "./routes/page-routes";
import { registerCollaborationWorkspaceRoutes } from "./routes/collaboration-workspace-routes";
import { registerAppRoutes } from "./routes/app-routes";
import { registerAssetRoutes } from "./routes/asset-routes";
import { registerConnectionRoutes } from "./routes/connection-routes";
import { registerGuardrailRoutes } from "./routes/guardrail-routes";
import { registerConversationFileRoutes } from "./routes/conversation-file-routes";
import { registerConversationResourceRoutes } from "./routes/conversation-resource-routes";
import { registerConversationRoutes } from "./routes/conversation-routes";
import { registerDraftAttachmentRoutes } from "./routes/draft-attachment-routes";
import { registerTranscriptionRoutes } from "./transcriptions/transcription-routes";
import { registerSessionTokenRoutes } from "./routes/session-token-routes";
import { registerServiceAccessTokenRoutes } from "./routes/service-access-token-routes";
import { registerSuperadminRoutes } from "./routes/superadmin-routes";
import { registerUserAccountRoutes } from "./routes/user-account-routes";
import { createOperationCalls } from "./operations/operation-calls";
import type { ChatServerOptions, ResolvedChatServerOptions } from "./types";

export type {
  ChatAttachmentService,
  UploadDraftAttachmentInput,
  UploadDraftAttachmentResult
} from "./conversations/attachments";
export { requireConversationAccess, seesAttachment } from "./conversations/conversation-access";
export type { ConversationCleanupRetrySummary } from "./deletion/conversation-cleanup";
export type {
  ConversationRetentionRunSummary,
  OrphanedFileCleanupSummary
} from "./deletion/retention";
export { ConversationRetentionWorkflow } from "./deletion/retention";
export { createChatServerJobs } from "./jobs";
export { noticeReachedInstanceLimit } from "./usage/instance-limit-notice";
export { agentRowNames } from "./usage/usage-report-service";
export { setOwnOperationSetting } from "./users/operation-settings-service";
export { createOperationCalls };
export {
  APP_ACTION_LIST_MAX_APPS,
  APP_ACTION_TOOL_DESCRIPTION_MAX_CHARS,
  APP_ACTION_TOOL_MAX_APPS,
  combineDataToolSources,
  createAppActionOperationSource,
  createAppActionToolSource
} from "./apps/action-source";
export { createAuditingEventEmitter } from "./operations/event-emitter";
export type { OperationCallsOptions } from "./operations/operation-calls";
export {
  HELD_OPERATION_CALLS_PER_ACTOR,
  HELD_OPERATION_CALLS_PER_INSTANCE,
  HELD_OPERATION_INPUT_MAX_BYTES
} from "./approvals/operation-approval-filer";
export type { ChatServerJobOptions, ChatServerJobs } from "./jobs";
export {
  DELETION_MAX_ATTEMPTS,
  INFRASTRUCTURE_CHECK_INTERVAL_MS,
  checkInfrastructureJob,
  checkSandboxJob,
  checkSandboxSchedule,
  cleanUpExecutionWorkspacesJob,
  deleteAccountJob,
  deleteWorkspaceJob,
  expireConversationsJob,
  generateConversationTitleJob,
  pruneAuditEventsJob,
  pruneJobsJob
} from "./jobs/job-kinds";
export {
  INFRASTRUCTURE_CHECK_NOW_MIN_INTERVAL_MS,
  InfrastructureWorkflow,
  logProviderCheckChange
} from "./platform/infrastructure-service";
export type { InfrastructureEntry } from "./platform/infrastructure-service";
export {
  ExecutionWorkspaceCleanupWorkflow,
  cleanupExecutionWorkspaceForConversation
} from "./deletion/workspace-cleanup";
export type { ExecutionWorkspaceCleanupRunSummary } from "./deletion/workspace-cleanup";
export { listConversationResources } from "./conversations/conversation-resources";
export {
  registerSubagentOperation,
  subagentOperation,
  type SubagentOperationOptions
} from "./conversations/subagent-operation";
export {
  subagentChoices,
  type SubagentAgentAvailable,
  type SubagentChoiceOptions
} from "./conversations/subagent-choices";
export type {
  ChatServerOptions,
  OperationCalls,
  ConversationRetentionOptions,
  ExecutionWorkspaceCleanupJobOptions
} from "./types";
export { appKitFilesOf } from "./app-kit-runtime";
export { loadViewRuntimeFiles } from "./view-runtime";
import { holdsAppContentToken } from "./pages/app-content";
import { holdsSignInCallback } from "./connections/sign-in-callback";
export {
  APP_CONTENT_TOKEN_TTL_SECONDS,
  APP_CONTENT_VIEWER_CHECK_MAX_ENTRIES,
  APP_CONTENT_VIEWER_CHECK_SECONDS,
  createAppContentViewerChecks,
  deriveAppContentKey,
  PREVIEW_COLLECTOR_SOURCE
} from "./pages/app-content";
export { storePageFileSet } from "./pages/page-file-sets";
export {
  APP_BUILD_WAIT_MS,
  createPageBuildClient,
  createPageBundleJobs,
  PAGE_BUILD_BUSY_MESSAGE,
  PAGE_BUILD_NO_WORKER_MESSAGE,
  PAGE_BUILD_POLL_INTERVAL_MS,
  PAGE_BUILD_WAIT_MS,
  PAGE_BUNDLE_DEFAULT_SLOTS,
  PAGE_BUNDLE_HEARTBEAT_MS,
  PAGE_BUNDLE_LEASE_MS,
  pageBundleJob,
  type PageBuildClientOptions,
  type PageBundleJobsOptions
} from "./pages/page-jobs";
export {
  createSandboxPageBuild,
  PAGE_BUILD_STALE_MS,
  PAGE_BUILD_SWEEP_INTERVAL_MS,
  removeStalePageBuilds,
  type PageBuildRunner,
  type SandboxPageBuildInput,
  type SandboxPageBuildOptions
} from "./pages/page-build-sandbox";
export {
  ASSET_REPO_COMMAND_TIMEOUT_MS,
  createSandboxAssetRepo,
  type AssetRepoCommitInput,
  type AssetRepoCommitOutcome,
  type AssetRepoCommitRunner,
  type SandboxAssetRepoOptions
} from "./assets/asset-repo-sandbox";
export {
  ASSET_REPO_COMMIT_WAIT_MS,
  ASSET_REPO_SAVE_MAX_AGE_MS,
  ASSET_REPO_SWEEP_INTERVAL_MS,
  assetRepoCommitJob,
  assetRepoSweepJob,
  assetRepoSweepSchedule,
  createAssetRepoCommitClient,
  createAssetRepoJobs,
  type AssetRepoCommitClient,
  type AssetRepoCommitClientOptions,
  type AssetRepoJobsOptions
} from "./assets/asset-repo-jobs";
export type { PageFileInput, StorePageFileSetInput } from "./pages/page-file-sets";
export { createInProcessRateLimiter } from "./http/rate-limit";
export { createHttpRuntime } from "./http/runtime";
export type { InProcessHttpServer } from "./http/runtime";

export async function createChatServer(
  input: ChatServerOptions,
  extensions: ChatServerExtensions = {}
): Promise<HttpRuntime> {
  const allowedOrigins = normalizeAllowedOrigins(input.allowedOrigins);
  const authorizer = input.authorizer ?? createAuthorizer(input.stores.access, input.modules);
  // A server without the call path of an assembly checks nothing at its before-events.
  const operationCalls =
    input.operationCalls ??
    createOperationCalls({ ...input, authorizer, checks: NO_BEFORE_ACTION_CHECK });
  const options: ResolvedChatServerOptions = {
    ...input,
    allowedOrigins,
    rateLimiter: input.rateLimiter ?? createInProcessRateLimiter(),
    authorizer,
    operationCalls,
    // The kind a waiting call is decided on is one of the instance's approval kinds.
    approvalRequests: input.approvalRequests && {
      ...input.approvalRequests,
      handlers: operationCalls.approvalRequestHandlers,
      // A request its requester may decide is listed to them alone.
      authorizer
    }
  };
  const app = Fastify({
    loggerInstance: adaptLogger(options.logger),
    // Assumes the API is reachable only through a reverse proxy on a private network (the
    // Compose network). X-Forwarded-For is honoured only when the direct peer is a loopback or
    // private address, so a public peer cannot choose its own request.ip.
    trustProxy: ["loopback", "uniquelocal"],
    // The address of a Page file holds the token that authorizes the request, and that of a
    // sign-in callback a code and a state; the framework's request lines hold the address.
    // So these requests are not logged.
    logController: new LogController({
      disableRequestLogging: (request) =>
        holdsAppContentToken(request) || holdsSignInCallback(request)
    }),
    // An address the framework cannot read is answered without repeating it.
    frameworkErrors: createFrameworkErrorHandler(allowedOrigins)
  });
  // Before every other hook, so that an answer one of them gives carries the header set too.
  installAppContentBoundary(app, allowedOrigins);
  // Available even when authentication or response parsing fails in an outside CLI.
  app.addHook("onRequest", async (_request, reply) => {
    void reply.header("catalyst-server-version", RELEASE_VERSION);
    // A CLI of an older release of the same revision keeps working instead of stopping.
    void reply.header("catalyst-contract-revision", String(CONTRACT_REVISION));
  });

  await app.register(cors, {
    origin: allowedOrigins,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    credentials: true,
    allowedHeaders: [
      "authorization",
      "content-type",
      "idempotency-key",
      "x-correlation-id",
      "x-server-credential"
    ],
    // A browser on another origin reads these of an operation's answer.
    exposedHeaders: ["operation-run-id", "idempotent-replayed", "location"]
  });
  await app.register(multipart, {
    limits: {
      fileSize: options.attachments?.maxFileBytes
    }
  });

  installErrorHandler(app);
  registerBetterAuthRoutes(app, options);
  const route = createRoute(app, options, extensions.moduleRoutes);
  registerDevMailRoutes(route, options);
  registerSessionTokenRoutes(route, options);
  registerServiceAccessTokenRoutes(route, options);
  registerAgentRunRoutes(route, options);
  registerScheduledStartRoutes(route, options);
  registerConfigRoutes(route, options);
  registerPlatformRoutes(route, options);
  registerViewRuntimeRoutes(route);
  registerViewShellRoutes(route, options);
  registerPageRoutes(route, options);
  registerCollaborationWorkspaceRoutes(route, options);
  registerAssetRoutes(route, options);
  registerAppRoutes(route, options);
  registerConnectionRoutes(route, options);
  registerGuardrailRoutes(route, options);
  registerApprovalRequestRoutes(route, options);
  registerUserAccountRoutes(route, options);
  registerConversationRoutes(route, options);
  registerConversationResourceRoutes(route, options);
  registerConversationFileRoutes(route, options);
  registerDraftAttachmentRoutes(route, options);
  registerTranscriptionRoutes(route, options);
  registerAuditRoutes(route, options);
  registerOperationRunRoutes(route, options);
  registerOperationCallableRoutes(route, options);
  registerOperationDecisionRoutes(route, options);
  registerOperationSettingRoutes(route, options);
  registerPersonalChatSkillRoutes(route, options);
  registerJobRoutes(route, options);
  registerInfrastructureRoutes(route, options);
  registerApiAccessAdministrationRoutes(route, options);
  registerPersonalApiKeyRoutes(route, options);
  registerFeedbackRoutes(route, options);
  registerProjectRoutes(route, options);
  registerPlatformReportRoutes(route, options);
  registerUsageLimitRoutes(route, options);
  registerUsageCorrectionRoutes(route, options);
  registerExecutionProfileRoutes(route, options);
  registerConversationCostRoute(route, options);
  registerPolicyRoutes(route, options);
  registerUsageReportRoutes(route, options);
  registerSuperadminRoutes(route, options);
  registerAccessRoutes(route, options);
  registerRoleRoutes(route, options);
  registerWorkflowPrincipalRightsRoutes(route, options);
  registerWorkflowUnpublishRoute(route, options);
  for (const register of extensions.routes ?? []) register(route);
  registerApiReferenceRoutes(route, options);
  // Every operation of the release is registered now: a lock of Always allow names one of them.
  const lockIssues = alwaysAllowLockIssues(
    options.config.policy.alwaysAllow.locked,
    operationCalls.registry
  );
  if (lockIssues.length > 0) throw new AppError("VALIDATION_FAILED", lockIssues.join("\n"));

  const runtime = createHttpRuntime(app);
  rememberFramework(runtime, { app, route });
  return runtime;
}

export { GuardrailRunner } from "./guardrails/guardrail-runner";
export type { GuardrailRunnerOptions } from "./guardrails/guardrail-runner";
export type { ApprovalRequestCheckInput } from "./approvals/approval-request-checks";
export { createPublishNarrator } from "./publish-narrative/publish-narrator";
export type {
  PublishNarrateInput,
  PublishNarrator,
  PublishNarratorOptions
} from "./publish-narrative/publish-narrator";

export { ApprovalRequestWorkflow } from "./approvals/approval-request-service";
export type {
  ApprovalRequestWorkflowOptions,
  ApprovalRequestView
} from "./approvals/approval-request-service";

export * from "./approvals/skill-change-approval-handler";
export { createNotices, type NoticesOptions } from "./notices/notices";
export {
  activePersonOf,
  mailSendOperation,
  registerMailSendOperation,
  type MailSendOperationOptions
} from "./mail/mail-send-operation";
export { mailSendStepRefusal, type MailSendStepRule } from "./mail/mail-send-steps";
export { applyValidatedConfigAssetMutations } from "./assets/config-asset-writer";
export type { ConfigAssetWriterOptions } from "./assets/config-asset-writer";
export { createAgentAssetKind } from "./asset-kinds/agent";
export type { AgentAssetKindOptions } from "./asset-kinds/agent";
export { createSkillAssetKind } from "./asset-kinds/skill";
export { seedShippedAgents } from "./config-assets/shipped-agent-seed";
export { seedShippedSkills } from "./config-assets/shipped-skill-seed";
export { createSkillFolderReader } from "./config-assets/skill-folder-reader";
export {
  APP_ACTIONS,
  APP_ASSET_KIND,
  APP_NAME_MAX_LENGTH,
  APP_NAME_PATTERN,
  APP_TITLE_MAX_CHARS,
  type AppAssetKind,
  appConfigOf,
  createAppAssetKind
} from "./apps/app-kind";
export { workflowLiveCallerWarnings } from "./apps/live-workflow-callers";
export { appPublishReview, type AppPublishReview } from "./apps/app-publish-reach";
export { agentPublishWidens } from "./approvals/agent-publish-review";
export { furtherRightDecision } from "./approvals/further-right";
export { awaitStoreLevels, type StoreAwaited, type StoreWaitClock } from "./apps/app-store-wait";
export { ASSET_PUT_BODY_LIMIT_BYTES } from "./assets/asset-files";
export { createConnectionAssetKind } from "./asset-kinds/connection";
export { createGuardrailAssetKind, defineGuardrailAssetKind } from "./asset-kinds/guardrail";
export { workflowAssetKindOf } from "./asset-kinds/capability-kind";
export {
  seedReleaseGuardrails,
  type GuardrailSeedResult
} from "./guardrails/guardrail-release-seed";
export type { ConnectionAssetKindOptions } from "./asset-kinds/connection";
export type {
  ConnectionDiscoveryOutcome,
  ConnectionManagementPort
} from "./connections/connection-management-port";
export { requestConnectionDiscovery } from "./connections/connection-jobs";
export type {
  WorkflowAssetRef,
  WorkflowListEntry,
  WorkflowRunsPort
} from "./workflows/workflow-runs-port";
export { createWorkflowRoutes, noWorkflowDraftError } from "./routes/workflow-routes";
export { createWorkflowSubjects } from "./workflows/workflow-subjects";
export { kindOfAction, maySeeAsset, seeAssetAction } from "./access/principal-grant";
export { decideAssetActions, decideHeldRights } from "./access/effective-rights";
export type {
  AddresseeNames,
  AgentToolReference,
  ConfigAssetValidationRefs,
  PlatformInstructions,
  PublishReach,
  ShippedSkillReference,
  WorkflowAssetKind
} from "./asset-kinds/shared";

function adaptLogger(logger: Logger): FastifyInstance["log"] {
  return {
    level: "debug",
    debug: (input: unknown, message?: string) => logger.debug(input, message),
    info: (input: unknown, message?: string) => logger.info(input, message),
    warn: (input: unknown, message?: string) => logger.warn(input, message),
    error: (input: unknown, message?: string) => logger.error(input, message),
    fatal: (input: unknown, message?: string) => logger.error(input, message),
    trace: (input: unknown, message?: string) => logger.debug(input, message),
    silent: () => {},
    child: (bindings: Record<string, unknown>) => adaptLogger(logger.child(bindings))
  };
}
export { createPlatformAssetCalls } from "./platform/platform-asset-calls";
export type { AssetKindReads, AssetWorkflowOptions, InstanceAssetKind } from "./types";
export { WORKFLOW_ASSET_READS } from "./workflows/workflow-reads";

export { createNoticeMailJobs } from "./notices/notice-mail";
export {
  auditSubjectLookups,
  withAuditSubjects,
  type AuditReader,
  type AuditSubjectLookups
} from "./routes/audit-subjects";

export {
  requestServerPreviewCapture,
  createServerPreviewCaptureJobs,
  captureAddressActive
} from "./apps/server-preview-captures";

export {
  composePageShell,
  appContentHeaders,
  mintAppContentToken,
  appContentPath,
  loadAppKitFiles
} from "./capture-content";
