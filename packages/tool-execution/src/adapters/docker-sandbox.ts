import { z } from "zod";
import { defineProvider } from "@work-shape/catalyst-core";
import { DEFAULT_BOX_SLOTS } from "../box/box-profile";
import { DockerWorkspaceCommandProcessExecutor } from "../docker-workspace-command-runner";

const dockerSandboxConfigSchema = z.object({
  image: z.string().min(1),
  /**
   * The release's `agent-workspace` image (the runner with Chromium and Playwright), for boxes
   * whose execution profile names it. A deployment sets it per release in
   * `EXECUTION_WORKSPACE_AGENT_WORKSPACE_IMAGE`.
   */
  agentWorkspaceImage: z.string().min(1).optional(),
  cpuCount: z.number().positive().default(1),
  memoryBytes: z
    .number()
    .int()
    .positive()
    .default(4 * 1024 * 1024 * 1024),
  pidsLimit: z.number().int().positive().default(128),
  /** How many boxes of agent steps run at once (agent-workspace.md, Slots). */
  boxSlots: z.number().int().positive().default(DEFAULT_BOX_SLOTS),
  /**
   * A network endpoint of a Docker engine on another host. With it the entry must state a
   * `region`. A socket path or any other host path is not accepted: absent means the Docker
   * client's own default, the engine on this host.
   */
  endpoint: z
    .string()
    .regex(/^(?:tcp|ssh):\/\/[^/\s]+$/u, "must be a tcp:// or ssh:// endpoint, never a path")
    .optional(),
  /**
   * Lets a box with network run without gVisor where the engine has none: for development
   * machines (Docker Desktop on macOS). Every networked profile then carries a warning. Refused
   * together with an `endpoint` on another host and on an instance with
   * `instance.holdsProductionData`.
   */
  allowNetworkWithoutSandboxedRuntime: z.boolean().default(false)
});

/**
 * Runs each workspace command in its own container. The container has no network and a
 * read-only root file system; both are fixed here and are not settings.
 */
export const dockerSandboxProvider = defineProvider({
  port: "sandbox",
  type: "docker",
  configSchema: dockerSandboxConfigSchema,
  // The Docker client's own default is the engine on this host. An endpoint names another
  // host, which then receives the workspace files and must state its region.
  external: (config) => config.endpoint !== undefined,
  create(config) {
    return new DockerWorkspaceCommandProcessExecutor({
      image: config.image,
      endpoint: config.endpoint,
      networkMode: "none",
      readOnlyRootFilesystem: true,
      cpuCount: config.cpuCount,
      memoryBytes: config.memoryBytes,
      pidsLimit: config.pidsLimit,
      boxSlots: config.boxSlots,
      ...(config.agentWorkspaceImage ? { agentWorkspaceImage: config.agentWorkspaceImage } : {}),
      allowNetworkWithoutSandboxedRuntime: config.allowNetworkWithoutSandboxedRuntime
    });
  },
  async check(executor, { signal }) {
    return (await executor.engineAnswers(signal))
      ? { ok: true }
      : { ok: false, errorClass: "unreachable" };
  },
  describe(config) {
    return {
      image: config.image,
      ...(config.agentWorkspaceImage ? { agentWorkspaceImage: config.agentWorkspaceImage } : {}),
      cpuCount: config.cpuCount,
      memoryBytes: config.memoryBytes,
      pidsLimit: config.pidsLimit,
      boxSlots: config.boxSlots,
      ...(config.allowNetworkWithoutSandboxedRuntime
        ? { allowNetworkWithoutSandboxedRuntime: true }
        : {}),
      ...(config.endpoint ? { endpointHost: new URL(config.endpoint).host } : {})
    };
  }
});
