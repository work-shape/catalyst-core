import {
  connectionConfigSchema,
  connectionNameSchema,
  resolveLocalizedString
} from "@work-shape/catalyst-config-schema";
import {
  AppError,
  CONNECTION_ACTIONS,
  CONNECTION_ASSET_KIND,
  CONNECTION_NAME_MAX_LENGTH,
  CONNECTION_NAME_PATTERN,
  CONNECTION_NAME_RULE,
  CONNECTION_REFUSALS,
  EGRESS_DENIED,
  SHARED_CREDENTIAL_SUBJECT,
  TEST_CREDENTIAL_SUBJECT,
  connectionCredentialOrigin,
  connectionOAuthTargets,
  createConnectionSecretHandle,
  defineAssetKind,
  egressOriginOf,
  egressRuleOf,
  egressSettingFor,
  findConnectorTypeIssues,
  findPersonContextAppIssue,
  parseConnectionOperationName,
  endConnectionSignIn,
  endConnectionOwnSecrets,
  DEFAULT_OWN_SERVERS,
  isFirstPartyPerson,
  operationDenialError,
  namesOwnMailboxServerFreely,
  ownMailboxServerFixedError,
  ownServersLimitError,
  ownServersOffError,
  ownServersOn,
  ownerOnlyFixedError,
  ownerOnlyOwnerOf,
  type AccessResource,
  type ActorAccess,
  type AssetValidationIssue,
  type AuditActor,
  type AuditEventStore,
  type ClientInstanceId,
  type ConnectionsStore,
  type ConnectionBindingEndReason,
  type ConnectionCatalogueLink,
  type ConnectionConfig,
  type ConnectionSignInEnding,
  type ConnectorOAuthEndpoints,
  type DocumentSourceCapability,
  type JsonObject,
  type LocaleCode,
  type LocalizedStringConfig,
  type ConnectorTypeRegistry,
  type EgressChecker,
  type EgressTarget,
  type OperationAuthorization,
  type OwnMailboxServer,
  type OwnServersSettings,
  isRecord
} from "@work-shape/catalyst-core";
import { endHeldCallsOnDeletedConnection } from "../approvals/connection-held-calls";
import { requestConnectionDiscovery } from "../connections/connection-jobs";
import {
  configValuesEqual,
  readDefinitionField,
  type AssetWriteFollowUp,
  type AssetWriteSurface
} from "./shared";
import { CONNECTION_ASSET_READS } from "./connection-reads";
import type { InstanceAssetKind } from "../types";

export interface ConnectionAssetKindOptions {
  /** The Connector types of this build. A Connection of another type is refused. */
  connectorTypes: ConnectorTypeRegistry;
  /**
   * Asked on a save whether the operator's egress list names the Connection's target, and for
   * a self-added one whether the rule `own_server` admits it.
   */
  egress: Pick<EgressChecker, "admits" | "refusal">;
  /**
   * Ends a sign-in a write makes useless and tells the provider once the write committed.
   * Left out, where the instance has no Secret Store, the sign-in ends on the instance only.
   */
  signInEnding?: ConnectionSignInEnding;
  /**
   * The catalogue of the instance. A write that sets or changes a Connection's `catalogue`
   * link is refused unless the entry is offered and its part makes a Connection of that type.
   * Left out, an instance offers no entry and every new link is refused.
   */
  catalogue?: {
    linkIssue(link: ConnectionCatalogueLink, connectorType: string): string | undefined;
    /** `stored`: the Connection as it stands before the write, where it exists. */
    prepareConnection?(config: Record<string, unknown>, stored?: unknown): Record<string, unknown>;
    /**
     * The entries by id, with what a list shows of the service behind a Connection installed
     * from one: its name and its mark.
     */
    entries?: readonly {
      id: string;
      title: LocalizedStringConfig;
      mark: { color?: string; logo?: string };
    }[];
  };
  /**
   * `modules.connections.ownServers`: whether people add their own MCP servers and how many
   * each. Left out, the release default.
   */
  ownServers?: Pick<OwnServersSettings, "enabled" | "perPerson">;
  /**
   * `modules.connections.ownMailboxes.servers`: the mail servers a person's own mailbox is set
   * up for. Whoever holds no `connection.write` on the instance adds a mailbox on these only.
   */
  ownMailboxes?: { servers: readonly Pick<OwnMailboxServer, "host" | "port">[] };
}

/**
 * What a list shows of the service a Connection was installed for: the entry's name in the
 * reader's language and its mark, a colour or a logo. Nothing where it names no known entry.
 */
function serviceFace(
  options: ConnectionAssetKindOptions,
  entryId: string | undefined,
  locale: LocaleCode = "en"
): Record<string, string> {
  const entry = options.catalogue?.entries?.find((candidate) => candidate.id === entryId);
  if (entry === undefined) return {};
  return {
    serviceTitle: resolveLocalizedString(entry.title, locale, "en"),
    ...(entry.mark.logo === undefined
      ? entry.mark.color === undefined
        ? {}
        : { serviceColor: entry.mark.color }
      : { serviceLogo: entry.mark.logo })
  };
}

