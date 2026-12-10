import {
  AGENT_WORKSPACE_PROFILE_IMAGE,
  DEFAULT_EXECUTION_PROFILE_IMAGE,
  EXECUTION_PROFILE_IMAGES,
  EXECUTION_PROFILE_LIMIT_KEYS,
  STANDARD_EXECUTION_PROFILE,
  executionProfileEnv,
  executionProfileNetwork,
  type AgentRunId,
  type BoxNetwork,
  type ClientInstanceId,
  type ExecutionProfileRelease,
  type ExecutionProfilesStore
} from "@work-shape/catalyst-core";
import { AGENT_WORKSPACE_PIDS, type BoxProfile } from "./box-profile";

// The profile a box runs in (agent-workspace.md, Execution profiles), read when its unit is
// written and again each time its box starts: `standard` from the release, any other from the
// instance's records while the module `agentWorkspaces` is on. A stored limit above the
// release's, which a later release may have lowered, is held to the release's.

export interface ResolvedExecutionProfile {
  /** The limits and the template's name and revision. */
  box: BoxProfile;
  /** A key of the release's images. */
  image: string;
  /** Every rule a box of the profile reaches, mirrors included. */
  network: BoxNetwork;
  /** The variables that point the box's package tools at the profile's mirrors. */
  env: Record<string, string>;
}

/**
 * The network a publish pinned for a profile of an agent run's Workflow revision: `none` where
 * a published revision pinned nothing, and nothing at all for a test run.
 */
export type ExecutionProfilePinReader = (input: {
  clientInstanceId: ClientInstanceId;
  agentRunId: AgentRunId;
  profile: string;
}) => Promise<BoxNetwork | undefined>;

export interface ExecutionProfileResolver {
  /** The profile of that name, or nothing where the instance has none of it. */
  resolve(
    clientInstanceId: ClientInstanceId,
    name: string
  ): Promise<ResolvedExecutionProfile | undefined>;
}

/** `store` is absent where the module is off: then only `standard` exists. */
export function createExecutionProfileResolver(options: {
  standard: BoxProfile;
  store?: Pick<ExecutionProfilesStore, "getExecutionProfile">;
}): ExecutionProfileResolver {
  const { standard } = options;
  return {
    async resolve(clientInstanceId, name) {
      if (name === STANDARD_EXECUTION_PROFILE)
        return {
          box: standard,
          image: DEFAULT_EXECUTION_PROFILE_IMAGE,
          network: { mode: "none" },
          env: {}
        };
      const stored = await options.store?.getExecutionProfile({ clientInstanceId, name });
      if (!stored) return undefined;
      const base = boxProfileOfImage(standard, stored.image);
      const box: BoxProfile = { ...base, name: stored.name, revision: stored.revision };
      for (const key of EXECUTION_PROFILE_LIMIT_KEYS) {
        const own = stored.limits[key];
        if (own !== undefined) box[key] = Math.min(own, base[key]);
      }
      return {
        box,
        image: stored.image,
        network: executionProfileNetwork(stored),
        env: executionProfileEnv(stored)
      };
    }
  };
}

/** `standard`'s limits for a box of this image: those of `agent-workspace` allow more processes. */
function boxProfileOfImage(standard: BoxProfile, image: string): BoxProfile {
  return image === AGENT_WORKSPACE_PROFILE_IMAGE
    ? { ...standard, pids: Math.max(standard.pids, AGENT_WORKSPACE_PIDS) }
    : standard;
}

/** What the release decides about this instance's profiles, for the API that writes them. */
export function executionProfileRelease(input: {
  standard: BoxProfile;
  networkRefusal?: ExecutionProfileRelease["networkRefusal"];
  networkWithoutSandboxedRuntime?: boolean;
}): ExecutionProfileRelease {
  const { standard } = input;
  return {
    images: EXECUTION_PROFILE_IMAGES,
    ceilings: {
      cpu: standard.cpu,
      memoryBytes: standard.memoryBytes,
      pids: standard.pids,
      diskBytes: standard.diskBytes,
      commandTimeoutSeconds: standard.commandTimeoutSeconds,
      lifetimeSeconds: standard.lifetimeSeconds,
      idleTimeoutSeconds: standard.idleTimeoutSeconds
    },
    imageCeilings: {
      [AGENT_WORKSPACE_PROFILE_IMAGE]: {
        pids: boxProfileOfImage(standard, AGENT_WORKSPACE_PROFILE_IMAGE).pids
      }
    },
    standardRevision: standard.revision,
    ...(input.networkRefusal ? { networkRefusal: input.networkRefusal } : {}),
    ...(input.networkWithoutSandboxedRuntime ? { networkWithoutSandboxedRuntime: true } : {})
  };
}
