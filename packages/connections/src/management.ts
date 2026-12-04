import { createPersonalConnectionManagement } from "./personal-management";
import { createOAuthAppManagement } from "./oauth-app-management";
import type { Catalogue } from "./catalogue/catalogue";
import {
  AppError,
  CONNECTION_REFUSALS,
  CREDENTIAL_REFUSALS,
  EGRESS_DENIED,
  SECRET_WRITE_CONFLICT,
  SHARED_CREDENTIAL_SUBJECT,
  TEST_CREDENTIAL_SUBJECT,
  connectionCallError,
  egressSettingFor,
  connectionCallReasonOf,
  connectionOperationName,
  parseConnectionOperationName,
  type AccessResource,
  type JsonObject,
  type AuditActor,
  type ConnectionProviderRevocation,
  type ConnectionTestCredentialRecord,
  type ConnectionTestCredentialState,
  type EgressTarget,
  type ConnectionBindingState,
  type ConnectionOAuthRegistration,
  type ConnectionCallReason,
  type ConnectionExposure,
  type ConnectionHealth,
  type ConnectionOperationEffect,
  type ConnectionOperationStatus,
  type ConnectorTestStatus,
  type OperationResource,
  type OperationPaging,
  type SecretState,
  type ConnectorTypeDefinition,
  requireOwnServersOn,
  isOwnServerOwner,
  notOwnerError,
  endConnectionOwnSecrets,
  ownSecretSubject
} from "@work-shape/catalyst-core";
import {
  connectorTypeOffers,
  type CatalogueEntryOfferView,
  type ConnectorTypeOfferView
} from "./connector-type-offers";
import {
  createConnectionPersonContextManagement,
  resolveConnectionPersonContext
} from "./person-context";
import type {
  AuthenticatedIdentity,
  ConnectionOwnTokenScheme,
  ConnectionOwnTokenState
} from "@work-shape/catalyst-core";
import { connectionCallLimits } from "./call";
import { refuseOwnToken } from "./own-secret-refusal";
import { egressOfConnection } from "./egress";
import { connectionOperationStatus, type ConnectionOperationState } from "./catalog";
import {
  connectionResourceOf,
  readConnection,
  readConnections,
  type ConnectionOperationSourceDeps,
  type StoredConnection
} from "./connection-reads";
import {
  AUTH_SCHEME_NONE,
  NO_CREDENTIALS,
  connectionOriginOf,
  openConnectorContext,
  takesOwnSecret,
  takesTestCredential,
  testCredentialSettings
} from "./connector-context";
import { adminConsentUrl } from "./oauth/admin-consent";
import { registeredClientOf } from "./oauth/client-registration";
import { createSignInEnding } from "./oauth/sign-in-ending";
import {
  createConnectionSignIn,
  signInLandingUrl,
  type ConnectionSignIn,
  type ConnectionSignInDeps
} from "./oauth/sign-in";
import { createSecretStore, type SecretKeyring } from "./secret-store";
import { connectionConsumers, type ConnectionConsumer } from "./used-by";
import { isJsonSchemaWithinBounds } from "./json-schema";

// What the Connection's page and the agent editor read beyond the asset, and the test of a
// Connection. Nothing here answers a secret, a handle of one or data of the outside system.

/** How long a description is at most as these answers carry it. */
export const CONNECTION_DESCRIPTION_MAX_CHARS = 4_000;

export interface ConnectionOperationView {
  paging?: OperationPaging;
  name: string;
  toolName: string;
  effect: ConnectionOperationEffect;
  exposure: ConnectionExposure[];
  enabled: boolean;
  status: ConnectionOperationStatus;
  description?: string;
  inputSchema?: JsonObject;
  discoveredFingerprint?: string;
  /** Only with status `unknown`: the bound the operation's stored schema is over. */
  schemaRefusal?: string;
}

/** A tool the last discovery read that the Connection does not accept. */
export interface ConnectionDiscoveredToolView {
  name: string;
  description?: string;
  proposedEffect: ConnectionOperationEffect;
  fingerprint: string;
}

/** The shared sign-in of a Connection that signs in with OAuth. Never a token. */
export interface ConnectionBindingView {
  state: ConnectionBindingState;
  /** The account as the provider reports it, where it reports one. */
  account?: string;
  scopes: string[];
  connectedAt: string;
  /** The person who signed in. */
  connectedBy?: string;
  lastUsedOn?: string;
  accessExpiresAt?: string;
  /** Why the binding left `connected`, as a reason code. */
  reason?: string;
}

/** How a Connection that signs in with OAuth is registered at its provider. */
export interface ConnectionOAuthView {
  /** `preregistered` where the settings name the client id the provider issued. */
  registration: ConnectionOAuthRegistration;
  /** The address the provider sends the browser back to. Missing without `instance.publicUrl`. */
  redirectUri?: string;
  /** The host of the authorization server a registration was made at. */
  providerHost?: string;
  /** The link an administrator approves the app with, where the Connection names one. */
  adminConsentUrl?: string;
}

/**
 * The test credential of a shared Connection (ADR-0031, DT-3): what a draft's calls are made
 * with instead of the live credential. Never its value or a handle of it.
 */
export interface ConnectionTestCredentialView {
  /**
   * `stale` where one is stored that no call can use: the Connection's address or auth scheme
   * changed since it was set. A draft's calls are refused then, never sent live.
   */
  state: ConnectionTestCredentialState;
  version?: number;
  /** Its own address, where it has one; without one the calls go to the Connection's. */
  endpoint?: string;
  /** The test account as the person who set it named it. */
  account?: string;
  setAt?: string;
  /** The person who set it. */
  setBy?: string;
  /** The Connection's type takes an address of the test credential's own. */
  takesEndpoint: boolean;
}

/** What a test credential is set with. The value is written once and never read back. */
export interface ConnectionTestCredentialInput {
  value: string;
  /** Its own address, in the Connection type's endpoint setting. Left out, the Connection's. */
  endpoint?: string;
  account?: string;
  /** The version the writer saw, `null` for none. */
  expectedVersion: number | null;
  /** The revision of the Connection the writer read. */
  expectedRevision: number;
}

