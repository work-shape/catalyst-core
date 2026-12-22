import {
  INTERRUPTED_RUN_ERROR,
  isAppError,
  type OperationRun,
  operationCallFromToolRequest,
  operationDenialError,
  type ToolDecisionRunner,
  type ToolExecutionResult
} from "@work-shape/catalyst-core";
import { previewToolDeps } from "./agent-preview";
import { hiddenModuleToolResult } from "./module-calls";
import { isUseRightAction, type RunOperationDeps } from "./operation-execution";
import { replayModuleTool } from "./run-operation";
import { toolResultFromOperationResult } from "./tool-operation";
import { failed } from "./tool-results";
import {
  executeConfirmedOperation,
  refuseWaitingOperation,
  type ApprovedOperationEnd
} from "./waiting-operation";

// The call an Agent Run paused on, once its person decided: executed once by its Operation
// Run, or answered as declined, in the run's worker (EW-2a).

/**
 * Carries out a decided call of a resumed Agent Run. A confirmed call is executed through
 * `executeConfirmedOperation`, keyed by its Operation Run, so a second worker or a second job
 * executes nothing. A call that was not executed answers the agent why: declined with the
 * person's reason, expired, or refused as the person is now.
 */
export function createDecidedToolCallRunner(baseDeps: RunOperationDeps): ToolDecisionRunner {
  return async ({ request, operationRunId, frozenInput, refusal }, context) => {
    // A Try turn's call is asked again against the draft's tools, as it was made.
    const callDeps = previewToolDeps(baseDeps, context);
    const run = await callDeps.runs.get({
      clientInstanceId: callDeps.clientInstanceId,
      id: operationRunId
    });
    if (!run || run.origin.kind !== "agent" || run.origin.agentRunId !== request.agentRunId) {
      return failed("handler_failed", "The call this run waited on no longer exists. Nothing ran.");
    }
    if (refusal) {
      await refuseWaitingOperation(
        run.id,
        {
          kind: "forbidden",
          reason: "denied",
          message: refusal.message
        },
        callDeps
      );
      return { status: "failed", error: refusal };
    }
    if (run.status === "denied" && run.decision?.mode === "declined") {
      // A message the person steered in declined it (FU-2): the message follows the result.
      if (run.denial?.kind === "declined" && run.denial.reason === "steered") {
        return failed("not_allowed", operationDenialError(run.denial).message);
      }
      const reason = run.decision.comment;
      return failed(
        "not_allowed",
        reason
          ? `The user declined this call. Nothing ran. Their reason: ${reason}`
          : "The user declined this call. Nothing ran."
      );
    }
    // The call is carried out as the run kept it: a tool that stands for an operation, such as
    // `run_agent` for `agents.run`, was projected before it paused, and the run's origin holds
    // the projected name the agent's rights are asked for.
    const call = operationCallFromToolRequest({
      request: { ...request, toolName: run.origin.toolName, input: frozenInput },
      actor: {
        ...context.user,
        ...(context.principal ? { principal: context.principal } : {}),
        ...(context.subjectUserId ? { subjectUserId: context.subjectUserId } : {}),
        ...(context.delegatedActor ? { delegatedActor: context.delegatedActor } : {}),
        ...(context.scopes ? { scopes: context.scopes } : {})
      },
      operation: run.operation,
      effect: run.effect,
      correlationId: run.correlationId,
      ...(run.workspaceId ? { workspaceId: run.workspaceId } : {}),
      ...(run.idempotencyKey ? { idempotencyKey: run.idempotencyKey } : {}),
      ...(run.origin.toolRevisionId ? { toolRevisionId: run.origin.toolRevisionId } : {})
    });
    const runtime = {
      modelRoutes: context.modelRoutes,
      locale: context.locale,
      runFence: context.runFence,
      ...(context.workflowAgent ? { workflowAgent: true as const } : {}),
      signal: context.signal
    };
    const names = {
      toolName: request.toolName,
      agentName: request.agentName,
      correlationId: context.correlationId
    };
    const storedResult = async (stored: OperationRun) => {
      try {
        const outcome = await replayModuleTool(stored, call, callDeps, runtime);
        return outcome && toolResultFromOperationResult(outcome, names);
      } catch (error) {
        if (!isAppError(error)) throw error;
        // A missing definition cannot tell us whether this write ran or still owns a job.
        // Warn without marking a possibly live background job interrupted.
        if (stored.status === "running" && stored.effect !== "reading") return unknownOutcome();
        return hiddenModuleToolResult({ error }) ?? failed("handler_failed", error.message);
      }
    };
    // A module owns its background job. Never mark it interrupted on worker replacement.
    if (run.status === "running") {
      const result = await storedResult(run);
      if (result) return result;
    }
    const end =
      run.status === "pending_approval" && run.decision?.mode === "approved"
        ? await callDeps.approvedToolCall?.(run, runtime)
        : await executeConfirmedOperation({ runId: run.id, call }, callDeps, {
            ...(context.signal ? { signal: context.signal } : {}),
            runtime: {
              modelRoutes: context.modelRoutes,
              ...(context.locale ? { locale: context.locale } : {}),
              ...(context.runFence ? { runFence: context.runFence } : {})
            }
          });
    if (!end) return failed("handler_failed", "The approved call is not available. Nothing ran.");
    if (!end.outcome && (end.execution === "done" || end.execution === "failed") && end.run) {
      const result = await storedResult(end.run);
      if (result) return result;
    }
    if (callDeps.moduleAgentTools?.has(run.operation) && end.run) {
      const hidden = hiddenModuleToolResult(end.run);
      if (hidden) return hidden;
    }
    const denial =
      end.outcome?.result.status === "denied" ? end.outcome.result.reason : end.run?.denial;
    if (denial?.kind === "forbidden" && isUseRightAction(denial.action)) {
      const message = await callDeps.useRightRefusal?.(denial.action, context.locale);
      if (message) return failed("permission_missing", message);
    }
    return decidedToolResult(end, names);
  };
}

function decidedToolResult(
  end: ApprovedOperationEnd,
  names: { toolName: string; agentName: string; correlationId: string }
): ToolExecutionResult {
  if (end.outcome) {
    return toolResultFromOperationResult(end.outcome, names);
  }
  switch (end.execution) {
    case "done":
      // A run that a first worker executed answers what it kept; its output is not repeated.
      return {
        status: "success",
        output: end.run?.output?.value ?? { status: "done" }
      };
    case "expired":
      return failed("not_allowed", "This call waited for a decision and expired. Nothing ran.");
    case "refused":
      return failed(
        "not_allowed",
        end.run?.denial
          ? operationDenialError(end.run.denial).message
          : `${end.error.message} Nothing ran.`
      );
    case "interrupted":
      return unknownOutcome();
    case "failed":
      return failed("handler_failed", end.error.message);
    case "held":
      // Only a direct call confirmed in the Inbox moves on to an approval; an agent's never.
      return failed("not_allowed", "This call now waits for an approval. Nothing ran yet.");
  }
}

function unknownOutcome() {
  return failed(
    "handler_failed",
    `${INTERRUPTED_RUN_ERROR.message}. Its outcome is not known; check before calling again.`
  );
}
