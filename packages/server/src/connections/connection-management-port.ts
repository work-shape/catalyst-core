import type {
  ConnectionDetail,
  PersonalConnections,
  SharedChatLimits,
  ConnectionPeople,
  ConnectionPersonContext,
  ConnectionOAuthStart,
  ConnectionSecretState,
  ConnectionTestResult,
  ConnectionTools,
  ConnectionOAuthAppState,
  ConnectorTypeOffers
} from "@work-shape/catalyst-api-contract";
import type {
  AccessResource,
  AuthenticatedIdentity,
  ConnectionPersonContextSubject,
  AuditActor,
  CallAudit,
  ConnectionProviderRevocation,
  ConnectionCredentialMode,
  DocumentSourceFolderPage,
  DocumentSourceFoldersInput,
  OperationResource,
  PlatformStores,
  SharedChatLimitKind,
  SharedChatUse
} from "@work-shape/catalyst-core";

/**
 * How one discovery of a Connection ended. `skipped` is a Connection that has nothing to
 * discover: it is gone, off, or its operations are the release's own. `reason` is the code of
 * a failure, never a text of the outside system.
 */
export interface ConnectionDiscoveryOutcome {
  status: "discovered" | "skipped" | "failed";
  reason?: string;
  /** How many operations the stored catalog lists after a discovery. */
  operationCount?: number;
  /** How many listed operations the catalog did not take. */
  leftOutCount?: number;
  /** How many of those were left out because they held the Connection's credential. */
  rejectedCount?: number;
  /** How many of those were left out because a schema of theirs was refused. */
  schemaRefusedCount?: number;
  /** The code of why the first of those was refused, such as `schema_too_large`. */
  schemaRefusal?: string;
  /**
   * The Connection changed while it was discovered. Nothing was written, and a discovery of
   * the revision it has now is owed.
   */
  superseded?: boolean;
  /** The discovery was stopped through its signal. Nothing was decided or written. */
  stopped?: boolean;
}

/** What a discovery runs under: the job attempt that asked for it. */
interface ConnectionDiscoveryAttempt {
  /** Aborted when the attempt is stopped or lost its lease. The discovery then writes nothing. */
  signal: AbortSignal;
  /**
   * What every write of the discovery goes through. It refuses once the attempt no longer
   * holds its lease, so a discovery that was taken over stores nothing.
   */
  transaction<Result>(write: (stores: PlatformStores) => Promise<Result>): Promise<Result>;
  /**
   * The owner of a personal MCP Connection whose own sign-in reads its tools, as the request
   * that queued the discovery was admitted (`requirePersonalDiscoveryContext`).
   */
  personalOwner?: string;
  /** The job's correlation, for the events the discovery's write records. */
  correlationId?: string;
}

/**
 * What the server asks of the instance's Connections. The assembly brings it where the module
 * `connections` is on. It answers no secret, no handle and no data of an outside system but the
 * folder names of `sourceFolders`.
 */