export interface ConnectionView {
  name: string;
  health: ConnectionHealth;
  lastTestedAt?: string;
  lastErrorCode?: string;
  /**
   * When the instance last wrote the Connection's state: a test, a discovery, a call that
   * failed, or a write that reset it. A page that waits for a discovery reads a failure
   * written after its wait began by it.
   */
  recordedAt?: string;
  secret: { state: SecretState; version?: number };
  sharedCredential: boolean;
  operations: ConnectionOperationView[];
  discovered: ConnectionDiscoveredToolView[];
  usedBy: { agentName: string; title: string; toolNames: string[] }[];
  usedByAssets?: ConnectionConsumer[];
  usedByAssetsTruncated?: boolean;
  discoveredAt?: string;
  /** The shared sign-in, where one was made for the Connection's address. */
  binding?: ConnectionBindingView;
  /** Only for a Connection whose auth scheme is `oauth`. */
  oauth?: ConnectionOAuthView;
  /** The instance's OAuth app of the Connection's server (OAUTH-APP), where it has one. */
  oauthApp?: { clientId: string; version: number; inUse: boolean };
  /** Only for a shared Connection that takes one, or where one is stored. */
  testCredential?: ConnectionTestCredentialView;
  /** Only for a personal MCP Connection that takes each person's own token: the reader's. */
  ownToken?: ConnectionOwnTokenView;
}

/** The reader's own token (PMCP-6). Never its value or a handle of it. */
export interface ConnectionOwnTokenView {
  state: ConnectionOwnTokenState;
  scheme: ConnectionOwnTokenScheme;
  since?: string;
  version?: number;
}

export interface ConnectionTestView {
  status: ConnectorTestStatus;
  testedAt: string;
}

export interface ConnectionToolsView {
  connections: {
    name: string;
    title: string;
    /** The system behind the Connection, as it names it for its icon. */
    service?: string;
    connectorType: string;
    /** Each person uses their own account (`credentialMode: user`). */
    personal?: true;
    tools: {
      toolName: string;
      operation: string;
      description?: string;
      effect: ConnectionOperationEffect;
    }[];
  }[];
}

/** An agent that lists tools, as the reader of a Connection's page may or may not see it. */
export interface AgentToolListing {
  name: string;
  title: string;
  toolNames: readonly string[];
}

export interface ConnectionManagement
  extends
    ReturnType<typeof createConnectionPersonContextManagement>,
    ReturnType<typeof createPersonalConnectionManagement>,
    Pick<ReturnType<typeof createOAuthAppManagement>, "setOAuthApp"> {
  /** What a right on the Connection is decided on. Nothing where no such Connection exists. */
  resource(name: string): Promise<OperationResource | undefined>;
  /** Refuses a discovery of a person's own server with `own_servers_off` while it is off. */
  requireOwnServersOn(name: string): Promise<void>;
  /** `agents` are the agents the caller may read: `usedBy` names no other. */
  get(
    name: string,
    agents: readonly AgentToolListing[],
    readable?: (resource: AccessResource) => boolean,
    /** The reader's user id: a personal Connection's discovered tools are its owner's to see. */
    reader?: string
  ): Promise<ConnectionView>;
  /** The type's bounded test. Writes the health and answers no data of the outside system. */
  test(
    name: string,
    signal?: AbortSignal,
    actor?: AuthenticatedIdentity
  ): Promise<ConnectionTestView>;
  /** The tools an agent can carry, of the Connections `readable` admits. */
  listTools(readable: (resource: AccessResource) => boolean): Promise<ConnectionToolsView>;
  /**
   * The Connector types of the build that the New connection dialog offers with a form, and
   * the catalogue's entries.
   */
  connectorTypes(
    /** The reader may set the instance's OAuth apps (OAUTH-APP): `connection.write` on all. */
    mayManageOAuthApps?: boolean
  ): Promise<{ types: ConnectorTypeOfferView[]; entries: CatalogueEntryOfferView[] }>;
  /**
   * Stores the shared secret of a Connection made on the instance, as the next version. The
   * value is written once and never read back. `expectedVersion` is the version the writer
   * saw, `null` for none: another writer's version in between refuses the write.
   * `expectedRevision` is the revision of the Connection the writer read: the secret is for
   * the addresses that revision names, and a Connection changed since refuses the write with
   * `connection_changed`.
   */
  setSecret(
    name: string,
    input: { value: string; expectedVersion: number | null; expectedRevision: number }
  ): Promise<{ state: "set"; version: number }>;
  /**
   * Sets or rotates the test credential of a shared Connection with a typed secret (ADR-0031,
   * DT-3), as the next version: a draft's calls go there, and never to the live credential.
   * Its own address, where it names one, must be on the egress list. `expectedVersion` and
   * `expectedRevision` refuse a write that crossed another as `setSecret` does.
   */
  setTestCredential(
    name: string,
    input: ConnectionTestCredentialInput,
    audit: { actor: AuditActor; correlationId: string }
  ): Promise<{ state: "set"; version: number }>;
  /**
   * Sets or replaces the actor's own token on a personal MCP Connection that sends a bearer
   * token or a header (PMCP-6), as the next version, bound to the Connection's address. The
   * actor is a person; an own server's owner alone. The value is never answered, logged,
   * audited or read back. `expectedVersion` refuses a write that crossed another.
   */
  setOwnSecret(
    name: string,
    input: { value: string; expectedVersion: number | null },
    audit: { actor: AuditActor; correlationId: string }
  ): Promise<{ state: "set"; version: number }>;
  /**
   * Removes the test credential and its secret: a draft's changing calls are simulated again,
   * its reading calls go live. CONFLICT `test_credential_not_set` where there is none.
   */
  removeTestCredential(
    name: string,
    audit: { actor: AuditActor; correlationId: string }
  ): Promise<{ state: "not_set" }>;
  /** Starts the shared OAuth sign-in of a Connection. See `ConnectionSignIn`. */
  oauthStart: ConnectionSignIn["start"];
  /** Completes a sign-in at its callback. See `ConnectionSignIn`. */
  oauthComplete: ConnectionSignIn["complete"];
  /** Whether a person's sign-in still waits for its callback. See `ConnectionSignIn`. */
  oauthWaiting: ConnectionSignIn["waiting"];
  /** The in-app address a callback sends the browser to, or nothing without a public URL. */
  oauthLandingUrl(outcome: string, connectionName?: string): string | undefined;
  /**
   * Disconnect: ends the shared sign-in of a Connection. The binding becomes `revoked` and its
   * token set is deleted, and only once that committed is the provider asked to revoke the
   * grant (RFC 7009), best effort. Answers what the provider said. A Connection without a
   * sign-in to end answers CONFLICT `connection_not_connected`.
   */
  disconnect(
    name: string,
    audit: { actor: AuditActor; correlationId: string }
  ): Promise<ConnectionDisconnected>;
}

