import {
  AppError,
  asUserId,
  connectionOperationName,
  endConnectionOwnSecrets,
  endConnectionSignIn,
  isOwnServerOwner,
  OWN_MAILBOX_CONNECTOR_TYPE,
  OWN_MAILBOX_DEFAULT_PORT,
  ownMailboxUsernameFor,
  ownServersOn,
  ownerOnlyOwnerOf,
  parseConnectionOperationName,
  personalConnectionLetIn,
  type AuditActor,
  type ConnectionBindingRecord,
  type OperationResource,
  type OwnMailboxServer,
  type PersonalConnectionsSetting,
  sharedChatServiceOf,
  type SharedChatLimitKind,
  type SharedChatUse
} from "@work-shape/catalyst-core";
import {
  connectionResourceOf,
  readConnection,
  readConnections,
  type ConnectionOperationSourceDeps,
  type StoredConnection
} from "./connection-reads";
import { connectionOriginOf, connectionTargetOriginOf, takesOwnSecret } from "./connector-context";
import type { CatalogueEntryView, OwnServerEntryView } from "./catalogue/catalogue";
import { sharedChatRowOf } from "./shared-chats";

/** An agent that lists tools, as far as the caller may read it. */
interface ListedAgent {
  title: string;
  toolNames: readonly string[];
  /** Which of the person's own Connections it lets in beside those it lists; unset is all. */
  personalConnections?: PersonalConnectionsSetting;
}

/** A sign-in's binding, or a person's own token's (PMCP-6), as the lists below show it. */
type ShownBinding = Pick<ConnectionBindingRecord, "state" | "connectedAt" | "origin"> &
  Partial<Pick<ConnectionBindingRecord, "accountLabel" | "lastUsedOn" | "stateReason">>;

/** The intentional display projection. No scope, secret handle, or token-set metadata. */
function displayBinding(binding: ShownBinding | undefined) {
  return {
    state: binding?.state ?? ("not_connected" as const),
    ...(binding?.accountLabel === undefined ? {} : { account: binding.accountLabel }),
    ...(binding === undefined ? {} : { connectedAt: binding.connectedAt }),
    ...(binding?.lastUsedOn === undefined ? {} : { lastUsedOn: binding.lastUsedOn }),
    ...(binding?.stateReason === undefined ? {} : { reason: binding.stateReason })
  };
}

/** The binding, where it was made for the origin the Connection reaches now; nothing otherwise. */
export function atCurrentOrigin<Binding extends Pick<ConnectionBindingRecord, "origin">>(
  connection: StoredConnection,
  binding: Binding | undefined
): Binding | undefined {
  const origin = connection.type
    ? connectionOriginOf(connection.type, connection.config)
    : undefined;
  return origin !== undefined && binding?.origin === origin ? binding : undefined;
}

/**
 * What the owner's list shows of their own server: the host it is at, whether it is on, which
 * the operator's switch off also ends, and how many tools they accepted. Nothing for any other.
 */
function ownServerOf(
  connection: StoredConnection,
  switchOn: boolean,
  servers: readonly OwnMailboxServer[]
) {
  if (ownerOnlyOwnerOf(connection.config) === undefined) return undefined;
  const origin = connection.type
    ? connectionTargetOriginOf(connection.type, connection.config)
    : undefined;
  let url: URL | undefined;
  try {
    url = origin === undefined ? undefined : new URL(origin);
  } catch {
    url = undefined;
  }
  const mailbox = connection.config.connectorType === OWN_MAILBOX_CONNECTOR_TYPE;
  // The named mail server a mailbox is on, by its host and port.
  const server =
    mailbox && url !== undefined
      ? servers.find(
          (candidate) =>
            candidate.host === url.hostname &&
            candidate.port === Number(url.port === "" ? OWN_MAILBOX_DEFAULT_PORT : url.port)
        )
      : undefined;
  return {
    host: url?.host ?? "",
    enabled: switchOn && connection.config.enabled,
    tools: connection.config.operations.length,
    ...(mailbox ? { mailbox: true as const } : {}),
    ...(server === undefined ? {} : { server: server.id })
  };
}

