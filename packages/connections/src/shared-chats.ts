import {
  connectionOperationName,
  effectiveSharedChatUse,
  type ConnectorTypeDefinition,
  type SharedChatCall,
  type SharedChatLimit,
  type SharedChatSetBy,
  type SharedChatUse
} from "@work-shape/catalyst-core";
import type { ConnectionOperationSourceDeps, StoredConnection } from "./connection-reads";

// A person's own Connections in chats others read (SPC-2, connections-and-secrets.md, "Personal
// Connections in shared chats", points 2 and 3). Only an operation a release's own catalog marks
// `answersStatusOnly` runs there, after its sender's confirmation, and only where neither the
// person nor the administration keeps the Connection out.

/**
 * Whether the operation answers only status and ids the call made: by its Connector type's own
 * catalog, never by what an outside system or an admin described.
 */
export function answersStatusOnly(
  type: Pick<ConnectorTypeDefinition, "catalog"> | undefined,
  operationName: string
): boolean {
  return (
    type?.catalog?.find((descriptor) => descriptor.name === operationName)?.answersStatusOnly ===
    true
  );
}

/** What a call of a personal Connection says of itself for a chat others read. */
export function sharedChatCallOf(
  deps: Pick<ConnectionOperationSourceDeps, "clientInstanceId" | "stores">,
  connection: StoredConnection,
  operationName: string
): SharedChatCall | undefined {
  // A functional mailbox, whose results are private to its caller, stays in chats one reads.
  if (connection.config.credentialMode !== "user") return undefined;
  return {
    answersStatusOnly: answersStatusOnly(connection.type, operationName),
    notUsedBy: async (userId) => {
      const [personOff, limits] = await Promise.all([
        deps.stores.connections.listConnectionSharedChatOptOuts({
          clientInstanceId: deps.clientInstanceId,
          userId
        }),
        deps.stores.connections.listConnectionSharedChatLimits({
          clientInstanceId: deps.clientInstanceId
        })
      ]);
      const effective = effectiveSharedChatUse({
        person: personOff.includes(connection.assetId) ? "not_used" : "show_first",
        connection: connection.config,
        limits
      });
      return effective.use === "not_used" ? effective.setBy : undefined;
    }
  };
}

/** A person's own Connections as a chat others read may offer them. */
export interface SharedChatOffer {
  /** The tool names of personal Connections whose operation answers status and ids alone. */
  statusOnly: ReadonlySet<string>;
  /** The personal Connections, by name, kept out of such chats for the person, and by whom. */
  notUsed: ReadonlyMap<string, SharedChatSetBy>;
}

/**
 * The offer of the person's own Connections in a chat others read: which tools answer status
 * alone, and which Connections the person or the administration keeps out.
 */
export function sharedChatOfferOf(
  connections: readonly StoredConnection[],
  personOff: readonly string[],
  limits: readonly SharedChatLimit[]
): SharedChatOffer {
  const statusOnly = new Set<string>();
  const notUsed = new Map<string, SharedChatSetBy>();
  for (const connection of connections) {
    if (connection.config.credentialMode !== "user") continue;
    const effective = effectiveSharedChatUse({
      person: personOff.includes(connection.assetId) ? "not_used" : "show_first",
      connection: connection.config,
      limits
    });
    if (effective.use === "not_used") notUsed.set(connection.config.name, effective.setBy);
    for (const operation of connection.config.operations) {
      if (answersStatusOnly(connection.type, operation.name)) {
        statusOnly.add(connectionOperationName(connection.config.name, operation.name));
      }
    }
  }
  return { statusOnly, notUsed };
}

/** What the person's own row shows: their choice, and the administration's "not used". */
export function sharedChatRowOf(
  connection: StoredConnection,
  personOff: ReadonlySet<string>,
  limits: readonly SharedChatLimit[]
): { inSharedChats: SharedChatUse; sharedChatsLocked?: true } {
  const person: SharedChatUse = personOff.has(connection.assetId) ? "not_used" : "show_first";
  const effective = effectiveSharedChatUse({ person, connection: connection.config, limits });
  return {
    inSharedChats: person,
    ...(effective.use === "not_used" && effective.setBy === "admin"
      ? { sharedChatsLocked: true as const }
      : {})
  };
}