/** What Disconnect answers. */
export interface ConnectionDisconnected {
  state: "revoked";
  providerRevocation: ConnectionProviderRevocation;
}

function notFound(name: string): AppError {
  return new AppError("NOT_FOUND", `Connection '${name}' does not exist`);
}

/** What the last discovery read that the accepted list does not name. */
function discoveredOf(connection: StoredConnection): ConnectionDiscoveredToolView[] {
  const accepted = new Set(connection.config.operations.map((operation) => operation.name));
  return (connection.catalog?.entries ?? [])
    .filter((entry) => !accepted.has(entry.name))
    .map((entry) => ({
      name: entry.name,
      ...(entry.description === ""
        ? {}
        : { description: entry.description.slice(0, CONNECTION_DESCRIPTION_MAX_CHARS) }),
      proposedEffect: entry.proposedEffect,
      fingerprint: entry.fingerprint
    }));
}

function secretWriteRefusal(reason: string, sentence: string): AppError {
  return new AppError("CONFLICT", `${reason}: ${sentence}`, { reason });
}

/** A person's own token is set by a person, never by a key's principal or a service. */
function ownSecretPersonError(): AppError {
  return new AppError(
    "FORBIDDEN",
    "user_only: a person sets their own token in their own session",
    {
      reason: "user_only"
    }
  );
}

/** The origin the test credential is set for and sent to, or nothing where none fits. */
function testCredentialOriginOf(
  connection: StoredConnection,
  endpoint: string | undefined
): string | undefined {
  if (!connection.type || !takesTestCredential(connection.config)) return undefined;
  const settings = testCredentialSettings(connection.type, connection.config.settings, endpoint);
  return settings === undefined ? undefined : connectionOriginOf(connection.type, { settings });
}

function testCredentialViewOf(
  connection: StoredConnection,
  stored: ConnectionTestCredentialRecord | undefined
): ConnectionTestCredentialView | undefined {
  const takes = connection.type !== undefined && takesTestCredential(connection.config);
  if (!takes && !stored) return undefined;
  const takesEndpoint = takes && connection.type?.endpointSetting !== undefined;
  if (!stored) return { state: "not_set", takesEndpoint };
  const usable = testCredentialOriginOf(connection, stored.endpoint) === stored.origin;
  return {
    state: usable ? "set" : "stale",
    version: stored.secretVersion,
    ...(stored.endpoint === undefined ? {} : { endpoint: stored.endpoint }),
    ...(stored.accountLabel === undefined ? {} : { account: stored.accountLabel }),
    setAt: stored.connectedAt,
    ...(stored.connectedBy === undefined ? {} : { setBy: stored.connectedBy }),
    takesEndpoint
  };
}

/** The test credential's address as its type reads it. Nothing where it does not fit. */
function testCredentialTargetOf(
  connection: StoredConnection,
  endpoint: string | undefined
): EgressTarget | undefined {
  const { type, config } = connection;
  if (!type) return undefined;
  const settings = testCredentialSettings(type, config.settings, endpoint);
  const parsed = settings === undefined ? undefined : type.settingsSchema.safeParse(settings);
  if (!parsed?.success) return undefined;
  try {
    return type.target(parsed.data);
  } catch {
    return undefined;
  }
}

function operationsOf(connection: StoredConnection): ConnectionOperationView[] {
  return connection.config.operations.map((operation) => {
    const state: ConnectionOperationState = connection.type
      ? connectionOperationStatus({ type: connection.type, operation, catalog: connection.catalog })
      : { status: "unknown" };
    const description = state.descriptor?.description;
    const fingerprint = state.status === "needs_review" ? state.discoveredFingerprint : undefined;
    return {
      name: operation.name,
      toolName: connectionOperationName(connection.config.name, operation.name),
      effect: operation.effect,
      exposure: [...operation.exposure],
      ...(operation.paging ? { paging: operation.paging } : {}),
      enabled: operation.enabled,
      status: state.status,
      ...(description === undefined
        ? {}
        : { description: description.slice(0, CONNECTION_DESCRIPTION_MAX_CHARS) }),
      ...(state.descriptor && isJsonSchemaWithinBounds(state.descriptor.inputSchema)
        ? { inputSchema: state.descriptor.inputSchema }
        : {}),
      ...(fingerprint === undefined ? {} : { discoveredFingerprint: fingerprint }),
      ...(state.schemaRefusal === undefined ? {} : { schemaRefusal: state.schemaRefusal })
    };
  });
}

/** What a reason of the context or of the type comes to as the answer of a test. */
function testStatusOf(reason: ConnectionCallReason | undefined): ConnectorTestStatus {
  switch (reason) {
    case EGRESS_DENIED:
      return "network_denied";
    case "upstream_unauthorized":
    case "connection_not_configured":
    case "secret_unreadable":
      return "unauthorized";
    // A Connection that signs in and has no live sign-in asks for one.
    case "connection_not_connected":
    case "connection_needs_reconnect":
      return "oauth_required";
    default:
      return "unavailable";
  }
}

function healthOfTest(
  status: ConnectorTestStatus,
  reason: ConnectionCallReason | undefined
): ConnectionHealth {
  if (status === "ready") return "ok";
  if (reason === CREDENTIAL_REFUSALS.unreadable) return "secret_unreadable";
  if (reason === CREDENTIAL_REFUSALS.notConfigured) return "needs_configuration";
  if (reason === CREDENTIAL_REFUSALS.notConnected) return "needs_configuration";
  return "failed";
}

/**
 * The owner's test of a person's own server (PMCP): one request to its checked address with no
 * credential resolved, which answers whether it is there and what it asks for, and writes the
 * Connection's health. The route lets only the owner ask it.
 */
