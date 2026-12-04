import {
  AppError,
  personalConnectionContextError,
  CREDENTIAL_REFUSALS,
  EGRESS_DENIED,
  LOG_REDACTION,
  CONNECTION_AUTH_SCHEME_OAUTH_CLIENT,
  SHARED_CREDENTIAL_SUBJECT,
  TEST_CREDENTIAL_SUBJECT,
  takesTestCredentialScheme,
  connectionCallError,
  connectionCallReasonOf,
  connectionCredentialOrigin,
  egressOriginOf,
  type AuthenticatedIdentity,
  type ConnectionConfig,
  type ConnectionCredential,
  type ConnectionCredentialResolver,
  type ConnectorContext,
  type ConnectorTypeDefinition,
  type EgressChecker,
  type EgressGrant,
  type EgressTarget,
  type JsonObject,
  type JsonValue
} from "@work-shape/catalyst-core";
import { egressOfConnection, isSameEgressOrigin } from "./egress";
import { credentialSubject } from "./personal-bindings";
import {
  createTokenCache,
  requestClientCredentialsToken,
  secretFingerprint
} from "./oauth/client-credentials";
import { createOAuthFetch } from "./oauth/fetch";

// The connector auth component. It is the one place a Connector type gets a context from,
// and so the one place a credential is resolved: after the caller was authorized, after the
// Connection's target passed the egress check, for the one binding of the call.

/** The auth scheme of a Connection that sends no credential. */
export const AUTH_SCHEME_NONE = "none";

/**
 * The auth scheme of a Connection whose credential is the access token of a sign-in at its
 * outside system. The token comes from the Connection's binding, never from its own secret.
 */
export const AUTH_SCHEME_OAUTH = "oauth";

/**
 * The auth scheme of a Connection that obtains its token by the client credentials grant at
 * the token endpoint it names. Its own secret is the client secret, never sent to the API.
 */
export const AUTH_SCHEME_OAUTH_CLIENT = CONNECTION_AUTH_SCHEME_OAUTH_CLIENT;

/**
 * The tokens of the client credentials grant this process obtained, by Connection. Held in
 * memory only, until shortly before they expire.
 */
const clientCredentialTokens = createTokenCache();
/** How long one request of the client credentials grant may take. */
const CLIENT_CREDENTIALS_TIMEOUT_MS = 15_000;

/** A resolver for a process without Secret Store keys: it has no credential to hand out. */
export const NO_CREDENTIALS: ConnectionCredentialResolver = {
  resolve: () => Promise.reject(connectionCallError(CREDENTIAL_REFUSALS.notConfigured)),
  resolveSignIn: () => Promise.reject(connectionCallError(CREDENTIAL_REFUSALS.notConfigured))
};

/** A header name as HTTP writes one. A name a type hands over is checked against it. */
const HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/u;

/** What a credential answers to anything that would write it out. */
export const CREDENTIAL_REDACTION = "[credential]";
const INSPECT: unique symbol = Symbol.for("nodejs.util.inspect.custom");

/**
 * The headers of a credential. Each stays enumerable, because a connector sets each of them
 * on its request. Written out as a whole, by `JSON.stringify`, `console.log` or the process
 * logger, which reads the mark, they answer the fixed redaction. The hooks and the mark are
 * not enumerable: a copy of the entries is the plain headers a request takes, and plaintext.
 */
function sealHeaders(headers: Record<string, string>): Readonly<Record<string, string>> {
  const answer = { value: () => CREDENTIAL_REDACTION, enumerable: false };
  return Object.freeze(
    Object.defineProperties(
      { ...headers },
      {
        toJSON: answer,
        [INSPECT]: answer,
        [LOG_REDACTION]: { value: CREDENTIAL_REDACTION, enumerable: false }
      }
    )
  );
}

/**
 * The credential of one call. Its members read as `ConnectionCredential` says. The secret
 * and the headers are not enumerable, so a spread, `Object.entries` or a serializer that
 * walks the object finds the scheme and nothing else, and `JSON.stringify`, a logger and
 * `util.inspect` are answered the fixed redaction.
 */