/** The catalogue link a definition holds, as written, or nothing. */
function catalogueLinkOf(config: unknown): ConnectionCatalogueLink | undefined {
  const link = readDefinitionField(config, "catalogue");
  if (typeof link !== "object" || link === null) return undefined;
  const entry = readDefinitionField(link, "entry");
  const part = readDefinitionField(link, "part");
  const version = readDefinitionField(link, "version");
  return typeof entry === "string" &&
    (part === "tools" || part === "source") &&
    typeof version === "number"
    ? { entry, part, version }
    : undefined;
}

/**
 * Refuses a write that sets or changes a Connection's catalogue link to an entry the instance
 * does not offer. The link only names where a Connection came from: it grants nothing, so a
 * link that stays as it was, or goes, is never refused, also after the operator stopped
 * offering the entry.
 */
function assertCatalogueLink(
  options: ConnectionAssetKindOptions,
  current: unknown,
  next: Record<string, unknown>
): void {
  const link = readDefinitionField(next, "catalogue");
  if (link === undefined) return;
  const before = catalogueLinkOf(current);
  const after = catalogueLinkOf(next);
  if (
    after !== undefined &&
    before !== undefined &&
    before.entry === after.entry &&
    before.part === after.part &&
    before.version === after.version &&
    readDefinitionField(current, "connectorType") === next.connectorType
  ) {
    return;
  }
  // A malformed link is the schema's to refuse, with its own path.
  if (after === undefined) return;
  const connectorType = typeof next.connectorType === "string" ? next.connectorType : "";
  const issue =
    options.catalogue?.linkIssue(after, connectorType) ??
    (options.catalogue === undefined
      ? `${CONNECTION_REFUSALS.catalogueEntryNotOffered}: this instance offers no catalogue entry`
      : undefined);
  if (issue === undefined) return;
  throw new AppError("VALIDATION_FAILED", issue, {
    reason: CONNECTION_REFUSALS.catalogueEntryNotOffered
  });
}

/** Why a write ends the Connection's sign-in, or nothing where the sign-in stays. */
function signInEndOf(
  options: ConnectionAssetKindOptions,
  previous: unknown,
  config: JsonObject | undefined
): ConnectionBindingEndReason | undefined {
  if (config === undefined) return "deleted";
  const parsed = connectionConfigSchema.safeParse(config);
  if (!parsed.success) return undefined;
  if (parsed.data.authScheme !== AUTH_SCHEME_OAUTH) return "scheme_changed";
  return originMoved(options, previous, parsed.data) ? "origin_changed" : undefined;
}

/** The auth scheme that sends no credential, so the Connection holds no secret. */
const AUTH_SCHEME_NONE = "none";
/** The auth scheme of a Connection that signs in with OAuth (CS-4b). */
const AUTH_SCHEME_OAUTH = "oauth";
/** The kind of the assets that carry a Connection's tools. */
const AGENT_ASSET_KIND = "agent";
/** The kind of the assets whose manifest names Connections. */
const APP_ASSET_KIND = "app";

/**
 * The refusal of a write to a Connection that release config defines. It is changed in
 * release config and by a restart, and nowhere in the product.
 */
function readOnlyOrigin(): AppError {
  return new AppError(
    "FORBIDDEN",
    `${CONNECTION_REFUSALS.readOnlyOrigin}: this Connection is defined in release config and is read-only here. Change it in release config`,
    { reason: CONNECTION_REFUSALS.readOnlyOrigin }
  );
}

/**
 * A batch carries no Connection yet: a write of one makes its secret handle and asks for its
 * discovery, which `assets.put` does and a batch does not.
 */
function refuseBatch(surface: AssetWriteSurface): void {
  if (surface !== "sync") return;
  throw new AppError(
    "VALIDATION_FAILED",
    `${CONNECTION_REFUSALS.batchUnavailable}: a Connection is written one at a time, with assets.put. A batch cannot hold one yet`,
    { reason: CONNECTION_REFUSALS.batchUnavailable }
  );
}

/** The Connections the manifest of an App's config names, or none. */
function manifestConnectionsOf(config: unknown): string[] {
  const connections = readDefinitionField(readDefinitionField(config, "manifest"), "connections");
  return Array.isArray(connections)
    ? connections.filter((name): name is string => typeof name === "string")
    : [];
}

/** The tool names of an agent definition, or none. */
function toolNamesOf(agent: unknown): string[] {
  const names = readDefinitionField(agent, "toolNames");
  return Array.isArray(names)
    ? names.filter((name): name is string => typeof name === "string")
    : [];
}

/**
 * Where a Connection's type sends its calls, read from the settings as a call reads them, or
 * nothing where that cannot be read.
 */