/**
 * `ownServerEntries`: the offered catalogue entries a person adds as their own server
 * (PMCP-CAT), shown to whoever may add one.
 */
export function createPersonalConnectionManagement(
  deps: ConnectionOperationSourceDeps,
  ownServerEntries: readonly OwnServerEntryView[] = [],
  /** The catalogue's entries, for the name and mark of the service a Connection is for. */
  entries: readonly Pick<CatalogueEntryView, "id" | "title" | "mark">[] = []
) {
  return {
    async credentialMode(name: string) {
      const connection = await readConnection(deps, name);
      if (!connection) throw new AppError("NOT_FOUND", `Connection '${name}' does not exist`);
      return connection.config.credentialMode;
    },
    /** What the owner's discovery of a personal Connection is decided on (CS-9b exception). */
    async ownership(name: string) {
      const connection = await readConnection(deps, name);
      if (!connection) throw new AppError("NOT_FOUND", `Connection '${name}' does not exist`);
      const { credentialMode, connectorType, ownerPrincipalId } = connection.config;
      return { credentialMode, connectorType, ownerPrincipalId };
    },
    /**
     * The personal Connections the person may use, each with only their own sign-in, and the
     * MCP servers they added for themselves, which nobody else is listed, also while switched
     * off. `mayAddOwn` is whether they hold the right to add one in a first-party session; the
     * operator's switch is read here. `agents` are the agents the caller may read: each
     * Connection names those that carry one of its tools or let it in. `inMyChats` on each is
     * the person's own switch "Use in my chats" (PCONN-FOLLOW), on unless they turned it off.
     * `email` is the person's address: a named mail server's user name starts as it.
     * `namesMailServers` is whether they hold `connection.write` on the instance: only then is
     * a mailbox on a server they type offered beside the named ones.
     */
    async myConnections(
      userId: string,
      usable: (resource: OperationResource) => boolean,
      mayAddOwn = false,
      agents: readonly ListedAgent[] = [],
      email?: string,
      namesMailServers = false
    ) {
      const [connections, bindings, ownSecrets, optOuts, sharedOff, limits] = await Promise.all([
        readConnections(deps),
        deps.stores.connections.listConnectionBindings({
          clientInstanceId: deps.clientInstanceId,
          userId
        }),
        deps.stores.connections.listConnectionOwnSecrets({
          clientInstanceId: deps.clientInstanceId,
          userId
        }),
        deps.stores.connections.listConnectionChatOptOuts({
          clientInstanceId: deps.clientInstanceId,
          userId
        }),
        deps.stores.connections.listConnectionSharedChatOptOuts({
          clientInstanceId: deps.clientInstanceId,
          userId
        }),
        deps.stores.connections.listConnectionSharedChatLimits({
          clientInstanceId: deps.clientInstanceId
        })
      ]);
      const outOfChats = new Set(optOuts);
      const outOfSharedChats = new Set(sharedOff);
      const byConnection = new Map(
        bindings
          .filter((binding) => binding.subject === `user:${userId}`)
          .map((binding) => [binding.connectionAssetId, binding])
      );
      const tokenByConnection = new Map(
        ownSecrets
          .filter((binding) => binding.subject === `user:${userId}`)
          .map((binding) => [binding.connectionAssetId, binding])
      );
      const switchOn = ownServersOn(deps.ownServers);
      const mailServers = deps.ownMailboxes?.servers ?? [];
      // A server a person types is the instance's to name: offered to who administers Connections.
      const otherMailServers = namesMailServers && deps.ownMailboxes?.otherServers === true;
      const mayAddMailbox = mayAddOwn && switchOn && (mailServers.length > 0 || otherMailServers);
      return {
        connections: connections
          .filter((connection) => {
            if (connection.config.credentialMode !== "user") return false;
            // A self-added server is its owner's alone, and listed to them also while off.
            if (ownerOnlyOwnerOf(connection.config) !== undefined) {
              return isOwnServerOwner({ id: userId }, connection.config);
            }
            return connection.config.enabled && usable(connectionResourceOf(connection));
          })
          .map((connection) => {
            const ownServer = ownServerOf(connection, switchOn, mailServers);
            const entry = entries.find(
              (candidate) => candidate.id === connection.config.catalogue?.entry
            );
            // The agents that get it in the person's private chats: those that list one of its
            // tools, and those whose `personalConnections` lets it in (PCONN-FOLLOW).
            const usedBy = agents
              .filter(
                (agent) =>
                  personalConnectionLetIn(agent.personalConnections, connection.config.name) ||
                  agent.toolNames.some(
                    (toolName) =>
                      parseConnectionOperationName(toolName)?.connection === connection.config.name
                  )
              )
              .map((agent) => agent.title);
            // Where each person pastes their own token, the token's binding is the state.
            const token = takesOwnSecret(connection.config)
              ? atCurrentOrigin(connection, tokenByConnection.get(connection.assetId))
              : undefined;
            return {
              name: connection.config.name,
              title: connection.config.displayName,
              ...(connection.config.service === undefined
                ? {}
                : { service: connection.config.service }),
              connectorType: connection.config.connectorType,
              // What a conversation names a call of it by: the tool and whether it changes.
              tools: connection.config.operations
                .filter((operation) => operation.enabled && operation.exposure.includes("agent"))
                .map((operation) => ({
                  toolName: connectionOperationName(connection.config.name, operation.name),
                  effect: operation.effect
                })),
              ...(connection.config.catalogue === undefined
                ? {}
                : { catalogue: connection.config.catalogue }),
              ...(entry === undefined ? {} : { serviceTitle: entry.title, mark: entry.mark }),
              // A person's own server names no agent: its tools go to every agent that allows them.
              ...(ownServer === undefined ? { usedBy } : {}),
              inMyChats: !outOfChats.has(connection.assetId),
              // "In geteilten Chats" (SPC-2): the person's choice, and the administration's
              // "not used", which locks it.
              ...sharedChatRowOf(connection, outOfSharedChats, limits),
              ...displayBinding(
                takesOwnSecret(connection.config)
                  ? token
                  : atCurrentOrigin(connection, byConnection.get(connection.assetId))
              ),
              ...(ownServer === undefined ? {} : { ownServer }),
              ...(takesOwnSecret(connection.config)
                ? {
                    token: token?.state === "connected" ? { version: token.secretVersion } : {}
                  }
                : {})
            };
          }),
        ownServers:
          mayAddOwn && switchOn
            ? { mayAdd: true, entries: ownServerEntries.map((entry) => structuredClone(entry)) }
            : { mayAdd: false },
        // An own mailbox is added on the same right and switch, where the operator named a
        // mail server it may be on (MBX-P).
        ownMailboxes: mayAddMailbox
          ? {
              mayAdd: true,
              // The servers a mailbox is set up for: the person types user name and password.
              servers: mailServers.map((server) => {
                const username = ownMailboxUsernameFor(server, email);
                return {
                  ...structuredClone(server),
                  ...(username === undefined ? {} : { username })
                };
              }),
              otherServers: otherMailServers,
              // What the add dialog's approval list shows: the type's own catalog.
              operations: (deps.connectorTypes.get(OWN_MAILBOX_CONNECTOR_TYPE)?.catalog ?? []).map(
                (operation) => ({
                  name: operation.name,
                  description: operation.description,
                  effect: operation.proposedEffect
                })
              )
            }
          : { mayAdd: false }
      };
    },
    /**
     * The person's own switch "Use in my chats" on one personal Connection, their own MCP
     * servers included (PCONN-FOLLOW). The caller has checked that the person switches it
     * themself and may use the Connection; another person's own server answers as missing.
     */
    async setInMyChats(name: string, userId: string, inMyChats: boolean) {
      const connection = await personal(name);
      if (
        ownerOnlyOwnerOf(connection.config) !== undefined &&
        !isOwnServerOwner({ id: userId }, connection.config)
      ) {
        throw new AppError("NOT_FOUND", `Connection '${name}' does not exist`);
      }
      await deps.stores.connections.setConnectionInChats({
        clientInstanceId: deps.clientInstanceId,
        connectionAssetId: connection.assetId,
        userId,
        inMyChats
      });
      return { name: connection.config.name, inMyChats };
    },
    /**
     * The person's own choice "In geteilten Chats" on one personal Connection, their own MCP
     * servers and mailboxes included (SPC-2). The caller has checked that the person sets it
     * themself and may use the Connection; another person's own server answers as missing.
     */
    async setInSharedChats(name: string, userId: string, inSharedChats: SharedChatUse) {
      const connection = await personal(name);
      if (
        ownerOnlyOwnerOf(connection.config) !== undefined &&
        !isOwnServerOwner({ id: userId }, connection.config)
      ) {
        throw new AppError("NOT_FOUND", `Connection '${name}' does not exist`);
      }
      await deps.stores.connections.setConnectionInSharedChats({
        clientInstanceId: deps.clientInstanceId,
        connectionAssetId: connection.assetId,
        userId,
        use: inSharedChats
      });
      return { name: connection.config.name, inSharedChats };
    },
    /**
     * The administration's limits on people's own Connections in chats others read (SPC-2):
     * one row per connector type and per catalogue entry people's own Connections are of, or
     * may be added as, and every key that has a limit.
     */
    async sharedChatLimits() {
      const [connections, limits] = await Promise.all([
        readConnections(deps),
        deps.stores.connections.listConnectionSharedChatLimits({
          clientInstanceId: deps.clientInstanceId
        })
      ]);
      const ownAccounts = connections.filter(
        (connection) => connection.config.credentialMode === "user"
      );
      const types = new Set(ownAccounts.map((connection) => connection.config.connectorType));
      const switchOn = ownServersOn(deps.ownServers);
      if (switchOn) types.add("mcp");
      if (
        switchOn &&
        ((deps.ownMailboxes?.servers.length ?? 0) > 0 || deps.ownMailboxes?.otherServers === true)
      ) {
        types.add(OWN_MAILBOX_CONNECTOR_TYPE);
      }
      // A service a person wrote on a Connection they added themselves is not a catalogue entry.
      const services = new Set(
        ownAccounts.flatMap((connection) => {
          const service = sharedChatServiceOf(connection.config);
          return service === undefined ? [] : [service];
        })
      );
      for (const limit of limits) {
        (limit.kind === "service" ? services : types).add(limit.key);
      }
      const limitOf = (kind: SharedChatLimitKind, key: string) =>
        limits.find((limit) => limit.kind === kind && limit.key === key)?.use;
      const entryOf = (key: string) => entries.find((entry) => entry.id === key);
      return {
        limits: [
          ...[...types].sort().map((key) => {
            const use = limitOf("connector_type", key);
            const title = deps.connectorTypes.get(key)?.form?.title;
            return {
              kind: "connector_type" as const,
              key,
              ...(title === undefined ? {} : { title }),
              ...(use === undefined ? {} : { use })
            };
          }),
          ...[...services].sort().map((key) => {
            const use = limitOf("service", key);
            // The connector type the entry's Connections are of, whose limit holds without one.
            const typeKey = ownAccounts.find(
              (connection) => sharedChatServiceOf(connection.config) === key
            )?.config.connectorType;
            const entry = entryOf(key);
            return {
              kind: "service" as const,
              key,
              ...(entry === undefined ? {} : { title: entry.title, mark: entry.mark }),
              ...(typeKey === undefined ? {} : { connectorType: typeKey }),
              ...(use === undefined ? {} : { use })
            };
          })
        ]
      };
    },
    /** Sets one limit of the administration, or removes it with `null` (SPC-2). */
    async setSharedChatLimit(kind: SharedChatLimitKind, key: string, use: SharedChatUse | null) {
      await deps.stores.connections.setConnectionSharedChatLimit({
        clientInstanceId: deps.clientInstanceId,
        kind,
        key,
        use
      });
      return { kind, key, use };
    },
    async connectionPeople(name: string) {
      const connection = await personal(name);
      const bindings = await deps.stores.connections.listConnectionBindings({
        clientInstanceId: deps.clientInstanceId,
        connectionAssetId: connection.assetId
      });
      const tokens = await deps.stores.connections.listConnectionOwnSecrets({
        clientInstanceId: deps.clientInstanceId,
        connectionAssetId: connection.assetId
      });
      // A person's sign-in, or the token they set themselves (PMCP-6): never its value.
      const own: (ShownBinding & { subject: string })[] = [
        ...bindings.filter(
          (binding) => binding.userId !== undefined && binding.subject === `user:${binding.userId}`
        ),
        ...tokens.filter((binding) => binding.subject === `user:${binding.userId}`)
      ];
      // Only the name, as the list of users shows it: no email and nothing else of the person.
      const labels = await Promise.all(
        own.map(async (binding) => {
          const user = await deps.stores.users.getUser({
            clientInstanceId: deps.clientInstanceId,
            userId: asUserId(binding.subject.slice(5))
          });
          return user?.displayLabel;
        })
      );
      return {
        people: own.map((binding, index) => {
          const displayLabel = labels[index];
          return {
            userId: binding.subject.slice(5),
            ...(displayLabel === undefined ? {} : { displayLabel }),
            ...displayBinding(atCurrentOrigin(connection, binding))
          };
        })
      };
    },
    async revokePerson(
      name: string,
      userId: string,
      audit: { actor: AuditActor; correlationId: string }
    ) {
      await deps.stores.transaction(async (stores) => {
        const connection = await personal(name, stores);
        const ended = await endConnectionSignIn(
          stores.connections,
          {
            clientInstanceId: deps.clientInstanceId,
            connectionAssetId: connection.assetId,
            subject: `user:${userId}`
          },
          {
            reason: "admin_revoked",
            ...(audit.actor.userId === undefined ? {} : { changedBy: audit.actor.userId })
          }
        );
        // A token the person set themselves goes too, binding and secret (PMCP-6).
        const tokens = await endConnectionOwnSecrets(stores.connections, {
          clientInstanceId: deps.clientInstanceId,
          connectionAssetId: connection.assetId,
          userId
        });
        if (ended === undefined && tokens.length === 0) return;
        await stores.audit
          .recorder({
            clientInstanceId: deps.clientInstanceId,
            recordedActor: audit.actor,
            correlationId: audit.correlationId
          })
          .record("connection.binding_revoked", {
            subject: name,
            reason: "admin_revoked",
            payload: {
              connectionName: name,
              connectionRevision: connection.revision,
              ...(tokens.length > 0 ? { personal: true, scheme: "static" } : {}),
              subjectKind: "user",
              userId
            }
          });
      });
      return { state: "revoked" as const };
    }
  };

  async function personal(name: string, stores = deps.stores) {
    const connection = await readConnection({ ...deps, stores }, name, { held: true });
    if (!connection) throw new AppError("NOT_FOUND", `Connection '${name}' does not exist`);
    if (connection.config.credentialMode !== "user")
      throw new AppError("CONFLICT", "personal_connection_required", {
        reason: "personal_connection_required"
      });
    return connection;
  }
}
