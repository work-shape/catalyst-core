import {
  sandboxEndpointIsLocal,
  type AgentRunsStore,
  type ExecutionProfileRelease,
  type ModuleSnapshot,
  type PlatformStores
} from "@work-shape/catalyst-core";
import type { ClientInstanceConfig } from "@work-shape/catalyst-config-schema";
import {
  boxProfileWithin,
  createExecutionProfileResolver,
  executionProfileRelease,
  type BoxProfile,
  type ExecutionProfilePinReader,
  type ExecutionProfileResolver
} from "@work-shape/catalyst-tool-execution";
import { runsAgentStepsInBoxes, sandboxMemoryOf } from "./sandbox-memory";

// The execution profiles of agent step boxes (agent-workspace.md, Execution profiles), as every
// process of an instance reads them: the API that writes them, the process that writes a box's
// unit at its first command, and the command worker that starts the box.

/** `standard` within the instance's sandbox memory. */
function standardBoxProfileOf(config: ClientInstanceConfig): BoxProfile {
  return boxProfileWithin(sandboxMemoryOf(config));
}

/** What the release decides about this instance's profiles; nothing where no box runs. */
export function executionProfileReleaseOf(
  config: ClientInstanceConfig,
  modules: Pick<ModuleSnapshot, "isEnabled">
): ExecutionProfileRelease | undefined {
  if (!runsAgentStepsInBoxes(config, modules)) return undefined;
  const sandbox = config.infrastructure.sandbox;
  return executionProfileRelease({
    standard: standardBoxProfileOf(config),
    // Production data and boxes on this host: no profile may have network.
    ...(config.instance.holdsProductionData === true &&
    (typeof sandbox?.endpoint !== "string" || sandboxEndpointIsLocal(sandbox.endpoint))
      ? { networkRefusal: "separate_host_required" as const }
      : {}),
    networkWithoutSandboxedRuntime: sandbox?.allowNetworkWithoutSandboxedRuntime === true
  });
}

/** The profiles a box may run in: the instance's while `agentWorkspaces` is on. */
export function executionProfileResolverOf(
  config: ClientInstanceConfig,
  modules: Pick<ModuleSnapshot, "isEnabled">,
  stores: Pick<PlatformStores, "executionProfiles">
): ExecutionProfileResolver {
  return createExecutionProfileResolver({
    standard: standardBoxProfileOf(config),
    ...(modules.isEnabled("agentWorkspaces") ? { store: stores.executionProfiles } : {})
  });
}

/**
 * The network the publish of a live run's Workflow revision pinned for a profile: `none` where
 * that publish pinned nothing for it, so a box never reaches what no publish showed. A test run
 * runs a draft, which no publish confirmed: nothing is pinned for it.
 */
export function executionProfilePinReaderOf(stores: {
  agentRuns: Pick<AgentRunsStore, "getAgentRun">;
  workflowRuns: Pick<PlatformStores["workflowRuns"], "getStepRun" | "readRun">;
  executionProfiles: Pick<PlatformStores["executionProfiles"], "getExecutionProfilePin">;
}): ExecutionProfilePinReader {
  return async ({ clientInstanceId, agentRunId, profile }) => {
    const agentRun = await stores.agentRuns.getAgentRun({ clientInstanceId, runId: agentRunId });
    const stepRun =
      agentRun?.workflowStepRunId === undefined
        ? undefined
        : await stores.workflowRuns.getStepRun({
            clientInstanceId,
            id: agentRun.workflowStepRunId
          });
    const run =
      stepRun && (await stores.workflowRuns.readRun({ clientInstanceId, id: stepRun.runId }));
    if (!run) return { mode: "none" };
    if (run.mode === "test") return undefined;
    return (
      (await stores.executionProfiles.getExecutionProfilePin({
        clientInstanceId,
        revisionId: run.definitionRevisionId,
        profile
      })) ?? { mode: "none" }
    );
  };
}
