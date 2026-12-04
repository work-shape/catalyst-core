import {
  agentConfigSchema,
  resolveStoredAgentReferences
} from "@work-shape/catalyst-config-schema";
import { asCollaborationWorkspaceId } from "@work-shape/catalyst-core";
import { agentDependencyAvailability } from "../assets/agent-dependency-availability";
import type { AssetKindReads, AssetWorkflowOptions } from "../types";

/**
 * What a read of an agent answers beside every kind's: what of its tools, skills and models
 * this instance lacks, whether its use is granted, and, for who may change or publish it, what
 * it depends on where it is offered.
 */
export const AGENT_ASSET_READS: AssetKindReads = {
  async detail({ options, call, asset, resource, config, query, availability }) {
    const useLimits = await options.configAssets.store.listAgentUseLimits({
      clientInstanceId: options.clientInstanceId,
      agentName: asset.name
    });
    const status = await agentStatus(options, config);
    return {
      ...status,
      agentUse: useLimits.has(asset.name) ? "granted" : "everyone",
      ...(call.access.authorize("agent.write", resource).allowed ||
      call.access.authorize("agent.publish", resource).allowed
        ? {
            dependencyAvailability: await agentDependencyAvailability(
              options,
              call,
              config,
              query.availabilityMode
                ? {
                    mode: query.availabilityMode,
                    personalWorkspaces: query.availabilityPersonalWorkspaces === "true",
                    collaborationWorkspaceIds: (
                      query.availabilityWorkspaceIds?.split(",").filter(Boolean) ?? []
                    ).map(asCollaborationWorkspaceId)
                  }
                : availability
            )
          }
        : {})
    };
  }
};

/** What of the tools, skills and models the agent names this instance lacks. */
async function agentStatus(options: AssetWorkflowOptions, config: unknown) {
  const assets = await options.configAssets.store.listActiveConfigAssets({
    clientInstanceId: options.clientInstanceId,
    withoutSkillResources: true
  });
  const { agent: _effective, ...status } = resolveStoredAgentReferences(
    agentConfigSchema.parse(config),
    assets.filter((asset) => asset.kind === "skill").map((asset) => asset.name),
    {
      ...options.configAssets.validationRefs,
      offToolModule: (name) => options.modules.offModuleOf("tool", name)
    }
  );
  return status;
}