async function probeOwnServer(
  deps: ConnectionOperationSourceDeps,
  connection: StoredConnection,
  type: ConnectorTypeDefinition,
  outer: AbortSignal | undefined,
  now: () => Date
): Promise<{ status: ConnectorTestStatus; testedAt: string }> {
  requireOwnServersOn(connection.config, deps.ownServers);
  const settings = type.settingsSchema.safeParse(connection.config.settings);
  if (!type.probe || !settings.success) throw connectionCallError("connection_unavailable");
  const signal = AbortSignal.any([
    ...(outer ? [outer] : []),
    AbortSignal.timeout(connectionCallLimits(type).callTimeoutMs)
  ]);
  let status: ConnectorTestStatus;
  let reason: ConnectionCallReason | undefined;
  try {
    const target = await egressOfConnection(deps.egress, connection.config).check(
      type.target(settings.data)
    );
    status = await type.probe({ target, settings: settings.data, signal });
  } catch (error) {
    reason = connectionCallReasonOf(error);
    status = testStatusOf(reason);
  }
  const testedAt = now().toISOString();
  await deps.stores.connections.putConnectionState({
    clientInstanceId: deps.clientInstanceId,
    connectionAssetId: connection.assetId,
    health:
      status === "ready"
        ? "ok"
        : status === "oauth_required" || status === "token_required"
          ? "needs_configuration"
          : "failed",
    lastTestedAt: testedAt,
    lastErrorCode: status === "ready" ? null : (reason ?? status)
  });
  return { status, testedAt };
}

