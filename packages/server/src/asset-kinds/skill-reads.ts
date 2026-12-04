import type { ConfigAssetRecord, JsonObject } from "@work-shape/catalyst-core";
import { SKILL_APPROVE_ACTION, skillApproveResource } from "../approvals/skill-approval";
import { accessResource } from "../assets/asset-access";
import { assetTitle } from "../assets/asset-reference-labels";
import {
  loadStoredAssets,
  pendingSharedDrafts,
  withPublishedConfigs
} from "../assets/asset-write-rules";
import type { AssetKindReads } from "../types";
import { readDefinitionField } from "./shared";

/**
 * What a read of a skill answers beside every kind's: the agents that keep it from its delete,
 * for who may delete it (SKILL-DEL-1). A save of a stored skill that a policy holds files a
 * request `skill.approve` on that skill decides too.
 */
export const SKILL_ASSET_READS: AssetKindReads = {
  async detail({ options, call, asset, allowed, locale }) {
    if (!allowed.includes("delete")) return {};
    const stored = await loadStoredAssets(options);
    const listing = await agentsListingSkill({
      name: asset.name,
      assets: (kind) => withPublishedConfigs(options, stored.assets, kind),
      drafts: (assetIds) => pendingSharedDrafts(options, assetIds)
    });
    // Those the caller may read by name and title, the others counted.
    const readable = listing.filter(
      (agent) =>
        call.access.authorize(
          "agent.read",
          accessResource(agent.kind, agent.name, agent.scope, agent.id)
        ).allowed
    );
    const unread = listing.length - readable.length;
    return {
      ...(readable.length
        ? {
            listedBy: readable.map((agent) => ({
              name: agent.name,
              title: assetTitle(
                options.configAssets.kinds.kinds,
                agent.kind,
                agent.name,
                agent.publishedConfig ?? agent.config ?? {},
                locale
              )
            }))
          }
        : {}),
      ...(unread ? { listedByUnread: unread } : {})
    };
  },
  heldSaveDecider: (stored) => ({
    permission: SKILL_APPROVE_ACTION,
    resource: skillApproveResource(stored.name, stored.scope, stored.id)
  })
};

/**
 * The agents that list the skill, in their draft, their live revision or their pending shared
 * draft, sorted by name: while one does, the skill is not deleted (SKILL-DEL-1).
 */
export async function agentsListingSkill(input: {
  name: string;
  assets(kind: string): Promise<readonly ConfigAssetRecord[]>;
  drafts(assetIds: readonly string[]): Promise<ReadonlyMap<string, JsonObject>>;
}): Promise<ConfigAssetRecord[]> {
  const agents = await input.assets("agent");
  const pending = await input.drafts(agents.map((agent) => agent.id));
  return agents
    .filter((agent) =>
      [agent.config, agent.publishedConfig, pending.get(agent.id)].some((config) =>
        skillNamesOf(config).includes(input.name)
      )
    )
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** The skills an agent's config lists; none where it lists none or is not there. */
function skillNamesOf(config: unknown): string[] {
  const names = readDefinitionField(config, "skillNames");
  return Array.isArray(names)
    ? names.filter((value): value is string => typeof value === "string")
    : [];
}
