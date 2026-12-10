import {
  AppError,
  CONNECTION_ASSET_KIND,
  type ConfigAssetStore,
  type ClientInstanceId,
  type ConnectionConfig,
  type ConnectorEventDefinition,
  type ConnectorEventWatchDefinition,
  type ConnectorTypeRegistry,
  type WorkflowManifest
} from "@work-shape/catalyst-core";
import { connectionConfigSchema } from "@work-shape/catalyst-config-schema";

export interface WorkflowConnectorEventOptions {
  connectorTypes?: ConnectorTypeRegistry;
  connectorEvents?: {
    open(
      connection: string,
      event: string,
      signal: AbortSignal
    ): Promise<{
      event: ConnectorEventDefinition;
      contains(filter: import("@work-shape/catalyst-core").JsonObject): Promise<boolean>;
    }>;
  };
}

/** The same declaration and normalized settings are used at save and publication. */
export function workflowConnectorEventDeclarations(
  manifest: WorkflowManifest,
  connections: readonly unknown[],
  types: ConnectorTypeRegistry | undefined
) {
  return manifest.steps.flatMap((step) =>
    step.type !== "trigger"
      ? []
      : step.triggers.flatMap((trigger) => {
          if (trigger.kind !== "connector_event") return [];
          const connection = connections
            .map((value) => connectionConfigSchema.safeParse(value))
            .find((value) => value.success && value.data.name === trigger.connection);
          if (!connection?.success || !connection.data.enabled)
            throw refusal("connection_unavailable");
          const config: ConnectionConfig = connection.data;
          if (config.credentialMode !== "shared") throw refusal("personal_connection");
          const event = types
            ?.get(config.connectorType)
            ?.events?.find((event) => event.name === trigger.event);
          if (!event) throw refusal("event_unavailable");
          const filter = event.filterSchema.safeParse(trigger.filter);
          if (!filter.success) throw refusal("filter_invalid");
          return [
            {
              connection: trigger.connection,
              event,
              filter: filter.data,
              settle: {
                quietSeconds: trigger.settle?.quietSeconds ?? event.defaultQuietSeconds,
                ...(trigger.settle?.marker === undefined ? {} : { marker: trigger.settle.marker }),
                ...(trigger.settle?.maxWaitHours === undefined
                  ? {}
                  : { maxWaitHours: trigger.settle.maxWaitHours })
              },
              pollSeconds: Math.max(30, event.pollSeconds ?? 60)
            }
          ];
        })
  );
}

export async function workflowConnectorEventWatches(
  options: WorkflowConnectorEventOptions & { clientInstanceId: ClientInstanceId },
  stores: Pick<ConfigAssetStore, "getConfigAsset">,
  manifest: WorkflowManifest,
  checkBoundary: boolean
): Promise<ConnectorEventWatchDefinition[]> {
  const names = new Set(
    manifest.steps.flatMap((step) =>
      step.type === "trigger"
        ? step.triggers.flatMap((trigger) =>
            trigger.kind === "connector_event" ? [trigger.connection] : []
          )
        : []
    )
  );
  const connections = await Promise.all(
    [...names].map((name) =>
      stores.getConfigAsset({
        clientInstanceId: options.clientInstanceId,
        kind: CONNECTION_ASSET_KIND,
        name
      })
    )
  );
  const declarations = workflowConnectorEventDeclarations(
    manifest,
    connections.flatMap((asset) => (asset?.status === "active" ? [asset.config] : [])),
    options.connectorTypes
  );
  return Promise.all(
    declarations.map(async (watch) => {
      if (checkBoundary) {
        if (!options.connectorEvents) throw refusal("event_unavailable");
        const opened = await options.connectorEvents.open(
          watch.connection,
          watch.event.name,
          AbortSignal.timeout(30_000)
        );
        if (!(await opened.contains(watch.filter))) throw refusal("filter_outside_boundary");
      }
      const connectionId = connections.find((asset) => asset?.name === watch.connection)?.id;
      if (!connectionId) throw refusal("connection_unavailable");
      return {
        connectionId,
        event: watch.event.name,
        filter: watch.filter,
        settle: watch.settle,
        pollSeconds: watch.pollSeconds
      };
    })
  );
}

function refusal(reason: string): AppError {
  return new AppError(
    "VALIDATION_FAILED",
    "The connector event trigger is unavailable or invalid",
    {
      reason: `connector_event_${reason}`
    }
  );
}
