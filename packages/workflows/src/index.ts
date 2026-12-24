import { connectorEventPollJob } from "./connector-event-poller";
import { workflowDeadlineJobKind } from "./run-deadline";
import {
  WORKFLOW_ASSET_KIND,
  WORKFLOW_RUN_JOB_KINDS,
  defineModule
} from "@work-shape/catalyst-core";
import { WORKFLOW_CODE_JOB_KIND, WORKFLOW_CODE_SWEEP_JOB_KIND } from "./step-job";
import { WORKFLOW_TEST_TOOL_NAMES } from "@work-shape/catalyst-tool-execution";

/** The operations of the API that belong to the module. Each is off where the module is. */
export const WORKFLOW_OPERATION_IDS = [
  "workflows.list",
  "workflows.start",
  "workflows.test",
  "workflows.unpublish",
  "workflows.get_run",
  "workflows.download_dataset",
  "workflows.list_runs",
  "workflows.list_step_runs",
  "workflows.get_step_transcript",
  "workflows.get_step_file",
  "workflows.cancel_run",
  "workflows.list_pins",
  "workflows.pin_step",
  "workflows.unpin_step",
  "workflows.rerun_steps",
  "workflows.rerun",
  "workflows.principal_rights",
  "workflows.webhook",
  "workflows.rotate_webhook_secret",
  "workflows.webhook_receive",
  "workflows.capabilities"
] as const;

/**
 * Workflows: their asset kind, their runs and the engine that executes their steps on the job
 * executor. Where the module is off, the kind is not registered, no run is started, read or
 * cancelled and no step job is served.
 */
export const workflowsModule = defineModule({
  name: "workflows",
  operations: WORKFLOW_OPERATION_IDS,
  tools: WORKFLOW_TEST_TOOL_NAMES,
  kinds: [WORKFLOW_ASSET_KIND],
  jobKinds: [
    WORKFLOW_RUN_JOB_KINDS.executeStep,
    workflowDeadlineJobKind.kind,
    WORKFLOW_RUN_JOB_KINDS.fireSchedule,
    WORKFLOW_RUN_JOB_KINDS.repairSchedules,
    WORKFLOW_RUN_JOB_KINDS.dispatchEvent,
    connectorEventPollJob.kind,
    WORKFLOW_CODE_JOB_KIND,
    WORKFLOW_CODE_SWEEP_JOB_KIND,
    WORKFLOW_RUN_JOB_KINDS.pruneData,
    WORKFLOW_RUN_JOB_KINDS.deleteDatasets,
    // Every write of a Workflow is a commit of its folder, as an App's is (WF-GIT-1). The
    // command worker serves them where the instance has a `files` store; without one a
    // Workflow keeps config revisions and nothing is committed.
    "asset_repo.commit",
    "asset_repo.sweep"
  ],
  // The scripts of code steps run in the sandbox, which the command worker alone reaches.
  commandWorkerJobKinds: [WORKFLOW_CODE_JOB_KIND, WORKFLOW_CODE_SWEEP_JOB_KIND]
});

export { createCodeStepJobs, type CodeStepJobs, type CodeStepJobsOptions } from "./code-job";
export {
  assertWorkflowPackages,
  runnerPackageKey,
  type WorkflowRunnerPackage
} from "./runner-packages";
export { createCodeSandbox, type CodeSandboxChannel } from "./code-sandbox";
export {
  openOutputFile,
  outputFileRows,
  storeOutputDatasets,
  type CodeStepDatasets
} from "./code-datasets";
export {
  WORKFLOW_CODE_DISK_BYTES,
  WORKFLOW_CODE_ERRORS,
  WORKFLOW_CODE_LANGUAGES,
  WORKFLOW_CODE_LOG_MAX_BYTES,
  WORKFLOW_CODE_STEP_EFFECT,
  WORKFLOW_SOURCE_DEFAULTS,
  codeEntry,
  codeFileIssue,
  sourcePathIssue,
  workflowSourceIssues,
  workflowSourcePathIssues,
  type WorkflowSourceLimits,
  type WorkflowSourceTree,
  codeStepIssues,
  noWorkflowStepFiles,
  stepFileBytes,
  workflowStepFileIssues,
  workflowStepFilesRefusal,
  type WorkflowStepFile,
  type WorkflowStepFileIssue,
  type WorkflowStepFiles
} from "./code-step";
export {
  WORKFLOW_CODE_JOB_KIND,
  WORKFLOW_CODE_SWEEP_JOB_KIND,
  workflowCodeJobKind
} from "./step-job";
export type { WorkflowCodeRunner } from "./step-execution";

