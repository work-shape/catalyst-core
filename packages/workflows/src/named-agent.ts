import {
  WORKFLOW_ASSET_KIND,
  availabilityOffersNowhere,
  isAgentAvailableInWorkspace,
  type ActorAccess,
  type ClientInstanceId,
  type CollaborationWorkspaceStore,
  type ConfigAssetRecord,
  type ConfigAssetStore
} from "@work-shape/catalyst-core";

// The agent an `agent` step names (AW-3): an Agent asset of the instance or of the Workflow's
// own workspace, as `run_agent` resolves one. The step runs its live revision, taken when the
// step starts and recorded on the Agent Run; publishing asks the same of it.

const AGENT_ASSET_KIND = "agent";
const AGENT_USE = "agent.use";

/** Why a step cannot run the agent it names. */
export type NamedAgentRefusal = "agent_unavailable" | "agent_outside_workspace";

/** What is read to decide whether a Workflow may run the agent a step names. */
export interface NamedAgentSources {
  configAssets: Pick<
    ConfigAssetStore,
    "getConfigAsset" | "agentAwaitsFirstPublish" | "listAgentAvailability"
  >;
  workspaces: Pick<CollaborationWorkspaceStore, "getWorkspace">;
}

/**
 * The live revision of the agent a step of `workflow` names, or why there is none to run: the
 * agent is gone or still awaits its first publish, a workspace other than the Workflow's owns
 * it, or an instance agent is not offered in the Workflow's workspace (in an instance Workflow:
 * in any workspace). Asked at publish and again as each step starts, so an agent taken away
 * later stops the steps that name it.
 */
export async function namedAgentRevision(
  sources: NamedAgentSources,
  input: { clientInstanceId: ClientInstanceId; agent: string; workflow: string }
): Promise<{ asset: ConfigAssetRecord; revisionId: string } | { refused: NamedAgentRefusal }> {
  const { clientInstanceId } = input;
  const { configAssets } = sources;
  const asset = await configAssets.getConfigAsset({
    clientInstanceId,
    kind: AGENT_ASSET_KIND,
    name: input.agent
  });
  if (
    asset?.status !== "active" ||
    (await configAssets.agentAwaitsFirstPublish({ clientInstanceId, agentName: input.agent }))
  )
    return { refused: "agent_unavailable" };
  const workflow = await configAssets.getConfigAsset({
    clientInstanceId,
    kind: WORKFLOW_ASSET_KIND,
    name: input.workflow
  });
  const workspaceId = workflow?.scope.kind === "workspace" ? workflow.scope.workspaceId : undefined;
  if (asset.scope.kind === "workspace") {
    if (workspaceId !== asset.scope.workspaceId) return { refused: "agent_outside_workspace" };
  } else {
    // An instance agent runs in a workspace's Workflow where it is offered in that workspace,
    // and in an instance Workflow where it is offered anywhere: a hidden agent runs nowhere.
    const availability = (
      await configAssets.listAgentAvailability({ clientInstanceId, agentName: input.agent })
    ).get(input.agent);
    if (workspaceId === undefined) {
      if (availabilityOffersNowhere(availability)) return { refused: "agent_unavailable" };
    } else {
      const workspace = await sources.workspaces.getWorkspace(clientInstanceId, workspaceId);
      if (!workspace || !isAgentAvailableInWorkspace(availability, workspace))
        return { refused: "agent_unavailable" };
    }
  }
  return { asset, revisionId: asset.activeRevisionId };
}

/**
 * Whether an account may run the agent: where the agent is limited to holders of `agent.use`
 * (AGENT-USE-1), it holds the right on it. Publish asks it of the Workflow's account with its
 * other rights; each step asks it again of the account it acts as.
 */
export async function namedAgentUsable(
  configAssets: Pick<ConfigAssetStore, "listAgentUseLimits">,
  input: { clientInstanceId: ClientInstanceId; asset: ConfigAssetRecord; access: ActorAccess }
): Promise<boolean> {
  const limited = await configAssets.listAgentUseLimits({
    clientInstanceId: input.clientInstanceId,
    agentName: input.asset.name
  });
  if (!limited.has(input.asset.name)) return true;
  return input.access.authorize(AGENT_USE, {
    kind: AGENT_ASSET_KIND,
    name: input.asset.name,
    assetId: input.asset.id,
    ...(input.asset.scope.kind === "workspace"
      ? { workspaceId: input.asset.scope.workspaceId }
      : {})
  }).allowed;
}
