import {
  AppError,
  DATA_STORE_ASSET_KIND,
  DATA_STORE_OPERATION_PREFIX,
  DATA_STORE_OPERATION_RIGHTS,
  KNOWLEDGE_BASE_ASSET_KIND,
  ownerOnlyResource,
  type ActorAccess,
  type AgentConfig,
  type CollaborationWorkspace,
  type ConfigAssetRecord
} from "@work-shape/catalyst-core";
import { assetOfOperation } from "../asset-kinds/operation-reference";
import { readDefinitionField } from "../asset-kinds/shared";
import type { AssetWorkflowOptions } from "../types";
import { getWorkspaceAssetSnapshot } from "../workspaces/agent-availability";
import { accessResource } from "./asset-access";

/**
 * The agent of a Personal Workspace never exceeds its person (PERSONAL-BUILD-1). One person
 * builds it there alone, so what a write adds to it is what they may use themselves: each tool
 * of an asset and each Knowledge Base by its use right on the stored asset, and each model
 * binding among those of the agents offered to them there, unless they manage models. What the
 * stored definition already carries is not asked again. A built-in tool needs no right here:
 * each call of it is decided by the person's own rights and policy at run time.
 */
export async function personalAgentReachRefusal(
  options: AssetWorkflowOptions,
  access: ActorAccess,
  workspace: CollaborationWorkspace,
  agent: AgentConfig,
  stored: unknown
): Promise<AppError | undefined> {
  if (workspace.kind !== "personal") return undefined;
  const storedTools = new Set(namesOf(stored, "toolNames"));
  for (const toolName of agent.toolNames) {
    if (storedTools.has(toolName)) continue;
    const target = assetOfOperation(toolName);
    if (target === undefined) continue;
    if (!(await usesAsset(options, access, target.kind, target.name, toolName))) {
      return new AppError("FORBIDDEN", `You may not use the tool '${toolName}' yourself`, {
        reason: "tool_not_usable",
        toolName
      });
    }
  }
  const storedKnowledgeBases = new Set(namesOf(stored, "knowledgeBases"));
  for (const name of agent.knowledgeBases ?? []) {
    if (storedKnowledgeBases.has(name)) continue;
    if (!(await usesAsset(options, access, KNOWLEDGE_BASE_ASSET_KIND, name))) {
      return new AppError("FORBIDDEN", `You may not use the Knowledge Base '${name}' yourself`, {
        reason: "knowledge_base_not_usable",
        knowledgeBase: name
      });
    }
  }
  const storedBindings = new Set(bindingsOf(stored));
  const added = bindingsOf(agent).filter((id) => !storedBindings.has(id));
  // A provider named without a binding runs the agent on that provider's model, so it is a
  // model choice like a binding: one the person already runs on, or the instance's default.
  const defaultProvider = options.configAssets.validationRefs.modelProviderIds[0];
  const provider = agent.modelProviderId;
  const addsProvider =
    provider !== undefined &&
    provider !== defaultProvider &&
    provider !== readDefinitionField(stored, "modelProviderId");
  if (added.length === 0 && !addsProvider) return undefined;
  if (
    access.authorize("agent_models.manage", { kind: "agent", workspaceId: workspace.id }).allowed
  ) {
    return undefined;
  }
  const offered = await getWorkspaceAssetSnapshot(
    options,
    { kind: "personal", id: workspace.id },
    access
  );
  const usable = new Set(offered.agents.flatMap((candidate) => bindingsOf(candidate)));
  const modelBindingId = added.find((id) => !usable.has(id));
  if (modelBindingId !== undefined) {
    return new AppError(
      "FORBIDDEN",
      `You may not use the model binding '${modelBindingId}' yourself`,
      { reason: "model_not_usable", modelBindingId }
    );
  }
  if (
    addsProvider &&
    !offered.agents.some((candidate) => (candidate.modelProviderId ?? defaultProvider) === provider)
  ) {
    return new AppError("FORBIDDEN", `You may not use the model provider '${provider}' yourself`, {
      reason: "model_not_usable",
      modelProviderId: provider
    });
  }
  return undefined;
}

/**
 * Whether the writer may use the stored asset: its kind's use right, a Data Store's the right
 * its verb needs, a kind without one (a code tool) its write right. An asset that is not stored
 * is no asset of the writer's to use; the set's validation answers for the name.
 */
async function usesAsset(
  options: AssetWorkflowOptions,
  access: ActorAccess,
  kindName: string,
  name: string,
  operation?: string
): Promise<boolean> {
  const kind = options.configAssets.kinds.get(kindName);
  if (kind === undefined) return true;
  const record: ConfigAssetRecord | undefined = await options.configAssets.store.getConfigAsset({
    clientInstanceId: options.clientInstanceId,
    kind: kindName,
    name
  });
  if (record === undefined || record.status !== "active") return true;
  const action =
    kindName === DATA_STORE_ASSET_KIND && operation !== undefined
      ? dataStoreRight(operation, name)
      : (kind.actions.use ?? kind.actions.write);
  return access.authorize(action, {
    ...accessResource(kindName, name, record.scope, record.id, record.appAvailability),
    ...ownerOnlyResource(record.config)
  }).allowed;
}

/** The right a Data Store's operation needs, by its verb; an unknown verb its write right. */
function dataStoreRight(operation: string, store: string): string {
  const verb = operation.slice(DATA_STORE_OPERATION_PREFIX.length + store.length + 1);
  return (
    Object.entries(DATA_STORE_OPERATION_RIGHTS).find(([candidate]) => candidate === verb)?.[1] ??
    "data_store.write"
  );
}

function namesOf(definition: unknown, field: string): string[] {
  const names = readDefinitionField(definition, field);
  return Array.isArray(names)
    ? names.filter((name): name is string => typeof name === "string")
    : [];
}

/** The model bindings an agent names: its own and those a person may choose. */
function bindingsOf(definition: unknown): string[] {
  const own = readDefinitionField(definition, "modelBindingId");
  return [
    ...(typeof own === "string" ? [own] : []),
    ...namesOf(definition, "userSelectableModelBindingIds")
  ];
}