export function createConnectionManagement(
  deps: ConnectionOperationSourceDeps &
    Pick<ConnectionSignInDeps, "publicUrl" | "oauth"> & {
      /** The keys of the Secret Store. Without them no secret is stored. */
      keyring?: SecretKeyring;
      /**
       * The catalogue's entries, which New connection shows in "Dienste", and those a person
       * adds as their own server, which their add screen shows.
       */
      catalogue?: Pick<Catalogue, "entries"> & Partial<Pick<Catalogue, "ownServers">>;
      now?: () => Date;
    }
): ConnectionManagement {
  const now = deps.now ?? (() => new Date());
  const signIn = createConnectionSignIn(deps);
  const oauthApps = createOAuthAppManagement(deps);
  // Without a key of the Secret Store there is no token set, and so no sign-in to end.
  const ending =
    deps.keyring === undefined
      ? undefined
      : createSignInEnding({
          clientInstanceId: deps.clientInstanceId,
          connectorTypes: deps.connectorTypes,
          egress: deps.egress,
          keyring: deps.keyring,
          audit: deps.stores.audit,
          logger: deps.logger,
          ...(deps.oauth === undefined ? {} : { oauth: deps.oauth }),
          ...(deps.managedClients === undefined ? {} : { managedClients: deps.managedClients })
        });

  /**
   * The reader's own token on a personal MCP Connection that takes one (PMCP-6), or their
   * password on their own mailbox (MBX-P): set, refused by the server, or not set, since when
   * and the scheme. A secret set for another address or account of the Connection is none for
   * this one.
   */
  async function ownTokenOf(
    connection: StoredConnection,
    origin: string | undefined,
    reader: string | undefined
  ): Promise<ConnectionOwnTokenView | undefined> {
    const { authScheme } = connection.config;
    if (
      !takesOwnSecret(connection.config) ||
      (authScheme !== "bearer" && authScheme !== "header" && authScheme !== "password")
    ) {
      return undefined;
    }
    const stored =
      reader === undefined
        ? undefined
        : await deps.stores.connections.getConnectionOwnSecret({
            clientInstanceId: deps.clientInstanceId,
            connectionAssetId: connection.assetId,
            subject: `user:${reader}`
          });
    if (stored === undefined || origin === undefined || stored.origin !== origin) {
      return { state: "not_set", scheme: authScheme };
    }
    return stored.state === "connected"
      ? {
          state: "set",
          scheme: authScheme,
          since: stored.connectedAt,
          version: stored.secretVersion
        }
      : { state: "needs_reconnect", scheme: authScheme, since: stored.stateChangedAt };
  }

  /** The binding of the Connection's address, as its page shows it. */
  async function bindingOf(
    connection: StoredConnection,
    origin: string | undefined
  ): Promise<ConnectionBindingView | undefined> {
    if (connection.config.credentialMode === "user") return undefined;
    const binding = await deps.stores.connections.getConnectionBinding({
      clientInstanceId: deps.clientInstanceId,
      connectionAssetId: connection.assetId,
      subject: SHARED_CREDENTIAL_SUBJECT
    });
    // A sign-in made for another address is none for this one.
    if (!binding || origin === undefined || binding.origin !== origin) return undefined;
    return {
      state: binding.state,
      ...(binding.accountLabel === undefined ? {} : { account: binding.accountLabel }),
      scopes: binding.grantedScopes,
      connectedAt: binding.connectedAt,
      ...(binding.connectedBy === undefined ? {} : { connectedBy: binding.connectedBy }),
      ...(binding.lastUsedOn === undefined ? {} : { lastUsedOn: binding.lastUsedOn }),
      ...(binding.accessExpiresAt === undefined
        ? {}
        : { accessExpiresAt: binding.accessExpiresAt }),
      ...(binding.stateReason === undefined ? {} : { reason: binding.stateReason })
    };
  }

  function oauthOf(connection: StoredConnection): ConnectionOAuthView | undefined {
    const { type, config } = connection;
    if (config.authScheme !== "oauth" || !type?.signIn) return undefined;
    const settings = type.settingsSchema.safeParse(config.settings);
    const chosen = settings.success ? type.signIn.oauthSettings(settings.data) : {};
    const registered = registeredClientOf(connection.state?.oauthClient);
    // The instance's one redirect URI, the address an admin registers a client with. Only a
    // client registered by DCR uses its Connection's own, and nobody enters that one.
    const redirectUri = signIn.redirectUri();
    // A server the settings name shows the host of its authorization address; a registration
    // made by DCR the host of the server it was made at.
    const named = settings.success ? type.oauthEndpoints?.(settings.data) : undefined;
    let providerHost: string | undefined;
    try {
      providerHost =
        named?.authorizationUrl !== undefined
          ? new URL(named.authorizationUrl).host
          : registered === undefined || chosen.clientId !== undefined
            ? undefined
            : new URL(registered.issuer).host;
    } catch {
      providerHost = undefined;
    }
    const approval = adminConsentUrl(named, redirectUri);
    return {
      registration:
        named?.managedClient !== undefined
          ? "managed"
          : chosen.clientId === undefined
            ? "dcr"
            : "preregistered",
      ...(redirectUri === undefined ? {} : { redirectUri }),
      ...(providerHost === undefined ? {} : { providerHost }),
      ...(approval === undefined ? {} : { adminConsentUrl: approval })
    };
  }

  async function secretOf(connection: StoredConnection): Promise<ConnectionView["secret"]> {
    const record = await deps.stores.connections.findSecret({
      clientInstanceId: deps.clientInstanceId,
      binding: { connectionAssetId: connection.assetId, subject: SHARED_CREDENTIAL_SUBJECT }
    });
    // A secret set for another address than the Connection's is never sent, and so none.
    const origin = connection.type
      ? connectionOriginOf(connection.type, connection.config)
      : undefined;
    if (!record || origin === undefined || record.origin !== origin) return { state: "not_set" };
    // Whether the keys open it is what the seed, a test and a call found out and wrote down.
    const unreadable = connection.state?.health === "secret_unreadable";
    return { state: unreadable ? "unreadable" : "set", version: record.version };
  }

  return {
    ...createConnectionPersonContextManagement(deps),
    ...createPersonalConnectionManagement(
      deps,
      deps.catalogue?.ownServers,
      deps.catalogue?.entries
    ),
    async resource(name) {
      const connection = await readConnection(deps, name);
      return connection ? connectionResourceOf(connection) : undefined;
    },

    async requireOwnServersOn(name) {
      const connection = await readConnection(deps, name);
      if (connection) requireOwnServersOn(connection.config, deps.ownServers);
    },

    async get(name, agents, readable, reader) {
      const connection = await readConnection(deps, name);
      if (!connection) throw notFound(name);
      // The tool list the owner's own sign-in read is the owner's to see (CS-9b exception).
      const seesDiscovered =
        connection.config.credentialMode !== "user" ||
        (reader !== undefined && connection.config.ownerPrincipalId === reader);
      const usedBy = agents.flatMap((agent) => {
        const toolNames = agent.toolNames.filter(
          (toolName) => parseConnectionOperationName(toolName)?.connection === name
        );
        return toolNames.length > 0
          ? [{ agentName: agent.name, title: agent.title, toolNames }]
          : [];
      });
      const consumers = readable ? await connectionConsumers(deps, name, readable) : undefined;
      const { state, catalog } = connection;
      const origin = connection.type
        ? connectionOriginOf(connection.type, connection.config)
        : undefined;
      const binding = await bindingOf(connection, origin);
      const ownToken = await ownTokenOf(connection, origin, reader);
      const oauth = oauthOf(connection);
      const secret = await secretOf(connection);
      const oauthApp = await oauthApps.appOf(connection, secret.state === "not_set");
      const testCredential = testCredentialViewOf(
        connection,
        connection.config.credentialMode === "user"
          ? undefined
          : await deps.stores.connections.getConnectionTestCredential({
              clientInstanceId: deps.clientInstanceId,
              connectionAssetId: connection.assetId
            })
      );
      return {
        name: connection.config.name,
        health: state?.health ?? "unknown",
        ...(state?.lastTestedAt === undefined ||
        state.health === "unknown" ||
        (state.health === "needs_configuration" && !state.lastErrorCode)
          ? {}
          : { lastTestedAt: state.lastTestedAt }),
        ...(state?.lastErrorCode === undefined ? {} : { lastErrorCode: state.lastErrorCode }),
        ...(state === undefined ? {} : { recordedAt: state.updatedAt }),
        secret,
        sharedCredential: connection.config.credentialMode === "shared",
        operations: operationsOf(connection),
        discovered: seesDiscovered ? discoveredOf(connection) : [],
        usedBy,
        ...(consumers === undefined
          ? {}
          : {
              usedByAssets: consumers.assets,
              usedByAssetsTruncated: consumers.truncated
            }),
        ...(catalog && seesDiscovered ? { discoveredAt: catalog.discoveredAt } : {}),
        ...(binding === undefined ? {} : { binding }),
        ...(oauth === undefined ? {} : { oauth }),
        ...(oauthApp === undefined ? {} : { oauthApp }),
        ...(testCredential === undefined ? {} : { testCredential }),
        ...(ownToken === undefined ? {} : { ownToken })
      };
    },

    async test(name, outer, actor) {
      const connection = await readConnection(deps, name);
      if (!connection) throw notFound(name);
      const { type } = connection;
      if (!type) throw connectionCallError("connection_unavailable");
      if (connection.config.ownerOnly === true && type.probe) {
        return probeOwnServer(deps, connection, type, outer, now);
      }
      // A person's own Connection whose type has no probe, an own mailbox (MBX-P): its owner's
      // test logs in with the owner's own password, and nobody else's test does.
      const ownTest = connection.config.ownerOnly === true;
      if (ownTest) {
        requireOwnServersOn(connection.config, deps.ownServers);
        if (!isOwnServerOwner(actor, connection.config)) {
          throw notOwnerError("tests it with their own password");
        }
      }
      const held: { secret?: string } = {};
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), connectionCallLimits(type).callTimeoutMs);
      const onOuterAbort = () => controller.abort();
      outer?.addEventListener("abort", onOuterAbort, { once: true });
      let status: ConnectorTestStatus;
      let reason: ConnectionCallReason | undefined;
      try {
        // The one way to a context: settings, then egress, then the credential.
        const context = await openConnectorContext({
          type,
          ...(actor === undefined ? {} : { actor }),
          connection: {
            id: connection.assetId,
            revision: connection.revision,
            config: connection.config
          },
          egress: deps.egress,
          credentials: deps.credentials ?? NO_CREDENTIALS,
          resolvePersonContext: (header, origin) =>
            resolveConnectionPersonContext(deps, connection.assetId, header, origin, actor),
          ...(ownTest && actor !== undefined ? { personalDiscovery: { userId: actor.id } } : {}),
          signal: controller.signal
        });
        if (ownTest) held.secret = context.credentialFor(context.target)?.secret;
        const testing = type.test(context);
        testing.catch(() => undefined);
        // A type that ignores the signal does not hold the test open past its deadline.
        status = (
          await Promise.race([
            testing,
            new Promise<never>((_resolve, reject) => {
              const stop = () => reject(connectionCallError("upstream_timeout"));
              if (controller.signal.aborted) stop();
              else controller.signal.addEventListener("abort", stop, { once: true });
            })
          ])
        ).status;
      } catch (error) {
        // Only the reason is read. The text of the error is the type's or the outside system's.
        reason = connectionCallReasonOf(error);
        // A missing actor mapping says nothing about the shared Connection's health.
        if (reason === "person_context_unmapped" || reason === "personal_connection_context")
          throw connectionCallError(reason);
        status = testStatusOf(reason);
        if (ownTest && actor !== undefined) {
          // The owner's own password the server refused is deleted, and the binding asks for a
          // new one, as a call's refused login does.
          if (
            reason === "upstream_unauthorized" &&
            held.secret !== undefined &&
            !controller.signal.aborted
          ) {
            await refuseOwnToken(deps, {
              connectionAssetId: connection.assetId,
              connectionName: connection.config.name,
              connectionRevision: connection.revision,
              subject: `user:${actor.id}`,
              refused: held.secret,
              correlationId: "connection_test"
            }).catch(() => false);
            reason = CREDENTIAL_REFUSALS.needsReconnect;
          }
          // No password, or a refused one: the owner types one, there is no sign-in.
          if (
            reason === CREDENTIAL_REFUSALS.notConnected ||
            reason === CREDENTIAL_REFUSALS.needsReconnect
          ) {
            status = "token_required";
          }
        }
      } finally {
        held.secret = undefined;
        clearTimeout(timer);
        outer?.removeEventListener("abort", onOuterAbort);
      }
      const testedAt = now().toISOString();
      await deps.stores.connections.putConnectionState({
        clientInstanceId: deps.clientInstanceId,
        connectionAssetId: connection.assetId,
        health: healthOfTest(status, reason),
        lastTestedAt: testedAt,
        lastErrorCode: status === "ready" ? null : (reason ?? status)
      });
      return { status, testedAt };
    },

    async setSecret(name, { value, expectedVersion, expectedRevision }) {
      return deps.stores.transaction(async (stores) => {
        // Held until the end: a write of the Connection waits, so the addresses the revision
        // below names are the ones the secret is stored for.
        const connection = await readConnection({ ...deps, stores }, name, { held: true });
        if (!connection) throw notFound(name);
        const { config } = connection;
        if (config.origin === "release") {
          throw new AppError(
            "FORBIDDEN",
            `${CONNECTION_REFUSALS.readOnlyOrigin}: this Connection is defined in release config, and its secret comes from the environment`,
            { reason: CONNECTION_REFUSALS.readOnlyOrigin }
          );
        }
        // The secret was typed for the Connection as the writer read it. Another writer may
        // have moved its token address, issuer or client since: the secret is not sent there.
        if (connection.revision !== expectedRevision) {
          throw new AppError(
            "CONFLICT",
            `${CONNECTION_REFUSALS.changedSinceRead}: the Connection was changed by somebody else since it was read. Nothing was stored; read the Connection again`,
            { reason: CONNECTION_REFUSALS.changedSinceRead }
          );
        }
        if (config.authScheme === AUTH_SCHEME_NONE || config.secretHandle === undefined) {
          throw secretWriteRefusal(
            CONNECTION_REFUSALS.takesNoSecret,
            "the Connection sends no credential. Choose an auth scheme that does first"
          );
        }
        if (!deps.keyring) {
          throw secretWriteRefusal(
            CONNECTION_REFUSALS.secretStoreUnavailable,
            "this instance names no key of the Secret Store. An operator names one under 'secretStore.keys'"
          );
        }
        const binding = {
          connectionAssetId: connection.assetId,
          subject: SHARED_CREDENTIAL_SUBJECT
        };
        // The secret is for the address the Connection has on this read, and is sent nowhere
        // else.
        const origin = connection.type
          ? connectionOriginOf(connection.type, connection.config)
          : undefined;
        if (origin === undefined) {
          throw secretWriteRefusal(
            CREDENTIAL_REFUSALS.notConfigured,
            "the Connection's settings name no address its connector type reads. Fix the settings first"
          );
        }
        // The version is compared on the read the write follows: a check before it here would
        // let a write that lands in between be replaced unseen.
        const written = await createSecretStore({
          clientInstanceId: deps.clientInstanceId,
          keyring: deps.keyring,
          store: stores.connections
        }).put({
          binding,
          value,
          source: "runtime",
          handle: config.secretHandle,
          expectedVersion,
          origin
        });
        if (written.changed) {
          // What a test found was found with the secret before.
          await stores.connections.putConnectionState({
            clientInstanceId: deps.clientInstanceId,
            connectionAssetId: connection.assetId,
            health: "unknown",
            lastErrorCode: null
          });
        }
        return { state: "set" as const, version: written.version };
      });
    },

    async setTestCredential(name, input, audit) {
      const { value, endpoint, account, expectedVersion, expectedRevision } = input;
      return deps.stores.transaction(async (stores) => {
        // Held until the end: a write of the Connection, and another write of its test
        // credential, waits. The version read below is the one the write replaces.
        const connection = await readConnection({ ...deps, stores }, name, { held: true });
        if (!connection) throw notFound(name);
        const { config } = connection;
        if (connection.revision !== expectedRevision) {
          throw new AppError(
            "CONFLICT",
            `${CONNECTION_REFUSALS.changedSinceRead}: the Connection was changed by somebody else since it was read. Nothing was stored; read the Connection again`,
            { reason: CONNECTION_REFUSALS.changedSinceRead }
          );
        }
        if (!connection.type || !takesTestCredential(config)) {
          throw secretWriteRefusal(
            CONNECTION_REFUSALS.testCredentialUnsupported,
            "a test credential is set on a shared Connection that sends a bearer token or an API key header"
          );
        }
        if (!deps.keyring) {
          throw secretWriteRefusal(
            CONNECTION_REFUSALS.secretStoreUnavailable,
            "this instance names no key of the Secret Store. An operator names one under 'secretStore.keys'"
          );
        }
        // Its own address is read as the Connection's would be, and must be on the egress list
        // before anything is stored: a test call never goes where a live one could not.
        const target = testCredentialTargetOf(connection, endpoint);
        if (target === undefined) {
          throw new AppError(
            "VALIDATION_FAILED",
            "The test credential's address does not fit the Connection's connector type",
            { reason: "invalid_endpoint" }
          );
        }
        if (!egressOfConnection(deps.egress, config).admits(target)) {
          throw new AppError(
            "VALIDATION_FAILED",
            `${EGRESS_DENIED}: the address ${target.host}:${target.port} is not on this instance's egress list. ${egressSettingFor(target)}`,
            { reason: EGRESS_DENIED, host: target.host }
          );
        }
        const origin = testCredentialOriginOf(connection, endpoint);
        if (origin === undefined) {
          throw secretWriteRefusal(
            CREDENTIAL_REFUSALS.notConfigured,
            "the Connection's settings name no address its connector type reads. Fix the settings first"
          );
        }
        const key = {
          clientInstanceId: deps.clientInstanceId,
          connectionAssetId: connection.assetId
        };
        const stored = await stores.connections.getConnectionTestCredential(key);
        if ((stored?.secretVersion ?? null) !== expectedVersion) {
          throw new AppError(
            "CONFLICT",
            `${SECRET_WRITE_CONFLICT}: the test credential was changed by somebody else since it was read. Nothing was stored; read the Connection again`,
            { reason: SECRET_WRITE_CONFLICT }
          );
        }
        // The version was compared above, under the Connection's lock: the Secret Store writes
        // the version that follows the stored one, for whichever address.
        const written = await createSecretStore({
          clientInstanceId: deps.clientInstanceId,
          keyring: deps.keyring,
          store: stores.connections
        }).put({
          binding: { connectionAssetId: connection.assetId, subject: TEST_CREDENTIAL_SUBJECT },
          value,
          source: "runtime",
          origin
        });
        const label = account?.trim();
        const record = await stores.connections.putConnectionTestCredential({
          ...key,
          secretHandle: written.handle,
          secretVersion: written.version,
          ...(endpoint === undefined ? {} : { endpoint }),
          ...(label ? { accountLabel: label } : {}),
          origin,
          ...(audit.actor.userId === undefined ? {} : { connectedBy: audit.actor.userId }),
          expectedRowVersion: stored?.rowVersion ?? null
        });
        if (!record) {
          throw new AppError(
            "CONFLICT",
            `${SECRET_WRITE_CONFLICT}: the test credential was written by somebody else at the same time. Nothing was stored; try again`,
            { reason: SECRET_WRITE_CONFLICT }
          );
        }
        await stores.audit.appendAuditEvent({
          clientInstanceId: deps.clientInstanceId,
          type: "connection.test_credential_set",
          status: "success",
          ...audit,
          subject: connection.assetId,
          metadata: {
            connectionName: config.name,
            connectionRevision: connection.revision,
            subjectKind: TEST_CREDENTIAL_SUBJECT,
            version: written.version,
            rotated: stored !== undefined,
            ...(endpoint === undefined ? {} : { endpointHost: target.host })
          }
        });
        return { state: "set" as const, version: written.version };
      });
    },

    async setOwnSecret(name, input, audit) {
      const { value, expectedVersion } = input;
      const userId = audit.actor.userId;
      if (userId === undefined) throw ownSecretPersonError();
      return deps.stores.transaction(async (stores) => {
        // Held until the end: a write of the Connection waits, so its address cannot move
        // between the check below and the write of the token.
        const connection = await readConnection({ ...deps, stores }, name, { held: true });
        if (!connection) throw notFound(name);
        const { config, type } = connection;
        requireOwnServersOn(config, deps.ownServers);
        if (!type || !takesOwnSecret(config)) {
          throw secretWriteRefusal(
            CONNECTION_REFUSALS.ownSecretUnsupported,
            "a person's own token is set on a personal MCP Connection that sends a bearer token or a header, or their own password on their own mailbox"
          );
        }
        // An own server is its owner's alone, whatever right reached here.
        if (config.ownerOnly === true && config.ownerPrincipalId !== userId) throw notFound(name);
        if (!deps.keyring) {
          throw secretWriteRefusal(
            CONNECTION_REFUSALS.secretStoreUnavailable,
            "this instance names no key of the Secret Store. An operator names one under 'secretStore.keys'"
          );
        }
        // The token is only kept for an address its calls may reach, by the Connection's own
        // egress rule (PMCP-3 for an own server).
        const target = testCredentialTargetOf(connection, undefined);
        if (target === undefined || !egressOfConnection(deps.egress, config).admits(target)) {
          throw new AppError(
            "VALIDATION_FAILED",
            `${EGRESS_DENIED}: the Connection's address may not be reached from here`,
            { reason: EGRESS_DENIED, ...(target === undefined ? {} : { host: target.host }) }
          );
        }
        const origin = connectionOriginOf(type, config);
        if (origin === undefined) {
          throw secretWriteRefusal(
            CREDENTIAL_REFUSALS.notConfigured,
            "the Connection's settings name no address its connector type reads. Fix the settings first"
          );
        }
        const key = {
          clientInstanceId: deps.clientInstanceId,
          connectionAssetId: connection.assetId,
          subject: `user:${userId}`
        };
        // Locked: a 401 that refuses the token waits, and refuses only the version it met.
        const stored = await stores.connections.getConnectionOwnSecret({ ...key, lock: "update" });
        const seen = stored?.state === "connected" ? stored.secretVersion : null;
        if (seen !== expectedVersion) {
          throw new AppError(
            "CONFLICT",
            `${SECRET_WRITE_CONFLICT}: your token was changed since it was read. Nothing was stored; read the Connection again`,
            { reason: SECRET_WRITE_CONFLICT }
          );
        }
        const written = await createSecretStore({
          clientInstanceId: deps.clientInstanceId,
          keyring: deps.keyring,
          store: stores.connections
        }).put({
          binding: {
            connectionAssetId: connection.assetId,
            subject: ownSecretSubject(key.subject)
          },
          value,
          source: "runtime",
          origin
        });
        const record = await stores.connections.putConnectionOwnSecret({
          ...key,
          userId,
          secretHandle: written.handle,
          secretVersion: written.version,
          origin,
          expectedRowVersion: stored?.rowVersion ?? null
        });
        if (!record) {
          throw new AppError(
            "CONFLICT",
            `${SECRET_WRITE_CONFLICT}: your token was written at the same time elsewhere. Nothing was stored; try again`,
            { reason: SECRET_WRITE_CONFLICT }
          );
        }
        await stores.audit.appendAuditEvent({
          clientInstanceId: deps.clientInstanceId,
          type: "connection.binding_connected",
          status: "success",
          ...audit,
          subject: config.name,
          metadata: {
            connectionName: config.name,
            connectionRevision: connection.revision,
            personal: true,
            scheme: "static",
            subjectKind: "user",
            userId,
            version: written.version,
            rotated: stored !== undefined
          }
        });
        return { state: "set" as const, version: written.version };
      });
    },

    async removeTestCredential(name, audit) {
      return deps.stores.transaction(async (stores) => {
        const connection = await readConnection({ ...deps, stores }, name, { held: true });
        if (!connection) throw notFound(name);
        const key = {
          clientInstanceId: deps.clientInstanceId,
          connectionAssetId: connection.assetId
        };
        const removed = await stores.connections.deleteConnectionTestCredential(key);
        await stores.connections.deleteSecrets({ ...key, subject: TEST_CREDENTIAL_SUBJECT });
        if (!removed) {
          throw new AppError(
            "CONFLICT",
            `${CONNECTION_REFUSALS.testCredentialNotSet}: the Connection has no test credential to remove`,
            { reason: CONNECTION_REFUSALS.testCredentialNotSet }
          );
        }
        await stores.audit.appendAuditEvent({
          clientInstanceId: deps.clientInstanceId,
          type: "connection.test_credential_removed",
          status: "success",
          ...audit,
          subject: connection.assetId,
          metadata: {
            connectionName: connection.config.name,
            connectionRevision: connection.revision,
            subjectKind: TEST_CREDENTIAL_SUBJECT
          }
        });
        return { state: "not_set" as const };
      });
    },

    async disconnect(name, audit) {
      // A person's own token (PMCP-6): binding and secret are deleted. There is no provider
      // to tell.
      const ownToken = await deps.stores.transaction(async (stores) => {
        const connection = await readConnection({ ...deps, stores }, name, { held: true });
        if (!connection) throw notFound(name);
        if (!takesOwnSecret(connection.config)) return undefined;
        const userId = audit.actor.userId;
        if (userId === undefined) throw ownSecretPersonError();
        const ended = await endConnectionOwnSecrets(stores.connections, {
          clientInstanceId: deps.clientInstanceId,
          connectionAssetId: connection.assetId,
          userId
        });
        if (ended.length === 0) {
          throw new AppError(
            "CONFLICT",
            `${CREDENTIAL_REFUSALS.notConnected}: you have set no token for the Connection`,
            { reason: CREDENTIAL_REFUSALS.notConnected }
          );
        }
        await stores.audit.appendAuditEvent({
          clientInstanceId: deps.clientInstanceId,
          type: "connection.binding_revoked",
          status: "success",
          ...audit,
          subject: connection.config.name,
          reason: "disconnect",
          metadata: {
            connectionName: connection.config.name,
            connectionRevision: connection.revision,
            personal: true,
            scheme: "static",
            subjectKind: "user",
            userId
          }
        });
        return { state: "revoked" as const, providerRevocation: "not_offered" as const };
      });
      if (ownToken !== undefined) return ownToken;
      const ended = await deps.stores.transaction(async (stores) => {
        // Held until the end: a write of the Connection waits, and ends nothing twice.
        const connection = await readConnection({ ...deps, stores }, name, { held: true });
        if (!connection) throw notFound(name);
        if (ending === undefined) return undefined;
        return ending.end(stores, {
          connectionAssetId: connection.assetId,
          connectionName: connection.config.name,
          connectionRevision: connection.revision,
          config: connection.config,
          reason: "disconnect",
          subject:
            connection.config.credentialMode === "user"
              ? audit.actor.userId === undefined
                ? "user:"
                : `user:${audit.actor.userId}`
              : SHARED_CREDENTIAL_SUBJECT,
          actor: audit.actor,
          correlationId: audit.correlationId
        });
      });
      if (ended === undefined) {
        throw new AppError(
          "CONFLICT",
          `${CREDENTIAL_REFUSALS.notConnected}: the Connection has no sign-in to end`,
          { reason: CREDENTIAL_REFUSALS.notConnected }
        );
      }
      return { state: "revoked", providerRevocation: await ended.revokeAtProvider() };
    },

    oauthStart: (name, input) => signIn.start(name, input),
    oauthComplete: (input) => signIn.complete(input),
    oauthWaiting: (name, input) => signIn.waiting(name, input),
    oauthLandingUrl: (outcome, connectionName) =>
      deps.publicUrl === undefined
        ? undefined
        : signInLandingUrl(deps.publicUrl, outcome, connectionName),

    setOAuthApp: oauthApps.setOAuthApp,

    async connectorTypes(mayManageOAuthApps = false) {
      return connectorTypeOffers(deps.connectorTypes, deps.catalogue, () => signIn.redirectUri(), {
        byServer: await oauthApps.oauthApps(),
        mayEnter: mayManageOAuthApps
      });
    },

    async listTools(readable) {
      const connections = (await readConnections(deps))
        .filter((connection) => readable(connectionResourceOf(connection)))
        .sort((left, right) => (left.config.name < right.config.name ? -1 : 1));
      return {
        connections: connections.flatMap((connection) => {
          if (!connection.config.enabled || connection.state?.health === "secret_unreadable") {
            return [];
          }
          const tools = operationsOf(connection)
            .filter(
              (operation) =>
                operation.enabled &&
                operation.status === "ready" &&
                operation.exposure.includes("agent")
            )
            .map((operation) => ({
              toolName: operation.toolName,
              operation: operation.name,
              ...(operation.description === undefined
                ? {}
                : { description: operation.description }),
              effect: operation.effect
            }));
          const { name, displayName, service, connectorType } = connection.config;
          return tools.length > 0
            ? [
                {
                  name,
                  title: displayName,
                  ...(service === undefined ? {} : { service }),
                  connectorType,
                  ...(connection.config.credentialMode === "user"
                    ? { personal: true as const }
                    : {}),
                  tools
                }
              ]
            : [];
        })
      };
    }
  };
}
