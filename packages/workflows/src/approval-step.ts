import {
  WORKFLOW_APPROVAL_ERRORS,
  WORKFLOW_APPROVAL_EXPIRES_AFTER_MS,
  WORKFLOW_APPROVAL_INPUT_MAX_LENGTH,
  WORKFLOW_APPROVAL_TEXT_MAX_LENGTH,
  WORKFLOW_ASSET_KIND,
  WORKFLOW_STEP_APPROVAL_KIND,
  approvalTimeoutKey,
  approvalWakeKey,
  asUserId,
  isPlatformAction,
  moduleRightCatalog,
  type ApprovalRequest,
  type ClientInstanceId,
  type JsonValue,
  type ModuleSnapshot,
  type PlatformStores,
  type WorkflowApprovalOutput,
  type WorkflowApprovalPayload,
  type WorkflowApprovalRight,
  type WorkflowRun,
  type WorkflowRunError,
  type WorkflowStep,
  type WorkflowStepRun
} from "@work-shape/catalyst-core";
import { fileReferences, holdsDatasetReference } from "./json";
import { resolveInput, resolveReference, type ReferenceScope } from "./references";
import { principalActor } from "./run-identity";
import { WorkflowStepFailure } from "./step-failure";
import { recordStepInput } from "./step-input";
import { stepJobConcurrency, workflowStepJobKind } from "./step-job";
import { subjectOf, userIdsIn, whoMaySee, type StepPeopleOptions } from "./step-subject";

// The `approval` step (EW-4). It files an Approval Request of the kind `workflow_step` and
// waits, holding no job: the decision queues the step's job in its own transaction
// (`wakeStepWaitingForApproval` in the store), and one timer job ends the wait after 7 days.
// The request is what the step ends from, so a decision counts once however often a worker or
// the API restarts in between.

type ApprovalStep = Extract<WorkflowStep, { type: "approval" }>;

/** The request a step asks for: its payload, and the one person it goes to where one decides. */
export interface ApprovalAsk {
  payload: WorkflowApprovalPayload;
  addresseeUserId?: string;
}

/** How a decided or ended request ends its step. */
type ApprovalStepEnd =
  | { kind: "done"; output: JsonValue }
  | { kind: "failed"; error: WorkflowRunError; systemic: false };

export interface ApprovalStepOptions extends StepPeopleOptions {
  clientInstanceId: ClientInstanceId;
  /** The modules of the instance, read when a step names a right one of them declares. */
  modules(): ModuleSnapshot | undefined;
  now(): Date;
}

/** Says of the person neither who they are nor which of the three it is. */
const NOBODY_TO_ASK =
  "The step names nobody, or a person who is not active or may not see what it is about";

function refuse(code: keyof typeof WORKFLOW_APPROVAL_ERRORS, message: string): never {
  throw new WorkflowStepFailure(WORKFLOW_APPROVAL_ERRORS[code], message);
}

/** A value of the step's `input` in words: a text as it is, a record or a list as JSON. */
function shown(value: JsonValue): string {
  if (value === null) return "";
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}

