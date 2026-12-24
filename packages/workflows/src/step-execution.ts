import { conditionHolds } from "./condition-test";
import { fitsSchema, recordStepInput, stepTextSchemas } from "./step-input";
import { agentStepOutcome } from "./agent-step";
import {
  agentWorkspaceInput,
  storeAgentOutputDatasets,
  type WorkflowAgentWorkspaceFiles
} from "./agent-workspace";
import { valuePosition } from "./json";
import { checkpointFrame } from "./continuation-checkpoint";
import type { WorkflowLimitContext } from "./run-limits";
import { checkDatasetValues, loopFailureRowSchema } from "./dataset-values";
import { datasetReference } from "./datasets";
import { workflowValueSchema, datasetReferences } from "./dataset-schema";
import type { WorkflowDatasets } from "./datasets";
import { jsonObjectSchema } from "./json";
import { pagedOperation, resolvedPaging } from "./paged-operation";
import { operationDatasetCapture } from "./operation-dataset";
import { codeOutputDatasetSchema } from "./code-datasets";
import { childStepOutcome } from "./child-runs";
import { childDefinition } from "./child-definition";
import { workflowResource } from "./workflow-resource";
import { compileJsonSchema } from "@work-shape/catalyst-connections";
import {
  WORKFLOW_DATASET_KEY,
  asCollaborationWorkspaceId,
  WORKFLOW_FILE_KEY,
  WORKFLOW_ACTIONS,
  WORKFLOW_START_KEY_INPUT,
  isAppError,
  operationDenialError,
  workflowDatasetReferenceSchema,
  workflowStepIdempotencyKey,
  workflowStartOperationName,
  type AuthenticatedIdentity,
  type ClientInstanceId,
  type AuthenticatedUser,
  type JsonObject,
  type JsonValue,
  type NoticeSendInput,
  type OperationDraftContext,
  type OperationRun,
  type OperationRunId,
  type PlatformStores,
  type WorkflowCodeOutcome,
  type WorkflowManifest,
  type WorkflowRun,
  type WorkflowRunError,
  type WorkflowRunId,
  type WorkflowStagedCode,
  type WorkflowStep,
  type WorkflowStepRun,
  type WorkflowStepRunCall,
  type WorkflowStepRunEnd,
  type WorkflowSubjectReader,
  type WorkflowTriggerOutput
} from "@work-shape/catalyst-core";
import {
  WORKFLOW_CODE_ERRORS,
  WORKFLOW_CODE_STEP_EFFECT,
  codeFileIssue,
  codeLanguageOf,
  readCodeFile,
  codeEntry,
  type WorkflowStepFiles
} from "./code-step";
import type { WorkflowStepIndex } from "./definition";
import type { WorkflowDefinitionSource } from "./definition-source";
import {
  fileReferences,
  holdsBrokenDatasetReference,
  holdsDatasetReference,
  jsonBytes,
  namesDatasetType
} from "./json";
import {
  WORKFLOW_STEP_JOB_BACKOFF_BASE_MS,
  WORKFLOW_STEP_JOB_BACKOFF_MAX_MS,
  WORKFLOW_RUN_LIMITS
} from "./limits";
import {
  OperationStepFailure,
  callStepOperation,
  notSupportedFailure,
  type WorkflowOperationCalls
} from "./operation-step";
import { operationWaitMs, operationWaitOutcome, stillRunningError } from "./operation-wait";
import { resolveInput, resolveReference, resolveRunKey, type ReferenceScope } from "./references";
import { workflowRunActor } from "./run-identity";
import type { WorkflowRunFiles } from "./run-files";
import { WorkflowStepFailure } from "./step-failure";
import { pinnedStepOutput } from "./step-pins";
import { testRunCall } from "./test-run";
import { namedAgentRevision, namedAgentUsable } from "./named-agent";
import type { ApprovalAsk, createApprovalSteps } from "./approval-step";
import { namedUsers, subjectOf, whoMaySee } from "./step-subject";

// The work of one step, without anything of it written: the engine writes how it went and
// what follows it in one transaction of its own.

