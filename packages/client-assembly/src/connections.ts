import {
  createConnectorEventSource,
  type ConnectionOperationSourceDeps,
  type ConnectorEventSource
} from "@work-shape/catalyst-connections";
import {
  createConnectionCredentialResolver,
  createDocumentSourceOpener,
  ConnectionCallSlots,
  createConnectionManagement,
  createConnectionReconnectNoticeHandler,
  createSignInEnding,
  createSignInTokens,
  fileConnectionReconnectNotice,
  withSignInRefresh,
  createConnectionOperationSource,
  createConnectionToolSource,
  createOwnServerTools,
  createPersonalConnectionTools,
  createConnectionToolAccess,
  type ConnectionToolAccess,
  type OwnServerTools,
  type PersonalConnectionTools,
  createCatalogue,
  createResultShaperRegistry,
  createEgressChecker,
  createHttpApiConnectorType,
  createManagedOAuthClients,
  createMcpConnectorType,
  createWebConnectorType,
  createSyntheticYouTubeConnectorType,
  createYouTubeConnectorType,
  SYNTHETIC_YOUTUBE_CONNECTOR_TYPE,
  syntheticYouTubeTarget,
  discoverConnection,
  endStaleManagedSignIns,
  expandReleaseConnections,
  loadSecretKeyring,
  platformStoreTargetsOf,
  readConnections,
  seedReleaseConnections,
  type Catalogue,
  type CatalogueEntry,
  type ReleaseSeedResult,
  type SecretKeyring
} from "@work-shape/catalyst-connections";
import {
  AppError,
  EGRESS_DENIED,
  connectionCallError,
  connectionCallReasonOf,
  connectionOperationName,
  createConnectorTypeRegistry,
  type ApprovalRequestHandler,
  type ClientInstanceId,
  type ConnectionCredentialResolver,
  type ConnectionSignInEnding,
  type ConnectionConversationFiles,
  type ConnectionWorkspaceFiles,
  type ConnectionConversationAttachments,
  type ConnectorTypeDefinition,
  type ConnectorTypeRegistry,
  type DataToolSource,
  type EgressChecker,
  type Logger,
  type ModuleSnapshot,
  type OperationRegistry,
  type OperationSource,
  type OwnMailboxServer,
  type OwnServersSettings,
  type PlatformStores,
  type ResultShaper,
  type SecretResolver
} from "@work-shape/catalyst-core";
import {
  combineDataToolSources,
  createAppActionToolSource,
  requestConnectionDiscovery,
  type ChatServerOptions,
  type OperationCalls
} from "@work-shape/catalyst-server";
import { youtubeCaptionDocument } from "@work-shape/catalyst-data-stores";
import { createImapConnectorType } from "@work-shape/catalyst-imap-connector";
import {
  getOwnMailboxEgressPatterns,
  getOwnMailboxHosts,
  getOwnMailboxServers,
  getOwnServers,
  getPersonalModelRegions,
  type ClientInstanceConfig
} from "@work-shape/catalyst-config-schema";
import { readClientInstanceEnv } from "./env";
import { workflowAgentWithin } from "./workflow-agent-actor";
import { PLATFORM_SECRET_NAMES } from "./infrastructure";

/** Add to a build's connectorTypes to offer YouTube captions as a Knowledge Base source. */
export function youtubeConnectorType(): ConnectorTypeDefinition {
  return createYouTubeConnectorType({ captionDocument: youtubeCaptionDocument });
}

/** Include in the build's connectorTypes to check playlist sync on development and staging. */
export function syntheticYouTubeConnectorType(): ConnectorTypeDefinition {
  return createSyntheticYouTubeConnectorType({ captionDocument: youtubeCaptionDocument });
}

