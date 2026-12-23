import { z } from "zod";
import type { AccessResource, ActorAccess } from "./permissions";
import { asCollaborationWorkspaceId } from "./ids";
import { MODULE_USE, moduleRightId } from "./module-rights";

// The `approval` step of a Workflow: what its request holds, which right decides it and what
// its decision leaves in the run. The engine files the request, the server's kind shows and
// decides it, and the store wakes the step. Spec: Workflow definition, step types in v1.

/** The kind of the Approval Request an `approval` step files. */
export const WORKFLOW_STEP_APPROVAL_KIND = "workflow_step";

/**
 * How long an `approval` step waits for its decision, as every held call does. After it the
 * step fails with `WORKFLOW_APPROVAL_ERRORS.expired`.
 */
export const WORKFLOW_APPROVAL_EXPIRES_AFTER_MS = 7 * 24 * 60 * 60 * 1_000;

/** The longest text of an `approval` step, as long as a notice's. */
export const WORKFLOW_APPROVAL_TEXT_MAX_LENGTH = 1_000;

/** The most characters an `approval` step shows of its `input`, so the whole of it is read. */
export const WORKFLOW_APPROVAL_INPUT_MAX_LENGTH = 50_000;

/** What an `approval` step decided, as its output says it and a `condition` tests it. */
export const WORKFLOW_APPROVAL_DECISIONS = ["approved", "rejected"] as const;

/**
 * The output of an `approval` step, fixed by the engine: ids and the decider's own comment,
 * and no name, which an account's deletion could not remove from a run.
 */
export interface WorkflowApprovalOutput {
  decision: (typeof WORKFLOW_APPROVAL_DECISIONS)[number];
  /** The instance user id of the person who decided. */
  decidedBy: string;
  decidedAt: string;
  comment: string | null;
}

/** The codes an `approval` step fails with, each at the step itself. */
export const WORKFLOW_APPROVAL_ERRORS = {
  /** Nobody decided within `WORKFLOW_APPROVAL_EXPIRES_AFTER_MS`. */
  expired: "approval_expired",
  /** The request ended another way, so nobody will decide it. */
  ended: "approval_ended",
  /**
   * The person named is not active or may not see what it is about. The message says neither
   * which nor who.
   */
  nobodyToAsk: "approval_nobody_to_ask",
  /** The right, or the asset or module it is asked on, does not exist here. */
  rightUnknown: "approval_right_unknown",
  /** The text, the input or a user id under `to` is not what the step takes. */
  invalid: "approval_invalid"
} as const;

/**
 * The right that decides a request, as it is asked when somebody lists or decides it. Every key
 * is there, `null` where it names nothing, because lists match a subject by containment: a
 * right asked on the instance must not match the same right asked on one asset.
 */
export const workflowApprovalRightSchema = z.strictObject({
  /** A right of the instance such as `workflow.approve`, or one `module` declares. */
  right: z.string().min(1),
  module: z.string().min(1).nullable(),
  kind: z.string().min(1).nullable(),
  name: z.string().min(1).nullable(),
  assetId: z.string().min(1).nullable(),
  workspaceId: z.string().min(1).nullable()
});

export type WorkflowApprovalRight = z.infer<typeof workflowApprovalRightSchema>;

/** Whether the holder of `access` holds the right a request names, and so decides it. */
export function holdsWorkflowApprovalRight(
  subject: WorkflowApprovalRight,
  access: ActorAccess
): boolean {
  const workspaceId = subject.workspaceId ?? undefined;
  if (subject.module !== null) {
    // A module's right in a workspace is a member's, as every call of the module asks it.
    if (workspaceId !== undefined && !access.isMember(asCollaborationWorkspaceId(workspaceId)))
      return false;
    return access.authorize(MODULE_USE, {
      kind: "module_operation",
      assetId: moduleRightId(subject.module, subject.right, workspaceId),
      ...(workspaceId === undefined ? {} : { workspaceId })
    }).allowed;
  }
  const resource: AccessResource | undefined =
    subject.kind === null
      ? undefined
      : {
          kind: subject.kind,
          ...(subject.name === null ? {} : { name: subject.name }),
          ...(subject.assetId === null ? {} : { assetId: subject.assetId }),
          ...(workspaceId === undefined ? {} : { workspaceId })
        };
  return access.authorize(subject.right, resource).allowed;
}

/** What a step is about, its references resolved (`WorkflowStepSubject`). */
export const workflowResolvedSubjectSchema = z.union([
  z.strictObject({ module: z.string(), type: z.string(), id: z.string() }),
  z.strictObject({ dataStore: z.string(), scope: z.record(z.string(), z.string()) })
]);

export type WorkflowResolvedSubject = z.infer<typeof workflowResolvedSubjectSchema>;

/**
 * The payload of a request of the kind `WORKFLOW_STEP_APPROVAL_KIND`. `workflowRunId` and not
 * `runId`, which names an Operation Run in every other payload. `instruction` and `inputs` are
 * the run's data: they go with the run's values, and what is left still says which step asked.
 */
export const workflowApprovalPayloadSchema = z.object({
  workflowRunId: z.string().min(1),
  stepRunId: z.string().min(1),
  workflow: z.object({ id: z.string().min(1), title: z.string() }),
  step: z.object({ key: z.string().min(1), title: z.string() }),
  /** The workspace that owns the Workflow; missing for one of the instance's own. */
  workspaceId: z.string().min(1).optional(),
  /** On a request a right decides. One addressed to a person has none. */
  subject: workflowApprovalRightSchema.optional(),
  /**
   * On a request addressed to a person: what they must still be able to see whenever they read
   * or decide it. It is the run's data and goes with the run's values.
   */
  about: workflowResolvedSubjectSchema.optional(),
  instruction: z.string().default(""),
  inputs: z.array(z.object({ key: z.string(), value: z.string() })).default([])
});

export type WorkflowApprovalPayload = z.infer<typeof workflowApprovalPayloadSchema>;

/** Whether people may see what a step is about, asked with their own rights as they are now. */
export interface WorkflowSubjectReader {
  /**
   * Those of the users who are active and may see the subject. A subject that does not exist,
   * a module that is off and a lookup that fails answer nobody: the step then asks and tells
   * nobody, rather than somebody who may not know.
   */
  visibleTo(input: {
    subject: WorkflowResolvedSubject;
    userIds: readonly string[];
    /** The workspace that owns the Workflow, for a record whose module names none. */
    workspaceId?: string;
  }): Promise<ReadonlySet<string>>;
}