class SealedCredential implements ConnectionCredential {
  readonly scheme: string;
  declare readonly secret: string;
  declare readonly headers: Readonly<Record<string, string>>;
  declare readonly [LOG_REDACTION]: string;

  constructor(scheme: string, secret: string, headers: Record<string, string>) {
    this.scheme = scheme;
    Object.defineProperty(this, "secret", { value: secret, enumerable: false });
    Object.defineProperty(this, "headers", { value: sealHeaders(headers), enumerable: false });
    Object.defineProperty(this, LOG_REDACTION, {
      value: CREDENTIAL_REDACTION,
      enumerable: false
    });
    Object.freeze(this);
  }

  toJSON(): string {
    return CREDENTIAL_REDACTION;
  }

  [INSPECT](): string {
    return CREDENTIAL_REDACTION;
  }
}

function sealCredential(
  scheme: string,
  secret: string,
  headers: Record<string, string>
): ConnectionCredential {
  return new SealedCredential(scheme, secret, headers);
}

/**
 * What an auth scheme makes of the secret. `bearer`, an `oauth` access token and `header`
 * become one request header; every other scheme, such as a database password, is handed the
 * secret itself. No scheme puts a credential into an address or a query: those end up in logs
 * of the other side.
 */
function credentialOf(
  type: ConnectorTypeDefinition,
  scheme: string,
  settings: JsonObject,
  secret: string
): ConnectionCredential {
  if (scheme === "bearer" || scheme === AUTH_SCHEME_OAUTH || scheme === AUTH_SCHEME_OAUTH_CLIENT) {
    return sealCredential(scheme, secret, { authorization: `Bearer ${secret}` });
  }
  if (scheme === "header") {
    const name = type.credentialHeaderName?.(settings);
    if (name === undefined || !HEADER_NAME_PATTERN.test(name)) {
      throw new AppError(
        "CONFLICT",
        `${CREDENTIAL_REFUSALS.notConfigured}: the Connection names no header for its credential`,
        { reason: CREDENTIAL_REFUSALS.notConfigured }
      );
    }
    return sealCredential(scheme, secret, { [name.toLowerCase()]: secret });
  }
  return sealCredential(scheme, secret, {});
}

/**
 * What a Connection's secret and sign-in are bound to, for settings its type accepted: the
 * origin of `target`, the account its type binds the secret to where it binds one, and, where
 * the Connection names its authorization server itself, that server's origins and client id
 * (`connectionCredentialOrigin`).
 */
export function credentialOriginOf(
  type: ConnectorTypeDefinition,
  settings: JsonObject,
  target: EgressTarget
): string {
  return connectionCredentialOrigin(
    target,
    type.oauthEndpoints?.(settings),
    type.credentialAccount?.(settings)
  );
}

/**
 * The origin a Connection's secret is set for and sent to: that of its target, read from the
 * settings as a call reads them, with the authorization server it names itself. Nothing where
 * the settings do not fit the type.
 */
export function connectionOriginOf(
  type: ConnectorTypeDefinition,
  config: Pick<ConnectionConfig, "settings">
): string | undefined {
  const settings = type.settingsSchema.safeParse(config.settings);
  if (!settings.success) return undefined;
  try {
    return credentialOriginOf(type, settings.data, type.target(settings.data));
  } catch {
    return undefined;
  }
}

/**
 * The origin of the Connection's target alone, `protocol://host:port`: what its person-context
 * mappings are kept for, since the header goes to the API and to nowhere else. Nothing where
 * the settings do not fit the type.
 */
export function connectionTargetOriginOf(
  type: ConnectorTypeDefinition,
  config: Pick<ConnectionConfig, "settings">
): string | undefined {
  const settings = type.settingsSchema.safeParse(config.settings);
  if (!settings.success) return undefined;
  try {
    return egressOriginOf(type.target(settings.data));
  } catch {
    return undefined;
  }
}

/** The handle of the Connection's own secret, which a scheme that sends one needs. */
function storedSecretHandle(config: ConnectionConfig): string {
  if (config.secretHandle === undefined) {
    throw new AppError(
      "CONFLICT",
      `${CREDENTIAL_REFUSALS.notConfigured}: the Connection has no stored secret`,
      { reason: CREDENTIAL_REFUSALS.notConfigured }
    );
  }
  return config.secretHandle;
}

