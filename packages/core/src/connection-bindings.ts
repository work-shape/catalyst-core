import {
  CONNECTION_PROVIDER_REVOCATIONS,
  type ConnectionBindingState,
  type GrantHolderKind,
  type ConnectionProviderRevocation
} from "@work-shape/catalyst-asset-schemas";
import type { ClientInstanceId } from "./ids";
import type { SharedChatLimit, SharedChatLimitKind, SharedChatUse } from "./shared-chat-use";

export { CONNECTION_PROVIDER_REVOCATIONS };
export type { ConnectionBindingState, ConnectionProviderRevocation };

// A Connection's sign-in at its outside system: the binding that says whose account the
// Connection acts through and in which state that sign-in is, and the short-lived setup
// session of a sign-in that is under way. Both are runtime state, never an asset revision,
// and neither holds a token: the token set is a secret of the Secret Store that the binding
// names by handle and version.

/**
 * Why a binding was ended by the platform or a person: Disconnect, the Connection deleted,
 * moved to another origin, or set to another auth scheme. Each is the `reason` of
 * `connection.binding_revoked` and the binding's `stateReason`.
 */
export const CONNECTION_BINDING_END_REASONS = [
  "disconnect",
  "admin_revoked",
  "user_deactivated",
  "deleted",
  "origin_changed",
  "scheme_changed"
] as const;
export type ConnectionBindingEndReason = (typeof CONNECTION_BINDING_END_REASONS)[number];

/**
 * Why a refresh or a call refused the sign-in itself, each the `reason` of
 * `connection.binding_needs_reconnect`.
 */
export const CONNECTION_BINDING_REFUSALS = [
  "invalid_grant",
  "invalid_client",
  "insufficient_scope"
] as const;
export type ConnectionBindingRefusal = (typeof CONNECTION_BINDING_REFUSALS)[number];

/**
 * How the binding was obtained: a sign-in, a person-context mapping, or a typed secret
 * (`static`, the test credential of DT-3).
 */
export type ConnectionBindingScheme = "oauth" | "person_context" | "static";

/**
 * The subject of the secret that holds a binding's token set: `oauth:<binding subject>`, so
 * `oauth:shared` for the shared binding. It is never the subject of the Connection's own
 * secret, which an administrator types.
 */
export function signInSecretSubject(bindingSubject: string): string {
  return `oauth:${bindingSubject}`;
}

/**
 * The subject of the secret that holds a person's own token for a personal `mcp` Connection
 * that sends a bearer token or a header (PMCP-6): `static:user:<id>`. Disjoint from the token
 * set's `oauth:` subject, the Connection's own secret and the test credential.
 */
export function ownSecretSubject(bindingSubject: string): string {
  return `static:${bindingSubject}`;
}

/** Which binding: one per Connection and credential subject. */
export interface ConnectionBindingKey {
  clientInstanceId: ClientInstanceId;
  connectionAssetId: string;
  /** `shared`, `user:<id>` or `test`. Derived by the platform, never named by a caller. */
  subject: string;
}

export interface ConnectionBindingRecord extends ConnectionBindingKey {
  /** The person a personal binding belongs to. Absent on a shared binding. */
  userId?: string;
  state: ConnectionBindingState;
  scheme: "oauth";
  /** The outside account as the provider reports it. Never written into a log or an event. */
  accountId?: string;
  accountLabel?: string;
  grantedScopes: string[];
  /** The Secret Store handle and version of the token set. */
  secretHandle: string;
  secretVersion: number;
  accessExpiresAt?: string;
  lastRefreshedAt?: string;
  connectedAt: string;
  connectedBy?: string;
  /** The day of the last call that used the binding, `YYYY-MM-DD`. */
  lastUsedOn?: string;
  stateChangedAt: string;
  stateChangedBy?: string;
  /** Why the state changed last, as a reason code. Absent while connected. */
  stateReason?: string;
  /**
   * The origin (`egressOriginOf`) the sign-in was made for. A binding is used for that origin
   * only, so it never follows its Connection to another server.
   */
  origin: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  /** Rises by one with every change of the row. Every change names the version it read. */
  rowVersion: number;
}