/** How the attempt of a step went, before anything of it is written. */
export type StepEnd =
  | {
      kind: "agent";
      tester?: AuthenticatedUser;
      input: JsonObject;
      principal: import("@work-shape/catalyst-core").WorkflowRunPrincipal;
      /** The files of the run the input names: the agent gets them with its task. */
      files?: string[];
      /** A step with a workspace: the task message, which names files instead of long values. */
      workspace?: { task: JsonObject };
      /** The live revision of the agent the step names (AW-3), recorded on its Agent Run. */
      agentRevisionId?: string;
    }
  | {
      kind: "notice";
      notice: NoticeSendInput;
      /** Of the users named, how many were left out: not active, or may not see its subject. */
      leftOut?: number;
    }
  /** An approval step has whom it asks and what they read. The step waits for their decision. */
  | { kind: "approval"; asked: ApprovalAsk }
  | { kind: "condition"; taken: "then" | "else" }
  | { kind: "parallel" }
  | {
      kind: "done";
      output: JsonValue;
      operationRunId?: OperationRunId;
      call?: WorkflowStepRunCall;
      /** The run whose result a `workflow` step takes: the run holds its data from here on. */
      takenFrom?: WorkflowRunId;
    }
  | {
      kind: "failed";
      error: WorkflowRunError;
      operationRunId?: OperationRunId;
      call?: WorkflowStepRunCall;
      /** The run's principal itself was refused: no loop continues past this failure. */
      systemic: boolean;
    }
  /** A loop read its list. Its items are run by step runs of their own. */
  | {
      kind: "loop";
      items: JsonValue[] | import("@work-shape/catalyst-core").WorkflowDatasetReference;
      total?: number;
    }
  | { kind: "child"; operationRunId?: OperationRunId; call?: WorkflowStepRunCall }
  /**
   * An operation step started work that ends later (`completion: async`). The step waits for
   * the Operation Run, holding no slot, at most `timeoutMs` from its start.
   */
  | {
      kind: "operation_wait";
      operationRunId: OperationRunId;
      call?: WorkflowStepRunCall;
      timeoutMs: number;
    }
  /** A code step has its script and its input. The command worker runs it in the sandbox. */
  | { kind: "code"; staged: WorkflowStagedCode };

/** What the instance has to run the scripts of code steps with. */
export interface WorkflowCodeRunner {
  /** After this long a script is stopped and its step fails. */
  timeoutSeconds: number;
}

export interface StepExecutorOptions {
  clientInstanceId: ClientInstanceId;
  stores: PlatformStores;
  operationCalls: WorkflowOperationCalls;
  /** Where a step of a published run reads whether its Workflow is still published. */
  definitions: Pick<WorkflowDefinitionSource, "read" | "draft">;
  limits: WorkflowLimitContext;
  datasets?: WorkflowDatasets;
  /** The files of runs; absent where the instance keeps no files. */
  runFiles?: WorkflowRunFiles;
  now(): Date;
  /** Where the script of a code step is read. */
  stepFiles: WorkflowStepFiles;
  approvals: ReturnType<typeof createApprovalSteps>;
  /** Who may see what a step is about. Without it such a step reaches nobody. */
  subjects?: WorkflowSubjectReader;
  /** Missing where the instance runs no sandbox: a code step then fails without waiting. */
  codeRunner?: WorkflowCodeRunner;
  /**
   * The Execution Workspaces of agent steps' threads, which an agent step with a workspace
   * reads its returned datasets from. Missing where the instance has none.
   */
  agentWorkspace?: Pick<WorkflowAgentWorkspaceFiles, "read">;
}

/** What one attempt of a step is given: its run, the run's definition and the attempt's end. */
export interface StepAttempt {
  run: WorkflowRun;
  stepRun: WorkflowStepRun;
  definition: WorkflowManifest;
  index: WorkflowStepIndex;
  signal: AbortSignal;
}

