import {
  createAgentAssetKind,
  createAppAssetKind,
  createConnectionAssetKind,
  createSkillAssetKind,
  type WorkflowAssetKind
} from "@work-shape/catalyst-server";
import { APP_ASSET_KIND } from "@work-shape/catalyst-api-contract";
import { compiledActionsOf, type CompiledAppAction } from "@work-shape/catalyst-app-build";
import {
  credentialAppUseRefusal,
  credentialPublishReachRefusal,
  type WorkflowEngineOptions
} from "@work-shape/catalyst-workflows";
import { createWorkflowAssetDefinitions, publishReachReader } from "./workflow-assets";
import {
  connectionOperationName,
  createAssetKindRegistry,
  dataStoreOperationName,
  isJsonObject,
  type ModuleSnapshot
} from "@work-shape/catalyst-core";
import type { InstanceConnections } from "./connections";

/** The whole revision counts, including actions unchanged since the previous publish. */
function appReach(name: string, actions: readonly CompiledAppAction[]) {
  const operations = new Set<string>();
  const children = new Set<string>();
  for (const action of actions) {
    if (action.kind === "workflow") children.add(action.workflow);
    else if (action.kind === "sql") {
      const verb = action.effect === "reading" ? "query" : "insert";
      operations.add(dataStoreOperationName(action.dataStore, verb));
    } else operations.add(connectionOperationName(action.connection, action.operation));
  }
  return { id: name, operations, children };
}

/** Read the calling revision even if a different one has since been published. */
export const appRevisionReach: NonNullable<WorkflowEngineOptions["appReach"]> = async ({
  clientInstanceId,
  configAssets,
  name,
  revisionId
}) => {
  const address = { clientInstanceId, kind: APP_ASSET_KIND, name };
  const asset = await configAssets.getConfigAsset(address);
  if (asset?.status !== "active" || asset.scope.kind !== "workspace") return undefined;
  const revision = await configAssets.getConfigAssetRevisionById({ ...address, revisionId });
  const manifest = revision?.config?.manifest;
  if (!isJsonObject(manifest) || !Array.isArray(manifest.actions)) return undefined;
  const actions = compiledActionsOf(manifest);
  // A malformed action omitted by the reader could hide a closed operation.
  if (actions.length !== manifest.actions.length) return undefined;
  return appReach(name, actions);
};

export function createInstanceAppAssetKind() {
  return createAppAssetKind({
    async checkPublishReach(input, actions) {
      const { clientInstanceId, stores, access, actor, config, workflowConfigs } = input;
      const name = config.name;
      if (typeof name !== "string") throw new Error("Missing App name");
      const refusal = await credentialPublishReachRefusal(
        { kind: "app", name },
        appReach(name, actions),
        actor,
        publishReachReader(clientInstanceId, stores, access, workflowConfigs)
      );
      if (refusal) throw refusal;
    },
    async checkUseReach({ clientInstanceId, configAssets, name, actions }) {
      const definitions = createWorkflowAssetDefinitions({ clientInstanceId, configAssets });
      const refusal = await credentialAppUseRefusal(appReach(name, actions), {
        clientInstanceId,
        configAssets,
        definitions
      });
      if (refusal) throw refusal;
    }
  });
}

/**
 * Every asset kind of this build. A later kind is one more registration in this list; a
 * module's kinds come with its assembly.
 */
export function createInstanceAssetKinds(input: {
  agent: Parameters<typeof createAgentAssetKind>[0];
  skill: Parameters<typeof createSkillAssetKind>[0];
  connections: InstanceConnections | undefined;
  modules: ModuleSnapshot;
  /** The kinds the capabilities bring, in the order of the capabilities. */
  capabilityKinds: readonly WorkflowAssetKind[];
  moduleKinds: readonly WorkflowAssetKind[];
}) {
  return createAssetKindRegistry([
    createAgentAssetKind(input.agent),
    createSkillAssetKind(input.skill),
    ...(input.connections ? [createConnectionAssetKind(input.connections)] : []),
    ...input.capabilityKinds,
    ...(input.modules.isEnabled("apps") ? [createInstanceAppAssetKind()] : []),
    ...input.moduleKinds
  ]);
}