export interface OpenConnectorContextInput {
  actor?: AuthenticatedIdentity;
  /**
   * Only the operation call path supplies this owner gate and durable privacy mark, for a
   * personal call (`connectionCallsArePersonal`). It runs after the egress check and before
   * the credential is resolved.
   */
  personalCall?: () => Promise<void>;
  /**
   * The owner's own discovery of a personal MCP Connection (CS-9b exception): only the
   * discovery path supplies it, after `requirePersonalDiscoveryContext`. The context opened
   * with it serves the MCP handshake and `tools/list` and is handed to no tool call.
   */
  personalDiscovery?: { userId: string };
  type: ConnectorTypeDefinition;
  /** The Connection of the call: its asset id, its revision and the config of that revision. */
  connection: { id: string; revision: number; config: ConnectionConfig };
  egress: EgressChecker;
  credentials: ConnectionCredentialResolver;
  signal: AbortSignal;
  /** The key of a changing call and the header that carries it, where the call has both. */
  idempotencyKey?: { header: string; value: string };
  /**
   * The access token of a sign-in the outside system just refused with a 401: the sign-in is
   * refreshed before a token is handed out again. Only for auth scheme `oauth`.
   */
  refused?: string;
  /** Rechecks a held call's approval after its token has been selected, including refresh waits. */
  checkSignIn?: () => Promise<void>;
  /** Read afresh for this attempt, never cached on the shared Connection. */
  resolvePersonContext?: (header: string, origin: string) => Promise<string>;
  /**
   * The test credential of a shared Connection, for a call of a draft that `runOperation()`
   * sent to it (target `test`, ADR-0031). The call goes to its address, with its secret, and
   * every refusal says `test_target_missing`: it never falls back to the live credential.
   * Absent for every other call, which never reaches the test credential.
   */
  test?: { secretHandle: string; endpoint?: string };
}

/**
 * The settings a test credential's calls are made with: the Connection's own, with the test
 * credential's address in the type's endpoint setting where it names one. Nothing where it
 * names one and the type has no endpoint setting.
 */
export function testCredentialSettings(
  type: Pick<ConnectorTypeDefinition, "endpointSetting">,
  settings: JsonObject,
  endpoint: string | undefined
): JsonObject | undefined {
  if (endpoint === undefined) return settings;
  if (type.endpointSetting === undefined) return undefined;
  return { ...settings, [type.endpointSetting]: endpoint };
}

/** Whether a Connection takes a test credential at all: shared, with a scheme of a typed secret. */
export function takesTestCredential(
  config: Pick<ConnectionConfig, "credentialMode" | "authScheme">
): boolean {
  return config.credentialMode === "shared" && takesTestCredentialScheme(config.authScheme);
}

/**
 * Whether each person sets their own secret on the Connection: a personal MCP Connection that
 * sends a bearer token or a header (PMCP-6), or a person's own mailbox with its password
 * (MBX-P).
 */
export function takesOwnSecret(
  config: Pick<ConnectionConfig, "credentialMode" | "authScheme" | "connectorType">
): boolean {
  return (
    config.credentialMode === "user" &&
    ((config.connectorType === "mcp" &&
      (config.authScheme === "bearer" || config.authScheme === "header")) ||
      (config.connectorType === "imap" && config.authScheme === "password"))
  );
}

/**
 * Opens the context of one test, discovery or call. The caller has authorized the call
 * already. The order is fixed: the settings are read by the type's schema, the target is
 * checked, and only then the credential is resolved. A refusal at any step throws, so the
 * type's `test`, `discover` and `execute` never run and nothing outside is contacted.
 */