export function createApprovalSteps(options: ApprovalStepOptions) {
  const { clientInstanceId, configAssets, now } = options;

  /** The right a step names, as its request asks it, once the asset or module it is on is known. */
  async function rightOf(
    to: Extract<ApprovalStep["to"], { right: string }>,
    workflow: { name: string; id?: string; workspaceId?: string }
  ): Promise<WorkflowApprovalRight> {
    const base = {
      right: to.right,
      module: null,
      kind: null,
      name: null,
      assetId: null,
      workspaceId: null
    };
    if (to.module !== undefined) {
      const modules = options.modules();
      const declared =
        modules &&
        moduleRightCatalog(modules).find(
          (entry) => entry.module === to.module && entry.right === to.right
        );
      if (!declared)
        refuse("rightUnknown", `The module '${to.module}' declares no right '${to.right}' here`);
      if (declared.scope === "instance") return { ...base, module: to.module };
      if (workflow.workspaceId === undefined)
        refuse(
          "rightUnknown",
          `The right '${to.right}' of the module '${to.module}' is held in a workspace, and the Workflow belongs to none`
        );
      return { ...base, module: to.module, workspaceId: workflow.workspaceId };
    }
    if (!isPlatformAction(to.right)) refuse("rightUnknown", `There is no right '${to.right}'`);
    const kind = to.right.slice(0, to.right.indexOf("."));
    if (to.on === undefined && kind !== WORKFLOW_ASSET_KIND) return base;
    if (to.on === undefined || (kind === WORKFLOW_ASSET_KIND && to.on === workflow.name))
      return {
        ...base,
        kind,
        name: workflow.name,
        assetId: workflow.id ?? null,
        workspaceId: workflow.workspaceId ?? null
      };
    const asset = await configAssets.getConfigAsset({ clientInstanceId, kind, name: to.on });
    if (asset?.status !== "active")
      refuse("rightUnknown", `There is no '${to.on}' the right '${to.right}' could be asked on`);
    return {
      ...base,
      kind,
      name: asset.name,
      assetId: asset.id,
      workspaceId: asset.scope.kind === "workspace" ? asset.scope.workspaceId : null
    };
  }

  /**
   * Whom the step asks and what they read, with nothing written yet. A test run asks the person
   * testing, whoever `to` names. One person is asked only where they are active and may see what
   * the step is about; the failure says neither who nor what.
   */
  async function ask(
    scope: ReferenceScope,
    step: ApprovalStep,
    title: string
  ): Promise<ApprovalAsk> {
    const { run, stepRun } = scope;
    const mapped = await resolveInput(scope, { text: step.text });
    const input = await resolveInput(scope, step.input ?? {});
    if (typeof mapped.text !== "string" || mapped.text.trim() === "")
      refuse("invalid", "The text of an approval is a text that is not empty");
    if ([...mapped.text].length > WORKFLOW_APPROVAL_TEXT_MAX_LENGTH)
      refuse(
        "invalid",
        `The text of an approval has at most ${WORKFLOW_APPROVAL_TEXT_MAX_LENGTH} characters`
      );
    if (holdsDatasetReference(input) || fileReferences(input)?.length !== 0)
      refuse("invalid", "The input of an approval holds a dataset or a file, which it cannot show");
    const inputs = Object.entries(input).map(([key, value]) => ({ key, value: shown(value) }));
    // Never cut: whoever decides on part of it would not know that a part is missing.
    if (
      inputs.reduce((sum, { value }) => sum + value.length, 0) > WORKFLOW_APPROVAL_INPUT_MAX_LENGTH
    )
      refuse(
        "invalid",
        `The input of an approval has at most ${WORKFLOW_APPROVAL_INPUT_MAX_LENGTH} characters in all`
      );
    await recordStepInput(scope.store, scope, { text: mapped.text, ...input });
    const asset = await configAssets.getConfigAsset({
      clientInstanceId,
      kind: WORKFLOW_ASSET_KIND,
      name: run.workflow
    });
    const workspaceId = asset?.scope.kind === "workspace" ? asset.scope.workspaceId : undefined;
    const payload: WorkflowApprovalPayload = {
      workflowRunId: run.id,
      stepRunId: stepRun.id,
      workflow: { id: run.workflow, title },
      step: { key: stepRun.stepId, title: step.name },
      ...(workspaceId === undefined ? {} : { workspaceId }),
      instruction: mapped.text,
      inputs
    };
    if (run.mode === "test") return { payload, addresseeUserId: run.startedBy.id };
    if (step.to.user === undefined) {
      const subject = await rightOf(step.to, {
        name: run.workflow,
        ...(asset ? { id: asset.id } : {}),
        ...(workspaceId === undefined ? {} : { workspaceId })
      });
      return { payload: { ...payload, subject } };
    }
    const { user } = step.to;
    const named = user.ref ? await resolveReference(scope, user.ref) : (user.value ?? null);
    const ids = userIdsIn(named, WORKFLOW_APPROVAL_ERRORS.invalid);
    if (ids.length > 1) refuse("invalid", "An approval asks one person, not a list of them");
    const [userId] = ids;
    if (userId === undefined) refuse("nobodyToAsk", NOBODY_TO_ASK);
    if (step.about === undefined) return { payload, addresseeUserId: userId };
    const about = await subjectOf(scope, step.about, WORKFLOW_APPROVAL_ERRORS.invalid);
    if (!(await whoMaySee(options, run, about, ids)).has(userId))
      refuse("nobodyToAsk", NOBODY_TO_ASK);
    // Kept with the request: it is asked again whenever they open or decide it.
    return { payload: { ...payload, about }, addresseeUserId: userId };
  }

  /**
   * Files the request and lets the step wait for it, in the transaction that settles the
   * attempt: whoever can decide it finds a step that waits. Answers why where nothing was filed.
   */
  async function file(
    tx: PlatformStores,
    run: WorkflowRun,
    stepRun: WorkflowStepRun,
    asked: ApprovalAsk
  ): Promise<WorkflowRunError | undefined> {
    const { payload, addresseeUserId } = asked;
    const addressee =
      addresseeUserId === undefined
        ? undefined
        : await tx.users.getUser({ clientInstanceId, userId: asUserId(addresseeUserId) });
    if (addresseeUserId !== undefined && addressee?.status !== "active")
      return { code: WORKFLOW_APPROVAL_ERRORS.nobodyToAsk, message: NOBODY_TO_ASK };
    const request = await tx.approvals.createApprovalRequest({
      clientInstanceId,
      kind: WORKFLOW_STEP_APPROVAL_KIND,
      summary: payload.step.title,
      payload: { ...payload },
      requestedBy: { id: run.principal.id, displayLabel: run.principal.displayLabel },
      ...(addressee ? { addresseeUserId: addressee.id } : {})
    });
    await tx.audit
      .recorder({
        clientInstanceId,
        recordedActor: principalActor(run),
        correlationId: run.correlationId
      })
      .record("approval_request.created", {
        payload: { requestId: request.id, kind: request.kind, status: request.status }
      });
    await tx.workflowRuns.markApprovalWaiting({
      clientInstanceId,
      id: stepRun.id,
      approvalRequestId: request.id
    });
    await tx.jobs.enqueue(
      workflowStepJobKind,
      { stepRunId: stepRun.id },
      {
        clientInstanceId,
        subject: stepRun.id,
        dedupeKey: approvalTimeoutKey(stepRun.id),
        runAfter: new Date(waitsUntil(stepRun)),
        ...stepJobConcurrency(run),
        correlationId: run.correlationId
      }
    );
    return undefined;
  }

  const waitsUntil = (stepRun: WorkflowStepRun): number =>
    Date.parse(stepRun.startedAt ?? stepRun.createdAt) + WORKFLOW_APPROVAL_EXPIRES_AFTER_MS;

  /**
   * How a step that waits ends: from the decision, or past its time, when its request is ended
   * here. A decision being written in that moment is waited for and counts. Nothing while the
   * step has more time: a job that comes early leaves the step waiting.
   */
  async function outcome(
    tx: PlatformStores,
    stepRun: WorkflowStepRun
  ): Promise<ApprovalStepEnd | undefined> {
    const requestId = stepRun.approvalRequestId;
    if (requestId === undefined) return undefined;
    const request = await tx.approvals.getApprovalRequest({ clientInstanceId, requestId });
    if (request?.status !== "pending") return approvalStepEnd(request);
    if (now().getTime() < waitsUntil(stepRun)) return undefined;
    return approvalStepEnd(await endPending(tx, stepRun, "expired"));
  }

  /** Ends the request of a step that waits no more, so nobody is asked for nothing. */
  async function endPending(
    tx: PlatformStores,
    stepRun: Pick<WorkflowStepRun, "id" | "approvalRequestId">,
    execution: "expired" | "cancelled"
  ): Promise<ApprovalRequest | undefined> {
    if (stepRun.approvalRequestId === undefined) return undefined;
    return tx.approvals.endPendingApprovalRequest({
      clientInstanceId,
      requestId: stepRun.approvalRequestId,
      applyResult: { execution }
    });
  }

  /** Takes back the jobs of a step that waits no more. */
  async function withdrawJobs(tx: PlatformStores, stepRunId: string): Promise<void> {
    for (const dedupeKey of [approvalWakeKey(stepRunId), approvalTimeoutKey(stepRunId)])
      await tx.jobs.withdraw(workflowStepJobKind, { clientInstanceId, dedupeKey });
  }

  return { ask, file, outcome, endPending, withdrawJobs };
}

/** How the step ends from its request once that is pending no more. */
function approvalStepEnd(request: ApprovalRequest | undefined): ApprovalStepEnd {
  const { status, decision } = request ?? {};
  if (decision && (status === "approved" || status === "rejected")) {
    const output: WorkflowApprovalOutput = {
      decision: status,
      decidedBy: decision.decidedBy,
      decidedAt: decision.decidedAt,
      comment: decision.comment ?? null
    };
    return { kind: "done", output: { ...output } };
  }
  const expired = request?.applyResult?.execution === "expired";
  return {
    kind: "failed",
    error: expired
      ? {
          code: WORKFLOW_APPROVAL_ERRORS.expired,
          message: "Nobody decided the approval within 7 days"
        }
      : {
          code: WORKFLOW_APPROVAL_ERRORS.ended,
          message: "The approval ended without a decision"
        },
    systemic: false
  };
}
