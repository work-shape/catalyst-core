import {
  WORKFLOW_ASSET_KIND,
  type ClientInstanceId,
  type ConfigAssetRecord,
  type ConfigAssetStore
} from "@work-shape/catalyst-core";

// The agent an `agent` step names (AW-3): an Agent asset of the instance or of the Workflow's
// own workspace, as `run_agent` resolves one. The step runs its live revision, taken when the
// step starts and recorded on the Agent Run; publishing asks the same of it.

const AGENT_ASSET_KIND = "agent";

/** Why a step cannot run the agent it names. */
export type NamedAgentRefusal = "agent_unavailable" | "agent_outside_workspace";

/**
 * The live revision of the agent a step of `workflow` names, or why there is none to run: the
 * agent is gone or still awaits its first publish, or a workspace other than the Workflow's
 * owns it.
 */
export async function namedAgentRevision(
  configAssets: Pick<ConfigAssetStore, "getConfigAsset" | "agentAwaitsFirstPublish">,
  input: { clientInstanceId: ClientInstanceId; agent: string; workflow: string }
): Promise<{ asset: ConfigAssetRecord; revisionId: string } | { refused: NamedAgentRefusal }> {
  const { clientInstanceId } = input;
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
  if (asset.scope.kind === "workspace") {
    const workflow = await configAssets.getConfigAsset({
      clientInstanceId,
      kind: WORKFLOW_ASSET_KIND,
      name: input.workflow
    });
    if (
      workflow?.scope.kind !== "workspace" ||
      workflow.scope.workspaceId !== asset.scope.workspaceId
    )
      return { refused: "agent_outside_workspace" };
  }
  return { asset, revisionId: asset.activeRevisionId };
}
