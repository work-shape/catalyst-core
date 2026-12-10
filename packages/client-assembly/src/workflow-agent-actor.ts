import {
  AGENT_WORKSPACE_INSTRUCTIONS,
  agentFacingOutputSchema,
  indexWorkflowSteps,
  testRunCall,
  parseWorkflowManifest,
  withinContainerOf,
  workflowAgentToolNames,
  workflowRunActor,
  workflowWithinGrant
} from "@work-shape/catalyst-workflows";
import { agentConfigSchema } from "@work-shape/catalyst-config-schema";
import { withinDeclared } from "./workflow-within";
import {
  AppError,
  type AgentConfig,
  type AgentRun,
  type OperationRegistry,
  type PlatformStores,
  type StartAgentRunInput,
  WORKFLOW_ASSET_KIND,
  type ConnectorCallScope,
  type ConnectorTypeRegistry,
  type WorkflowToolGrant,
  type WorkflowManifest,
  type WorkflowStep,
  type WorkflowStepRun
} from "@work-shape/catalyst-core";

/**
 * The step run, the pinned definition of its Workflow Run and the agent step of a Workflow
 * agent step's Agent Run (CR-2). Its agent is the step, never an agent asset of its name; a
 * step that names an agent takes that agent's instructions, skills and model (AW-3).
 */
export async function workflowAgentStep(
  stores: PlatformStores,
  run: AgentRun
): Promise<
  | {
      stepRun: WorkflowStepRun;
      step: Extract<WorkflowStep, { type: "agent" }>;
      tools: readonly string[];
      definition: WorkflowManifest;
    }
  | undefined
> {
  if (!run.workflowStepRunId) return undefined;
  const clientInstanceId = run.clientInstanceId;
  const stepRun = await stores.workflowRuns.getStepRun({
    clientInstanceId,
    id: run.workflowStepRunId
  });
  const definition =
    stepRun &&
    (await stores.workflowRuns.readRunDefinition({ clientInstanceId, id: stepRun.runId }));
  const step = definition && indexWorkflowSteps(definition).get(stepRun.stepId)?.step;
  return stepRun && definition && step?.type === "agent"
    ? { stepRun, step, tools: workflowAgentToolNames(definition.tools ?? [], step), definition }
    : undefined;
}

/**
 * The agent a step names, at the revision its run recorded (AW-3): nothing for a step that
 * names none. A run whose recorded revision cannot be read fails rather than run without it.
 */
export async function workflowNamedAgent(
  stores: PlatformStores,
  run: AgentRun,
  agent: string | undefined
): Promise<AgentConfig | undefined> {
  if (agent === undefined) return undefined;
  const revision =
    run.agentRevisionId === undefined
      ? undefined
      : await stores.configAssets.getConfigAssetRevisionById({
          clientInstanceId: run.clientInstanceId,
          kind: "agent",
          name: agent,
          revisionId: run.agentRevisionId
        });
  const config = agentConfigSchema.safeParse(revision?.config);
  if (!config.success) throw new AppError("NOT_FOUND", "The agent the step names is unavailable");
  return config.data;
}

/** What the run's worker builds the agent from, after a pause too: the pinned step. */
export async function workflowAgentInput(
  stores: PlatformStores,
  run: AgentRun
): Promise<NonNullable<StartAgentRunInput["workflowAgent"]>> {
  const found = await workflowAgentStep(stores, run);
  if (!found) throw new AppError("NOT_FOUND", "Workflow agent definition is unavailable");
  const agent = await workflowNamedAgent(stores, run, found.step.agent);
  const model = found.step.model ?? agent?.modelBindingId;
  return {
    workflowRunId: found.stepRun.runId,
    // The named agent's instructions come first and the step's file is the task. A step with
    // a workspace is told where its input lies and how it answers a dataset.
    instructions: [
      ...(agent ? [agent.instructions, agent.additionalInstructions ?? ""] : []),
      found.step.instructions,
      found.step.workspace === true ? AGENT_WORKSPACE_INSTRUCTIONS : ""
    ]
      .filter((part) => part.trim() !== "")
      .join("\n\n"),
    toolNames: found.tools,
    outputSchema:
      found.step.workspace === true
        ? agentFacingOutputSchema(found.step.outputSchema)
        : found.step.outputSchema,
    ...(model === undefined ? {} : { modelBindingId: model }),
    ...(agent ? { skillNames: [...agent.skillNames] } : {})
  };
}

/** Where a draft test's agent step resolves the rights a Workflow-owned account is bounded by. */
type OperationResolver = Pick<OperationRegistry, "resolveMany">;

