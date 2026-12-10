import type { Asset } from "@work-shape/catalyst-api-contract";
import {
  CONNECTION_ASSET_KIND,
  type ClientInstanceId,
  type PlatformStores
} from "@work-shape/catalyst-core";

/** Only status, never a filter, subject payload or adapter error, reaches the Workflow page. */
export async function workflowConnectorEventState(
  stores: PlatformStores,
  clientInstanceId: ClientInstanceId,
  workflowId: string
): Promise<NonNullable<Asset["connectorEventWatches"]>> {
  const states: NonNullable<Asset["connectorEventWatches"]> = [];
  const connections = await stores.configAssets.listActiveConfigAssets({
    clientInstanceId,
    kind: CONNECTION_ASSET_KIND
  });
  for (const watch of await stores.connectorEvents.listWatches({ clientInstanceId })) {
    if (
      !(await stores.connectorEvents.workflowIds({ clientInstanceId, watchId: watch.id })).includes(
        workflowId
      )
    )
      continue;
    const connection = connections.find((asset) => asset.id === watch.connectionId);
    const binding = await stores.connections.getConnectionBinding({
      clientInstanceId,
      connectionAssetId: watch.connectionId,
      subject: "shared"
    });
    const paused =
      binding?.state === "needs_reconnect" || watch.lastError === "connection_needs_reconnect";
    const settling = (
      await stores.connectorEvents.listSubjects({
        clientInstanceId,
        watchId: watch.id,
        states: ["settling"]
      })
    ).length;
    states.push({
      id: watch.id,
      event: watch.event,
      connection: connection?.name ?? watch.connectionId,
      state: paused
        ? "paused"
        : watch.lastError || connection?.config?.enabled !== true
          ? "failing"
          : watch.cursor === undefined
            ? "starting"
            : settling > 0
              ? "settling"
              : "watching",
      settling,
      ...(watch.lastPolledAt ? { lastPolledAt: watch.lastPolledAt } : {})
    });
  }
  return states;
}
