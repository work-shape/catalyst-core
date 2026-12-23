import {
  WORKFLOW_STEP_APPROVAL_KIND,
  approvalWakeKey,
  workflowStepJobKind,
  type ApprovalRequest,
  type PlatformStores
} from "@work-shape/catalyst-core";

/**
 * Queues the job of the `approval` step that waits for this request, in the transaction that
 * decided it: the decision and the wake exist together or not at all, whichever process dies.
 * The step run is read and not locked, since the lock order of a Workflow Run is run, then step
 * run, and an end of the run waits for this request instead (`endPendingApprovalRequest`). The
 * request and the step's wait are written together, so this read sees the step waiting.
 */
export async function wakeStepWaitingForApproval(
  stores: Pick<PlatformStores, "workflowRuns" | "jobs">,
  request: ApprovalRequest
): Promise<void> {
  const { stepRunId } = request.payload;
  if (request.kind !== WORKFLOW_STEP_APPROVAL_KIND || typeof stepRunId !== "string") return;
  const { clientInstanceId } = request;
  const stepRun = await stores.workflowRuns.getStepRun({ clientInstanceId, id: stepRunId });
  if (stepRun?.status !== "waiting" || stepRun.approvalRequestId !== request.id) return;
  const run = await stores.workflowRuns.readRun({ clientInstanceId, id: stepRun.runId });
  if (!run) return;
  const bound = run.limits.concurrency;
  await stores.jobs.enqueue(
    workflowStepJobKind,
    { stepRunId: stepRun.id },
    {
      clientInstanceId,
      subject: stepRun.id,
      dedupeKey: approvalWakeKey(stepRun.id),
      // The step's job counts against its Workflow's slots like every other step job.
      ...(bound
        ? { concurrencyKey: bound.key, concurrencyLimit: bound.slots }
        : { concurrencyKey: run.id }),
      correlationId: run.correlationId
    }
  );
}