/** What an instance with the module `connections` on has for its Connections. */
export interface InstanceConnections {
  readonly connectorTypes: ConnectorTypeRegistry;
  /** The catalogue entries of the build, and which of them this instance offers. */
  readonly catalogue: Catalogue;
  readonly connectorEvents: ConnectorEventSource;
  readonly openDocumentSource: ReturnType<typeof createDocumentSourceOpener>;
  /** The one egress checker of this process. */
  readonly egress: EgressChecker;
  /** Missing while release config names no Connection: nothing can be opened then. */
  readonly credentials?: ConnectionCredentialResolver;
  /**
   * Ends a sign-in a write of a Connection makes useless, and tells the provider once the
   * write committed. Missing without a Secret Store: no sign-in is stored then.
   */
  readonly signInEnding?: ConnectionSignInEnding;
  /** The Inbox notice of a Connection whose sign-in the outside system refused. */
  readonly reconnectNotice?: ApprovalRequestHandler;
  /** `modules.connections.ownServers`: people's own MCP servers (PMCP). */
  readonly ownServers: OwnServersSettings;
  /** `modules.connections.ownMailboxes.servers`: the mail servers an own mailbox is set up for. */
  readonly ownMailboxes: { servers: readonly OwnMailboxServer[] };
  /**
   * Makes the stored release Connections equal to release config, then queues one discovery
   * for every Connection that reads its operations from its outside system. The API process
   * calls it. It contacts no outside system itself.
   */
  seed(): Promise<ReleaseSeedResult>;
  /** Every accepted operation of every Connection, as an operation of the call path. */
  readonly operationSource: OperationSource;
  /** The same operations as the tools an agent may carry. */
  readonly toolSource: DataToolSource;
  /** The tools of people's own MCP servers, which their own chats are offered (PMCP-4). */
  readonly ownServerTools: OwnServerTools;
  /**
   * The personal Connections each person connected, which their own chats are offered beside
   * the tools an agent lists (PCONN-FOLLOW).
   */
  readonly personalConnectionTools: PersonalConnectionTools;
  /**
   * Which shared Connection tools an agent lists its run's person cannot call in its workspace
   * (CONN-ACCESS-1): the run is not offered them.
   */
  readonly toolAccess: ConnectionToolAccess;
  /** What the Connection routes of the API read and test through. */
  readonly management: NonNullable<ChatServerOptions["connections"]>;
  /**
   * Hands the operations the conversation files they may take. The attachment services are
   * built after the Connections; until this is called, no operation opens a file.
   */
  bindConversationFiles(files: ConnectionConversationFiles): void;
  /**
   * Hands the operations that `producesFiles` the workspace they save into. The workspace tools
   * are built after the Connections; until this is called, or where the instance has no
   * workspace storage, such an operation is refused `output_file_unavailable`.
   */
  bindWorkspaceFiles(files: ConnectionWorkspaceFiles): void;
  /**
   * Hands the operations that `producesConversationFiles` the conversation files they save
   * into. The attachment services are built after the Connections; until this is called, or
   * where the instance has no attachment handlers, such an operation is refused
   * `output_file_unavailable`.
   */
  bindConversationAttachments(attachments: ConnectionConversationAttachments): void;
}

/**
 * Adds the Connections' operations to the call path of this process and answers what the
 * agent tools of the instance are built with: the Connections' tool source among it, and with
 * it the named actions of published Apps, which stand for operations of Connections. Whoever
 * builds the agent tools bounds its reads. Without Connections an agent has the tools of the
 * release only.
 */
export function withConnections(
  connections: InstanceConnections | undefined,
  operationCalls: Pick<OperationCalls, "checkAppReach"> & {
    registry: Pick<OperationRegistry, "addSource">;
  },
  parts: Pick<
    InstanceConnectionParts,
    "clientInstanceId" | "logger" | "config" | "stores" | "modules"
  >,
  /** The tool sources of the modules: operations of their Assets an agent may carry. */
  moduleToolSources: readonly DataToolSource[] = []
): {
  clientInstanceId: ClientInstanceId;
  logger: Logger;
  runtime: ClientInstanceConfig["runtime"];
  dataTools?: DataToolSource;
} {
  const options = {
    clientInstanceId: parts.clientInstanceId,
    logger: parts.logger,
    runtime: parts.config.runtime
  };
  if (!connections) {
    return moduleToolSources.length === 0
      ? options
      : { ...options, dataTools: combineDataToolSources(...moduleToolSources) };
  }
  operationCalls.registry.addSource(connections.operationSource);
  return {
    ...options,
    dataTools: combineDataToolSources(
      connections.toolSource,
      createAppActionToolSource({
        checkAppReach: operationCalls.checkAppReach,
        clientInstanceId: parts.clientInstanceId,
        store: parts.stores.configAssets,
        modules: parts.modules,
        logger: parts.logger,
        // What an action may stand for: an operation of a Connection, or one of a module's Asset.
        targetTools: combineDataToolSources(connections.toolSource, ...moduleToolSources)
      }),
      ...moduleToolSources
    )
  };
}

/**
 * Builds the Connection parts of one process: the Connector types, the egress checker and
 * the keys of the Secret Store. A config that names a Connection needs the first key of
 * `secretStore.keys`; without it this throws with the name of its variable and startup stops.
 */
