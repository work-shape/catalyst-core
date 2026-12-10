import { compileJsonSchema } from "@work-shape/catalyst-connections";
import {
  MODEL_USAGE_LIMIT_REACHED_CODE,
  unknownToJsonValue,
  workflowAgentName,
  type AuthenticatedUser,
  type JsonObject,
  type JsonValue,
  type PlatformStores,
  type WorkflowRun,
  type WorkflowRunError,
  type WorkflowRunPrincipal,
  type WorkflowStepRun
} from "@work-shape/catalyst-core";
import { agentFacingOutputSchema } from "./agent-workspace";
import { indexWorkflowSteps } from "./definition";

/** A terminal Child Agent Run answers its step; an open one leaves the step waiting. */
export async function agentStepOutcome(
  stores: PlatformStores,
  run: WorkflowRun,
  step: WorkflowStepRun
): Promise<
  | { kind: "done"; output: JsonValue }
  | { kind: "failed"; systemic: boolean; error: WorkflowRunError }
  | undefined
> {
  const child = await stores.childAgentRuns.readWorkflowAgentRun({
    clientInstanceId: run.clientInstanceId,
    stepRunId: step.id
  });
  if (!child || !["completed", "failed", "cancelled"].includes(child.status)) return undefined;
  // A usage limit refused the agent's model call. The next item or step would meet the same
  // limit, so the whole run stops with it (limits spec 3.1).
  if (child.status === "failed" && child.error?.code === MODEL_USAGE_LIMIT_REACHED_CODE)
    return {
      kind: "failed",
      systemic: true,
      error: {
        code: MODEL_USAGE_LIMIT_REACHED_CODE,
        message: "A usage limit stopped the agent step",
        ...(child.error.usageLimit ? { usageLimit: child.error.usageLimit } : {})
      }
    };
  if (child.status !== "completed")
    return {
      kind: "failed",
      systemic: false,
      error: {
        code: child.error?.code ?? "agent_cancelled",
        message:
          child.error?.code === "confirmation_unattended" || child.error?.code === "output_invalid"
            ? child.error.message
            : "The agent step failed",
        // The operation that needed a confirmation, so the step says which one (check 101).
        ...(child.error?.code === "confirmation_unattended" && child.error.tool
          ? { operation: child.error.tool }
          : {})
      }
    };
  const definition = await stores.workflowRuns.readRunDefinition({
    clientInstanceId: run.clientInstanceId,
    id: run.id
  });
  const declared = definition && indexWorkflowSteps(definition).get(step.stepId)?.step;
  const messages = await stores.conversations.listMessages({
    clientInstanceId: run.clientInstanceId,
    conversationId: child.conversationId
  });
  const last = messages.filter((message) => message.role === "assistant").at(-1);
  // The engine validates the answer again before a later step reads it (check 100). A step
  // with a workspace answers each dataset with the path of its file; the step stores it after.
  const error = agentOutputError(
    declared?.type !== "agent"
      ? undefined
      : declared.workspace === true
        ? agentFacingOutputSchema(declared.outputSchema)
        : declared.outputSchema,
    last
  );
  if (error) return { kind: "failed", systemic: false, error };
  return { kind: "done", output: unknownToJsonValue(JSON.parse(last?.text ?? "")) };
}

/** Where an agent step's answer misses its schema, by field path; nothing where it fits. */
export function agentOutputError(
  outputSchema: JsonObject | undefined,
  answer: { text: string } | undefined
): WorkflowRunError | undefined {
  const issue = outputIssue(outputSchema, answer);
  return issue === undefined
    ? undefined
    : { code: "output_invalid", message: `Agent output is invalid at ${issue}` };
}

function outputIssue(
  outputSchema: JsonObject | undefined,
  answer: { text: string } | undefined
): string | undefined {
  const schema = outputSchema ? compileJsonSchema(outputSchema) : undefined;
  if (!schema?.ok) return "schema";
  let value: unknown;
  try {
    value = JSON.parse(answer?.text ?? "");
  } catch {
    return "JSON";
  }
  const [issue] = schema.validate(value);
  return issue ? issue.path.join(".") || "output" : undefined;
}

/** The child and its waiting step commit together under the Workflow run's lock. */
export async function startAgentStep(
  tx: PlatformStores,
  run: WorkflowRun,
  stepRun: WorkflowStepRun,
  end: {
    input: JsonObject;
    principal: WorkflowRunPrincipal;
    tester?: AuthenticatedUser;
    files?: string[];
    /** A step with a workspace: the task message names files the worker writes from `input`. */
    workspace?: { task: JsonObject };
    /** The live revision of the agent the step names (AW-3). */
    agentRevisionId?: string;
  },
  title: string,
  retainedUntil: string
): Promise<void> {
  await tx.childAgentRuns.startWorkflowAgentRun({
    clientInstanceId: run.clientInstanceId,
    runId: run.id,
    stepRunId: stepRun.id,
    agentName: workflowAgentName(run.workflow, stepRun.stepId),
    ...(end.agentRevisionId ? { agentRevisionId: end.agentRevisionId } : {}),
    principal: end.principal,
    ...(end.tester ? { tester: end.tester } : {}),
    task: JSON.stringify(end.workspace?.task ?? end.input),
    ...(end.files?.length ? { files: end.files } : {}),
    ...(end.workspace ? { workspaceInput: end.input } : {}),
    title,
    correlationId: run.correlationId,
    retainedUntil
  });
  await tx.workflowRuns.markChildWaiting({
    clientInstanceId: run.clientInstanceId,
    id: stepRun.id
  });
}
