import { randomUUID } from "node:crypto";
import {
  AppError,
  connectionCallError,
  type ConnectorContext,
  type ConnectorEventDefinition,
  type JsonObject
} from "@work-shape/catalyst-core";
import { ConnectionCallSlots, connectionCallLimits } from "./call";
import { readConnection, type ConnectionOperationSourceDeps } from "./connection-reads";
import { invokeConnector } from "./invoke";

/** An event call uses the same credentials, egress checks and admission as a source sync. */
export interface OpenedConnectorEvent {
  event: ConnectorEventDefinition;
  contains(filter: JsonObject): Promise<boolean>;
  poll(
    input: Parameters<ConnectorEventDefinition["poll"]>[1]
  ): ReturnType<ConnectorEventDefinition["poll"]>;
  inspect(
    input: Parameters<ConnectorEventDefinition["inspect"]>[1]
  ): ReturnType<ConnectorEventDefinition["inspect"]>;
}

export interface ConnectorEventSource {
  open(connection: string, event: string, signal: AbortSignal): Promise<OpenedConnectorEvent>;
}

export function createConnectorEventSource(
  deps: ConnectionOperationSourceDeps,
  slots: ConnectionCallSlots
): ConnectorEventSource {
  return {
    async open(name, eventName, signal) {
      const stored = await readConnection(deps, name);
      const type = stored?.type;
      const event = type?.events?.find((candidate) => candidate.name === eventName);
      if (!stored?.config.enabled || !type || !event)
        throw connectionCallError("connection_unavailable");
      if (stored.config.credentialMode !== "shared" || type.privateResults)
        throw new AppError("FORBIDDEN", "Connector events need a shared Connection");

      // Reopen for each poll/inspection, so a large watch never shares one expiring token or
      // deadline across all its subjects. Never hand a type an unbounded credential context.
      const connection = stored;
      const connectorType = type;
      const limits = connectionCallLimits(type);
      async function request<T>(call: (context: ConnectorContext) => Promise<T>): Promise<T> {
        const current = await readConnection(deps, name);
        if (
          !current?.config.enabled ||
          current.assetId !== connection.assetId ||
          current.revision !== connection.revision
        )
          throw connectionCallError("connection_unavailable");
        const { release } = await slots.acquire(connection.assetId, limits, signal);
        const leaseId = randomUUID();
        let admitted = false;
        try {
          const admission = await deps.stores.transaction((tx) =>
            tx.connections.admitSourceCall({
              clientInstanceId: deps.clientInstanceId,
              connectionAssetId: connection.assetId,
              leaseId,
              leaseMs: limits.callTimeoutMs,
              limits: {
                ...connection.config.limits,
                concurrency: Math.min(
                  connection.config.limits?.concurrency ?? limits.maxParallelCalls,
                  limits.maxParallelCalls
                )
              }
            })
          );
          if (!admission.admitted) throw connectionCallError("connection_busy");
          admitted = true;
          const outcome = await invokeConnector<T>(
            deps,
            { ...connection, type: connectorType },
            "source",
            async (session) => session.connector(call(await session.open())),
            { signal }
          );
          if (!outcome.ok) throw outcome.error;
          return outcome.value;
        } finally {
          release();
          if (admitted)
            await deps.stores.connections.releaseSourceCall({
              clientInstanceId: deps.clientInstanceId,
              connectionAssetId: connection.assetId,
              leaseId
            });
        }
      }
      return {
        event,
        contains: (filter) => request((ctx) => event.contains(ctx, { filter })),
        poll: (input) => request((ctx) => event.poll(ctx, input)),
        inspect: (input) => request((ctx) => event.inspect(ctx, input))
      };
    }
  };
}