export async function openConnectorContext(
  input: OpenConnectorContextInput
): Promise<ConnectorContext> {
  const { type, connection, credentials, signal } = input;
  const { config } = connection;
  // Every target of this context, redirects and a token address included, by its own rule.
  const egress = egressOfConnection(input.egress, config);
  if (config.credentialMode === "user" && !input.personalCall && !input.personalDiscovery) {
    throw personalConnectionContextError(
      "personal credentials are available only through the owner's agent call or the owner's own discovery, never a test"
    );
  }
  const { test } = input;
  // A test credential the Connection no longer takes is not used, and nothing else is instead.
  if (test && !takesTestCredential(config)) throw connectionCallError("test_target_missing");
  const configured = test
    ? testCredentialSettings(type, config.settings, test.endpoint)
    : config.settings;
  const settings = configured === undefined ? undefined : type.settingsSchema.safeParse(configured);
  if (!settings?.success || !type.authSchemes.includes(config.authScheme)) {
    if (test) throw connectionCallError("test_target_missing");
    throw new AppError(
      "CONFLICT",
      `${CREDENTIAL_REFUSALS.notConfigured}: the Connection's settings do not fit its connector type`,
      { reason: CREDENTIAL_REFUSALS.notConfigured }
    );
  }
  const target = await egress.check(type.target(settings.data));
  // A call that ended while its target was checked resolves no credential.
  if (signal.aborted) throw connectionCallError("upstream_timeout");

  if (input.personalCall) await input.personalCall();
  if (signal.aborted) throw connectionCallError("upstream_timeout");
  let credential: ConnectionCredential | undefined;
  if (config.authScheme !== AUTH_SCHEME_NONE) {
    // Only a secret set, or a sign-in made, for the origin the call goes to is handed out.
    const origin = credentialOriginOf(type, settings.data, target);
    // The test credential, set for this origin only. Its schemes send the secret as it is.
    const testSecret = (handle: string) =>
      credentials
        .resolve({
          handle,
          binding: { connectionAssetId: connection.id, subject: TEST_CREDENTIAL_SUBJECT },
          origin
        })
        .catch((error: unknown) => {
          // Gone, or set for another address: the test target is missing, never replaced.
          throw connectionCallReasonOf(error) === CREDENTIAL_REFUSALS.notConfigured
            ? connectionCallError("test_target_missing")
            : error;
        });
    const ownSecret = () =>
      credentials.resolve({
        handle: storedSecretHandle(config),
        binding: { connectionAssetId: connection.id, subject: SHARED_CREDENTIAL_SUBJECT },
        origin
      });
    // A person's own token (PMCP-6): each person's, on their binding, never the Connection's.
    const personalSubject = () =>
      input.personalDiscovery
        ? `user:${input.personalDiscovery.userId}`
        : credentialSubject(config, input.actor);
    // A personal Connection never falls back to a secret of the Connection's own.
    const ownToken = async () => {
      if (!takesOwnSecret(config) || credentials.resolveOwnSecret === undefined) {
        throw connectionCallError(CREDENTIAL_REFUSALS.notConnected);
      }
      const own = await credentials.resolveOwnSecret({
        subject: personalSubject(),
        connectionAssetId: connection.id,
        origin
      });
      return own.value;
    };
    const secret = test
      ? await testSecret(test.secretHandle)
      : config.credentialMode === "user" && config.authScheme !== AUTH_SCHEME_OAUTH
        ? await ownToken()
        : config.authScheme === AUTH_SCHEME_OAUTH
          ? await credentials.resolveSignIn({
              subject:
                config.credentialMode === "user"
                  ? personalSubject()
                  : credentialSubject(config, input.actor),
              connectionAssetId: connection.id,
              origin,
              ...(input.refused === undefined ? {} : { refused: input.refused }),
              signal
            })
          : config.authScheme === AUTH_SCHEME_OAUTH_CLIENT
            ? await clientCredentialToken({
                type,
                settings: settings.data,
                connection,
                origin,
                egress,
                clientSecret: await ownSecret(),
                ...(input.refused === undefined ? {} : { refused: input.refused })
              })
            : await ownSecret();
    // A call that ended while its credential was read is handed none: the secret stays where
    // it was resolved and no type sees it.
    if (signal.aborted) throw connectionCallError("upstream_timeout");
    // A resolver may wait or refresh, and a reconnect reuses the secret handle. Read the
    // binding after token selection so no newer account can inherit a held call's approval.
    if (config.authScheme === AUTH_SCHEME_OAUTH) await input.checkSignIn?.();
    if (signal.aborted) throw connectionCallError("upstream_timeout");
    credential = credentialOf(type, config.authScheme, settings.data, secret);
  }

  const header = type.personContextHeaderName?.(settings.data);
  const personContext =
    header === undefined
      ? undefined
      : {
          header,
          value: await (input.resolvePersonContext?.(header, egressOriginOf(target)) ??
            Promise.reject(connectionCallError("person_context_unmapped")))
        };
  if (signal.aborted) throw connectionCallError("upstream_timeout");
  return {
    ...(personContext === undefined ? {} : { personContext }),
    connection: {
      id: connection.id,
      name: config.name,
      revision: connection.revision,
      settings: settings.data,
      authScheme: config.authScheme,
      credentialMode: config.credentialMode,
      operations: config.operations
    },
    target,
    checkEgress: (further) => egress.check(further),
    credentialFor(checked: EgressGrant) {
      const ownTarget = isSameEgressOrigin(checked, target) && checked.address === target.address;
      // A further origin the type's code names. A test credential stays on its own address.
      const typeTarget =
        test === undefined &&
        (type.credentialTargets?.(settings.data) ?? []).some((named) =>
          isSameEgressOrigin(checked, named)
        );
      if (!ownTarget && !typeTarget) {
        throw new AppError(
          "FORBIDDEN",
          `${EGRESS_DENIED}: a credential is sent to the origin it was configured for only`,
          { reason: EGRESS_DENIED, host: checked.host, port: checked.port }
        );
      }
      return credential;
    },
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    signal
  };
}

