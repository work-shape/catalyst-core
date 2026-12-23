import {
  WORKFLOW_ACTIONS,
  WORKFLOW_STEP_APPROVAL_KIND,
  holdsWorkflowApprovalRight,
  workflowApprovalPayloadSchema,
  workflowApprovalRightSchema,
  type ApprovalRequestHandler,
  type ApprovalRequestStore,
  type ClientInstanceId,
  type WorkflowApprovalPayload,
  type WorkflowSubjectReader
} from "@work-shape/catalyst-core";

// The Inbox item of an `approval` step (EW-4). The step names who decides: one person, who
// alone sees and answers it for as long as they may see what it is about, or a right, and then
// only its holders list, open and decide it.
// Deciding changes nothing here: the store wakes the step in the decision's transaction, and
// the run goes on from what was decided.

export function createWorkflowStepApprovalHandler(options: {
  clientInstanceId: ClientInstanceId;
  approvals: Pick<ApprovalRequestStore, "listApprovalSubjects">;
  subjects: WorkflowSubjectReader;
}): ApprovalRequestHandler<WorkflowApprovalPayload> {
  return {
    kind: WORKFLOW_STEP_APPROVAL_KIND,
    // Filed by the run's account, which reads and withdraws nothing here.
    hiddenFromRequester: true,
    // What the kind is named with where no request is at hand; `mayDecide` is what is asked.
    requiredPermission: WORKFLOW_ACTIONS.approve,
    mayDecide: ({ subject }, access) =>
      subject !== undefined && holdsWorkflowApprovalRight(subject, access),
    addresseeMaySee: async ({ about, workspaceId }, addressee) =>
      about === undefined ||
      (
        await options.subjects.visibleTo({
          subject: about,
          userIds: [addressee.id],
          ...(workspaceId === undefined ? {} : { workspaceId })
        })
      ).has(addressee.id),
    approveOrRejectOnly: true,
    async reviewableSubjects(access) {
      const subjects = await options.approvals.listApprovalSubjects({
        clientInstanceId: options.clientInstanceId,
        kind: WORKFLOW_STEP_APPROVAL_KIND
      });
      return subjects.filter((stored) => {
        const subject = workflowApprovalRightSchema.safeParse(stored);
        return subject.success && holdsWorkflowApprovalRight(subject.data, access);
      });
    },
    validate: (payload) => workflowApprovalPayloadSchema.parse(payload),
    preview: async (payload, context) => ({
      ...(payload.workspaceId === undefined ? {} : { workspaceId: payload.workspaceId }),
      workflow: payload.workflow,
      runId: payload.workflowRunId,
      step: payload.step,
      instruction: payload.instruction,
      // A row of a list names the step; what it shows is read when the item is opened.
      inputs: context.viewer?.inList ? [] : payload.inputs
    }),
    // A run that ends takes its request with it, so a pending one is always waited for.
    isStale: async () => false,
    apply: async () => ({ decided: true })
  };
}
