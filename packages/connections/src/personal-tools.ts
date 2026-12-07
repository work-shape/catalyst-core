import {
  connectionOperationName,
  ownerOnlyOwnerOf,
  type OperationResource
} from "@work-shape/catalyst-core";
import {
  connectionResourceOf,
  readConnections,
  type ConnectionOperationSourceDeps
} from "./connection-reads";
import { takesOwnSecret } from "./connector-context";
import { atCurrentOrigin } from "./personal-management";
import { sharedChatOfferOf, type SharedChatOffer } from "./shared-chats";

// A person's own Connections follow the person, not the agent (PCONN-FOLLOW, connection
// catalogue section 14): a run its person starts in their own private chat is offered the tools
// of every personal Connection they connected, where its agent's `personalConnections` lets the
// Connection in. The offer decides the run and the right; this reads what the person connected.

/** The agent tools of one personal Connection the person connected. */
export interface PersonalConnectionToolSet {
  /** The Connection's name, as `personalConnections` names it. */
  connection: string;
  /** What `connection.use` is asked on. */
  resource: OperationResource;
  toolNames: string[];
}

/** A person's connected personal Connections, as a conversation's offer asks for them. */
export interface PersonalConnectionTools {
  /**
   * The switched-on personal Connections the person connected at the origin each reaches now,
   * each with its switched-on operations exposed to agents. A person's own MCP server is none of
   * them (its own field `ownServers` governs it); a Connection they have not connected neither.
   */
  toolsOf(userId: string): Promise<PersonalConnectionToolSet[]>;
  /**
   * The names of the personal Connections, the person's own MCP servers included, the person
   * keeps out of their chats ("Use in my chats" off): their tools are withheld from every run
   * for them, also where an agent lists them.
   */
  switchedOffOf(userId: string): Promise<ReadonlySet<string>>;
  /**
   * What a chat others read may offer of the person's own Connections (SPC-2): the tools that
   * answer status and ids alone, and the Connections the person or the administration keeps out.
   */
  sharedChatOf(userId: string): Promise<SharedChatOffer>;
}

export function createPersonalConnectionTools(
  deps: ConnectionOperationSourceDeps
): PersonalConnectionTools {
  return {
    async toolsOf(userId) {
      const subject = `user:${userId}`;
      const connections = (await readConnections(deps)).filter(
        (connection) =>
          connection.config.enabled &&
          connection.config.credentialMode === "user" &&
          ownerOnlyOwnerOf(connection.config) === undefined
      );
      if (connections.length === 0) return [];
      const [bindings, ownSecrets] = await Promise.all([
        deps.stores.connections.listConnectionBindings({
          clientInstanceId: deps.clientInstanceId,
          userId
        }),
        deps.stores.connections.listConnectionOwnSecrets({
          clientInstanceId: deps.clientInstanceId,
          userId
        })
      ]);
      // Where each person pastes their own token, the token's binding is the sign-in.
      const connected = (connection: (typeof connections)[number]) => {
        const binding = (takesOwnSecret(connection.config) ? ownSecrets : bindings).find(
          (candidate) =>
            candidate.connectionAssetId === connection.assetId && candidate.subject === subject
        );
        return atCurrentOrigin(connection, binding)?.state === "connected";
      };
      return connections.filter(connected).flatMap((connection) => {
        const toolNames = connection.config.operations
          .filter((operation) => operation.enabled && operation.exposure.includes("agent"))
          .map((operation) => connectionOperationName(connection.config.name, operation.name));
        return toolNames.length === 0
          ? []
          : [
              {
                connection: connection.config.name,
                resource: connectionResourceOf(connection),
                toolNames
              }
            ];
      });
    },
    async switchedOffOf(userId) {
      const off = new Set(
        await deps.stores.connections.listConnectionChatOptOuts({
          clientInstanceId: deps.clientInstanceId,
          userId
        })
      );
      if (off.size === 0) return new Set();
      // Only a personal Connection is switched: a row left from one made shared later is none.
      return new Set(
        (await readConnections(deps))
          .filter(
            (connection) =>
              off.has(connection.assetId) && connection.config.credentialMode === "user"
          )
          .map((connection) => connection.config.name)
      );
    },
    async sharedChatOf(userId) {
      const [connections, personOff, limits] = await Promise.all([
        readConnections(deps),
        deps.stores.connections.listConnectionSharedChatOptOuts({
          clientInstanceId: deps.clientInstanceId,
          userId
        }),
        deps.stores.connections.listConnectionSharedChatLimits({
          clientInstanceId: deps.clientInstanceId
        })
      ]);
      return sharedChatOfferOf(connections, personOff, limits);
    }
  };
}
