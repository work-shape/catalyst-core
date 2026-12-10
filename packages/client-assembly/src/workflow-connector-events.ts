import {
  AppError,
  CONNECTION_ASSET_KIND,
  type ConfigAssetStore,
  type ClientInstanceId,
  type ConnectionConfig,
  type ConnectorEventDefinition,
  type ConnectorEventWatchDefinition,
  type ConnectorTypeRegistry,
  type JsonObject,
  type WorkflowManifest,
  CONNECTOR_EVENT_DEFAULT_MAX_WAIT_HOURS
} from "@work-shape/catalyst-core";
import { connectionConfigSchema } from "@work-shape/catalyst-config-schema";
import { workflowDefinitionRefusal } from "@work-shape/catalyst-workflows";
import { workflowWithinIssues } from "./workflow-within";

export interface WorkflowConnectorEventOptions {
  connectorTypes?: ConnectorTypeRegistry;
  connectorEvents?: {
    open(
      connection: string,
      event: string,
      signal: AbortSignal
    ): Promise<{
      event: ConnectorEventDefinition;
      contains(filter: JsonObject): Promise<boolean>;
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
          const type = types?.get(config.connectorType);
          // What such a type answers is one person's to read: it never starts a shared run.
          if (type?.privateResults) throw refusal("personal_connection");
          const event = type?.events?.find((event) => event.name === trigger.event);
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
                maxWaitHours: trigger.settle?.maxWaitHours ?? CONNECTOR_EVENT_DEFAULT_MAX_WAIT_HOURS
              },
              pollSeconds: Math.max(30, event.pollSeconds ?? 60)
            }
          ];
        })
  );
}

/** The trigger's Connections as `stores` hold them: in a transaction, those it wrote too. */
async function triggerConnections(
  clientInstanceId: ClientInstanceId,
  stores: Pick<ConfigAssetStore, "getConfigAsset">,
  manifest: WorkflowManifest
) {
  const names = new Set(
    manifest.steps.flatMap((step) =>
      step.type === "trigger"
        ? step.triggers.flatMap((trigger) =>
            trigger.kind === "connector_event" ? [trigger.connection] : []
          )
        : []
    )
  );
  const assets = await Promise.all(
    [...names].map((name) =>
      stores.getConfigAsset({ clientInstanceId, kind: CONNECTION_ASSET_KIND, name })
    )
  );
  return assets.flatMap((asset) => (asset?.status === "active" ? [asset] : []));
}

/** The watches a published revision names, read in the publish transaction; no outside call. */
export async function workflowConnectorEventWatches(
  options: WorkflowConnectorEventOptions & { clientInstanceId: ClientInstanceId },
  stores: Pick<ConfigAssetStore, "getConfigAsset">,
  manifest: WorkflowManifest
): Promise<ConnectorEventWatchDefinition[]> {
  const connections = await triggerConnections(options.clientInstanceId, stores, manifest);
  const configs = connections.map((asset) => asset.config);
  const declarations = workflowConnectorEventDeclarations(
    manifest,
    configs,
    options.connectorTypes
  );
  // A `within` grant narrows to the kind of container the event is about (AW-3).
  const within = workflowWithinIssues(manifest, declarations, configs, options.connectorTypes);
  if (within.length > 0) throw workflowDefinitionRefusal(manifest.id, within);
  return declarations.map((watch) => {
    const connectionId = connections.find((asset) => asset.name === watch.connection)?.id;
    if (!connectionId) throw refusal("connection_unavailable");
    return {
      connectionId,
      event: watch.event.name,
      filter: watch.filter,
      settle: watch.settle,
      pollSeconds: watch.pollSeconds
    };
  });
}

/**
 * Asks each trigger's Connection whether its boundary holds the filter: an outside call, so
 * it runs before the publish transaction opens, against the committed Connections. A push
 * that creates a Connection with the Workflow has committed both before it publishes.
 */
export async function checkWorkflowConnectorEventBoundaries(
  options: WorkflowConnectorEventOptions & { clientInstanceId: ClientInstanceId },
  stores: Pick<ConfigAssetStore, "getConfigAsset">,
  manifest: WorkflowManifest
): Promise<void> {
  const connections = await triggerConnections(options.clientInstanceId, stores, manifest);
  const declarations = workflowConnectorEventDeclarations(
    manifest,
    connections.map((asset) => asset.config),
    options.connectorTypes
  );
  for (const watch of declarations) {
    if (!options.connectorEvents) throw refusal("event_unavailable");
    const opened = await options.connectorEvents.open(
      watch.connection,
      watch.event.name,
      AbortSignal.timeout(30_000)
    );
    if (!(await opened.contains(watch.filter))) throw refusal("filter_outside_boundary");
  }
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