function targetOf(
  options: ConnectionAssetKindOptions,
  connection: ConnectionConfig
): EgressTarget | undefined {
  const type = options.connectorTypes.get(connection.connectorType);
  const settings = type?.settingsSchema.safeParse(connection.settings);
  if (!type || !settings?.success) return undefined;
  try {
    return type.target(settings.data);
  } catch {
    return undefined;
  }
}

/**
 * The authorization server a Connection names in its settings (CONN-OAUTH-1), or nothing
 * where it names none or its settings cannot be read.
 */
function oauthEndpointsOf(
  options: ConnectionAssetKindOptions,
  connection: ConnectionConfig
): ConnectorOAuthEndpoints | undefined {
  const type = options.connectorTypes.get(connection.connectorType);
  const settings = type?.settingsSchema.safeParse(connection.settings);
  if (!type?.oauthEndpoints || !settings?.success) return undefined;
  try {
    return type.oauthEndpoints(settings.data);
  } catch {
    return undefined;
  }
}

/**
 * The account a Connection's type binds its own secret to, such as a mailbox's user name, as
 * the opaque key the type makes of it. Nothing where the type binds none.
 */
function credentialAccountOf(
  options: ConnectionAssetKindOptions,
  connection: ConnectionConfig
): string | undefined {
  const type = options.connectorTypes.get(connection.connectorType);
  const settings = type?.settingsSchema.safeParse(connection.settings);
  if (!type?.credentialAccount || !settings?.success) return undefined;
  return type.credentialAccount(settings.data);
}

/**
 * What the Connection's own secret and its sign-in are bound to: its target's origin, the
 * account its type binds the secret to, and, where it names its authorization server, that
 * server's full addresses, its issuer and the client id.
 */
function credentialOriginOf(
  options: ConnectionAssetKindOptions,
  connection: ConnectionConfig
): string | undefined {
  const target = targetOf(options, connection);
  if (target === undefined) return undefined;
  return connectionCredentialOrigin(
    target,
    oauthEndpointsOf(options, connection),
    credentialAccountOf(options, connection)
  );
}

/**
 * Why a Connection's target, or an address of the authorization server it names, is refused
 * on a save, or nothing. Only the operator's list is asked, never DNS: the address is judged
 * again by every test, discovery, sign-in and call.
 */
function egressIssue(
  options: ConnectionAssetKindOptions,
  connection: ConnectionConfig
): AssetValidationIssue | undefined {
  if (!options.connectorTypes.get(connection.connectorType)) return undefined;
  const target = targetOf(options, connection);
  const endpoints = oauthEndpointsOf(options, connection);
  const rule = egressRuleOf(connection);
  const candidates = target
    ? [target, ...(endpoints ? connectionOAuthTargets(endpoints) : [])]
    : [];
  if (rule === "own_server") {
    // A self-added server's refusal says why in the checker's own words: whether an operator's
    // `public` entry would admit the host, or that no setting would (PMCP-3).
    for (const candidate of candidates) {
      const refusal = options.egress.refusal(candidate, rule);
      if (refusal) {
        return {
          message: refusal.message,
          path: candidate === target ? ["settings"] : ["settings", "oauth"],
          code: EGRESS_DENIED
        };
      }
    }
  }
  const refused = target
    ? candidates.find((candidate) => !options.egress.admits(candidate, rule))
    : undefined;
  if (target && refused === undefined) return undefined;
  const place = refused ? ` ${refused.host}:${refused.port}` : "";
  const setting = refused
    ? egressSettingFor(refused)
    : "An operator adds it under 'egress.allow' in release config";
  return {
    message: `${EGRESS_DENIED}: the address${place} is not on this instance's egress list. ${setting}`,
    path: refused && refused !== target ? ["settings", "oauth"] : ["settings"],
    code: EGRESS_DENIED
  };
}

/**
 * Whether a write sends the Connection to another origin than the one its secret was entered
 * for. A secret is for the origin it was entered for: a writer, who never reads it, could
 * otherwise have it sent to a system of their choosing on the egress list.
 */
function originMoved(
  options: ConnectionAssetKindOptions,
  previous: unknown,
  next: ConnectionConfig
): boolean {
  if (previous === undefined) return false;
  const stored = connectionConfigSchema.safeParse(previous);
  const before = stored.success ? targetOf(options, stored.data) : undefined;
  const after = targetOf(options, next);
  return (
    before === undefined ||
    after === undefined ||
    before.protocol !== after.protocol ||
    before.host !== after.host ||
    before.port !== after.port ||
    // A client secret and a sign-in are also bound to the authorization server and the client
    // the Connection names: a writer cannot have them sent to another token address.
    (stored.success ? credentialOriginOf(options, stored.data) : undefined) !==
      credentialOriginOf(options, next)
  );
}

/** The settings and the auth scheme: what decides which system the Connection reaches and how. */
function reachChanged(previous: unknown, next: ConnectionConfig): boolean {
  return (
    !configValuesEqual(readDefinitionField(previous, "settings"), next.settings) ||
    readDefinitionField(previous, "authScheme") !== next.authScheme
  );
}