/**
 * The access token of the client credentials grant for one call: the one this process holds
 * for the same Connection revision, origin and client secret, or one asked for now at the token
 * endpoint the Connection names, through the egress checker.
 */
async function clientCredentialToken(input: {
  type: ConnectorTypeDefinition;
  settings: JsonObject;
  connection: { id: string; revision: number };
  origin: string;
  egress: EgressChecker;
  clientSecret: string;
  refused?: string;
}): Promise<string> {
  const endpoints = input.type.oauthEndpoints?.(input.settings);
  if (endpoints === undefined) {
    throw new AppError(
      "CONFLICT",
      `${CREDENTIAL_REFUSALS.notConfigured}: the Connection names no token address for its client`,
      { reason: CREDENTIAL_REFUSALS.notConfigured }
    );
  }
  const { egress, clientSecret } = input;
  return clientCredentialTokens.get({
    key: input.connection.id,
    fingerprint: [
      input.connection.revision,
      input.origin,
      endpoints.scopes.join(" "),
      secretFingerprint(clientSecret)
    ].join("|"),
    ...(input.refused === undefined ? {} : { refused: input.refused }),
    // The request runs to its end whoever stops waiting for it: another call may need it.
    issue: () =>
      requestClientCredentialsToken({
        endpoints,
        clientSecret,
        fetch: createOAuthFetch({
          egress,
          signal: AbortSignal.timeout(CLIENT_CREDENTIALS_TIMEOUT_MS)
        })
      })
  });
}

/** A value as text may hold it: as it is, escaped as JSON once or twice, and encoded. */
function formsOf(value: string): string[] {
  const escaped = JSON.stringify(value).slice(1, -1);
  const bytes = Buffer.from(value, "utf8");
  const base64 = bytes.toString("base64");
  return [
    value,
    escaped,
    JSON.stringify(escaped).slice(1, -1),
    base64,
    base64.replace(/=+$/u, ""),
    bytes.toString("base64url"),
    bytes.toString("hex"),
    encodeURIComponent(value)
  ].filter((form) => form !== "");
}

/**
 * Whether data of the server holds the credential this call carried: the secret, or a header
 * made of it, as it is, escaped as JSON, as base64 in both alphabets, as hex or as part of an
 * address. Data that does is discarded whole. `undefined` credential: nothing to find.
 */
export function holdsCredential(
  data: JsonValue,
  credential: ConnectionCredential | undefined
): boolean {
  if (credential === undefined) return false;
  const written = JSON.stringify(data);
  const lowered = written.toLowerCase();
  for (const value of new Set([credential.secret, ...Object.values(credential.headers)])) {
    for (const form of formsOf(value)) {
      if (written.includes(form) || lowered.includes(form.toLowerCase())) return true;
    }
  }
  return false;
}