/** A completed sign-in, as it becomes a connected binding. */
export interface ConnectionBindingSignIn extends ConnectionBindingKey {
  userId?: string;
  scheme: "oauth";
  accountId?: string;
  accountLabel?: string;
  grantedScopes: readonly string[];
  secretHandle: string;
  secretVersion: number;
  accessExpiresAt?: string;
  connectedBy?: string;
  origin: string;
}

/**
 * One sign-in under way, from its start to its callback. It holds no state value and no
 * verifier in the clear: the state as a hash, the PKCE verifier sealed with a key of the
 * Secret Store's keyring.
 */
export interface ConnectionSetupSessionRecord {
  id: string;
  clientInstanceId: ClientInstanceId;
  connectionAssetId: string;
  /** The Connection's revision at the start. A callback on another revision is refused. */
  connectionRevision: number;
  subject: string;
  /** The person who started it, and their signed-in session. */
  actorUserId: string;
  authSessionId: string;
  stateHash: string;
  verifier: { keyId: string; nonce: Uint8Array; ciphertext: Uint8Array };
  redirectUri: string;
  issuer: string;
  /**
   * The `resource` the authorization request named, from the protected resource metadata. The
   * code exchange sends the same value.
   */
  resource: string;
  /** The OAuth client the authorization request named. The code exchange uses the same one. */
  clientId: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string;
}

/** What a callback finds for its state. An expired session is gone after it was asked for. */
export type ConsumedConnectionSetupSession =
  | { outcome: "consumed"; session: ConnectionSetupSessionRecord }
  | { outcome: "expired" }
  | { outcome: "unknown" };

/**
 * The test credential of a shared Connection (ADR-0031, DT-3): a binding with subject `test` and
 * scheme `static`. The secret is a Secret Store row under the same subject, named by handle and
 * version, and set for `origin` only. It holds no value.
 */
export interface ConnectionTestCredentialRecord {
  clientInstanceId: ClientInstanceId;
  connectionAssetId: string;
  secretHandle: string;
  secretVersion: number;
  /**
   * The test credential's own value of the type's endpoint setting, for a sandbox on a host of
   * its own. Absent: the Connection's own address.
   */
  endpoint?: string;
  /** The test account as the person who set it named it. Shown, never used to authorize. */
  accountLabel?: string;
  /** The origin (`egressOriginOf`) the test credential was set for. It is sent nowhere else. */
  origin: string;
  /** When it was set or rotated last, and by whom (a user or principal id). */
  connectedAt: string;
  connectedBy?: string;
  rowVersion: number;
}

/**
 * A person's own token on a personal `mcp` Connection that sends a bearer token or a header
 * (PMCP-6): a binding with subject `user:<id>` and scheme `static`. The token is a Secret Store
 * row under {@link ownSecretSubject}, set for `origin` only. The record holds no value.
 */
export interface ConnectionOwnSecretRecord {
  clientInstanceId: ClientInstanceId;
  connectionAssetId: string;
  /** `user:<id>`, derived from the person who set it. */
  subject: string;
  userId: string;
  /** `needs_reconnect` after the server refused it; its value is deleted then. */
  state: Exclude<ConnectionBindingState, "revoked">;
  secretHandle: string;
  secretVersion: number;
  /** The origin (`egressOriginOf`) the token was set for. It is sent nowhere else. */
  origin: string;
  /** When it was set or replaced last. */
  connectedAt: string;
  stateChangedAt: string;
  /** Why it left `connected`, as a reason code. */
  stateReason?: string;
  rowVersion: number;
}

/** The rows of bindings and setup sessions. Times are the database's. */
export interface ConnectionPersonContextSubject {
  subjectKind: Extract<GrantHolderKind, "user" | "service_principal">;
  subjectId: string;
}

/** Runtime mapping, bound to the Connection origin and header; holds no token. */
export interface ConnectionPersonContextRecord extends ConnectionBindingKey {
  header: string;
  origin: string;
  value: string | null;
  rowVersion: number;
}