/**
 * What the server decides of a Connection made here. The owner is who created it and stays
 * so; the handle names the place of its secret and stays with it while it holds one.
 */
function withServerFields(
  current: unknown,
  next: Record<string, unknown>,
  principalId: string | undefined
): Record<string, unknown> {
  const mode =
    current === undefined
      ? undefined
      : (readDefinitionField(current, "credentialMode") ?? "shared");
  if (mode !== undefined && next.credentialMode !== undefined && next.credentialMode !== mode) {
    throw new AppError(
      "CONFLICT",
      "credential_mode_fixed: create a new Connection to change its credential mode",
      { reason: "credential_mode_fixed" }
    );
  }
  // Whether only its owner uses it is decided by the create (PMCP): a write that leaves it
  // out keeps it, and one that names another answers `owner_only_fixed`.
  const ownerOnly =
    current === undefined ? next.ownerOnly === true : ownerOnlyOwnerOf(current) !== undefined;
  if (current !== undefined && next.ownerOnly !== undefined && next.ownerOnly !== ownerOnly) {
    throw ownerOnlyFixedError();
  }
  // A handle the caller sent names nothing of this Connection's.
  const rest = Object.fromEntries(
    Object.entries(next).filter(([key]) => key !== "secretHandle" && key !== "ownerOnly")
  );
  const storedOwner = readDefinitionField(current, "ownerPrincipalId");
  const storedHandle = readDefinitionField(current, "secretHandle");
  const owner = typeof storedOwner === "string" ? storedOwner : principalId;
  const authenticates = typeof next.authScheme === "string" && next.authScheme !== AUTH_SCHEME_NONE;
  const credentialMode =
    next.credentialMode ?? readDefinitionField(current, "credentialMode") ?? "shared";
  // A personal token is each person's own, on their binding (PMCP-6): the Connection has no
  // secret of its own to name.
  const ownSecret = credentialMode === "user" && next.authScheme !== AUTH_SCHEME_OAUTH;
  return {
    ...rest,
    ...(owner === undefined ? {} : { ownerPrincipalId: owner }),
    ...(ownerOnly ? { ownerOnly: true } : {}),
    credentialMode,
    origin: "runtime",
    ...(authenticates && !ownSecret
      ? {
          secretHandle:
            typeof storedHandle === "string" ? storedHandle : createConnectionSecretHandle()
        }
      : {})
  };
}

/** What a self-add create may not carry: its tools are accepted once it is added (PMCP). */
function ownServerCreateIssue(next: Record<string, unknown>): string | undefined {
  const operations = readDefinitionField(next, "operations");
  if (Array.isArray(operations) && operations.length > 0) {
    return "a person's own MCP server accepts its tools once it is added, never in the create";
  }
  return undefined;
}

/**
 * Whether a write of a person's own server by somebody else only switches it off: `enabled:
 * false`, and the rest as stored. That is all an instance admin changes of one (PMCP).
 */
function switchesOffOnly(current: unknown, next: Record<string, unknown>): boolean {
  const before = connectionConfigSchema.safeParse(current);
  const after = connectionConfigSchema.safeParse(withServerFields(current, next, undefined));
  return (
    before.success &&
    after.success &&
    after.data.enabled === false &&
    configValuesEqual({ ...before.data, enabled: false }, after.data)
  );
}

/**
 * The right a put or a revert of a Connection asks where it is a person's own server: the
 * create asks `connection.add_own`, never the write right; a change asks the owner, and of
 * anyone else, an instance admin, a switch-off and nothing more. Nothing for any other write.
 */
function ownServerWriteDecision(
  options: Pick<ConnectionAssetKindOptions, "ownMailboxes">,
  input: {
    access: ActorAccess;
    resource: AccessResource;
    current: unknown;
    next: unknown;
  }
): OperationAuthorization | undefined {
  const { access, resource, current, next } = input;
  if (!isRecord(next)) return undefined;
  const definition = next;
  // The mail server of an own mailbox is the instance's to name (MBX-P-SRV): only who holds
  // `connection.write` on the instance, asked without a resource, types or changes one.
  const refuseMailServer = () => {
    if (
      namesOwnMailboxServerFreely({
        current,
        next: definition,
        servers: options.ownMailboxes?.servers ?? []
      }) &&
      !access.authorize(CONNECTION_ACTIONS.write).allowed
    ) {
      throw ownMailboxServerFixedError();
    }
  };
  if (current === undefined) {
    if (definition.ownerOnly !== true) return undefined;
    // Asked without a resource: the right to add one's own server is the instance's.
    const decision = access.authorize(CONNECTION_ACTIONS.addOwn);
    if (!decision.allowed) {
      return { allowed: false, action: CONNECTION_ACTIONS.addOwn, reason: decision.reason };
    }
    refuseMailServer();
    return { allowed: true };
  }
  if (ownerOnlyOwnerOf(current) === undefined) return undefined;
  const decision = access.authorize(CONNECTION_ACTIONS.write, resource);
  if (!decision.allowed) {
    return { allowed: false, action: CONNECTION_ACTIONS.write, reason: decision.reason };
  }
  if (decision.source === "owner") {
    refuseMailServer();
    return { allowed: true };
  }
  if (switchesOffOnly(current, definition)) return { allowed: true };
  return { allowed: false, action: CONNECTION_ACTIONS.write, reason: "not_owner" };
}