export interface ConnectionManagementPort {
  credentialMode(name: string): Promise<ConnectionCredentialMode>;
  /**
   * Whose a Connection is and what it reaches: what the owner's discovery of a personal MCP
   * Connection is decided on (CS-9b exception). Missing, no personal Connection is discovered.
   */
  ownership?(name: string): Promise<{
    credentialMode: ConnectionCredentialMode;
    connectorType: string;
    ownerPrincipalId: string;
  }>;
  /**
   * `mayAddOwn`: the caller holds `connection.add_own` in a first-party session. `agents`: the
   * agents the caller may read, of which each Connection names those that carry its tools.
   * `email`: the caller's address, which a named mail server's user name starts as.
   * `namesMailServers`: the caller holds `connection.write` on the instance, and so may add a
   * mailbox on a server they type.
   */
  myConnections(
    userId: string,
    usable: (resource: OperationResource) => boolean,
    mayAddOwn?: boolean,
    agents?: readonly { title: string; toolNames: readonly string[] }[],
    email?: string,
    namesMailServers?: boolean
  ): Promise<PersonalConnections>;
  /**
   * The person's own switch "Use in my chats" on a personal Connection (PCONN-FOLLOW). The
   * route has checked that the person switches it themself and may use the Connection.
   */
  setInMyChats(
    name: string,
    userId: string,
    inMyChats: boolean
  ): Promise<{ name: string; inMyChats: boolean }>;
  /** The person's own choice "In geteilten Chats" on a personal Connection (SPC-2). */
  setInSharedChats(
    name: string,
    userId: string,
    inSharedChats: SharedChatUse
  ): Promise<{ name: string; inSharedChats: SharedChatUse }>;
  /** The administration's limits on people's own Connections in chats others read (SPC-2). */
  sharedChatLimits(): Promise<SharedChatLimits>;
  setSharedChatLimit(
    kind: SharedChatLimitKind,
    key: string,
    use: SharedChatUse | null
  ): Promise<{ kind: SharedChatLimitKind; key: string; use: SharedChatUse | null }>;
  connectionPeople(name: string): Promise<ConnectionPeople>;
  revokePerson(
    name: string,
    userId: string,
    audit: { actor: AuditActor; correlationId: string }
  ): Promise<{ state: "revoked" }>;
  getPersonContext(
    name: string,
    subject: ConnectionPersonContextSubject
  ): Promise<ConnectionPersonContext>;
  setPersonContext(
    name: string,
    input: ConnectionPersonContextSubject & {
      value: string | null;
      expectedRowVersion: number | null;
    },
    audit: { actor: AuditActor; correlationId: string }
  ): Promise<ConnectionPersonContext>;
  /** What a right on the Connection is decided on. Nothing where no such Connection exists. */
  resource(name: string): Promise<OperationResource | undefined>;
  /** Refuses a discovery of a person's own server with `own_servers_off` while it is off. */
  requireOwnServersOn(name: string): Promise<void>;
  /** `agents` are the agents the caller may read: the answer names no other. */
  get(
    name: string,
    agents: readonly { name: string; title: string; toolNames: readonly string[] }[],
    readable?: (resource: AccessResource) => boolean,
    /** The reader's user id: a personal Connection's discovered tools are its owner's to see. */
    reader?: string
  ): Promise<ConnectionDetail>;
  /** The type's bounded test, through the one connector context. Writes the health. */
  test(
    name: string,
    signal?: AbortSignal,
    actor?: AuthenticatedIdentity
  ): Promise<ConnectionTestResult>;
  /** The tools an agent can carry, of the Connections `readable` admits. */
  listTools(readable: (resource: AccessResource) => boolean): Promise<ConnectionTools>;
  /**
   * The Connector types of the build that the New connection dialog offers with a form, and
   * whether the reader may set the instance's OAuth apps.
   */
  connectorTypes(mayManageOAuthApps: boolean): Promise<ConnectorTypeOffers>;
  /**
   * Sets or replaces the instance's OAuth app of the server and client id the Connection names
   * (OAUTH-APP), with the value or the Connection's own secret, and removes the own secrets that
   * equal it. The caller decided the right on the whole instance. Never answers the value.
   */
  setOAuthApp(
    name: string,
    input: { value?: string; expectedVersion: number | null; expectedRevision: number }
  ): Promise<ConnectionOAuthAppState>;
  /**
   * The folders inside one folder of a Connection whose type lets a person choose a Knowledge
   * Base's folders, through the Connection's credential, egress and limits. Its folder names are
   * the one answer of the port that holds data of the outside system. Missing where the
   * assembly opens no document source.
   */
  sourceFolders?(
    name: string,
    input: DocumentSourceFoldersInput,
    signal: AbortSignal
  ): Promise<DocumentSourceFolderPage>;
  /**
   * Stores the shared secret of a Connection made on the instance as its next version, after
   * the version the writer saw, on the revision of the Connection the writer read. The value is
   * never answered, logged or read back.
   */
  setSecret(
    name: string,
    input: { value: string; expectedVersion: number | null; expectedRevision: number }
  ): Promise<ConnectionSecretState>;
  /**
   * Sets or rotates the test credential of a shared Connection (ADR-0031): a draft's calls use
   * it, never the live credential. Its own address must be on the egress list. The value is
   * never answered, logged, audited or read back.
   */
  setTestCredential(
    name: string,
    input: {
      value: string;
      endpoint?: string;
      account?: string;
      expectedVersion: number | null;
      expectedRevision: number;
    },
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
  /** Removes the test credential and its secret. */
  removeTestCredential(
    name: string,
    audit: { actor: AuditActor; correlationId: string }
  ): Promise<{ state: "not_set" }>;
  /**
   * Reads what the outside system offers into the Connection's catalog, bounded in time and
   * size. It makes nothing callable that the accepted list does not name. A failure is an
   * answer and leaves the stored catalog. Missing where the assembly brings no discovery:
   * the job kind `connection.discover` is then not served.
   */
  discover?(name: string, attempt: ConnectionDiscoveryAttempt): Promise<ConnectionDiscoveryOutcome>;
  /**
   * Starts the shared OAuth sign-in of a Connection: answers the provider's authorization
   * address, which holds the state, and keeps the session that waits for the callback.
   * `authSessionId` is the first-party session's id, or `key:<id>` for a personal key.
   */
  oauthStart(
    name: string,
    input: {
      starter: { userId: string; authSessionId: string };
      audit: { audit: CallAudit; actor: AuditActor };
      signal?: AbortSignal;
    }
  ): Promise<ConnectionOAuthStart>;
  /**
   * Completes a sign-in from the provider's callback and answers the in-app address to send
   * the browser to. A refusal throws with its reason and, where known, the Connection's name
   * in `details.connection`. Only a person in a first-party session completes one.
   */
  oauthComplete(input: {
    /**
     * The Connection whose own callback path the provider sent the browser to; unset at the
     * instance's one callback, where the state's setup session names the Connection.
     */
    connectionName?: string;
    query: { state?: string; code?: string; error?: string; iss?: string };
    completer: { userId: string; firstPartySessionId: string | undefined } | undefined;
    mayWrite(resource: OperationResource): boolean;
    mayUse?(resource: OperationResource): boolean;
    audit: { audit: CallAudit; actor: AuditActor };
    signal?: AbortSignal;
  }): Promise<{ location: string; connectionName: string }>;
  /**
   * Whether the sign-in a person started still waits for its callback: `false` once a callback
   * took it, whatever its outcome, once it expired, and for another person's sign-in.
   */
  oauthWaiting(name: string, input: { signInId: string; userId: string }): Promise<boolean>;
  /** The in-app address of an outcome, or nothing where `instance.publicUrl` is not set. */
  oauthLandingUrl(outcome: string, connectionName?: string): string | undefined;
  /**
   * Refreshes the shared OAuth sign-ins no call used for 7 days, never a personal one, and
   * answers how many were refreshed and failed. Missing where the assembly brings no refresh:
   * the job kind `connection_bindings.keep_alive` is then not served.
   */
  keepAlive?(input: { signal: AbortSignal }): Promise<{ refreshed: number; failed: number }>;
  /**
   * Disconnect: ends the shared sign-in of a Connection. Its token set is deleted before the
   * provider is asked to revoke the grant, and the answer says what the provider said.
   */
  disconnect(
    name: string,
    audit: { actor: AuditActor; correlationId: string }
  ): Promise<{ state: "revoked"; providerRevocation: ConnectionProviderRevocation }>;
}