export interface ConnectionBindingsStore {
  /** OAuth bindings only; filtered within this instance before any display projection. */
  listConnectionBindings(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId?: string;
    userId?: string;
  }): Promise<ConnectionBindingRecord[]>;
  /** Clears values made for an origin/header the Connection no longer uses. Keeps CAS versions. */
  revokeConnectionPersonContexts(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
    origin?: string;
    header?: string;
  }): Promise<void>;
  getConnectionPersonContext(
    key: ConnectionBindingKey
  ): Promise<ConnectionPersonContextRecord | undefined>;
  /** Compare-and-swap; a null value revokes the mapping, preserving its version. Never creates a secret. */
  setConnectionPersonContext(
    input: ConnectionBindingKey & {
      header: string;
      origin: string;
      value: string | null;
      expectedRowVersion: number | null;
      changedBy: string;
    }
  ): Promise<boolean>;
  getConnectionBinding(
    key: ConnectionBindingKey & { lock?: "update" }
  ): Promise<ConnectionBindingRecord | undefined>;
  /** The test credential of a Connection (subject `test`, scheme `static`), if it has one. */
  getConnectionTestCredential(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
  }): Promise<ConnectionTestCredentialRecord | undefined>;
  /**
   * Writes the test credential's binding, at the row version the writer read: `null` creates
   * it, a number replaces that version of it, as a rotation does. Answers the stored binding, or
   * `undefined` and writes nothing where the row is not what the writer read.
   */
  putConnectionTestCredential(
    input: Omit<ConnectionTestCredentialRecord, "connectedAt" | "rowVersion"> & {
      expectedRowVersion: number | null;
    }
  ): Promise<ConnectionTestCredentialRecord | undefined>;
  /** Deletes the test credential's binding. `false` where there was none. */
  deleteConnectionTestCredential(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
  }): Promise<boolean>;
  /** A person's own token's binding (PMCP-6), if they set one. */
  getConnectionOwnSecret(
    key: ConnectionBindingKey & { lock?: "update" }
  ): Promise<ConnectionOwnSecretRecord | undefined>;
  /** The own tokens' bindings of a Connection, of a person, or both. */
  listConnectionOwnSecrets(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId?: string;
    userId?: string;
  }): Promise<ConnectionOwnSecretRecord[]>;
  /**
   * Writes a person's own token's binding as connected, at the row version the writer read:
   * `null` creates it, a number replaces that version of it. Answers the stored binding, or
   * `undefined` and writes nothing where the row is not what the writer read. Refuses an
   * owner who is not active, so a deactivated person never keeps a new token.
   */
  putConnectionOwnSecret(
    input: ConnectionBindingKey & {
      userId: string;
      secretHandle: string;
      secretVersion: number;
      origin: string;
      expectedRowVersion: number | null;
    }
  ): Promise<ConnectionOwnSecretRecord | undefined>;
  /**
   * Sets a connected own token's binding `needs_reconnect` with `reason`, where it still names
   * `secretVersion`. Answers the changed binding, or `undefined` where it does not.
   */
  refuseConnectionOwnSecret(
    input: ConnectionBindingKey & { secretVersion: number; reason: string }
  ): Promise<ConnectionOwnSecretRecord | undefined>;
  /** Deletes a person's own token's binding. `false` where there was none. */
  deleteConnectionOwnSecret(key: ConnectionBindingKey): Promise<boolean>;
  /**
   * The personal Connections, by asset id, the person keeps out of their own chats
   * (PCONN-FOLLOW). Every other one is in them.
   */
  listConnectionChatOptOuts(input: {
    clientInstanceId: ClientInstanceId;
    userId: string;
  }): Promise<string[]>;
  /**
   * Keeps one Connection out of the person's chats, or lets it in again. The caller has checked
   * that the person switches their own, on a personal Connection they may use.
   */
  setConnectionInChats(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
    userId: string;
    inMyChats: boolean;
  }): Promise<void>;
  /**
   * The personal Connections, by asset id, the person keeps out of chats others read: "Nicht
   * verwenden" (SPC-2). Every other one is "Erst mir zeigen".
   */
  listConnectionSharedChatOptOuts(input: {
    clientInstanceId: ClientInstanceId;
    userId: string;
  }): Promise<string[]>;
  /**
   * Sets the person's choice for one Connection in chats others read. The caller has checked
   * that the person sets their own, on a personal Connection they may use.
   */
  setConnectionInSharedChats(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
    userId: string;
    use: SharedChatUse;
  }): Promise<void>;
  /** The administration's limits on personal Connections in chats others read (SPC-2). */
  listConnectionSharedChatLimits(input: {
    clientInstanceId: ClientInstanceId;
  }): Promise<SharedChatLimit[]>;
  /**
   * Sets one limit, or removes it with `use: null`, so the key's next level holds: a catalogue
   * entry's type, or "show first". The caller has checked the right.
   */
  setConnectionSharedChatLimit(input: {
    clientInstanceId: ClientInstanceId;
    kind: SharedChatLimitKind;
    key: string;
    use: SharedChatUse | null;
  }): Promise<void>;
  /**
   * Writes a completed sign-in as a connected binding. `expectedRowVersion` is the version the
   * writer read: `null` creates the binding, a number replaces that version of it, as a new
   * sign-in does. Answers the stored binding, or `undefined` and writes nothing where the row
   * is not what the writer read.
   */
  connectConnectionBinding(
    input: ConnectionBindingSignIn & { expectedRowVersion: number | null }
  ): Promise<ConnectionBindingRecord | undefined>;
  /**
   * Moves a binding out of `connected`, at the row version the caller read. Answers the
   * changed binding, or `undefined` and changes nothing where the version is another.
   */
  changeConnectionBindingState(
    input: ConnectionBindingKey & {
      expectedRowVersion: number;
      state: Exclude<ConnectionBindingState, "connected">;
      reason: string;
      changedBy?: string;
    }
  ): Promise<ConnectionBindingRecord | undefined>;
  /**
   * Takes the binding's lease for `owner` until `leaseMs` from now, when nobody holds it, it
   * ran out, or `owner` holds it already. Answers the binding as it is now, with its row
   * version to read again, or `undefined` where another owner holds a live lease.
   */
  takeConnectionBindingLease(
    input: ConnectionBindingKey & { owner: string; leaseMs: number }
  ): Promise<ConnectionBindingRecord | undefined>;
  /** Gives the lease back. `false` where `owner` does not hold it, because it ran out. */
  releaseConnectionBindingLease(input: ConnectionBindingKey & { owner: string }): Promise<boolean>;
  /**
   * Writes a refresh: the token set's new secret version, its access expiry and the granted
   * scopes, and `lastRefreshedAt` now. Only while the binding is connected, at the row version
   * the refresher read, and while `owner` holds the lease. Answers the changed binding, or
   * `undefined` and changes nothing.
   */
  refreshConnectionBinding(
    input: ConnectionBindingKey & {
      owner: string;
      expectedRowVersion: number;
      secretVersion: number;
      grantedScopes: readonly string[];
      /** `null` where the new access token has no expiry. */
      accessExpiresAt: string | null;
    }
  ): Promise<ConnectionBindingRecord | undefined>;
  /**
   * Notes that a call used the binding today, by the database's date. It changes no row
   * version, so a refresh under way is not made to fail; a binding noted today is left alone.
   */
  noteConnectionBindingUse(key: ConnectionBindingKey): Promise<void>;
  /**
   * The connected `oauth` bindings of one subject whose last use, last refresh and sign-in
   * are all older than `idleMs`, the oldest first. The keep-alive asks for `shared` only.
   */
  listIdleConnectionBindings(input: {
    clientInstanceId: ClientInstanceId;
    subject: string;
    idleMs: number;
    limit: number;
  }): Promise<ConnectionBindingRecord[]>;
  /** Stores a new session that expires `ttlMs` from now. */
  createConnectionSetupSession(
    input: Omit<ConnectionSetupSessionRecord, "createdAt" | "expiresAt"> & { ttlMs: number }
  ): Promise<ConnectionSetupSessionRecord>;
  /**
   * Takes the session of a state out of the store, in one statement: a session is consumed
   * once. One that expired is removed too and answered as `expired`.
   */
  consumeConnectionSetupSession(input: {
    clientInstanceId: ClientInstanceId;
    stateHash: string;
  }): Promise<ConsumedConnectionSetupSession>;
  /**
   * Who started a session that waits for its callback and has not expired, or `undefined`
   * where a callback took it, it expired or there is none.
   */
  readWaitingConnectionSetupSession(input: {
    clientInstanceId: ClientInstanceId;
    id: string;
  }): Promise<Pick<ConnectionSetupSessionRecord, "connectionAssetId" | "actorUserId"> | undefined>;
  /** Removes the sessions that expired. Answers how many. */
  sweepExpiredConnectionSetupSessions(input: {
    clientInstanceId: ClientInstanceId;
  }): Promise<number>;
}