/**
 * The Connection kind: the access to one outside system. Its revision holds settings, accepted
 * operations and a handle of the Secret Store, never a secret. A validated write is live: the
 * kind has no draft. It is no part of the release bundle and offered in no workspace list.
 *
 * A Connection that release config defines is read-only. One made on the instance (`origin:
 * runtime`) is created, changed and deleted through the asset operations: the server writes
 * its origin, its owner and its secret handle, whatever the caller sent.
 */
export function createConnectionAssetKind(options: ConnectionAssetKindOptions): InstanceAssetKind {
  return {
    ...defineAssetKind({
      kind: CONNECTION_ASSET_KIND,
      plural: "connections",
      schema: connectionConfigSchema,
      nameRule: {
        pattern: CONNECTION_NAME_PATTERN,
        maxLength: CONNECTION_NAME_MAX_LENGTH,
        description: CONNECTION_NAME_RULE,
        schema: connectionNameSchema
      },
      actions: {
        read: CONNECTION_ACTIONS.read,
        use: CONNECTION_ACTIONS.use,
        write: CONNECTION_ACTIONS.write,
        delete: CONNECTION_ACTIONS.delete
      },
      // A Connection refers to no other asset.
      validate: () => [],
      // Asked for the Connections a write adds or changes only: a stored Connection of a type
      // a later release no longer ships never stands in the way of a write to another asset.
      validateWrite(context, connections) {
        return connections
          .filter((connection) => context.changes(CONNECTION_ASSET_KIND, connection.name))
          .flatMap((connection): AssetValidationIssue[] => {
            if (connection.origin !== "runtime") {
              // The release seed writes through the store and never through a validation.
              return [
                {
                  message: `${CONNECTION_REFUSALS.readOnlyOrigin}: only release config defines a Connection of origin 'release'`,
                  path: ["origin"],
                  code: CONNECTION_REFUSALS.readOnlyOrigin
                }
              ];
            }
            const typeIssues = findConnectorTypeIssues(options.connectorTypes, connection);
            if (typeIssues.length > 0) return typeIssues;
            const appIssue = findPersonContextAppIssue(options.connectorTypes, connection);
            if (appIssue) {
              throw new AppError("VALIDATION_FAILED", appIssue.message, {
                reason: CONNECTION_REFUSALS.personContextAppUnavailable
              });
            }
            const egress = egressIssue(options, connection);
            return egress ? [egress] : [];
          });
      },
      summarize: (connection, locale) => ({
        name: connection.name,
        title: connection.displayName,
        ...(connection.description === undefined ? {} : { description: connection.description }),
        attributes: {
          connectorType: connection.connectorType,
          origin: connection.origin,
          enabled: connection.enabled,
          // Only picks the icon a list shows.
          ...(connection.service === undefined ? {} : { service: connection.service }),
          // An MCP server or a REST API that accepts no tool gives nothing to anyone yet: a
          // list marks it as incomplete, such as one left behind by a connect that failed.
          ...((connection.connectorType === "mcp" || connection.connectorType === "http_api") &&
          connection.operations.length === 0
            ? { withoutTools: true }
            : {}),
          // Each person signs in with their own account, or sets their own token: no key or
          // shared sign-in to set.
          ...(connection.credentialMode === "user" ? { personalSignIn: true } : {}),
          // The catalogue entry it was installed from, by id.
          ...(connection.catalogue === undefined
            ? {}
            : { catalogueEntry: connection.catalogue.entry }),
          // The service it was installed for, by name and mark, so that whoever reads the
          // Connection sees whose system it is without the right to read the catalogue.
          ...serviceFace(options, connection.catalogue?.entry, locale),
          // A Knowledge Base can sync documents through it: its page offers it as a source. A
          // personal Connection never is one: ingestion keeps a shared binding.
          ...documentSourceAttributes(
            connection.credentialMode === "user"
              ? undefined
              : options.connectorTypes.get(connection.connectorType)?.documentSource
          )
        }
      })
    }),
    references: () => [],
    holdsInstanceDefault: false,
    reads: CONNECTION_ASSET_READS,
    hasWorkspaceAvailability: true,
    prepareInteractiveUpsert: ({ current, next, principalId }) => {
      assertCatalogueLink(options, current, next);
      const config = withServerFields(current, next, principalId);
      return options.catalogue?.prepareConnection?.(config, current) ?? config;
    },
    // An earlier revision may name a handle the Connection no longer has: its secret is stored
    // under the one the Connection holds now, and a call resolves the handle of the revision.
    // A revision of release config stays one, and the write refuses it.
    prepareRevert: ({ current, restored, principalId }) => {
      const config =
        readDefinitionField(restored, "origin") === "release"
          ? restored
          : withServerFields(
              current ?? {
                ownerPrincipalId: readDefinitionField(restored, "ownerPrincipalId"),
                ownerOnly: readDefinitionField(restored, "ownerOnly")
              },
              restored,
              principalId
            );
      return options.catalogue?.prepareConnection?.(config, current) ?? config;
    },
    missingUpsertRight: () => undefined,
    writeDecision: (input) => ownServerWriteDecision(options, input),
    // The self-add create (PMCP): only a person in their own session on the instance adds one,
    // while the operator lets people, and it brings no tool yet.
    assertPutBy({ actor, current, next }) {
      if (current !== undefined || next.ownerOnly !== true) return;
      if (!isFirstPartyPerson(actor)) {
        throw operationDenialError({
          kind: "forbidden",
          action: CONNECTION_ACTIONS.addOwn,
          reason: "user_only"
        });
      }
      if (!ownServersOn(options.ownServers)) throw ownServersOffError();
      const issue = ownServerCreateIssue(next);
      if (issue !== undefined) throw new AppError("VALIDATION_FAILED", issue);
    },
    // Asked before the definition is read: a seeded Connection answers `read_only_origin`
    // also where this build ships no Connector type for what the caller sent.
    assertStoredWritable({ current }) {
      if (readDefinitionField(current, "origin") === "release") {
        throw readOnlyOrigin();
      }
    },
    assertInteractiveUpsertAllowed: ({ surface }) => refuseBatch(surface),
    assertInteractiveDeleteAllowed: ({ surface }) => refuseBatch(surface),
    // An agent names tools and an App names Connections in its manifest. Neither is checked
    // again when the Connection goes, so a delete asks here: of each, its draft and what it
    // serves now.
    async assertRemovable({ name, assets }) {
      // A person's own server is on no agent and in no App: its delete is never refused.
      const own = (await assets(CONNECTION_ASSET_KIND)).find((asset) => asset.name === name);
      if (own && ownerOnlyOwnerOf(own.config) !== undefined) return;
      const carrying = (await assets(AGENT_ASSET_KIND)).filter((agent) =>
        [agent.config, agent.publishedConfig].some((config) =>
          toolNamesOf(config).some(
            (toolName) => parseConnectionOperationName(toolName)?.connection === name
          )
        )
      ).length;
      const naming = (await assets(APP_ASSET_KIND)).filter((app) =>
        [app.config, app.publishedConfig].some((config) =>
          manifestConnectionsOf(config).includes(name)
        )
      ).length;
      if (carrying === 0 && naming === 0) return;
      const users = [
        ...(carrying === 0
          ? []
          : [carrying === 1 ? "an agent carries its tools" : `${carrying} agents carry its tools`]),
        ...(naming === 0 ? [] : [naming === 1 ? "an App names it" : `${naming} Apps name it`])
      ];
      throw new AppError(
        "CONFLICT",
        `${CONNECTION_REFUSALS.inUse}: ${users.join(" and ")}. Take it off them first`,
        { reason: CONNECTION_REFUSALS.inUse, agentCount: carrying, appCount: naming }
      );
    },
    // A sign-in made for another server, or kept by a Connection that no longer signs in,
    // ends in the write's transaction: the binding is revoked and its tokens are deleted with
    // the revision, so no call after the commit uses them, and a revert restores none. The
    // provider is asked to revoke the grant once the write committed.
    //
    // A catalogue install at the address of a deleted Connection is a first install: the
    // denies its delete kept are lifted with the write, so it starts with the access a first
    // install gets (its allows went with the delete). A revert restores and keeps them.
    async withinWrite(input) {
      const { clientInstanceId, assetId, previous, config, stores } = input;
      // Counted in the write's transaction, the new one with them: one person holds at most
      // `perPerson` own servers (PMCP).
      if (previous === undefined && config !== undefined) {
        const owner = ownerOnlyOwnerOf(config);
        if (owner !== undefined) {
          const perPerson = options.ownServers?.perPerson ?? DEFAULT_OWN_SERVERS.perPerson;
          const held = (
            await stores.configAssets.listActiveConfigAssets({
              clientInstanceId,
              kind: CONNECTION_ASSET_KIND
            })
          ).filter((asset) => ownerOnlyOwnerOf(asset.config) === owner).length;
          if (held > perPerson) throw ownServersLimitError(perPerson);
        }
      }
      if (
        input.createdAgainId !== undefined &&
        readDefinitionField(config, "catalogue") !== undefined
      ) {
        const rows = await stores.access.listGrants({
          clientInstanceId,
          scopeKind: "asset",
          scopeId: input.createdAgainId
        });
        for (const row of rows) {
          await stores.access.deleteGrant({ clientInstanceId, grantId: row.id });
        }
        if (rows.length > 0) {
          await stores.audit
            .recorder({
              clientInstanceId,
              recordedActor: input.actor,
              correlationId: input.correlationId
            })
            .record("connection.access_reset", {
              subject: input.name,
              payload: {
                connectionName: input.name,
                connectionId: input.createdAgainId,
                removedRows: rows.length
              }
            });
        }
      }
      if (assetId === undefined || previous === undefined) return undefined;
      const next = connectionConfigSchema.safeParse(config);
      const nextType = next.success
        ? options.connectorTypes.get(next.data.connectorType)
        : undefined;
      const target = next.success ? targetOf(options, next.data) : undefined;
      const header = next.success
        ? nextType?.personContextHeaderName?.(next.data.settings)
        : undefined;
      await stores.connections.revokeConnectionPersonContexts({
        clientInstanceId,
        connectionAssetId: assetId,
        ...(target === undefined ? {} : { origin: egressOriginOf(target) }),
        ...(header === undefined ? {} : { header })
      });
      const reason = signInEndOf(options, previous, config);
      if (config === undefined) {
        await endOwnSecrets(stores, {
          clientInstanceId,
          connectionAssetId: assetId,
          connectionName: input.name,
          reason: "deleted",
          actor: input.actor,
          correlationId: input.correlationId
        });
      }
      let after: AssetWriteFollowUp | undefined;
      if (reason !== undefined) {
        const ending = options.signInEnding;
        if (ending === undefined) {
          for (const binding of await stores.connections.listConnectionBindings({
            clientInstanceId,
            connectionAssetId: assetId
          })) {
            await endConnectionSignIn(stores.connections, binding, { reason });
          }
          await endConnectionSignIn(
            stores.connections,
            { clientInstanceId, connectionAssetId: assetId },
            {
              reason,
              ...(input.actor.userId === undefined ? {} : { changedBy: input.actor.userId })
            }
          );
        } else {
          // Reads the token set and the client secret the provider is told with, then ends.
          const ended = await ending.end(stores, {
            connectionAssetId: assetId,
            connectionName: input.name,
            connectionRevision: input.previousRevision ?? 0,
            config: previous,
            reason,
            actor: input.actor,
            correlationId: input.correlationId
          });
          if (ended !== undefined) {
            after = {
              committed: async () => {
                await ended.revokeAtProvider();
              },
              rolledBack: () => ended.discard()
            };
          }
        }
      }
      // The Connection's own secret, where it no longer sends one or was entered for another
      // origin (the target, the authorization server's addresses, its issuer or the client), is
      // deleted with the revision that left it, in the same transaction as the sign-in's end.
      // No call or refresh after the commit finds it, and a revert brings none back.
      if (next.success) {
        const moved = originMoved(options, previous, next.data);
        if (next.data.authScheme === AUTH_SCHEME_NONE || moved) {
          await stores.connections.deleteSecrets({
            clientInstanceId,
            connectionAssetId: assetId,
            subject: SHARED_CREDENTIAL_SUBJECT
          });
        }
        // The test credential was set for the Connection's address and auth scheme as they
        // were (ADR-0031): once either moves, or each person uses their own account, it goes
        // too, binding and secret, so no stale test key is kept. Setting it again is the way
        // back.
        if (
          moved ||
          readDefinitionField(previous, "authScheme") !== next.data.authScheme ||
          next.data.credentialMode === "user"
        ) {
          await stores.connections.deleteConnectionTestCredential({
            clientInstanceId,
            connectionAssetId: assetId
          });
          await stores.connections.deleteSecrets({
            clientInstanceId,
            connectionAssetId: assetId,
            subject: TEST_CREDENTIAL_SUBJECT
          });
        }
        // People's own tokens were set for the address and scheme as they were (PMCP-6): once
        // either moves, binding and secret go in this transaction, and a revert brings none
        // back.
        if (moved || readDefinitionField(previous, "authScheme") !== next.data.authScheme) {
          await endOwnSecrets(stores, {
            clientInstanceId,
            connectionAssetId: assetId,
            connectionName: input.name,
            reason: moved ? "origin_changed" : "scheme_changed",
            actor: input.actor,
            correlationId: input.correlationId
          });
        }
        if (moved) {
          // A client registered for the old server is no client of the new one.
          await stores.connections.putConnectionOAuthClient({
            clientInstanceId,
            connectionAssetId: assetId,
            oauthClient: null
          });
        }
      }
      return after;
    },
    // A change of where or how the Connection reaches its system makes what a test found
    // stale, and every write asks for a discovery, which stores nothing a write did not accept.
    // The key of an origin the Connection left went in the write's transaction (`withinWrite`).
    async afterWrite({ clientInstanceId, name, previous, config, stores }) {
      const parsed = connectionConfigSchema.safeParse(config);
      if (!parsed.success) return;
      const connection = parsed.data;
      const asset = await stores.configAssets.getConfigAsset({
        clientInstanceId,
        kind: CONNECTION_ASSET_KIND,
        name
      });
      if (!asset) return;
      const connectionAssetId = asset.id;
      const authenticates = connection.authScheme !== AUTH_SCHEME_NONE;
      const origin = credentialOriginOf(options, connection);
      const configured = !authenticates || (await credentialFor(origin));
      /**
       * Whether the Connection holds what calls to `origin` need. One that signs in has a
       * sign-in made for that server; its own secret, where it has one, is the client's.
       * Any other has its own secret, entered for that server.
       */
      async function credentialFor(origin: string | undefined): Promise<boolean> {
        if (origin === undefined) return false;
        if (connection.authScheme === AUTH_SCHEME_OAUTH) {
          const binding = await stores.connections.getConnectionBinding({
            clientInstanceId,
            connectionAssetId,
            subject: SHARED_CREDENTIAL_SUBJECT
          });
          return binding?.state === "connected" && binding.origin === origin;
        }
        const secret = await stores.connections.findSecret({
          clientInstanceId,
          binding: { connectionAssetId, subject: SHARED_CREDENTIAL_SUBJECT }
        });
        return secret?.origin === origin;
      }
      if (previous === undefined || reachChanged(previous, connection)) {
        const settingsChanged = !configValuesEqual(
          readDefinitionField(previous, "settings"),
          connection.settings
        );
        await stores.connections.putConnectionState({
          clientInstanceId,
          connectionAssetId,
          health: configured ? "unknown" : "needs_configuration",
          lastErrorCode: null,
          // What another system listed is not what this one lists.
          ...(settingsChanged ? { catalog: null } : {})
        });
      }
      const discovers = options.connectorTypes.get(connection.connectorType)?.discover;
      // A personal Connection's tools are read only on its owner's request (CS-9b exception).
      if (connection.enabled && discovers && configured && connection.credentialMode !== "user") {
        await requestConnectionDiscovery(stores.jobs, { clientInstanceId, connectionName: name });
      }
    },
    // The secret and the runtime state go with the Connection. An asset revert never brings
    // back a secret. The calls that wait for an approval on it end: the asset id comes back
    // with a Connection made again under its name, and they were not made on that one.
    async onRemove({ clientInstanceId, assetId, stores }) {
      await stores.connections.deleteSecrets({ clientInstanceId, connectionAssetId: assetId });
      // The test credential's secret went with the line above; its binding goes with it, and
      // so do people's own tokens' bindings (PMCP-6).
      await stores.connections.deleteConnectionTestCredential({
        clientInstanceId,
        connectionAssetId: assetId
      });
      await endConnectionOwnSecrets(stores.connections, {
        clientInstanceId,
        connectionAssetId: assetId
      });
      await stores.connections.deleteConnectionState({
        clientInstanceId,
        connectionAssetId: assetId
      });
      await endHeldCallsOnDeletedConnection({
        clientInstanceId,
        connectionAssetId: assetId,
        stores
      });
    }
  };
}