export async function createInstanceConnections(
  input: InstanceConnectionParts,
  /** The Connector types of this build. */
  connectorTypes: readonly ConnectorTypeDefinition[] = [],
  /** The catalogue entries of this build. */
  catalogueEntries: readonly CatalogueEntry[] = [],
  shapers: Readonly<Record<string, ResultShaper>> = {}
): Promise<InstanceConnections | undefined> {
  try {
    return await buildInstanceConnections(
      input,
      connectorTypes,
      catalogueEntries,
      createResultShaperRegistry(shapers)
    );
  } catch (error) {
    // A missing Secret Store key stops the start here, before anything else is built. The
    // store was opened for this start and nothing else holds it yet.
    await input.stores.close?.();
    throw error;
  }
}

interface InstanceConnectionParts {
  config: ClientInstanceConfig;
  modules: ModuleSnapshot;
  clientInstanceId: ClientInstanceId;
  secrets: SecretResolver;
  stores: PlatformStores;
  logger: Logger;
  /** For a test build only: see `CreateClientInstanceAppInput.ownServersByOperatorListForTests`. */
  ownServersByOperatorListForTests?: boolean;
}

// Only the instance's explicit list counts. Checking the literal also verifies its private CIDR.
async function allowsSyntheticYouTube(config: ClientInstanceConfig): Promise<boolean> {
  if (config.clientInstance.environment === "production") return false;
  const egress = createEgressChecker({ allow: config.egress.allow });
  try {
    await egress.check(syntheticYouTubeTarget);
    return true;
  } catch (error) {
    if (connectionCallReasonOf(error) === EGRESS_DENIED) return false;
    throw error;
  }
}

