import {
  createAgentAssetKind,
  createAppAssetKind,
  createConnectionAssetKind,
  createSkillAssetKind,
  type AgentAssetKindOptions,
  type WorkflowAssetKind
} from "@work-shape/catalyst-server";
import { agentConfigSchema } from "@work-shape/catalyst-config-schema";
import { GENERAL_FEEDBACK_TOOL_NAME } from "@work-shape/catalyst-tool-execution";
import { credentialPublishReachRefusal } from "@work-shape/catalyst-workflows";
import { publishReachReader } from "./workflow-assets";
import {
  ALL_SUBAGENTS,
  ASK_QUESTION_TOOL_NAME,
  CONVERSATION_RENAME_TOOL_NAME,
  RUN_AGENT_TOOL_NAME,
  connectionOperationName,
  createAssetKindRegistry,
  type AgentConfig,
  type ConfigAssetRecord,
  dataStoreOperationName,
  type ModuleSnapshot
} from "@work-shape/catalyst-core";
import type { InstanceConnections } from "./connections";

// A new tool stays closed until its inputs and results are accounted for here.
const OPEN_AGENT_TOOLS = new Set([
  "read_skill", // Reads the agent's skill instructions and bundled resources.
  "propose_skill_change", // Files a proposed skill edit for a person to accept.
  "show_view", // Displays HTML supplied by the agent.
  ASK_QUESTION_TOOL_NAME, // Returns the person's own answer.
  CONVERSATION_RENAME_TOOL_NAME, // Returns the title the agent just supplied.
  GENERAL_FEEDBACK_TOOL_NAME, // Sends feedback to the operators without reading a source.
  RUN_AGENT_TOOL_NAME // Its targets are checked recursively below, including self calls.
]);

type AgentPublishCheck = Parameters<AgentAssetKindOptions["checkPublishReach"]>[0];

function readableSubagent(input: AgentPublishCheck, asset: ConfigAssetRecord | undefined) {
  if (
    !asset ||
    !input.access.authorize("agent.read", {
      kind: "agent",
      name: asset.name,
      assetId: asset.id,
      ...(asset.scope.kind === "workspace" ? { workspaceId: asset.scope.workspaceId } : {})
    }).allowed
  )
    return undefined;
  const agent = agentConfigSchema.safeParse(asset.config).data;
  return agent?.name === asset.name ? agent : undefined;
}

/** Agent proposals live separately. Only the root comes from the proposed revision. */
async function agentReach(root: AgentConfig, input: AgentPublishCheck) {
  const agents = new Map<string, ConfigAssetRecord>();
  if (root.subagentNames?.length) {
    const assets =
      input.assets ??
      (await input.stores.configAssets.listActiveConfigAssets({
        clientInstanceId: input.clientInstanceId,
        kind: "agent"
      }));
    for (const asset of assets) if (asset.kind === "agent") agents.set(asset.name, asset);
  }
  const toolNames = new Set<string>();
  const knowledgeBases = new Set<string>();
  let unreadableSubagents = 0;
  let expandedAll = false;
  // Set iteration visits each name once, including names discovered during the walk.
  const pending = new Set([root.name]);
  for (const name of pending) {
    const agent = name === root.name ? root : readableSubagent(input, agents.get(name));
    if (!agent) {
      unreadableSubagents++;
      continue;
    }
    for (const tool of agent.toolNames) if (!OPEN_AGENT_TOOLS.has(tool)) toolNames.add(tool);
    for (const base of agent.knowledgeBases ?? []) knowledgeBases.add(base);
    if (agent.subagentNames === ALL_SUBAGENTS) {
      // A wildcard can run as different people in different workspaces. Check every live agent.
      if (!expandedAll) for (const other of agents.keys()) pending.add(other);
      expandedAll = true;
    } else {
      for (const child of agent.subagentNames ?? []) pending.add(child);
    }
  }
  return { toolNames, knowledgeBases, unreadableSubagents };
}

export function createInstanceAgentAssetKind(
  options: Omit<AgentAssetKindOptions, "checkPublishReach">
) {
  return createAgentAssetKind({
    ...options,
    async checkPublishReach(input) {
      const { clientInstanceId, stores, access, actor } = input;
      const agent = agentConfigSchema.parse(input.config);
      const refusal = await credentialPublishReachRefusal(
        { kind: "agent", name: agent.name },
        () => agentReach(agent, input),
        actor,
        publishReachReader(clientInstanceId, stores, access)
      );
      if (refusal) throw refusal;
    }
  });
}

/** The whole revision counts, including actions unchanged since the previous publish. */
export function createInstanceAppAssetKind() {
  return createAppAssetKind({
    async checkPublishReach(input, actions) {
      const { clientInstanceId, stores, access, actor, config, workflowConfigs } = input;
      const name = config.name;
      if (typeof name !== "string") throw new Error("Missing App name");
      const operations = new Set<string>();
      const children = new Set<string>();
      for (const action of actions) {
        if (action.kind === "workflow") children.add(action.workflow);
        else if (action.kind === "sql") {
          const verb = action.effect === "reading" ? "query" : "insert";
          operations.add(dataStoreOperationName(action.dataStore, verb));
        } else operations.add(connectionOperationName(action.connection, action.operation));
      }
      const refusal = await credentialPublishReachRefusal(
        { kind: "app", name },
        { id: name, operations, children },
        actor,
        publishReachReader(clientInstanceId, stores, access, workflowConfigs)
      );
      if (refusal) throw refusal;
    }
  });
}

/**
 * Every asset kind of this build. A later kind is one more registration in this list; a
 * module's kinds come with its assembly.
 */
export function createInstanceAssetKinds(input: {
  agent: Parameters<typeof createInstanceAgentAssetKind>[0];
  skill: Parameters<typeof createSkillAssetKind>[0];
  connections: InstanceConnections | undefined;
  modules: ModuleSnapshot;
  /** The kinds the capabilities bring, in the order of the capabilities. */
  capabilityKinds: readonly WorkflowAssetKind[];
  moduleKinds: readonly WorkflowAssetKind[];
}) {
  return createAssetKindRegistry([
    createInstanceAgentAssetKind(input.agent),
    createSkillAssetKind(input.skill),
    ...(input.connections ? [createConnectionAssetKind(input.connections)] : []),
    ...input.capabilityKinds,
    ...(input.modules.isEnabled("apps") ? [createInstanceAppAssetKind()] : []),
    ...input.moduleKinds
  ]);
}
