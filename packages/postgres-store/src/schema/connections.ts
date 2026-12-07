import { sql } from "drizzle-orm";
import {
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex
} from "drizzle-orm/pg-core";
import type {
  ClientInstanceId,
  ConnectionBindingScheme,
  ConnectionBindingState,
  ConnectionHealth,
  JsonValue,
  SecretSource,
  SharedChatLimitKind,
  SharedChatUse
} from "@work-shape/catalyst-core";
import { configAssets } from "./configAssets";
import { productUsers } from "./users";

const bytes = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea"
});

/**
 * The Secret Store: one row per Connection and credential subject. It holds ciphertext and
 * what is needed to open it with a key of release config, and never a value or a key. The
 * row leaves with its Connection. `stores/connections.ts` holds the only code that reads it.
 */
export const secrets = pgTable(
  "secrets",
  {
    handle: text("handle").primaryKey(),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    connectionAssetId: text("connection_asset_id")
      .notNull()
      .references(() => configAssets.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    version: integer("version").notNull(),
    keyId: text("key_id").notNull(),
    nonce: bytes("nonce").notNull(),
    ciphertext: bytes("ciphertext").notNull(),
    source: text("source").$type<SecretSource>().notNull(),
    /** The origin the secret was set for. Null for a secret of no origin. */
    origin: text("origin"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull()
  },
  (table) => [
    uniqueIndex("secrets_connection_subject_idx").on(table.connectionAssetId, table.subject),
    index("secrets_client_idx").on(table.clientInstanceId),
    check("secrets_nonce_length_check", sql`octet_length(${table.nonce}) = 12`),
    check("secrets_version_check", sql`${table.version} >= 1`),
    check("secrets_source_check", sql`${table.source} in ('bootstrap', 'runtime')`)
  ]
);

/**
 * An instance's OAuth app (OAUTH-APP): one per authorization server, entered once by an admin
 * and used by every Connection on that server and client id that holds no client secret of
 * its own. It holds the client secret as ciphertext only, like `secrets`, and belongs to no
 * Connection, so deleting one leaves it.
 */
export const connectionOAuthApps = pgTable(
  "connection_oauth_apps",
  {
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    /** The token, authorization and revocation addresses and the issuer, as one string. */
    server: text("server").notNull(),
    /** The service it was entered for: a label only. */
    service: text("service"),
    clientId: text("client_id").notNull(),
    version: integer("version").notNull(),
    keyId: text("key_id").notNull(),
    nonce: bytes("nonce").notNull(),
    ciphertext: bytes("ciphertext").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({
      name: "connection_oauth_apps_pk",
      columns: [table.clientInstanceId, table.server]
    }),
    check("connection_oauth_apps_nonce_length_check", sql`octet_length(${table.nonce}) = 12`),
    check("connection_oauth_apps_version_check", sql`${table.version} >= 1`)
  ]
);

/**
 * Runtime state of a Connection: its health, the last test and the catalog a discovery read.
 * It is no revision and holds no secret.
 */
export const connectionState = pgTable(
  "connection_state",
  {
    connectionAssetId: text("connection_asset_id")
      .primaryKey()
      .references(() => configAssets.id, { onDelete: "cascade" }),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    health: text("health").$type<ConnectionHealth>().notNull(),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    catalog: jsonb("catalog").$type<JsonValue>(),
    /**
     * The OAuth client registered at the Connection's authorization server: issuer, client id,
     * method and time. No client secret: that is the Connection's own secret.
     */
    oauthClient: jsonb("oauth_client").$type<JsonValue>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull()
  },
  (table) => [
    index("connection_state_client_idx").on(table.clientInstanceId),
    check(
      "connection_state_health_check",
      sql`${table.health} in ('unknown', 'ok', 'failed', 'needs_configuration', 'secret_unreadable')`
    )
  ]
);

/**
 * The sign-in of a Connection at its outside system, one per Connection and credential
 * subject. It names the secret that holds the token set and never holds a token itself. A
 * binding is used for the origin it was made for only. A `static` row is a test credential
 * (subject `test`) or a person's own token (subject `user:<id>`, PMCP-6).
 */
export const connectionBindings = pgTable(
  "connection_bindings",
  {
    connectionAssetId: text("connection_asset_id")
      .notNull()
      .references(() => configAssets.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    /** The person a personal binding belongs to; null on a shared one. */
    userId: text("user_id"),
    state: text("state").$type<ConnectionBindingState>().notNull(),
    scheme: text("scheme").$type<ConnectionBindingScheme>().notNull(),
    accountId: text("account_id"),
    accountLabel: text("account_label"),
    grantedScopes: text("granted_scopes").array().notNull(),
    secretHandle: text("secret_handle"),
    secretVersion: integer("secret_version"),
    contextHeader: text("context_header"),
    contextValue: text("context_value"),
    /** A test credential's own address (DT-3): its value of the type's endpoint setting. */
    endpoint: text("endpoint"),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    lastRefreshedAt: timestamp("last_refreshed_at", { withTimezone: true }),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull(),
    connectedBy: text("connected_by"),
    lastUsedOn: date("last_used_on"),
    stateChangedAt: timestamp("state_changed_at", { withTimezone: true }).notNull(),
    stateChangedBy: text("state_changed_by"),
    stateReason: text("state_reason"),
    origin: text("origin").notNull(),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    rowVersion: integer("row_version").notNull()
  },
  (table) => [
    primaryKey({
      name: "connection_bindings_pk",
      columns: [table.connectionAssetId, table.subject]
    }),
    index("connection_bindings_client_idx").on(table.clientInstanceId),
    check(
      "connection_bindings_state_check",
      sql`${table.state} in ('connected', 'needs_reconnect', 'revoked')`
    ),
    check(
      "connection_bindings_scheme_check",
      sql`(${table.scheme} = 'oauth' and ${table.secretHandle} is not null and ${table.secretVersion} is not null and ${table.contextHeader} is null and ${table.contextValue} is null and ${table.endpoint} is null)
        or (${table.scheme} = 'person_context' and ${table.secretHandle} is null and ${table.secretVersion} is null and ${table.contextHeader} is not null and (${table.contextValue} is not null or ${table.state} = 'revoked') and ${table.subject} ~ '^person_context:(user|service_principal):.+$' and ${table.endpoint} is null)
        or (${table.scheme} = 'static' and ${table.subject} = 'test' and ${table.userId} is null and ${table.secretHandle} is not null and ${table.secretVersion} is not null and ${table.contextHeader} is null and ${table.contextValue} is null)
        or (${table.scheme} = 'static' and ${table.userId} is not null and ${table.subject} = 'user:' || ${table.userId} and ${table.state} in ('connected', 'needs_reconnect') and ${table.secretHandle} is not null and ${table.secretVersion} is not null and ${table.contextHeader} is null and ${table.contextValue} is null and ${table.endpoint} is null)`
    ),
    check("connection_bindings_row_version_check", sql`${table.rowVersion} >= 1`),
    check(
      "connection_bindings_lease_check",
      sql`(${table.leaseOwner} is null) = (${table.leaseExpiresAt} is null)`
    )
  ]
);

/**
 * The personal Connections a person keeps out of their own chats (PCONN-FOLLOW): a row is off,
 * no row is on. It is keyed by the Connection, not by a sign-in, so it outlasts a disconnect and
 * a reconnect, and it goes with the Connection and with the person's account.
 */
export const connectionChatOptOuts = pgTable(
  "connection_chat_opt_outs",
  {
    connectionAssetId: text("connection_asset_id")
      .notNull()
      .references(() => configAssets.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => productUsers.id, { onDelete: "cascade" }),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({
      name: "connection_chat_opt_outs_pk",
      columns: [table.connectionAssetId, table.userId]
    }),
    index("connection_chat_opt_outs_user_idx").on(table.clientInstanceId, table.userId)
  ]
);

/**
 * The personal Connections a person keeps out of chats others read, "Nicht verwenden" (SPC-2):
 * a row is "not used", no row is "show first". Keyed like `connection_chat_opt_outs`, so it
 * outlasts a disconnect and a reconnect and goes with the Connection and the person's account.
 */
export const connectionSharedChatOptOuts = pgTable(
  "connection_shared_chat_opt_outs",
  {
    connectionAssetId: text("connection_asset_id")
      .notNull()
      .references(() => configAssets.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => productUsers.id, { onDelete: "cascade" }),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({
      name: "connection_shared_chat_opt_outs_pk",
      columns: [table.connectionAssetId, table.userId]
    }),
    index("connection_shared_chat_opt_outs_user_idx").on(table.clientInstanceId, table.userId)
  ]
);

/**
 * The administration's limits on people's own Connections in chats others read (SPC-2), one
 * per catalogue entry (`service`) or connector type. A key without a row has none.
 */
export const connectionSharedChatLimits = pgTable(
  "connection_shared_chat_limits",
  {
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    kind: text("kind").$type<SharedChatLimitKind>().notNull(),
    key: text("key").notNull(),
    use: text("use").$type<SharedChatUse>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({
      name: "connection_shared_chat_limits_pk",
      columns: [table.clientInstanceId, table.kind, table.key]
    }),
    check(
      "connection_shared_chat_limits_kind_check",
      sql`${table.kind} in ('service', 'connector_type')`
    ),
    check(
      "connection_shared_chat_limits_use_check",
      sql`${table.use} in ('show_first', 'not_used')`
    )
  ]
);

/**
 * A sign-in under way, from its start to its callback: at most 15 minutes, used once and
 * then deleted. The state is stored as a hash and the PKCE verifier sealed with a key of the
 * Secret Store, so the row lets nobody complete the sign-in.
 */
export const connectionSetupSessions = pgTable(
  "connection_setup_sessions",
  {
    id: text("id").primaryKey(),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    connectionAssetId: text("connection_asset_id")
      .notNull()
      .references(() => configAssets.id, { onDelete: "cascade" }),
    connectionRevision: integer("connection_revision").notNull(),
    subject: text("subject").notNull(),
    actorUserId: text("actor_user_id").notNull(),
    authSessionId: text("auth_session_id").notNull(),
    stateHash: text("state_hash").notNull(),
    verifierKeyId: text("verifier_key_id").notNull(),
    verifierNonce: bytes("verifier_nonce").notNull(),
    verifierCiphertext: bytes("verifier_ciphertext").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    issuer: text("issuer").notNull(),
    /** Null only on a row written before the column existed; such a session is not completed. */
    resource: text("resource"),
    clientId: text("client_id"),
    scopes: text("scopes").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull()
  },
  (table) => [
    uniqueIndex("connection_setup_sessions_state_idx").on(table.stateHash),
    index("connection_setup_sessions_expiry_idx").on(table.clientInstanceId, table.expiresAt),
    check(
      "connection_setup_sessions_nonce_length_check",
      sql`octet_length(${table.verifierNonce}) = 12`
    )
  ]
);

/**
 * Short-lived source admission state: IDs and timestamps only, never source payloads. A row
 * of a Connection's own `limits` (a document source's list, changes and fetch) has an empty
 * `operation_name`; a row of an accepted operation's `limits` names the operation.
 */
export const connectionSourceCalls = pgTable(
  "connection_source_calls",
  {
    leaseId: text("lease_id").primaryKey(),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    connectionAssetId: text("connection_asset_id")
      .notNull()
      .references(() => configAssets.id, { onDelete: "cascade" }),
    operationName: text("operation_name").notNull().default(""),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    activeUntil: timestamp("active_until", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull()
  },
  (table) => [
    index("connection_source_calls_connection_idx").on(
      table.clientInstanceId,
      table.connectionAssetId,
      table.startedAt
    ),
    index("connection_source_calls_expiry_idx").on(table.expiresAt)
  ]
);