/** Revalidates the pinned principal and, in draft tests, the tester on every claim/resume. */
export async function workflowAgentCall(
  stores: PlatformStores,
  registry: OperationResolver,
  run: AgentRun
) {
  if (!run.workflowStepRunId) return undefined;
  const clientInstanceId = run.clientInstanceId;
  const step = await stores.workflowRuns.getStepRun({
    clientInstanceId,
    id: run.workflowStepRunId
  });
  const workflow =
    step && (await stores.workflowRuns.readRun({ clientInstanceId, id: step.runId }));
  if (!workflow || !step) return undefined;
  if (workflow.mode === "test") {
    // A draft test runs as its tester, bounded by the principal its run names; a Workflow-owned
    // account is bounded by the rights its definition needs, as its steps are (ADR-0031).
    const definition = await stores.workflowRuns.readRunDefinition({
      clientInstanceId,
      id: workflow.id
    });
    if (!definition) return undefined;
    const call = await testRunCall(stores, workflow, step, definition, registry);
    return call.actor.id === run.ownerUserId ? call : undefined;
  }
  const principal = await workflowRunActor(stores.apiAccess, workflow);
  return principal && principal.id === run.principalId ? { actor: principal } : undefined;
}
export async function workflowAgentActor(
  stores: PlatformStores,
  registry: OperationResolver,
  run: AgentRun
) {
  return (await workflowAgentCall(stores, registry, run))?.actor;
}

/**
 * What a Workflow agent step's call of `operation` is narrowed to (AW-3): nothing where the
 * run is no agent step's or its Workflow grants the operation no `within`. Else whether the
 * grant still confirms the call (the live revision still grants it and the Connector type
 * still declares the operation narrowable; a test answers as its published run will), and
 * either the container whose event started the run, read from the input of the first run of
 * its chain, or `refused` where there is none: a run its event did not start, such as one
 * started by hand, or an input without the id. A refused call is never made.
 */
export async function workflowAgentWithin(
  stores: PlatformStores,
  types: ConnectorTypeRegistry | undefined,
  run: AgentRun,
  operation: string
): Promise<
  | { confirmed: boolean; scope: ConnectorCallScope }
  | { confirmed: boolean; refused: "outside_run_container" }
  | undefined
> {
  const found = await workflowAgentStep(stores, run);
  const grant = found && workflowWithinGrant(found.definition, operation);
  if (!found || !grant) return undefined;
  const { clientInstanceId } = run;
  const workflowRun = await stores.workflowRuns.readRun({
    clientInstanceId,
    id: found.stepRun.runId
  });
  if (!workflowRun) return { confirmed: false, refused: "outside_run_container" };
  const confirmed =
    (await withinDeclared(stores.configAssets, clientInstanceId, grant, types)) &&
    (workflowRun.mode === "test" || (await stillGranted(stores, workflowRun, grant)));
  if (workflowRun.mode === "live" && workflowRun.trigger !== "connector_event")
    return { confirmed, refused: "outside_run_container" };
  // A continuation rewrites its input: the container is the event's, as its chain's first run
  // received it.
  const first = workflowRun.continuation?.rootRunId ?? workflowRun.id;
  const input = await stores.workflowRuns.readRunInput({ clientInstanceId, id: first });
  const container = input && withinContainerOf(grant, input);
  return container
    ? { confirmed, scope: { within: [container] } }
    : { confirmed, refused: "outside_run_container" };
}

async function stillGranted(
  stores: PlatformStores,
  run: { clientInstanceId: AgentRun["clientInstanceId"]; workflow: string },
  grant: WorkflowToolGrant
): Promise<boolean> {
  const asset = await stores.configAssets.getConfigAsset({
    clientInstanceId: run.clientInstanceId,
    kind: WORKFLOW_ASSET_KIND,
    name: run.workflow
  });
  if (asset?.status !== "active" || asset.publishedRevisionId === undefined) return false;
  const config = asset.publishedConfig;
  const live = parseWorkflowManifest(
    config !== null && typeof config === "object" && "manifest" in config
      ? config.manifest
      : undefined
  );
  const granted = live.ok ? workflowWithinGrant(live.manifest, grant.operation) : undefined;
  return (
    granted !== undefined &&
    granted.within.ref.step === grant.within.ref.step &&
    granted.within.ref.path === grant.within.ref.path
  );
}

/**
 * The skills of the agent a Workflow agent step's run names, at the revision the run recorded
 * (AW-3): none for a run of a step that names none, or of no step.
 */
export async function workflowAgentSkillNames(
  stores: PlatformStores,
  run: AgentRun
): Promise<readonly string[]> {
  const found = await workflowAgentStep(stores, run);
  const agent = found && (await workflowNamedAgent(stores, run, found.step.agent));
  return agent?.skillNames ?? [];
}