/**
 * What a list says of a Connection a Knowledge Base can sync documents through: that it can,
 * whether a person can choose its folders by name, and the full pass and shortest poll its type
 * gives a source (SRC-SYNC), so a source not yet published shows them.
 */
function documentSourceAttributes(source: DocumentSourceCapability | undefined): {
  documentSource?: true;
  browsesFolders?: true;
  sourceFull?: string;
  /** Minutes as text: a list's attributes are text or flags. */
  sourceMinChanges?: string;
} {
  if (source === undefined) return {};
  return {
    documentSource: true,
    ...(source.folders === undefined ? {} : { browsesFolders: true }),
    ...(source.schedule?.full === undefined ? {} : { sourceFull: source.schedule.full }),
    ...(source.schedule?.minChanges === undefined
      ? {}
      : { sourceMinChanges: String(source.schedule.minChanges) })
  };
}

/**
 * Ends people's own tokens on a Connection (PMCP-6) inside the write's transaction, binding and
 * secret, each audited as a revoked personal binding of scheme `static`. Never the token.
 */
async function endOwnSecrets(
  stores: { connections: ConnectionsStore; audit: Pick<AuditEventStore, "recorder"> },
  input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
    connectionName: string;
    reason: ConnectionBindingEndReason;
    actor: AuditActor;
    correlationId: string;
  }
): Promise<void> {
  const ended = await endConnectionOwnSecrets(stores.connections, input);
  const audit = stores.audit.recorder({
    clientInstanceId: input.clientInstanceId,
    recordedActor: input.actor,
    correlationId: input.correlationId
  });
  for (const binding of ended) {
    await audit.record("connection.binding_revoked", {
      subject: input.connectionName,
      reason: input.reason,
      payload: {
        connectionName: input.connectionName,
        personal: true,
        scheme: "static",
        subjectKind: "user",
        userId: binding.userId
      }
    });
  }
}