export {
  WORKFLOW_AUTHORING_EXAMPLES,
  WORKFLOW_AUTHORING_SKILL_NAME,
  workflowAuthoringSkill,
  createWorkflowAuthoringSkill,
  renderWorkflowFilePage,
  workflowStepTypesNotRun
} from "./authoring-skill";
export { lastDueWithin, nextDueAfter, parseCron } from "./cron";
export {
  WORKFLOW_LIMIT_ABOVE_CEILING,
  indexWorkflowSteps,
  parseWorkflowManifest,
  readWorkflowManifest,
  writeWorkflowManifest,
  workflowManifestFingerprint,
  type WorkflowDefinitionIssue,
  type WorkflowDefinitionResult
} from "./definition";
export {
  createWorkflowFolderSource,
  workflowDefinitionRefusal,
  type WorkflowDefinitionRevision,
  type WorkflowDefinitionSource,
  type WorkflowDefinitionSummary
} from "./definition-source";
export {
  createWorkflowEngine,
  type RerunWorkflowRunInput,
  type StartWorkflowRunInput,
  type TestWorkflowRunInput,
  type WorkflowEngine,
  type WorkflowEngineOptions
} from "./engine";
export { workflowStepJobKind } from "./step-job";
export { WORKFLOW_TEST_RUN_ERRORS } from "./test-run";
export { WORKFLOW_RERUN_ERRORS, type WorkflowRerunStep } from "./rerun";
export {
  WORKFLOW_PIN_ERRORS,
  createWorkflowStepPins,
  workflowStepHash,
  type WorkflowStepPinView
} from "./step-pins";
export * from "./limits";
export {
  workflowDurationText,
  workflowLimitIssues,
  workflowLimitRaises,
  workflowRunBounds,
  type WorkflowLimitContext
} from "./run-limits";
export { replaceScheduleJob, workflowScheduleJobKind } from "./schedule-trigger";
export { workflowHearsEvent } from "./event-trigger";
export {
  CONNECTOR_EVENT_NOTICE_TEXT_MAX,
  CONNECTOR_EVENT_NOTICE_TITLE_MAX,
  connectorEventNoticeCopy,
  type ConnectorEventNoticeKind
} from "./connector-event-copy";
export {
  WORKFLOW_WEBHOOK_SECRET_SUBJECT,
  workflowWebhookRefusal,
  workflowWebhookSignature,
  workflowWebhookTrigger,
  type WorkflowWebhookRequest,
  type WorkflowWebhookView,
  type WorkflowWebhooks
} from "./webhook-trigger";
export { secretOperationSteps, type WorkflowOperationCalls } from "./operation-step";
export { checkChildContracts, checkChildCycles } from "./child-contracts";
export { childRulesRevisionWarnings } from "./child-rules-revision";
export { workflowRunPrincipal, workflowRunActor } from "./run-identity";
export {
  workflowDefinitionStartIssues,
  workflowStartIssues,
  type WorkflowStartIssue
} from "./start-checks";
export { createWorkflowDatasets } from "./datasets";
export type { WorkflowDatasets, WorkflowDatasetsOptions } from "./datasets";

export { checkDatasetContracts } from "./dataset-contracts";
export {
  WORKFLOW_TEXT_INPUT_INVALID,
  WORKFLOW_TEXT_PART_INVALID,
  escapeMarkdownText,
  joinText
} from "./text-join";
export { referencedMarkdown } from "./referenced-markdown";

export { enqueueDatasetCleanup } from "./dataset-lifetime";

export { createDatasetDownload } from "./dataset-download";

export { WorkflowStepFailure } from "./step-failure";

export { workflowKindIssues } from "./kind-rules";
export { workflowAgentModelIssues } from "./agent-model";

export {
  workflowNeededRights,
  workflowOperationNames,
  type NeededRightOperation,
  type WorkflowNeededRightsContext
} from "./needed-rights";

export { workflowContinuationIssues } from "./continuation-rules";

export { resolveWorkflowNeededRights } from "./needed-rights";
export {
  namedAgentRevision,
  namedAgentUsable,
  type NamedAgentRefusal,
  type NamedAgentSources
} from "./named-agent";
export {
  WORKFLOW_WITHIN_INVALID,
  withinContainerOf,
  withinKindOf,
  workflowWithinGrant,
  workflowWithinGrants
} from "./within";
export { testRunCall } from "./test-run";
export { agentOutputError } from "./agent-step";
export {
  AGENT_WORKSPACE_INSTRUCTIONS,
  AGENT_WORKSPACE_TOOL_NAMES,
  agentFacingOutputSchema,
  agentWorkspaceInput,
  stageAgentWorkspace,
  storeAgentOutputDatasets,
  workflowAgentToolNames,
  type AgentWorkspaceInputSources,
  type WorkflowAgentWorkspaceFiles
} from "./agent-workspace";
export { createWorkflowRunFiles, runFilesOwner, type WorkflowRunFiles } from "./run-files";
export {
  WORKFLOW_OUTSIDE_SWITCH_PERSON_ONLY,
  WORKFLOW_REACH_PERSON_ONLY,
  admitWorkflowStart,
  credentialAppUseRefusal,
  credentialPublishReachRefusal,
  handedData,
  startDataSources,
  workflowOutsideSwitchRefusal,
  workflowPublishReachRefusal,
  type HandedData,
  type WorkflowPublishReader,
  type WorkflowStarter
} from "./outside-reach";
export { takeRunData } from "./run-data-sources";

export { createWorkflowSourceCache } from "./source-cache";

export {
  connectorTypeChanges,
  describeWorkflowCapabilities,
  renderWorkflowCapabilitiesPage,
  workflowCapabilityConnection,
  workflowCapabilityValueText,
  type WorkflowCapabilities,
  type WorkflowCapabilitiesAudience,
  type WorkflowCapabilitiesConfig,
  type WorkflowCapabilityConnection,
  type WorkflowCapabilitySetting,
  type WorkflowCapabilityUnit
} from "./capabilities";

export {
  CONNECTOR_EVENT_POLL_PAGES,
  connectorEventId,
  connectorEventPollJob,
  createConnectorEventPoller
} from "./connector-event-poller";

export { connectorEventSubjectLabel } from "./connector-event-notices";
