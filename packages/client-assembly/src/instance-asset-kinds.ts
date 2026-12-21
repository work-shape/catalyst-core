import {
  createAgentAssetKind,
  createAppAssetKind,
  createConnectionAssetKind,
  createSkillAssetKind,
  type WorkflowAssetKind
} from "@work-shape/catalyst-server";
import { credentialPublishReachRefusal } from "@work-shape/catalyst-workflows";
import { publishReachReader } from "./workflow-assets";
import {
  connectionOperationName,
  createAssetKindRegistry,
  dataStoreOperationName,
  type ModuleSnapshot
} from "@work-shape/catalyst-core";
import type { InstanceConnections } from "./connections";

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