async function buildInstanceConnections(
  input: InstanceConnectionParts,
  types: readonly ConnectorTypeDefinition[],
  catalogueEntries: readonly CatalogueEntry[],
  resultShapers: Readonly<Record<string, ResultShaper>>
): Promise<InstanceConnections | undefined> {
  const { config, clientInstanceId, secrets, stores, logger } = input;
  const configured = Object.keys(config.connections).length > 0;
  if (!input.modules.isEnabled("connections")) {
    if (configured) {
      logger.warn(
        { module: "connections" },
        "Release config defines Connections and the module 'connections' is off: none is seeded"
      );
    }
    return undefined;
  }
  // The operator's managed OAuth clients (MS-APP-1). Only their public ids go further; each
  // secret is read from the host when a token is exchanged, refreshed or revoked.
  const managedClients = await createManagedOAuthClients({
    clients: config.infrastructure.oauthClients,
    secrets,
    logger
  });
  const syntheticEnabled =
    types.some(({ type }) => type === SYNTHETIC_YOUTUBE_CONNECTOR_TYPE) &&
    (await allowsSyntheticYouTube(config));
  const connectorTypes = createConnectorTypeRegistry([
    createMcpConnectorType({ logger, managedClients }),
    createHttpApiConnectorType(resultShapers, managedClients),
    // A functional mailbox (MBX). Nothing connects without an `imaps` entry of the egress list.
    createImapConnectorType(),
    // Public web pages as a Knowledge Base source (KB-WEB); without a Connection it reads nothing.
    createWebConnectorType(
      config.instance.publicUrl === undefined ? {} : { instanceUrl: config.instance.publicUrl }
    ),
    ...types.filter(({ type }) => type !== SYNTHETIC_YOUTUBE_CONNECTOR_TYPE || syntheticEnabled)
  ]);
  // Every shipped entry is checked now, so a broken one stops the start; an entry that
  // `catalogue.entries` names and the build cannot install stops it too, with its name.
  const catalogue = createCatalogue({
    entries: catalogueEntries,
    named: config.catalogue.entries,
    resultShapers,
    connectorTypes,
    managedClients
  });
  const releaseConnections = expandReleaseConnections(config.connections, catalogue);
  // Named keys are needed: a release Connection's secret or one entered on the instance is
  // stored under them.
  let keyring: SecretKeyring | undefined;
  if (configured || config.secretStore.keys.length > 0) {
    keyring = await loadSecretKeyring({
      keys: config.secretStore.keys,
      secrets,
      onMissingKey: (key) =>
        logger.warn(
          { keyId: key.id, secretName: key.ref },
          "A Secret Store key is not set. Secrets it encrypted cannot be read"
        )
    });
  }
  // The driver reads `PGPORT` from the process itself, so the guard reads it there too.
  const { PGPORT } = readClientInstanceEnv();
  const platformStore = platformStoreTargetsOf(
    await secrets.resolve(PLATFORM_SECRET_NAMES.databaseUrl),
    { PGPORT }
  );
  if (!platformStore) {
    // Said once, at start. The address itself is never logged.
    logger.warn(
      { module: "connections" },
      "The address of the Platform Store could not be read as host and port, so no Connection can be told apart from it. Every 'postgres' egress target is refused on this instance. Give the database address as postgres://host:port/database"
    );
  }
  if (config.egress.allowPublicHttps === true) {
    // Said once, at start: the list is no longer the whole of where a Connection may go.
    logger.warn(
      { module: "connections" },
      "egress.allowPublicHttps is on: a Connection may reach any https host on port 443 whose addresses are all public"
    );
  }
  const ownServers = getOwnServers(config);
  const ownServersByOperatorList = input.ownServersByOperatorListForTests === true;
  if (ownServersByOperatorList) {
    // Said once, at start: no release build sets it.
    logger.warn(
      { module: "connections" },
      "A test build: people's own MCP servers are judged by egress.allow alone, not by their own egress rule"
    );
  }
  // The hosts of an offered entry join the operator's list; an entry only names them.
  const allow = [...config.egress.allow, ...catalogue.egress];
  const ownMailboxHosts = getOwnMailboxHosts(config);
  // A named mail server is admitted as its exact pattern would be, to public addresses only.
  const ownMailboxServers = getOwnMailboxServers(config);
  const egress = createEgressChecker({
    allow,
    allowPublicHttps: config.egress.allowPublicHttps === true,
    platformStore: platformStore ?? [],
    platformStoreUnknown: platformStore === undefined,
    // A server a person adds for themselves never reaches the instance itself (PMCP-3).
    ownServersPublicHttps: ownServers.publicHttps,
    // The mail servers a person's own mailbox may be on (MBX-P).
    ownMailboxHosts: getOwnMailboxEgressPatterns(config),
    ...(ownServersByOperatorList ? { ownServersByOperatorListForTests: true } : {}),
    ...(config.instance.publicUrl === undefined ? {} : { instanceUrl: config.instance.publicUrl })
  });
  const ownSecrets = keyring
    ? createConnectionCredentialResolver({ clientInstanceId, keyring, store: stores.connections })
    : undefined;
  const notices = { clientInstanceId, stores };
  // A sign-in's access token is refreshed where it is about to expire, under the binding's
  // lease, and a refused one files the Inbox notice.
  const signInTokens =
    keyring && ownSecrets
      ? createSignInTokens({
          clientInstanceId,
          stores,
          connectorTypes,
          egress,
          keyring,
          credentials: ownSecrets,
          logger,
          managedClients,
          onRefused: (refusal) => fileConnectionReconnectNotice(notices, refusal)
        })
      : undefined;
  const credentials =
    ownSecrets && signInTokens ? withSignInRefresh(ownSecrets, signInTokens) : ownSecrets;
  const signInEnding = keyring
    ? createSignInEnding({
        clientInstanceId,
        connectorTypes,
        egress,
        keyring,
        audit: stores.audit,
        logger,
        managedClients
      })
    : undefined;
  let boundFiles: ConnectionConversationFiles | undefined;
  let boundWorkspaceFiles: ConnectionWorkspaceFiles | undefined;
  let boundAttachments: ConnectionConversationAttachments | undefined;
  const operations = {
    clientInstanceId,
    stores,
    connectorTypes,
    egress,
    credentials,
    logger,
    personalModelRegions: getPersonalModelRegions(config),
    managedClients,
    ownServers,
    // A person may add their own mailbox where the operator named a mail server for it. Where
    // servers are named, only a pattern opens any other server: an `imaps` entry of
    // `egress.allow` is then most likely a shared mailbox's.
    ownMailboxes: {
      servers: ownMailboxServers,
      otherServers:
        ownMailboxHosts.length > 0 ||
        (ownMailboxServers.length === 0 &&
          allow.some((entry) => entry.protocol === "imaps" && entry.network === "public"))
    },
    conversationFiles: {
      open: (actor, ref) => boundFiles?.open(actor, ref) ?? Promise.resolve(undefined)
    } satisfies ConnectionConversationFiles,
    // Read at each call, so a call knows before the type runs whether it has a workspace.
    get workspaceFiles() {
      return boundWorkspaceFiles;
    },
    get conversationAttachments() {
      return boundAttachments;
    },
    // A Workflow agent step's call of an operation its Workflow grants `within` acts only
    // inside the container whose event started the run, or not at all (AW-3).
    async callScope({
      origin,
      connection,
      operation
    }: Parameters<NonNullable<ConnectionOperationSourceDeps["callScope"]>>[0]) {
      if (origin?.kind !== "agent") return undefined;
      const run = await stores.agentRuns.getAgentRun({
        clientInstanceId,
        runId: origin.agentRunId
      });
      if (!run) return undefined;
      const within = await workflowAgentWithin(
        stores,
        connectorTypes,
        run,
        connectionOperationName(connection, operation)
      );
      if (within === undefined) return undefined;
      if ("refused" in within) throw connectionCallError(within.refused);
      return within.scope;
    }
  };
  const slots = new ConnectionCallSlots();
  const openDocumentSource = createDocumentSourceOpener(operations, slots);
  return {
    connectorTypes,
    catalogue,
    openDocumentSource,
    connectorEvents: createConnectorEventSource(operations, slots),
    egress,
    ...(credentials ? { credentials } : {}),
    ...(signInEnding ? { signInEnding } : {}),
    reconnectNotice: createConnectionReconnectNoticeHandler(notices),
    bindConversationFiles(files) {
      boundFiles = files;
    },
    bindWorkspaceFiles(files) {
      boundWorkspaceFiles = files;
    },
    bindConversationAttachments(attachments) {
      boundAttachments = attachments;
    },
    ownServers,
    ownMailboxes: { servers: ownMailboxServers },
    operationSource: createConnectionOperationSource(operations, slots),
    toolSource: createConnectionToolSource(operations),
    ownServerTools: createOwnServerTools(operations),
    personalConnectionTools: createPersonalConnectionTools(operations),
    toolAccess: createConnectionToolAccess(operations),
    management: {
      ...createConnectionManagement({
        ...operations,
        ...(keyring ? { keyring } : {}),
        catalogue,
        // Where the provider of an OAuth sign-in sends the browser back to.
        ...(config.instance.publicUrl === undefined ? {} : { publicUrl: config.instance.publicUrl })
      }),
      discover: (connectionName, attempt) =>
        discoverConnection({ ...operations, connectionName, ...attempt }),
      // A person choosing a Knowledge Base's folders, on the same limits as its sync.
      sourceFolders: async (connectionName, input, signal) => {
        const { capability, context } = await openDocumentSource(connectionName, signal);
        if (!capability.folders) {
          throw new AppError("CONFLICT", "This Connection's type offers no folder choice");
        }
        return capability.folders(input, context);
      },
      ...(signInTokens ? { keepAlive: (input) => signInTokens.keepAlive(input) } : {})
    },
    async seed() {
      const result = await seedReleaseConnections({
        clientInstanceId,
        connections: releaseConnections,
        connectorTypes,
        stores,
        secrets,
        ...(keyring ? { keyring } : {}),
        ...(signInEnding ? { ending: signInEnding } : {})
      });
      const changed =
        result.created.length +
        result.updated.length +
        result.removed.length +
        Object.keys(result.secretVersions).length;
      if (changed > 0 || result.needsConfiguration.length > 0) {
        // Names and versions only. No setting and no value of a Connection is logged.
        logger.info({ connections: result }, "Release Connections reconciled");
      }
      try {
        // Sign-ins made with a managed client the instance no longer has, or with its earlier
        // client id, ask for a new connect.
        await endStaleManagedSignIns({
          clientInstanceId,
          stores,
          connectorTypes,
          managedClients,
          catalogue,
          logger
        });
      } catch (error) {
        logger.warn(
          { module: "connections", err: error },
          "The sign-ins of managed OAuth clients could not be checked. They are checked again at the next start"
        );
      }
      await enqueueDiscoveries(operations);
      return result;
    }
  };
}