export function createStepExecutor(options: StepExecutorOptions) {
  const { clientInstanceId, stores, operationCalls, definitions, now } = options;
  const limits = options.limits.defaults ?? WORKFLOW_RUN_LIMITS;

  const textSchemasOf = stepTextSchemas(definitions, operationCalls.registry);

  /**
   * What a code step does before its script runs: its input from the steps before it, checked
   * against the schema it declares, and its script from the files of the run's revision. The
   * script is not run here: this process does not reach the sandbox.
   */
  async function stageCode(
    attempt: StepAttempt,
    step: Extract<WorkflowStep, { type: "code" }>
  ): Promise<StepEnd> {
    const { run, stepRun, index, definition } = attempt;
    const scope: ReferenceScope = {
      store: stores.workflowRuns,
      datasets: options.datasets,
      index,
      run,
      stepRun
    };
    const input = await resolveInput(scope, step.input, textSchemasOf(attempt));
    withinStepData(input, "The input of the step");
    await checkedFiles(run, input);
    await recordStepInput(stores.workflowRuns, scope, input);
    fitsSchema(
      workflowValueSchema(step.inputSchema, definition.types),
      input,
      WORKFLOW_CODE_ERRORS.inputInvalid,
      "The input does not fit the step's inputSchema"
    );
    // A dataset reaches the script as a file the command worker writes. Here the run's right
    // to each one is asked, and whether its rows fit the step's: the worker asks again.
    const writesDatasets = namesDatasetType(step.outputSchema);
    if (holdsDatasetReference(input) || writesDatasets) {
      if (!options.datasets)
        throw new WorkflowStepFailure(
          "dataset_storage_unavailable",
          "This instance has no files object store"
        );
      for (const ref of datasetReferences(input))
        await options.datasets.reader({ id: ref.$dataset, runId: run.id, reference: ref });
      await checkDatasetValues(input, step.inputSchema, definition, run.id, options.datasets);
    }
    if (!options.codeRunner) {
      throw new WorkflowStepFailure(
        WORKFLOW_CODE_ERRORS.runnerUnavailable,
        "This instance runs no sandbox, so it runs no code step: Execution Workspaces are off or have no sandbox"
      );
    }
    const entry = codeEntry(step);
    const file = codeFileIssue(entry);
    if (file) throw new WorkflowStepFailure(WORKFLOW_CODE_ERRORS.fileInvalid, file);
    const read = await readCodeFile(
      options.stepFiles,
      { workflow: run.workflow, revisionId: run.definitionRevisionId },
      entry,
      step.file !== undefined
    );
    if ("code" in read) throw new WorkflowStepFailure(read.code, read.message);
    return {
      kind: "code",
      staged: {
        language: codeLanguageOf(entry)?.language ?? "",
        file: entry,
        tree: read.tree,
        ...(step.file === undefined ? {} : { legacyIo: true as const, source: read.source }),
        input,
        timeoutSeconds: options.codeRunner.timeoutSeconds,
        ...(writesDatasets
          ? {
              datasets: {
                outputSchema: codeOutputDatasetSchema(step.outputSchema, definition.types),
                ...(definition.limits?.datasetBytes === undefined
                  ? {}
                  : { maxBytes: definition.limits.datasetBytes })
              }
            }
          : {})
      }
    };
  }

  /**
   * How a code step ends once its script has: with the result where it fits the schema the
   * step declares and the size every step output may have, and failed otherwise.
   */
  async function finishCode(attempt: StepAttempt, outcome: WorkflowCodeOutcome): Promise<StepEnd> {
    const step = attempt.index.get(attempt.stepRun.stepId)?.step;
    const call: WorkflowStepRunCall = { effect: WORKFLOW_CODE_STEP_EFFECT };
    if (outcome.kind === "failed") {
      return { kind: "failed", error: outcome.error, systemic: false, call };
    }
    try {
      withinStepData(outcome.value, "The result of the script");
      if (step?.type === "code") {
        fitsSchema(
          workflowValueSchema(step.outputSchema, attempt.definition.types),
          outcome.value,
          WORKFLOW_CODE_ERRORS.outputInvalid,
          "The result does not fit the step's outputSchema"
        );
      }
      // The worker put in each dataset it stored for this step run, and no other.
      for (const ref of datasetReferences(outcome.value)) {
        const row = await stores.workflowRunDatasets.get({ clientInstanceId, id: ref.$dataset });
        if (row?.stepRunId !== attempt.stepRun.id || row.runId !== attempt.run.id)
          throw new WorkflowStepFailure(
            WORKFLOW_CODE_ERRORS.outputInvalid,
            "The result names a dataset this step did not write"
          );
      }
    } catch (error) {
      if (isAppError(error) && error.code === "FORBIDDEN")
        return {
          kind: "failed",
          error: { code: "FORBIDDEN", message: "This run cannot read the dataset" },
          systemic: false
        };
      if (!(error instanceof WorkflowStepFailure)) throw error;
      return { kind: "failed", error: error.toRunError(), systemic: false, call };
    }
    return { kind: "done", output: outcome.value, call };
  }

  /**
   * The output of an agent step with a workspace once its run ended: each dataset the answer
   * names by the path of a file in the thread's workspace, stored as the step's own.
   */
  async function agentOutputDatasets(
    attempt: StepAttempt,
    step: Extract<WorkflowStep, { type: "agent" }>,
    value: JsonValue
  ): Promise<JsonValue> {
    if (!namesDatasetType(step.outputSchema)) return value;
    const { datasets, agentWorkspace } = options;
    const child = await stores.childAgentRuns.readWorkflowAgentRun({
      clientInstanceId,
      stepRunId: attempt.stepRun.id
    });
    if (!datasets || !agentWorkspace || !child)
      throw new WorkflowStepFailure(
        "dataset_storage_unavailable",
        "This instance keeps no datasets or no workspaces"
      );
    const maxBytes = attempt.definition.limits?.datasetBytes;
    return storeAgentOutputDatasets({
      value,
      outputSchema: step.outputSchema,
      types: attempt.definition.types,
      rowBytes: datasets.limits.rowBytes,
      read: (path) => agentWorkspace.read({ conversationId: child.conversationId, path }),
      store: (dataset) =>
        datasets.write({
          run: attempt.run,
          stepRun: attempt.stepRun,
          ...dataset,
          ...(maxBytes === undefined ? {} : { maxBytes }),
          signal: attempt.signal
        })
    });
  }

  /** The files of the run a value names, each checked to be the run's own. */
  async function checkedFiles(run: WorkflowRun, value: JsonValue) {
    const references = fileReferences(value) ?? [];
    if (references.length === 0) return references;
    if (!options.runFiles)
      throw new WorkflowStepFailure("file_storage_unavailable", "This instance keeps no files");
    await options.runFiles.check(run, references);
    return references;
  }

  function withinStepData(value: JsonValue, what: string): void {
    if (jsonBytes(value) > limits.stepDataMaxBytes) {
      throw new WorkflowStepFailure(
        "step_data_too_large",
        `${what} is larger than ${limits.stepDataMaxBytes} bytes`
      );
    }
    if (holdsBrokenDatasetReference(value)) {
      throw new WorkflowStepFailure(
        "dataset_reference_invalid",
        `${what} holds '${WORKFLOW_DATASET_KEY}' on a value that is no reference to a dataset`
      );
    }
    if (fileReferences(value) === undefined) {
      throw new WorkflowStepFailure(
        "file_reference_invalid",
        `${what} holds '${WORKFLOW_FILE_KEY}' on a value that is no reference to a file`
      );
    }
  }

  /**
   * Who an operation step calls as. A run of the published revision acts as its principal; a
   * test run of a draft acts as the person testing, bounded by the principal. A run goes on
   * after its Workflow is deleted, and its calls then say so: the publish confirms none.
   */
  async function callerOf(
    run: WorkflowRun,
    stepRun: WorkflowStepRun,
    definition: WorkflowManifest
  ): Promise<{
    actor: AuthenticatedIdentity;
    draft?: OperationDraftContext;
    workflowDeleted?: true;
  }> {
    if (run.mode === "test")
      return testRunCall(stores, run, stepRun, definition, operationCalls.registry);
    const actor = await workflowRunActor(stores.apiAccess, run);
    if (!actor) {
      throw new WorkflowStepFailure(
        "principal_inactive",
        "The service principal the run acts as no longer exists or is disabled",
        { systemic: true }
      );
    }
    return { actor, ...((await workflowDeleted(run)) ? { workflowDeleted: true as const } : {}) };
  }

  /** Whether the Workflow of a run of what is published is published no more. */
  async function workflowDeleted(run: WorkflowRun): Promise<boolean> {
    try {
      return (await definitions.read(run.workflow)) === undefined;
    } catch (error) {
      // A published revision this engine refuses to run is published all the same.
      if (isAppError(error)) return false;
      throw error;
    }
  }

  /** Does the work of one step and writes nothing of it but the id of its Operation Run. */
  async function execute(attempt: StepAttempt): Promise<StepEnd> {
    const { run, stepRun, index, signal } = attempt;
    const step = index.get(stepRun.stepId)?.step;
    const scope: ReferenceScope = {
      store: stores.workflowRuns,
      index,
      run,
      stepRun,
      datasets: options.datasets
    };
    try {
      // A step of a test run its starter pinned ends with the output of the run it was pinned
      // on, and calls, asks a model and runs a script for nothing (EW-10).
      const pinned = await pinnedStepOutput(stores, run, stepRun);
      if (pinned !== undefined) return { kind: "done", output: pinned.value };
      switch (step?.type) {
        case "trigger": {
          // A definition another release stored may name a trigger no engine fires yet.
          const input = await stores.workflowRuns.readRunInput({ clientInstanceId, id: run.id });
          const output: WorkflowTriggerOutput = {
            input: input ?? {},
            startedAt: run.startedAt ?? run.createdAt,
            trigger: run.trigger,
            // The due time of the schedule that started the run, and of no other run.
            scheduledFor: run.scheduledFor ?? null,
            // The platform event that started the run: ids, names and counts.
            event: run.triggerEvent ?? null
          };
          return { kind: "done", output: { ...output } };
        }
        case "workflow": {
          const ended = await childStepOutcome(stores, run, stepRun);
          if (stepRun.status === "waiting" && ended) return ended;
          const input = await resolveInput(scope, step.input, textSchemasOf(attempt));
          withinStepData(input, "The child input");
          await checkedFiles(run, input);
          const caller = await callerOf(run, stepRun, attempt.definition);
          const asset = await stores.configAssets.getConfigAsset({
            clientInstanceId,
            kind: "workflow",
            name: step.workflow
          });
          const child = await childDefinition({
            definitions,
            published: await definitions.read(step.workflow),
            mode: run.mode,
            actor: caller.actor,
            resource: workflowResource(step.workflow, asset),
            mayWrite: async (actor, resource) =>
              (
                await operationCalls.deps.authorizer.forActor(actor, {
                  workspaceId: resource.workspaceId ?? null
                })
              ).authorize(WORKFLOW_ACTIONS.write, resource).allowed
          });
          if (child && options.datasets)
            await checkDatasetValues(
              input,
              child.manifest.inputs,
              child.manifest,
              run.id,
              options.datasets
            );
          if (options.datasets)
            for (const ref of datasetReferences(input))
              await options.datasets.reader({ id: ref.$dataset, runId: run.id, reference: ref });
          // The key goes beside the child's inputs, as the start operation takes it.
          if (step.key !== undefined) {
            input[WORKFLOW_START_KEY_INPUT] = await resolveRunKey(scope, step.key);
          }
          await recordStepInput(stores.workflowRuns, scope, input);
          const { operationRunId, call } = await callStepOperation({
            calls: operationCalls,
            run,
            stepRun,
            operation: workflowStartOperationName(step.workflow),
            input,
            ...caller,
            signal,
            wait: {
              waitMs: limits.operationOutcomeWaitMs,
              pollMs: WORKFLOW_STEP_JOB_BACKOFF_BASE_MS,
              maxPollMs: WORKFLOW_STEP_JOB_BACKOFF_MAX_MS,
              now
            },
            noteOperationRun: (operationRunId) =>
              stores.workflowRuns.noteStepRunOperation({
                clientInstanceId,
                id: stepRun.id,
                operationRunId
              })
          });
          return {
            kind: "child",
            ...(operationRunId ? { operationRunId } : {}),
            ...(call ? { call } : {})
          };
        }
        case "operation": {
          const input = await resolveInput(scope, step.input, textSchemasOf(attempt));
          withinStepData(input, "The input of the step");
          await checkedFiles(run, input);
          await recordStepInput(stores.workflowRuns, scope, input);
          if (options.datasets)
            for (const ref of datasetReferences(input))
              await options.datasets.reader({ id: ref.$dataset, runId: run.id, reference: ref });
          const caller = await callerOf(run, stepRun, attempt.definition);
          const captureOutput =
            !step.paginate && step.dataset && options.datasets
              ? await operationDatasetCapture({
                  datasets: options.datasets,
                  registry: operationCalls.registry,
                  operation: step.operation,
                  at: step.dataset.at,
                  run,
                  stepRun,
                  manifest: attempt.definition,
                  signal
                })
              : undefined;
          if (step.dataset && !options.datasets)
            throw new WorkflowStepFailure(
              "dataset_storage_unavailable",
              "This instance has no files object store"
            );
          const descriptor = step.paginate
            ? await operationCalls.registry.resolve(step.operation)
            : undefined;
          if (
            step.paginate &&
            (!descriptor?.paging ||
              descriptor.effect !== "reading" ||
              descriptor.streams ||
              !step.dataset)
          )
            throw new WorkflowStepFailure(
              "paging_invalid",
              "paginate needs a reading operation with paging and dataset.at"
            );
          const paging =
            step.paginate && descriptor && options.datasets
              ? await pagedOperation({
                  datasets: options.datasets,
                  operationRuns: operationCalls.deps.runs,
                  pagedStepMinutes: options.limits.ceilings.pagedStepMinutes,
                  paging: resolvedPaging(descriptor.paging, step.paginate),
                  progressTimeoutMs: descriptor.timeoutMs ?? WORKFLOW_STEP_JOB_BACKOFF_MAX_MS,
                  step,
                  outputSchema: jsonObjectSchema.parse(descriptor.outputJsonSchema ?? {}),
                  run,
                  stepRun,
                  manifest: attempt.definition,
                  args: input,
                  signal,
                  now,
                  noteOperationRun: (operationRunId) =>
                    stores.workflowRuns.noteStepRunOperation({
                      clientInstanceId,
                      id: stepRun.id,
                      operationRunId
                    })
                })
              : undefined;
          const result = await callStepOperation({
            ...(paging ? { paging } : {}),
            ...(captureOutput ? { captureOutput } : {}),
            calls: operationCalls,
            run,
            stepRun,
            operation: step.operation,
            moduleWorkspace: async () => {
              const asset = await stores.configAssets.getConfigAsset({
                clientInstanceId,
                kind: "workflow",
                name: run.workflow
              });
              return asset?.status === "active" && asset.scope.kind === "workspace"
                ? asCollaborationWorkspaceId(asset.scope.workspaceId)
                : undefined;
            },
            input,
            ...caller,
            signal,
            wait: {
              waitMs: limits.operationOutcomeWaitMs,
              // The backoff of the step's job, and at least four looks within the wait.
              pollMs: Math.min(
                WORKFLOW_STEP_JOB_BACKOFF_BASE_MS,
                Math.ceil(limits.operationOutcomeWaitMs / 4)
              ),
              maxPollMs: WORKFLOW_STEP_JOB_BACKOFF_MAX_MS,
              now
            },
            noteOperationRun: (operationRunId) =>
              stores.workflowRuns.noteStepRunOperation({
                clientInstanceId,
                id: stepRun.id,
                operationRunId
              })
          });
          if ("waitFor" in result) {
            return {
              kind: "operation_wait",
              operationRunId: result.waitFor,
              ...(result.call ? { call: result.call } : {}),
              timeoutMs: operationWaitMs(step.timeout)
            };
          }
          const { output, ...trace } = result;
          try {
            withinStepData(output, "The output of the step");
          } catch (error) {
            if (!(error instanceof WorkflowStepFailure)) throw error;
            throw new OperationStepFailure(error.code, error.message, trace);
          }
          return { kind: "done", ...result };
        }
        case "notify": {
          const mapped = await resolveInput(scope, { title: step.title, text: step.text });
          withinStepData(mapped, "The notice");
          await recordStepInput(stores.workflowRuns, scope, mapped);
          if (typeof mapped.title !== "string" || typeof mapped.text !== "string") {
            throw new WorkflowStepFailure(
              "notice_invalid",
              "A notice title and text must be strings"
            );
          }
          const { actor } = await callerOf(run, stepRun, attempt.definition);
          const named = step.to.users && (await namedUsers(scope, step.to.users, "notice_invalid"));
          if (run.mode === "test") {
            return {
              kind: "done",
              call: { effect: "changing", target: "dry_run" },
              output: {
                wouldHaveDone: {
                  operation: "notify",
                  input: {
                    to: {
                      ...(named ? { users: named } : {}),
                      ...(step.to.workspaces ? { workspaces: [...step.to.workspaces] } : {})
                    },
                    title: mapped.title,
                    text: mapped.text,
                    channels: [...step.channels]
                  }
                }
              }
            };
          }
          // Only who may see now what the notice is about hears of it.
          const reached =
            named?.length && step.about
              ? await whoMaySee(
                  { configAssets: stores.configAssets, subjects: options.subjects },
                  run,
                  await subjectOf(scope, step.about, "notice_invalid"),
                  named
                )
              : undefined;
          const users = reached ? named?.filter((id) => reached.has(id)) : named;
          if (users?.length === 0 && !step.to.workspaces?.length)
            throw new WorkflowStepFailure(
              "notice_nobody_to_tell",
              "The step names nobody, or only people who are not active or may not see what the notice is about"
            );
          return {
            kind: "notice",
            ...(reached ? { leftOut: (named?.length ?? 0) - reached.size } : {}),
            notice: {
              from: actor,
              to: {
                ...(users ? { users } : {}),
                ...(step.to.workspaces ? { workspaces: step.to.workspaces } : {})
              },
              title: mapped.title,
              text: mapped.text,
              channels: step.channels,
              link:
                step.link?.kind === "app"
                  ? step.link
                  : { kind: "workflow_run", workflowId: run.workflow, runId: run.id }
            }
          };
        }
        case "approval": {
          // A run whose principal is gone asks nobody, and a test run needs its tester.
          await callerOf(run, stepRun, attempt.definition);
          return {
            kind: "approval",
            asked: await options.approvals.ask(scope, step, attempt.definition.name)
          };
        }
        case "parallel":
          return { kind: "parallel" };
        case "condition": {
          const saved = await checkpointFrame(stores, run, stepRun);
          if (saved?.taken) return { kind: "condition", taken: saved.taken };
          const actual = await resolveReference(scope, step.when.ref);
          await recordStepInput(stores.workflowRuns, scope, { actual });
          return { kind: "condition", taken: conditionHolds(actual, step.when) ? "then" : "else" };
        }
        case "loop": {
          if (step.collect !== undefined) throw notSupportedFailure("'collect' on a loop");
          const checkpoint = await checkpointFrame(stores, run, stepRun);
          const items = checkpoint?.items ?? (await resolveReference(scope, step.items));
          // Allocate the checkpoint before the settling transaction. If writing its parts
          // is interrupted later, cleanup still owns the prefix even if that end rolls back.
          if (step.onItemFailure === "continue" && options.datasets) {
            async function* empty(): AsyncIterable<unknown> {}
            await options.datasets.write({
              run,
              stepRun,
              field: "failures",
              rowSchema: loopFailureRowSchema,
              rows: empty(),
              signal
            });
          }
          if (workflowDatasetReferenceSchema.safeParse(items).success) {
            const dataset = workflowDatasetReferenceSchema.parse(items);
            if (!options.datasets)
              throw new WorkflowStepFailure(
                "dataset_storage_unavailable",
                "This instance has no files object store"
              );
            await options.datasets.reader({
              id: dataset.$dataset,
              runId: run.id,
              reference: dataset
            });
            const record = await options.datasets.metadata(dataset.$dataset);
            const canonical = dataset.offset === undefined ? datasetReference(record) : dataset;
            const total = Math.ceil(canonical.rowCount / (step.batch ?? 1));
            // The run's own bound, as for a list: its Workflow's `limits.loopItems`.
            if (!step.continueAsNew && total > attempt.run.limits.loopItems)
              throw new WorkflowStepFailure(
                "loop_too_long",
                `A loop runs over at most ${attempt.run.limits.loopItems} items`
              );
            return { kind: "loop", items: canonical, total };
          }
          if (step.batch !== undefined)
            throw new WorkflowStepFailure(
              "batch_requires_dataset",
              "batch on a loop needs a dataset"
            );
          if (!Array.isArray(items)) {
            throw new WorkflowStepFailure("loop_items_not_a_list", "A loop runs over a list");
          }
          // The run's own bound: its Workflow's `limits.loopItems`, or the default.
          const loopItems = attempt.run.limits.loopItems;
          if (!step.continueAsNew && items.length > loopItems) {
            throw new WorkflowStepFailure(
              "loop_too_long",
              `A loop runs over at most ${loopItems} items`
            );
          }
          withinStepData(items, "The list of the loop");
          return { kind: "loop", items };
        }
        case "agent": {
          const workspace = step.workspace === true;
          const ended = await agentStepOutcome(stores, run, stepRun);
          if (ended) {
            if (ended.kind !== "done") return ended;
            const output = workspace
              ? await agentOutputDatasets(attempt, step, ended.output)
              : ended.output;
            withinStepData(output, "The agent output");
            return { kind: "done", output };
          }
          const input = await resolveInput(scope, step.input, textSchemasOf(attempt));
          withinStepData(input, "The input of the agent step");
          await recordStepInput(stores.workflowRuns, scope, input);
          if (holdsDatasetReference(input) && !workspace)
            throw new WorkflowStepFailure(
              "not_supported_yet",
              "Agent steps do not receive datasets yet"
            );
          if (workspace) {
            // Its commands run in the sandbox a code step's script runs in.
            if (!options.codeRunner || !options.agentWorkspace)
              throw new WorkflowStepFailure(
                "runner_unavailable",
                "This instance gives an agent step no workspace: Execution Workspaces are off, have no sandbox, or its workspace tools are not enabled"
              );
            if (holdsDatasetReference(input) || namesDatasetType(step.outputSchema)) {
              if (!options.datasets)
                throw new WorkflowStepFailure(
                  "dataset_storage_unavailable",
                  "This instance has no files object store"
                );
              for (const ref of datasetReferences(input))
                await options.datasets.reader({ id: ref.$dataset, runId: run.id, reference: ref });
              await checkDatasetValues(
                input,
                step.inputSchema,
                attempt.definition,
                run.id,
                options.datasets
              );
            }
          }
          // The files the input names are the run's own: the agent reads them as attachments.
          const files = await checkedFiles(run, input);
          fitsSchema(
            step.inputSchema,
            input,
            "input_invalid",
            "The input does not fit the agent step"
          );
          // A test run's agent acts as its tester, bounded by the principal the test run names,
          // a Workflow-owned account among them; a published run's acts as its principal.
          const call =
            run.mode === "test"
              ? await testRunCall(stores, run, stepRun, attempt.definition, operationCalls.registry)
              : undefined;
          const actor = call ? call.draft.boundBy : await workflowRunActor(stores.apiAccess, run);
          if (!actor || !("workflowRunId" in actor))
            throw new WorkflowStepFailure(
              "run_as_disabled",
              "The Workflow principal is unavailable",
              { systemic: true }
            );
          // The agent the step names runs as it is live now, for this step to its end (AW-3).
          const named =
            step.agent === undefined
              ? undefined
              : await namedAgentRevision(stores, {
                  clientInstanceId: run.clientInstanceId,
                  agent: step.agent,
                  workflow: run.workflow
                });
          if (named && "refused" in named)
            throw new WorkflowStepFailure(
              named.refused,
              `The agent '${step.agent ?? ""}' the step names is not available to this Workflow`
            );
          // The account the step acts as, and a test's tester too, may use the agent now.
          if (named)
            for (const identity of call ? [actor, call.actor] : [actor]) {
              const access = await operationCalls.deps.authorizer.forActor(identity, {
                workspaceId:
                  named.asset.scope.kind === "workspace" ? named.asset.scope.workspaceId : null
              });
              if (
                !(await namedAgentUsable(stores.configAssets, {
                  clientInstanceId: run.clientInstanceId,
                  asset: named.asset,
                  access
                }))
              )
                throw new WorkflowStepFailure(
                  "forbidden",
                  `The account of the run may not use the agent '${named.asset.name}'`,
                  { action: "agent.use", systemic: true }
                );
            }
          return {
            kind: "agent",
            input,
            principal: actor,
            ...(named ? { agentRevisionId: named.revisionId } : {}),
            ...(call ? { tester: call.actor } : {}),
            ...(files.length > 0 ? { files: files.map((file) => file.$file) } : {}),
            ...(workspace ? { workspace: { task: agentWorkspaceInput(input).task } } : {})
          };
        }
        case "code":
          return await stageCode(attempt, step);
        case "output": {
          const output = await resolveInput(scope, step.input, textSchemasOf(attempt));
          withinStepData(output, "The result of the run");
          await checkedFiles(run, output);
          await recordStepInput(stores.workflowRuns, scope, output);
          const schema = compileJsonSchema(
            workflowValueSchema(attempt.definition.outputs, attempt.definition.types)
          );
          const [issue] = schema.ok ? schema.validate(output) : [];
          if (!schema.ok || issue) {
            throw new WorkflowStepFailure(
              "output_invalid",
              issue
                ? `The result does not fit the Workflow's outputs${valuePosition(output, issue.path)}: ${issue.message}`
                : "The Workflow's outputs are a schema that cannot be checked"
            );
          }
          if (options.datasets) {
            for (const ref of datasetReferences(output))
              await options.datasets.reader({ id: ref.$dataset, runId: run.id, reference: ref });
            await checkDatasetValues(
              output,
              attempt.definition.outputs,
              attempt.definition,
              run.id,
              options.datasets
            );
          }
          return { kind: "done", output };
        }
        default:
          // A reserved block, a step type of a later release, or a step the run's definition
          // does not hold: the step fails with the contract's refusal, and so does its run.
          throw notSupportedFailure(
            `the step '${stepRun.stepId}' of the type '${stepRun.stepType}'`
          );
      }
    } catch (error) {
      if (!(error instanceof WorkflowStepFailure)) throw error;
      return {
        kind: "failed",
        error: error.toRunError(),
        systemic: error.systemic,
        ...(error instanceof OperationStepFailure ? error.trace : {})
      };
    }
  }

  /**
   * What is known of the call of an operation step whose attempt nobody ended, read from the
   * Operation Run under the step run's key. A cancel or a limit ended the run while the
   * step's worker was gone; the step run then says what its call did and not that nothing
   * happened. Answers nothing where no call was recorded.
   */
  async function knownCallEnd(
    tx: PlatformStores,
    run: WorkflowRun,
    stepRun: WorkflowStepRun,
    finishedAt: string
  ): Promise<WorkflowStepRunEnd | undefined> {
    if (stepRun.stepType !== "operation") return undefined;
    const first = await tx.operationRuns.findByIdempotencyKey({
      clientInstanceId,
      // A step of a test run called as the person who started it.
      actor:
        run.mode === "test"
          ? { kind: run.startedBy.kind, id: run.startedBy.id }
          : { kind: "service_principal", id: run.principal.id },
      idempotencyKey: workflowStepIdempotencyKey(stepRun.id)
    });
    if (!first) return undefined;
    const kept = {
      finishedAt,
      operationRunId: first.id,
      call: { effect: first.effect, target: first.target }
    };
    switch (first.status) {
      case "done":
        return { ...kept, status: "done", ...(first.output ? { output: first.output.value } : {}) };
      case "denied": {
        const refusal = first.denial ? operationDenialError(first.denial) : undefined;
        return {
          ...kept,
          status: "failed",
          error: {
            code: refusal?.code ?? "FORBIDDEN",
            message: refusal?.message ?? `The call of '${first.operation}' was refused`
          }
        };
      }
      case "failed":
        return {
          ...kept,
          status: "failed",
          error: {
            code: first.error?.code ?? "operation_failed",
            message: `The operation '${first.operation}' failed`
          }
        };
      default:
        // Still without an outcome: the step run names the call, and its end is not known.
        return { ...kept, status: "cancelled" };
    }
  }

  /**
   * How an operation step that waited ends: from the Operation Run it waited for once that run
   * has ended, or at its `timeout` while the operation goes on.
   */
  async function finishOperation(waited: OperationRun, timedOut: boolean): Promise<StepEnd> {
    const definition = await operationCalls.registry.resolve(waited.operation);
    const kept = { operationRunId: waited.id };
    const outcome = timedOut ? undefined : await operationWaitOutcome(waited, definition);
    if (!outcome) {
      return {
        kind: "failed",
        error: stillRunningError(waited.operation, definition),
        systemic: false,
        ...kept
      };
    }
    if (outcome.kind === "failed") {
      return { kind: "failed", error: outcome.error, systemic: false, ...kept };
    }
    try {
      withinStepData(outcome.output, "The output of the step");
    } catch (error) {
      if (!(error instanceof WorkflowStepFailure)) throw error;
      return { kind: "failed", error: error.toRunError(), systemic: false, ...kept };
    }
    return { kind: "done", output: outcome.output, ...kept };
  }

  return { execute, finishCode, finishOperation, knownCallEnd };
}