/**
 * Queues the discovery of every enabled Connection whose type reads its operations from the
 * outside system. An operation accepted since the last discovery is pinned by the next one,
 * so one follows every seed and not only the first. A Connection that has one queued gets
 * no second, and one whose discovery runs gets one queued behind it. One read of the Connections and one insert each, and no call to the outside. A
 * discovery that cannot be queued is logged and does not stop the start.
 */
async function enqueueDiscoveries(
  deps: Pick<InstanceConnectionParts, "clientInstanceId" | "stores" | "logger"> & {
    connectorTypes: ConnectorTypeRegistry;
  }
): Promise<void> {
  const { clientInstanceId, stores, logger } = deps;
  try {
    for (const connection of await readConnections(deps)) {
      if (!connection.config.enabled || !connection.type?.discover) continue;
      // A personal Connection is read only with its owner's own sign-in, on the owner's
      // request (CS-9b exception); a start reads none.
      if (connection.config.credentialMode === "user") continue;
      // A discovery that runs now may have read the Connection before this seed changed it,
      // so one always starts after a seed.
      await requestConnectionDiscovery(stores.jobs, {
        clientInstanceId,
        connectionName: connection.config.name
      });
    }
  } catch (error) {
    logger.warn(
      { module: "connections", err: error },
      "The discovery of the Connections could not be queued. Their discovered operations stay as they were until the next start"
    );
  }
}
