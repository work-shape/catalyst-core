import type { CONNECTOR_EVENT_CHANGES } from "./connector-events";
export {
  CONNECTION_CREDENTIAL_MODES,
  CONNECTION_PROPOSAL_STATES,
  CONNECTION_PROPOSAL_BINDING_STATES,
  CONNECTION_SIGN_IN_NEEDS,
  CONNECTABLE_SIGN_INS,
  type ConnectableSignIn,
  type ConnectionProposalState,
  type ConnectionSignInNeed,
  type ConnectionProposalBindingState,
  type ConnectionCredentialMode
} from "@work-shape/catalyst-asset-schemas";
export {
  PUBLISHED_DATA_CONSUMER_KINDS,
  type PublishedDataConsumerKind
} from "@work-shape/catalyst-asset-schemas";
import {
  CONNECTION_EXPOSURES,
  CONNECTOR_FORM_FIELD_VALUES,
  CONNECTION_HEALTH_STATES,
  CONNECTION_NAME_MAX_LENGTH,
  CONNECTION_NAME_PATTERN,
  CONNECTION_NETWORKS,
  CONNECTION_OPERATION_POLICIES,
  CONNECTION_ORIGINS,
  CONNECTION_SECRET_STATES,
  CONNECTOR_TEST_STATUSES,
  CATALOGUE_CATEGORIES,
  CATALOGUE_PARTS,
  OPERATION_CHANGE_CLASSES,
  OPERATION_EFFECTS,
  type CatalogueCategory,
  type CataloguePart,
  type ConnectionExposure,
  type ConnectionCredentialMode,
  type ConnectionHealth
} from "@work-shape/catalyst-asset-schemas";
import type { AssetKindSchema, AssetValidationIssue } from "./asset-kinds";
import type { ConnectionBindingsStore } from "./connection-bindings";
import type {
  DocumentSourceChanges,
  DocumentSourceChangesInput,
  DocumentSourceFetchInput,
  DocumentSourceFolderPage,
  DocumentSourceFoldersInput,
  DocumentSourceListInput,
  DocumentSourceListPage,
  DocumentSourceSchedule
} from "./document-source";
import { AppError } from "./errors";
import type { ConversationAttachmentStatus } from "./files";
import type { AuthenticatedIdentity } from "./identity";
import { createPlatformId, type ClientInstanceId } from "./ids";
import type { JsonObject, JsonValue } from "./json";
import type { LocaleCode, LocalizedStringConfig } from "./localization";
import type { OperationLimits, OperationPaging } from "./workflows";

/**
 * A Connection is an asset of kind `connection`: one configured instance of a Connector type,
 * with its settings, its accepted operations and a reference to its credential. A Connector
 * type is code of the release. No asset write installs or changes connector code.
 */
export const CONNECTION_ASSET_KIND = "connection";

/** The rights of the kind. `use` covers the whole Connection and never one operation. */
export const CONNECTION_ACTIONS = {
  read: "connection.read",
  use: "connection.use",
  write: "connection.write",
  delete: "connection.delete",
  approve: "connection.approve",
  /** Adding one's own MCP server, a Connection with `ownerOnly` (PMCP). */
  addOwn: "connection.add_own"
} as const;

export { CONNECTION_NAME_MAX_LENGTH, CONNECTION_NAME_PATTERN };
export const CONNECTION_NAME_RULE =
  "Connection name must be lowercase words of letters and digits joined by hyphens or underscores";

/** The id of a Connector type, such as `mcp` or `postgres`. */
export const CONNECTOR_TYPE_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/u;

/** The name of one accepted operation. It ends an operation name, so it holds no dot. */
export const CONNECTION_OPERATION_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/u;
export const CONNECTION_OPERATION_NAME_MAX_LENGTH = 64;

/**
 * How many operations one Connection accepts. Each accepted operation of an agent's Connection
 * is sent to the model as a tool on every turn. A longer list is refused when the Connection
 * is validated, naming this constant.
 */
export const CONNECTION_MAX_ACCEPTED_OPERATIONS = 100;

/**
 * The words that make a name of a request's header or parameter one that can carry a
 * credential, compared without case. A REST API's fixed header holding one is refused in its
 * settings; an agent's draft refuses a parameter holding one as a word. A release constant
 * (manager, 2026-10-14).
 */
export const CONNECTION_CREDENTIAL_WORDS = [
  "auth",
  "key",
  "token",
  "secret",
  "password",
  "session"
] as const;

/** What an operation does to the outside system. A hint of that system never decides it. */
export type ConnectionOperationEffect = (typeof OPERATION_EFFECTS)[number];

export { CONNECTION_EXPOSURES, type ConnectionExposure };

/**
 * The stricter policy an operation may carry. It only tightens: `deny` on any operation,
 * `approval` on a changing one. Loosening is the instance's central setting and never part of
 * a Connection.
 */
export type ConnectionOperationPolicy = (typeof CONNECTION_OPERATION_POLICIES)[number];

/** `release`: written by the release seed and read-only in the product. */
export type ConnectionOrigin = (typeof CONNECTION_ORIGINS)[number];

/**
 * The opaque reference to the Connection's credential in the Secret Store. It is not a
 * credential and grants nothing by itself. Only the credential resolver turns it into a value,
 * inside one authorized call.
 */
export type ConnectionSecretHandle = string;

/**
 * The only shape a handle has: the prefix and a random UUID. A revision that carries anything
 * else where the handle belongs, such as a pasted key, is refused by the schema.
 */
export const CONNECTION_SECRET_HANDLE_PATTERN =
  /^secret_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** A new handle. It is random: nothing of the credential or of the Connection is in it. */
export function createConnectionSecretHandle(): ConnectionSecretHandle {
  const handle: string = createPlatformId("secret");
  if (!CONNECTION_SECRET_HANDLE_PATTERN.test(handle)) {
    throw new AppError("INTERNAL", "This runtime cannot create a secret handle");
  }
  return handle;
}

/**
 * One parameter of a declared operation: the JSON schema its value fits, and what it is for.
 * A path parameter is always required; a query parameter where `required` says so.
 */
export interface DeclaredOperationParameter {
  schema: JsonObject;
  description?: string;
  required?: boolean;
  /** Query wire name; callers continue to use the declared parameter name. */
  sendAs?: string;
}

/** Why `scope` on an operation declaration is refused before SCOPE-2 (SCOPE-0). */
export const CONNECTION_SCOPE_RESERVED =
  "'scope' is reserved: scoped Connection operations arrive with SCOPE-2. Until then an operation that serves one Mandant takes it as a named parameter and returns it on every item";

/**
 * What a Connection declares of an operation itself, for a Connector type with no catalog
 * and no discovery, such as `http_api`. The declaration is the operation's catalog entry:
 * its description is what an agent reads, and its request is what the type sends. A type
 * that does not declare refuses every one of these fields (`CONNECTION_DECLARATION_FIELDS`).
 */
export interface ConnectionOperationDeclaration {
  /** The name in words, as a person reads it in a list. */
  title?: string;
  description?: string;
  /** The HTTP method. */
  method?: string;
  /** A path relative to the Connection's address, with `{param}` placeholders. */
  path?: string;
  pathParams?: Record<string, DeclaredOperationParameter>;
  query?: Record<string, DeclaredOperationParameter>;
  /** A synchronous function registered by the release. */
  shaper?: string;
}

/** The members of `ConnectionOperationDeclaration`, which only a declaring type reads. */
export const CONNECTION_DECLARATION_FIELDS = [
  "title",
  "description",
  "method",
  "path",
  "pathParams",
  "query",
  "shaper"
] as const satisfies readonly (keyof ConnectionOperationDeclaration)[];

export interface ConnectionOperationConfig extends ConnectionOperationDeclaration {
  name: string;
  effect: ConnectionOperationEffect;
  exposure: ConnectionExposure[];
  enabled: boolean;
  policy?: ConnectionOperationPolicy;
  /** The fingerprint of the accepted descriptor. A discovery that differs stops the operation. */
  schemaFingerprint?: string;
  /**
   * The request header that carries the idempotency key of a changing call to the outside
   * system, such as `Idempotency-Key`. Whoever names it says that the outside system carries
   * out one call per key. A call of the operation that was interrupted is then made again
   * under its key; without it such a call is never made a second time.
   */
  idempotencyKeyHeader?: string;
  /**
   * How the outside system pages this reading operation. A Workflow step that names
   * `paginate` takes it.
   */
  paging?: OperationPaging;
  /**
   * The limits of calls toward the outside system. The call path holds them for the whole
   * instance, for every caller and every page of a paged step.
   */
  limits?: OperationLimits;
}

/** The `service` of a Connection: lowercase letters, digits and hyphens, 1 to 40 characters. */
export const CONNECTION_SERVICE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/u;

export { CATALOGUE_CATEGORIES, CATALOGUE_PARTS };
export type { CatalogueCategory, CataloguePart };

/**
 * The catalogue entry a Connection was installed from: the entry's id, the part and the entry's
 * version at install. It links them and nothing more: no right, egress rule or call reads it.
 */
export interface ConnectionCatalogueLink {
  entry: string;
  part: CataloguePart;
  version: number;
}

/** A Connection as its revision holds it. It never holds a secret value. */
export interface ConnectionConfig {
  name: string;
  displayName: string;
  description?: string;
  /**
   * The system behind the Connection, such as `accounting-source`, as a slug (`CONNECTION_SERVICE_PATTERN`).
   * It only picks an icon; a slug no icon is registered for shows the generic one. No right,
   * egress rule or behaviour reads it.
   */
  service?: string;
  /** The catalogue entry it was installed from, where it was. */
  catalogue?: ConnectionCatalogueLink;
  connectorType: string;
  /** The user or service principal accountable for the Connection. It bypasses no right. */
  ownerPrincipalId: string;
  /** Settings of the Connector type. A credential in them is refused. */
  settings: JsonObject;
  authScheme: string;
  /** Shared account, or each acting person’s own OAuth binding. */
  credentialMode: ConnectionCredentialMode;
  /**
   * A person's own MCP server (PMCP): only `ownerPrincipalId` reads, uses, changes and deletes
   * it, and an instance admin only reads it, switches it off and deletes it. The server sets it
   * on the self-add create, and no write changes it (`owner_only_fixed`).
   */
  ownerOnly?: boolean;
  secretHandle?: ConnectionSecretHandle;
  operations: ConnectionOperationConfig[];
  /** Shared limits of list, changes and fetch across every sync of this instance. */
  limits?: OperationLimits;
  enabled: boolean;
  origin: ConnectionOrigin;
}

/** One operation as a Connector type describes it, from a static catalog or a discovery. */
export interface ConnectorOperationDescriptor {
  name: string;
  description: string;
  inputSchema: JsonObject;
  outputSchema?: JsonObject;
  /** What the type or the outside system proposes. The Connection's accepted list decides. */
  proposedEffect: ConnectionOperationEffect;
  /**
   * Top-level fields of the input that name files of the calling conversation: an attachment by
   * its fileId, or a file of its execution workspace by its path. A string field names one file
   * (`ConnectorContext.inputFiles`); an array of strings names up to
   * `CONNECTION_INPUT_FILE_LIST_MAX` (`ConnectorContext.inputFileLists`), each checked as a
   * string field is. A field left out names none. The platform checks the caller may open each
   * there and hands the type a bounded reader; the bytes never enter the input, a run or an
   * audit row. It stands beside the schema, and only a release's static catalog is read for it,
   * so a schema an outside system wrote can never claim a person's file.
   */
  conversationFileFields?: string[];
  /**
   * The operation reads the files its `conversationFileFields` name a piece at a time through
   * `ConnectorInputFile.stream`, such as an upload in parts: each may then be up to
   * `CONNECTION_STREAMED_INPUT_FILE_MAX_BYTES` instead of `CONNECTION_INPUT_FILE_MAX_BYTES`, and a
   * call may take up to `CONNECTION_FILE_TRANSFER_TIMEOUT_MS`. `read` stays bounded as for any
   * operation. Only a release's static catalog is read for it.
   */
  streamsInputFiles?: true;
  /**
   * The operation saves files into the calling conversation's execution workspace through
   * `ConnectorContext.outputFiles`, such as a download. Only a release's static catalog is read
   * for it. A call outside an agent's conversation is refused before the type runs.
   */
  producesFiles?: true;
  /**
   * The operation saves files into the calling conversation's own files through
   * `ConnectorContext.conversationFiles`, as if the person had attached them, such as a mail's
   * attachments. Only a release's static catalog is read for it. A call outside an agent's
   * conversation is refused before the type runs.
   */
  producesConversationFiles?: true;
  /**
   * The operation's answer holds only status and ids the call itself made, nothing read from
   * the outside system, such as a draft it saved (SPC-2). Such an operation of a person's own
   * Connection runs in a chat others read, after its sender's confirmation. Only a release's
   * static catalog is read for it: an operation an outside system or an admin described never
   * carries it, because its answer can hold anything.
   */
  answersStatusOnly?: true;
  /**
   * What a changing call of the operation does (`OperationDefinition.changeClass`), such as
   * `reversible` for a change the outside system can take back, so people may always allow it.
   * Absent, it counts as `irreversible`. Only a release's static catalog is read for it, and only
   * where the Connection accepted the operation as changing.
   */
  changeClass?: (typeof OPERATION_CHANGE_CLASSES)[number];
  /**
   * The operation honours `ConnectorContext.callScope` for these kinds of container, such as
   * `folder`: a Workflow may grant it to its agent steps narrowed to the container that started
   * the run (`WorkflowToolGrant`, AW-3). `does` is what a call does, as the publish question
   * words it in each language ("create folders"). Only a release's static catalog is read for
   * it: a grant on any other operation is refused at publish.
   */
  within?: { kinds: string[]; does: Record<LocaleCode, string> };
}

/**
 * What one call is narrowed to beyond its Connection's own boundary (AW-3): the containers it
 * may act inside, each by its kind and the outside system's id. The type intersects it with
 * the boundary and never widens it, and answers a call outside it as one outside the boundary.
 */
export interface ConnectorCallScope {
  within: readonly { kind: string; id: string }[];
}

/** The largest file one Connection call saves into a conversation's workspace (50 MiB). */
export const CONNECTION_OUTPUT_FILE_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Where an operation that `producesFiles` puts bytes: a file of the calling conversation's
 * execution workspace, as `web_download` makes one. The bytes never enter the result, a run or
 * an audit row; the answer is the file's workspace path. A file over
 * `CONNECTION_OUTPUT_FILE_MAX_BYTES` or over the workspace's room is refused
 * (`output_file_too_large`), and nothing is kept.
 */
export interface ConnectorOutputFiles {
  readonly maxBytes: number;
  save(file: {
    name: string;
    mediaType?: string;
    bytes: Uint8Array;
  }): Promise<{ path: string; byteSize: number }>;
}

/**
 * Saves a file a Connection call produced into a conversation's execution workspace, for the
 * acting person. Bound by the instance's assembly; without it no operation produces files.
 */
export interface ConnectionWorkspaceFiles {
  /**
   * `operation` is the operation's full name, which the file's record names as its source.
   * `replaces` is a path this call saved before, which a retried attempt saves over; without it
   * the file takes a free path from its name and never replaces another file. `version` names
   * what this save wrote at its path.
   */
  save(
    actor: AuthenticatedIdentity,
    ref: { conversationId: string; operation: string },
    file: { name: string; mediaType?: string; bytes: Uint8Array; replaces?: string }
  ): Promise<{ path: string; byteSize: number; version: string }>;
  /**
   * Removes a file a call saved and did not keep, such as one of a call that failed. Only the
   * `version` its save answered is removed: a file saved over since at the path stays.
   */
  remove(ref: { conversationId: string }, file: { path: string; version: string }): Promise<void>;
}

/** The largest conversation file one Connection call is handed, or reads whole (25 MiB). */
export const CONNECTION_INPUT_FILE_MAX_BYTES = 25 * 1024 * 1024;

/**
 * The largest conversation file an operation that `streamsInputFiles` is handed (256 MiB): a
 * scanned document bundle, read in pieces, so no call holds it whole.
 */
export const CONNECTION_STREAMED_INPUT_FILE_MAX_BYTES = 256 * 1024 * 1024;

/**
 * The longest one call of an operation that `streamsInputFiles` may take (10 minutes): room
 * for a file at `CONNECTION_STREAMED_INPUT_FILE_MAX_BYTES` on a slow line. Its type's own time
 * limit does not shorten it.
 */
export const CONNECTION_FILE_TRANSFER_TIMEOUT_MS = 10 * 60 * 1000;

/** The most files one array field of `conversationFileFields` names. */
export const CONNECTION_INPUT_FILE_LIST_MAX = 10;

/** The largest file one Connection call saves into a conversation's files (25 MiB). */
export const CONNECTION_CONVERSATION_FILE_MAX_BYTES = 25 * 1024 * 1024;

/**
 * A file an operation that `producesConversationFiles` saved: a conversation attachment of the
 * calling root conversation. `status` is the attachment's: `queued` while the instance's
 * attachment handlers prepare it, `ready` once the chat reads it, `unsupported` for a type the
 * chat does not read, which can still be filed or attached.
 */
export interface SavedConversationFile {
  fileId: string;
  /** The name the file was saved under: path parts and control characters removed. */
  name: string;
  mediaType?: string;
  byteSize: number;
  status: ConversationAttachmentStatus;
}

/**
 * Where an operation that `producesConversationFiles` puts bytes: the calling conversation's
 * own files, as if the person had attached them. The bytes never enter the result, a run or an
 * audit row; the answer is the file's id. A file over `maxBytes` is refused
 * (`output_file_too_large`) and nothing is kept.
 */
export interface ConnectorConversationFiles {
  readonly maxBytes: number;
  save(file: {
    name: string;
    mediaType?: string;
    bytes: Uint8Array;
  }): Promise<SavedConversationFile>;
}

/**
 * Saves a file a Connection call produced as an attachment of the root conversation of the
 * agent's call, for the acting person, through the instance's attachment handlers. Bound by the
 * instance's assembly; without it no operation saves conversation files.
 */
export interface ConnectionConversationAttachments {
  /** `operation` is the operation's full name. `name` is already cleaned and bounded. */
  save(
    actor: AuthenticatedIdentity,
    ref: { conversationId: string; agentRunId: string; operation: string },
    file: { name: string; mediaType?: string; bytes: Uint8Array }
  ): Promise<SavedConversationFile>;
}

/**
 * A conversation file a call may read. `read` answers it whole and never more than
 * `CONNECTION_INPUT_FILE_MAX_BYTES`; a larger file is refused there (`input_file_too_large`).
 * `stream` answers it in pieces from its start, as often as it is called, never more than the
 * operation's bound in all.
 */
export interface ConnectorInputFile {
  readonly byteSize: number;
  /** The file's own name, without a path, where the conversation knows it. */
  readonly name?: string;
  /** Its media type, where the conversation knows it. */
  readonly mediaType?: string;
  read(): Promise<Uint8Array>;
  stream(): AsyncIterable<Uint8Array>;
}

/**
 * A conversation file as its store opens it. Without `stream` the platform streams what `read`
 * answers, which holds the file whole: a store of files larger than a whole read takes gives it.
 */
export type OpenedConversationFile = Omit<ConnectorInputFile, "stream"> & {
  stream?(): AsyncIterable<Uint8Array>;
};

/**
 * Opens a file of a conversation for one Connection call, as `actor` may open it now. Nothing
 * where it does not exist or the actor may not open it, which a caller answers alike.
 * `agentRunId` is the run of the agent's call: a Workflow agent step's thread is known by its
 * run, as no conversation read answers it.
 */
export interface ConnectionConversationFiles {
  open(
    actor: AuthenticatedIdentity,
    ref: { conversationId: string; agentRunId: string; fileId: string }
  ): Promise<OpenedConversationFile | undefined>;
}

/** The bounds of one Connector type. A refusal names the bound that was reached. */
export interface ConnectorLimits {
  callTimeoutMs: number;
  resultMaxBytes: number;
  /** Calls of one Connection that run side by side in one process. */
  maxParallelCalls: number;
}

/**
 * The transports a Connection may open. Plain `http` only reaches a private target. `imaps` is
 * IMAP over implicit TLS (MBX); there is no plain IMAP.
 */
export const EGRESS_PROTOCOLS = ["https", "http", "postgres", "imaps"] as const;
export type EgressProtocol = (typeof EGRESS_PROTOCOLS)[number];

/**
 * Where a Connection wants to connect. It is protocol, host and port and never an address
 * with a path: a database target has no URL, and a check on text drifts from the connection.
 */
export interface EgressTarget {
  protocol: EgressProtocol;
  host: string;
  port: number;
}

/** A host name as the egress list compares it: lower case, without brackets or a final dot. */
export function normalizeEgressHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/u, "$1")
    .replace(/\.$/u, "");
}

/**
 * The origin of a target as a Connection's secret is bound to it: `protocol://host:port`. A
 * secret set for one origin is sent to that origin only.
 */
export function egressOriginOf(target: EgressTarget): string {
  return `${target.protocol}://${normalizeEgressHost(target.host)}:${target.port}`;
}

/**
 * The targets of the addresses of an authorization server a Connection names, each of which
 * the operator's egress list must admit: token, authorization and revocation. The settings
 * hold only `https` and `http` addresses.
 */
export function connectionOAuthTargets(endpoints: ConnectorOAuthEndpoints): EgressTarget[] {
  const addresses = [endpoints.tokenUrl, endpoints.authorizationUrl, endpoints.revocationUrl];
  return addresses.flatMap((address) => {
    if (address === undefined) return [];
    const url = new URL(address);
    const protocol = url.protocol === "https:" ? "https" : "http";
    const port = url.port === "" ? (protocol === "https" ? 443 : 80) : Number(url.port);
    return [{ protocol, host: normalizeEgressHost(url.hostname), port }];
  });
}

/**
 * What a Connection's own secret and its sign-in are bound to: the origin of its target and,
 * where the Connection names its authorization server itself, the full token, authorization
 * and revocation addresses, the issuer it names and its client id. A secret or a sign-in made
 * for other values is none for these, so a writer cannot have a client secret, a code or a
 * refresh token sent to another host, nor to another tenant's path on the same host. Holds no
 * `|`, which the Secret Store's associated data refuses, and no space inside a part.
 */
export function connectionCredentialOrigin(
  target: EgressTarget,
  endpoints: ConnectorOAuthEndpoints | undefined,
  /**
   * The opaque key of the account a typed secret is for, where the type binds one
   * (`ConnectorTypeDefinition.credentialAccount`). A secret set for one account is none for
   * another account on the same origin.
   */
  account?: string
): string {
  const origin =
    account === undefined
      ? egressOriginOf(target)
      : `${egressOriginOf(target)} account ${encodeURIComponent(account)}`;
  if (endpoints === undefined) return origin;
  const of = (address: string | undefined) =>
    address === undefined ? "-" : encodeURIComponent(new URL(address).href);
  return [
    origin,
    "oauth",
    of(endpoints.tokenUrl),
    of(endpoints.authorizationUrl),
    of(endpoints.revocationUrl),
    of(endpoints.issuer),
    encodeURIComponent(endpoints.clientId)
  ].join(" ");
}

/**
 * The authorization server an instance's OAuth app is registered at (OAUTH-APP): its token,
 * authorization and revocation addresses and the issuer the settings name, as
 * `connectionCredentialOrigin` writes them. The client id is no part of it: an instance holds
 * one app per server. Holds no `|`.
 */
export function connectionOAuthServerOf(endpoints: ConnectorOAuthEndpoints): string {
  const of = (address: string | undefined) =>
    address === undefined ? "-" : encodeURIComponent(new URL(address).href);
  return [
    "oauth",
    of(endpoints.tokenUrl),
    of(endpoints.authorizationUrl),
    of(endpoints.revocationUrl),
    of(endpoints.issuer)
  ].join(" ");
}

/**
 * The release config setting that lets a target no entry names through, as the sentence a
 * refusal ends with: an entry under `egress.allow`, and for `https` on port 443 also
 * `egress.allowPublicHttps`. Plain `http` needs a `private` entry.
 */
export function egressSettingFor(target: EgressTarget): string {
  if (target.protocol === "https" && target.port === 443) {
    return "An operator adds it under 'egress.allow' in release config, or allows every public HTTPS host on port 443 with 'egress.allowPublicHttps: true'";
  }
  if (target.protocol === "http") {
    return "An operator adds it under 'egress.allow' in release config, with 'network: private' and its 'cidrs'";
  }
  return "An operator adds it under 'egress.allow' in release config";
}

/**
 * A target that passed the egress check, with the address that was checked. The connector
 * connects to `address` and nowhere else, and keeps `host` as the TLS and `Host` name.
 */
export interface EgressGrant extends EgressTarget {
  address: string;
  family: 4 | 6;
  /** Whether the operator's list names the target as a private one. */
  network: (typeof CONNECTION_NETWORKS)[number];
}

/**
 * The one check every outbound connection of a Connection passes before it is opened and
 * before a credential is resolved. It throws `egress_denied` with the host and the port. A
 * target that is on the list and whose name does not resolve is refused as well, with
 * `egress_unresolved`: nothing is contacted, and the refusal says the list is not the cause.
 */
export interface EgressChecker {
  check(target: EgressTarget, rule?: EgressRule): Promise<EgressGrant>;
  /**
   * Whether the target passes the rules that need no address: the protocol, the operator's
   * list and the Platform Store by name. A save of a Connection asks this, so a write never
   * waits for DNS; every connection still passes `check` before it is opened.
   */
  admits(target: EgressTarget, rule?: EgressRule): boolean;
  /**
   * The refusal `admits` stands for, as `check` would throw it, or nothing where the target
   * passes the rules that need no address. A save repeats its sentence.
   */
  refusal(target: EgressTarget, rule?: EgressRule): AppError | undefined;
}

/**
 * Which rule judges a target (PMCP-3):
 * - `operator`: the operator's `egress.allow` and `egress.allowPublicHttps`. The default.
 * - `own_server`: a Connection a person added for themselves (`ownerOnly`). `https` on port
 *   443 with every answer public, unless `ownServers.publicHttps` is off, or as a `public`
 *   entry names it; `imaps` (an own mailbox, MBX-P) as a `public` entry names it or a pattern
 *   of `ownMailboxes.hosts` matches it, with every answer public. A `private` entry never
 *   admits it, and the instance's own host is refused by name and by address.
 */
export type EgressRule = "operator" | "own_server";

/** The rule every target of this Connection is judged by, its redirects and sign-in included. */
export function egressRuleOf(config: { ownerOnly?: boolean | undefined }): EgressRule {
  return config.ownerOnly === true ? "own_server" : "operator";
}

/** The reason and the code of a refused target. */
export const EGRESS_DENIED = "egress_denied";

/**
 * The reason of a target that is on the egress list and could not be resolved to an address.
 * It is refused like any other, and a caller is told `connection_unavailable`: the place to
 * look is the outside system or the resolver, not the list.
 */
export const EGRESS_UNRESOLVED = "egress_unresolved";

/** The one subject a shared credential has. A credential per person names that person. */
export const SHARED_CREDENTIAL_SUBJECT = "shared";

/**
 * The subject of a shared Connection's test credential (ADR-0031, DT-3): the second credential,
 * for the outside system's sandbox or test account, that calls of a draft use. It is selected
 * from the call's target and never named by a caller.
 */
export const TEST_CREDENTIAL_SUBJECT = "test";

/**
 * The auth schemes a test credential is offered for: those that send the typed secret as it
 * is. A scheme that obtains a token, by a sign-in or the client credentials grant, has no test
 * account yet; its token caches are kept by Connection and would mix the two credentials.
 */
export function takesTestCredentialScheme(authScheme: string): boolean {
  return authScheme === "bearer" || authScheme === "header";
}

/** The longest test account name a test credential keeps. It is shown, never used to authorize. */
export const TEST_CREDENTIAL_ACCOUNT_MAX_CHARS = 200;

/** Which Connection, and whose credential of it, a secret is bound to. */
export interface SecretBinding {
  connectionAssetId: string;
  subject: string;
}

/** Where a stored secret came from. Only a `bootstrap` secret follows the environment. */
export type SecretSource = "bootstrap" | "runtime";

/** What anybody may learn of a secret: whether there is one, and its version. */
export type SecretState = (typeof CONNECTION_SECRET_STATES)[number];

export interface SecretStatus {
  state: SecretState;
  handle?: ConnectionSecretHandle;
  version?: number;
  source?: SecretSource;
}

/**
 * The Secret Store as the product writes to it. It has write, replace, state and delete, and
 * no read: nothing here returns a secret value, to an instance admin as little as to anyone.
 */
export interface SecretStore {
  /**
   * Stores the value for the binding, encrypted, and answers its handle and version. A value
   * equal to the stored one changes nothing and keeps the version. `handle` is the handle a
   * first write takes, for a caller that named it in a revision already; a stored secret
   * keeps the handle it has. `expectedVersion`, where given, is the version the writer saw,
   * `null` for none: a stored version that is another refuses the write with
   * `secret_write_conflict`, decided on the same read the new version follows.
   *
   * `origin` is the origin (`egressOriginOf`) the secret is set for: a Connection's secret is
   * resolved for that origin only. A stored secret of another origin counts as none, and the
   * write replaces it.
   */
  put(input: {
    binding: SecretBinding;
    value: string;
    source: SecretSource;
    handle?: ConnectionSecretHandle;
    expectedVersion?: number | null;
    origin?: string;
  }): Promise<{ handle: ConnectionSecretHandle; version: number; changed: boolean }>;
  status(binding: SecretBinding): Promise<SecretStatus>;
  delete(binding: SecretBinding): Promise<void>;
}

/**
 * What the connector auth component hands a Connector type for one call: the secret, and the
 * headers the Connection's auth scheme makes of it. Neither is ever part of the settings.
 * Read the members one by one: the object handed out and its `headers` answer a fixed
 * redaction to `JSON.stringify`, to the process logger (they carry `LOG_REDACTION`) and to
 * `util.inspect`, and `secret` and `headers` are not enumerable.
 *
 * A connector sets the headers on its request, for which it copies them (`{ ...headers }`).
 * Such a copy, and `secret` or one header read by itself, is plaintext without any mark:
 * hand it to the request and to nothing else. Never log it, never put it into an error, an
 * Operation Run or an answer.
 */
export interface ConnectionCredential {
  scheme: string;
  secret: string;
  /** Request headers that authenticate, such as `authorization`. Empty for other schemes. */
  headers: Readonly<Record<string, string>>;
}

/** A secret write that lost against another write of the same secret. Nothing was stored. */
export const SECRET_WRITE_CONFLICT = "secret_write_conflict";

/** Why a credential is not handed out. No refusal carries a value. */
export const CREDENTIAL_REFUSALS = {
  notConfigured: "connection_not_configured",
  unreadable: "secret_unreadable",
  /** No sign-in binding is connected for the Connection's current origin. */
  notConnected: "connection_not_connected",
  /** The outside system refused the sign-in; someone has to sign in again. */
  needsReconnect: "connection_needs_reconnect"
} as const;

/**
 * The connector auth component: the only code that turns a handle into a value. It is called
 * inside one call, after the caller was authorized and the target passed the egress check,
 * for the one binding of that call. It throws `connection_not_configured` where no secret is
 * stored, or where `origin` is named and the stored secret was set for another origin, and
 * `secret_unreadable` where the configured keys do not open the stored one.
 */
export interface ConnectionCredentialResolver {
  resolve(input: {
    handle: ConnectionSecretHandle;
    binding: SecretBinding;
    /** The origin the call goes to (`egressOriginOf`). A Connection's call always names it. */
    origin?: string;
  }): Promise<string>;
  /**
   * The access token of the Connection's shared sign-in, for a Connection with auth scheme
   * `oauth`. It reads the binding first and opens its token set only where the binding is
   * connected and was made for `origin`. It throws `connection_not_connected` where there is
   * no such binding or token set, `connection_needs_reconnect` where the outside system
   * refused the sign-in, and `secret_unreadable` where the token set cannot be opened. It
   * never falls back to the Connection's own secret.
   */
  resolveSignIn(input: {
    /** Selected internally from the acting person; never an API parameter. */
    subject?: string;
    connectionAssetId: string;
    origin: string;
    /**
     * The access token the outside system just refused with a 401. Where it is still the
     * stored one, the sign-in is refreshed before a token is answered; where another call
     * refreshed meanwhile, the newer one is answered.
     */
    refused?: string;
    /** Ends a wait for another process's refresh, as the call that waits ends. */
    signal?: AbortSignal;
  }): Promise<string>;
  /**
   * A person's own token for a personal `mcp` Connection that sends a bearer token or a header
   * (PMCP-6), with the secret version it was read at. It reads the person's binding first and
   * opens the token only where the binding is connected and was set for `origin`. It throws
   * `connection_needs_reconnect` where the server refused the token, `connection_not_connected`
   * where there is none for `origin`, and `secret_unreadable` where it cannot be opened. Left
   * out, a resolver hands out no such token and the call answers `connection_not_connected`.
   */
  resolveOwnSecret?(input: {
    /** `user:<id>`, selected internally from the acting person; never an API parameter. */
    subject: string;
    connectionAssetId: string;
    origin: string;
  }): Promise<{ value: string; secretVersion: number }>;
}

export { CONNECTION_HEALTH_STATES, type ConnectionHealth };

/** Runtime state of one Connection. It has no revision and holds no secret. */
export interface ConnectionStateRecord {
  connectionAssetId: string;
  clientInstanceId: ClientInstanceId;
  health: ConnectionHealth;
  lastTestedAt?: string;
  lastErrorCode?: string;
  /** What the last discovery read from the outside system. Untrusted data. */
  catalog?: JsonValue;
  /**
   * The OAuth client registered for the Connection by Dynamic Client Registration: issuer,
   * client id, auth method, time, origin and redirect URI. Never a client secret.
   */
  oauthClient?: JsonValue;
  updatedAt: string;
}

/** One stored secret as the database holds it: ciphertext and what is needed to open it. */
export interface StoredSecretRecord {
  handle: ConnectionSecretHandle;
  clientInstanceId: ClientInstanceId;
  connectionAssetId: string;
  subject: string;
  version: number;
  /** The id of the key of `secretStore.keys` that encrypted the row. */
  keyId: string;
  nonce: Uint8Array;
  /** The ciphertext followed by the authentication tag. */
  ciphertext: Uint8Array;
  source: SecretSource;
  /**
   * The origin the secret was set for (`egressOriginOf`), bound into its associated data.
   * Absent for a secret of no origin, such as a data store's password.
   */
  origin?: string;
}

/**
 * An instance's OAuth app as the database holds it (OAUTH-APP): the client id an admin
 * registered at one authorization server and its client secret, sealed with a key of the
 * Secret Store. Never a value.
 */
export interface StoredOAuthAppRecord {
  clientInstanceId: ClientInstanceId;
  /** The authorization server, as `connectionOAuthServerOf` writes it. */
  server: string;
  /** The service it was entered for: a label, which no right or match reads. */
  service?: string;
  clientId: string;
  version: number;
  keyId: string;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  updatedAt?: string;
}

/**
 * The rows behind Connections: stored secrets, runtime state and sign-in bindings. No method
 * returns a value.
 */
export interface ConnectionsStore extends ConnectionBindingsStore {
  /** Atomically admits a source call across all processes. Called inside a transaction;
   * the admission lock is held until commit. Expired leases recover after worker death.
   * `operationName` counts the call toward that accepted operation's `limits`; without it
   * the call counts toward the Connection's own. */
  admitSourceCall(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
    operationName?: string;
    leaseId: string;
    leaseMs: number;
    limits: OperationLimits;
  }): Promise<{ admitted: true } | { admitted: false; retryAfterMs: number }>;
  /** Releases concurrency; the start still counts toward the configured rate window. */
  releaseSourceCall(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
    operationName?: string;
    leaseId: string;
  }): Promise<void>;
  /**
   * Takes the lock of the release seed for this instance and holds it until the surrounding
   * transaction ends. A second process that seeds waits here and then reads what the first
   * one wrote.
   */
  lockReleaseSeed(input: { clientInstanceId: ClientInstanceId }): Promise<void>;
  getSecret(input: {
    clientInstanceId: ClientInstanceId;
    handle: ConnectionSecretHandle;
  }): Promise<StoredSecretRecord | undefined>;
  findSecret(input: {
    clientInstanceId: ClientInstanceId;
    binding: SecretBinding;
  }): Promise<StoredSecretRecord | undefined>;
  /**
   * Inserts version 1, or replaces the row of the same Connection and subject with the
   * version that follows the stored one, in one statement. Answers `false` and writes
   * nothing where the stored version is another, where a version above 1 finds no row, or
   * where a `bootstrap` record would replace a `runtime` one: somebody else wrote in between,
   * and a secret set on the instance is never replaced from the environment.
   */
  putSecret(record: StoredSecretRecord): Promise<boolean>;
  deleteSecrets(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
    /** Only this subject's secret. Left out, every secret of the Connection. */
    subject?: string;
    /** Only a secret of this source, so a delete never takes one that was set meanwhile. */
    source?: SecretSource;
    /** Only the row sealed with this nonce: a delete never takes a value written meanwhile. */
    nonce?: Uint8Array;
  }): Promise<void>;
  /** The instance's OAuth app of one authorization server (OAUTH-APP), or nothing. */
  getOAuthApp(input: {
    clientInstanceId: ClientInstanceId;
    server: string;
  }): Promise<StoredOAuthAppRecord | undefined>;
  /** Every OAuth app of the instance. */
  listOAuthApps(input: { clientInstanceId: ClientInstanceId }): Promise<StoredOAuthAppRecord[]>;
  /**
   * Inserts version 1, or replaces the app of the same server with the version that follows
   * the stored one, in one statement. Answers `false` and writes nothing where somebody else
   * wrote in between.
   */
  putOAuthApp(record: StoredOAuthAppRecord): Promise<boolean>;
  getConnectionState(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
  }): Promise<ConnectionStateRecord | undefined>;
  /** Connection states in one read, optionally restricted to a page of assets. */
  listConnectionStates(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetIds?: readonly string[];
  }): Promise<ConnectionStateRecord[]>;
  /** Writes the health. Test time, error code and catalog stay unless they are named. */
  putConnectionState(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
    health: ConnectionHealth;
    lastTestedAt?: string;
    lastErrorCode?: string | null;
    catalog?: JsonValue;
  }): Promise<void>;
  /**
   * Writes the registered OAuth client of the Connection, or removes it with `null`. Health,
   * test time, error code and catalog stay; a Connection without a state row gets one of
   * health `needs_configuration`.
   */
  putConnectionOAuthClient(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
    oauthClient: JsonValue | null;
  }): Promise<void>;
  deleteConnectionState(input: {
    clientInstanceId: ClientInstanceId;
    connectionAssetId: string;
  }): Promise<void>;
}

/**
 * What a Connector type is handed for one test, discovery or call. It exists only once the
 * Connection's target passed the egress check, and it is the one way to the credential of
 * the call.
 */
export interface ConnectorContext {
  /** Internal paged call address; the connector must keep it under its base and egress grant. */
  pageAddress?: string;
  /** Actual previous page URL, used to resolve a relative continuation. */
  previousPageAddress?: string;
  /** Reports the checked URL to the Workflow's durable page checkpoint. */
  notePageAddress?(address: string): void;
  connection: {
    id: string;
    name: string;
    revision: number;
    settings: JsonObject;
    authScheme: string;
    /** `user` where the credential is the calling person's own sign-in. */
    credentialMode: ConnectionCredentialMode;
    /** The accepted operations, with the declaration of each where its type declares them. */
    operations: readonly ConnectionOperationConfig[];
  };
  /** The checked target. The connector connects to `target.address`. */
  target: EgressGrant;
  /**
   * Checks a further target of this call, such as a redirect or a returned download address.
   * A connector follows no redirect by itself: it asks here first.
   */
  checkEgress(target: EgressTarget): Promise<EgressGrant>;
  /**
   * The credential of this call, for a checked target. It is refused for any target that is
   * not the origin the Connection was configured for, so a redirect never carries it away.
   * `undefined` for a Connection without authentication.
   */
  credentialFor(target: EgressGrant): ConnectionCredential | undefined;
  /**
   * The idempotency key of a changing call and the request header the operation's entry names
   * for it. A type that sets `carriesIdempotencyKey` sends it with the call, to the origin the
   * Connection was configured for and to no other.
   */
  personContext?: { header: string; value: string };
  idempotencyKey?: { header: string; value: string };
  /**
   * The conversation files of this call, by the input field that names each
   * (`conversationFileFields`). Already checked against the caller and the size bound.
   */
  inputFiles?: Readonly<Record<string, ConnectorInputFile>>;
  /**
   * The conversation files of this call named by an array field of `conversationFileFields`,
   * in the order the input names them. Checked as `inputFiles` are.
   */
  inputFileLists?: Readonly<Record<string, readonly ConnectorInputFile[]>>;
  /** Set on a call of an operation that `producesFiles`, in an agent's conversation only. */
  outputFiles?: ConnectorOutputFiles;
  /**
   * Set on a call of an operation that `producesConversationFiles`, in an agent's conversation
   * only.
   */
  conversationFiles?: ConnectorConversationFiles;
  /**
   * Set on a call a Workflow's agent step makes of an operation its Workflow grants `within`
   * (AW-3), and on no other call. A call that carries it acts inside it only.
   */
  callScope?: ConnectorCallScope;
  /** Ends when the call is cancelled or its deadline passes. */
  signal: AbortSignal;
}

/** What a test of a Connection comes to. It never carries data of the outside system. */
export type ConnectorTestStatus = (typeof CONNECTOR_TEST_STATUSES)[number];

/** What a server asks for when it refuses a call without a sign-in. Untrusted. */
export interface ConnectorSignInChallenge {
  /** Where the server's protected resource metadata is (RFC 9728). */
  resourceMetadataUrl?: string;
  /** The scopes the server names. */
  scopes?: readonly string[];
}

/**
 * The part of an OAuth sign-in (CS-4b) that only the Connector type knows. A type that has it
 * offers the auth scheme `oauth`; the flow itself is the platform's.
 */
export interface ConnectorSignIn {
  /** The protected resource the sign-in is for, read from settings its schema accepted. */
  resourceUrl(settings: JsonObject): string;
  /**
   * The Connection's OAuth settings: a pre-registered client id and the scopes chosen. Where
   * the client is the operator's managed one (MS-APP-1), `managedClient` names it and
   * `clientId` is its client id. Only with a managed client, `issuer` is the authorization
   * server the sign-in goes to without discovery, and `endpointHosts` are further hosts its
   * token and revocation endpoints may be on.
   */
  oauthSettings(settings: JsonObject): {
    clientId?: string;
    managedClient?: string;
    scopes?: readonly string[];
    issuer?: string;
    endpointHosts?: readonly string[];
  };
  /**
   * Asks the server at the checked target, sending no credential, which sign-in it wants.
   * Nothing where it names none or cannot be asked.
   */
  challenge(input: {
    target: EgressGrant;
    settings: JsonObject;
    signal: AbortSignal;
  }): Promise<ConnectorSignInChallenge | undefined>;
}

/** The auth scheme of a Connection whose credential is a sign-in by a person (CS-4b). */
export const CONNECTION_AUTH_SCHEME_OAUTH = "oauth";
/** The auth scheme of a Connection that obtains its token by the client credentials grant. */
export const CONNECTION_AUTH_SCHEME_OAUTH_CLIENT = "oauth_client";

/**
 * The id of a managed OAuth client: a key of `infrastructure.oauthClients` in release config,
 * named by a catalogue part's `managedClient` and a Connection's `settings.oauth.managedClient`.
 */
export const MANAGED_OAUTH_CLIENT_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u;

/** How a client authenticates at a token endpoint the Connection names itself. */
export const CONNECTOR_TOKEN_AUTH_METHODS = ["client_secret_post", "client_secret_basic"] as const;
export type ConnectorTokenAuthMethod = (typeof CONNECTOR_TOKEN_AUTH_METHODS)[number];

/**
 * The authorization server a Connection names in its own settings, where its type reads no
 * metadata from the server (`http_api`, CONN-OAUTH-1). Every address is checked against the
 * egress list on a save and before it is used, and the client secret and a sign-in are bound
 * to their origins and the client id (`connectionCredentialOrigin`).
 */
export interface ConnectorOAuthEndpoints {
  /** Where the person's browser signs in. Absent for the client credentials grant alone. */
  authorizationUrl?: string;
  tokenUrl: string;
  revocationUrl?: string;
  clientId: string;
  /**
   * The operator's managed client the client id is read from (MS-APP-1), by its id. Its secret
   * is read from the host when a token is exchanged, refreshed or revoked, and never stored.
   */
  managedClient?: string;
  scopes: readonly string[];
  /** Fixed extra parameters of the authorization request. Never a protocol parameter. */
  authorizationParams: Readonly<Record<string, string>>;
  tokenAuthMethod: ConnectorTokenAuthMethod;
  /** The issuer an RFC 9207 `iss` in the authorization answer must name. Unchecked without. */
  issuer?: string;
  /**
   * Where an administrator of the person's organisation approves the app once for everyone
   * there (MS-APP-2), and the provider's error codes that say this approval is missing. The
   * address is resolved, on the authorization address's origin, without its query.
   */
  adminConsent?: ConnectorOAuthAdminConsent;
}

/** The admin consent of a provider, as a Connection's settings name it. */
export interface ConnectorOAuthAdminConsent {
  url: string;
  errorCodes: readonly string[];
}

/**
 * One field of a Connector type's form in the New connection dialog: a setting, by its dotted
 * path in `settings`, or the Connection's secret, which goes through `connections.set_secret`
 * and is never part of the definition.
 */
export type ConnectorFormField = {
  label: LocalizedStringConfig;
  /** One line under the field: where the person finds the value. */
  help?: LocalizedStringConfig;
  /** A field the person may leave empty; an empty setting is left out of `settings`. */
  optional?: true;
} & (
  | {
      setting: string;
      secret?: undefined;
      /**
       * What the setting holds: text (the default), a whole number such as a port, or a list
       * of names typed one per line or separated by commas, such as folders.
       */
      value?: ConnectorFormFieldValue;
      /** What the field starts with, as the person would type it. */
      default?: string;
      /** The field folds away under "Technical details", as a port does. */
      advanced?: true;
    }
  | {
      secret: true;
      setting?: undefined;
      value?: undefined;
      default?: undefined;
      advanced?: undefined;
    }
);

export { CONNECTOR_FORM_FIELD_VALUES };
/** What a setting field of a form holds. */
export type ConnectorFormFieldValue = (typeof CONNECTOR_FORM_FIELD_VALUES)[number];

/**
 * How the New connection dialog offers a Connector type of the build beside an MCP server and
 * a REST API: a card, and a form whose fields fill the settings and the secret. A type without
 * one is not offered there; release config can still define a Connection of it.
 */
export interface ConnectorTypeForm {
  title: LocalizedStringConfig;
  /** What a Connection of the type is for, on the card. */
  description: LocalizedStringConfig;
  /**
   * The `service` slug every Connection the form makes holds, such as `box`
   * (`CONNECTION_SERVICE_PATTERN`). The card shows the form's title, never this slug.
   */
  service?: string;
  /** The auth scheme a Connection the form makes uses. */
  authScheme: string;
  /** Settings every Connection the form makes holds, beside the fields' values. */
  settings?: JsonObject;
  fields: readonly ConnectorFormField[];
  /**
   * Whose account everyone reads and what they read through it, said before the secret and
   * again where the setup asks who may use the Connection, such as every mail of a shared
   * mailbox's folders.
   */
  sharedAccountNote?: LocalizedStringConfig;
}

/**
 * Where a Connector type keeps the folders its operations work in. The setting holds
 * `{ folders: string[], exclude?: string[] }`: folder ids of the outside system, each with
 * everything below it, and patterns in the form of a Knowledge Base source's `exclude`. The
 * type's own `settingsSchema` checks every write and its own code enforces the boundary; this
 * only tells the Connection's page what to edit.
 */
export interface ConnectorFolderAccess {
  /** The top-level setting, such as `fileAccess`. */
  setting: string;
  /** How many folders the setting takes at most. */
  maxFolders: number;
  /** How many patterns `exclude` takes at most. */
  maxExcludes: number;
  /**
   * The member that, `true` in place of `folders`, stands for everything the account sees,
   * where the type takes one. The page shows it and never sets it.
   */
  wholeMember?: string;
}

interface ConnectorTypeBase {
  /** The configured person-context header. Its value is derived from the acting identity. */
  personContextHeaderName?(settings: JsonObject): string | undefined;
  /** The id a Connection names as its `connectorType`. */
  type: string;
  description: string;
  /** Reads the `settings` of a Connection of this type. */
  settingsSchema: AssetKindSchema<JsonObject>;
  authSchemes: readonly string[];
  /** The names of the secret fields a credential of this type has, never their values. */
  secretFields: readonly string[];
  /**
   * Where a Connection of this type connects, read from settings its schema accepted. The
   * platform checks it before the type is handed a context.
   */
  target(settings: JsonObject): EgressTarget;
  /**
   * The top-level setting that holds the address a Connection of this type connects to, such
   * as `url`. A test credential may name its own value of it, for a sandbox on a host of its own
   * (DT-3); the address is read by `settingsSchema` and checked by the egress checker like the
   * live one. A type without it takes a test credential for its own address only.
   */
  endpointSetting?: string;
  /**
   * The request header that carries the secret under the auth scheme `header`. It is a name
   * of the type's typed settings; the value is never a setting.
   */
  credentialHeaderName?(settings: JsonObject): string | undefined;
  /**
   * Further origins of the same outside system that take the Connection's credential, such as
   * a separate content host. Fixed by the type's code and never read from a setting. Each still
   * passes the egress check, and a test credential is never sent to one.
   */
  credentialTargets?(settings: JsonObject): readonly EgressTarget[];
  /**
   * Why a Connection with these settings and credential mode may not accept this operation of
   * the type's catalog, such as a changing operation on a read-only sign-in. Every save of a
   * Connection asks it.
   */
  operationRefusal?(
    operation: string,
    settings: JsonObject,
    credentialMode: ConnectionCredentialMode
  ): string | undefined;
  /**
   * The type sends `idempotencyKey` of its context with a call. Only an operation of such a
   * type is called again under the key of an interrupted call.
   */
  carriesIdempotencyKey?: true;
  /** The type's part of an OAuth sign-in, where it offers the auth scheme `oauth`. */
  signIn?: ConnectorSignIn;
  /**
   * Each person may sign in for themselves: a Connection of the type takes the credential mode
   * `user` with the auth scheme `oauth` (CS-9a, DBX-P). A type without it is shared only.
   */
  personalSignIn?: true;
  /**
   * The authorization server a Connection of this type names in its settings, where it names
   * one. Present, the sign-in reads it instead of discovering one, and the auth scheme
   * `oauth_client` asks its token endpoint.
   */
  oauthEndpoints?(settings: JsonObject): ConnectorOAuthEndpoints | undefined;
  /** A bounded check of reachability and authentication. It changes nothing outside. */
  test(context: ConnectorContext): Promise<{ status: ConnectorTestStatus }>;
  /**
   * One request to the checked target without any credential: whether the server is there and
   * what it asks for, `ready`, `oauth_required` (a 401 with a Bearer challenge),
   * `token_required` (a 401 without one) or `unavailable`. The owner's test of a person's own
   * server asks it (PMCP), and nothing of the answer is kept.
   */
  probe?(input: {
    target: EgressGrant;
    settings: JsonObject;
    signal: AbortSignal;
  }): Promise<ConnectorTestStatus>;
  execute(operation: string, input: JsonValue, context: ConnectorContext): Promise<JsonValue>;
  limits: ConnectorLimits;
  /**
   * The type holds documents a Knowledge Base can sync: `list`, `changes` and `fetch` over a
   * boundary of folder ids (`document-source.ts`). Its calls are no catalogue operations; only
   * the platform's sync calls them, as a Knowledge Base's ingestion principal, except `folders`,
   * which a person choosing folders calls.
   */
  documentSource?: DocumentSourceCapability;
  /**
   * The setting that bounds what the operations of a shared Connection of the type see: folders
   * by id and patterns for what stays out. Beside `documentSource.folders`, the Connection's
   * page lets who may change the Connection choose the folders by name.
   */
  folderAccess?: ConnectorFolderAccess;
  /** Events declared by this release; connectors hold no polling state. */
  events?: readonly ConnectorEventDefinition[];
  /** The type's card and form in the New connection dialog. */
  form?: ConnectorTypeForm;
  /**
   * What a call of the type answers is one person's to read, whatever the Connection's mode,
   * as a functional mailbox's mail is (MBX). Every call is then a personal call
   * (`connectionCallsArePersonal`): it runs only in its caller's own agent chat, which it
   * marks, its Operation Run keeps no input or output, and the Connection accepts the exposure
   * `agent` only.
   */
  privateResults?: true;
  /**
   * An opaque key of the outside account the Connection's own secret is for, read from
   * settings its schema accepted, such as a digest of a mailbox's user name. The secret is
   * bound to it beside the origin (`connectionCredentialOrigin`), so a writer who changes the
   * account has the secret deleted and cannot try it on another account. Never the account
   * name itself: the key is stored beside the secret.
   */
  credentialAccount?(settings: JsonObject): string | undefined;
}

/** One event's boundary, discovery and settle inspection, declared by its Connector type. */
export interface ConnectorEventDefinition {
  /** Globally namespaced by its declaring type: `<type>.<event>`. */
  name: string;
  /** The subject kind, such as a folder. */
  subject: string;
  filterSchema: AssetKindSchema<JsonObject>;
  payloadSchema: AssetKindSchema<JsonObject>;
  defaultQuietSeconds: number;
  /** Defaults to 60 seconds; the platform never polls more often than 30 seconds. */
  pollSeconds?: number;
  /** Whether the selected filter lies within this Connection's configured boundary. */
  contains(context: ConnectorContext, input: { filter: JsonObject }): Promise<boolean>;
  /**
   * The subjects directly under the watched container that were added or removed since
   * `cursor`; never recursive. A `subjectId` is the outside system's stable, opaque id of the
   * subject (a folder id, never its path): a rename keeps it, a deleted and recreated subject
   * gets a new one. No cursor asks for the full listing, which core keeps as the baseline.
   * `reset` says the outside system dropped the cursor: the listing is then the full one again
   * and holds only `added` entries. A listing longer than one answer sets `hasMore`; core
   * commits the cursor of each answer and asks again with it, a bounded number of times per
   * poll and then at the next one.
   */
  poll(
    context: ConnectorContext,
    input: { filter: JsonObject; cursor?: string }
  ): Promise<{
    subjects: readonly {
      subjectId: string;
      change: (typeof CONNECTOR_EVENT_CHANGES)[number];
    }[];
    cursor: string;
    hasMore: boolean;
    reset?: true;
  }>;
  /**
   * One settling subject. `exists` is false once the subject is gone or no longer directly
   * under the container `filter` names (moved out). `latestChangeAt` is the newest change of
   * anything inside the subject, recursively, or null for an empty one. `data` is the
   * event's payload, validated against `payloadSchema`, which a run of the event gets as its
   * input.
   */
  inspect(
    context: ConnectorContext,
    input: { filter: JsonObject; subjectId: string; marker?: string }
  ): Promise<{
    exists: boolean;
    latestChangeAt: string | null;
    markerPresent: boolean;
    data: unknown;
  }>;
}

/**
 * What a Connector type with the `document_source` capability answers. Each call throws a
 * `DocumentSourceError` for a failure it can name; any other error counts as `unavailable`.
 */
export interface DocumentSourceCapability {
  /** Walks every item below the boundary's folders, recursively, one page per call. */
  list(input: DocumentSourceListInput, context: ConnectorContext): Promise<DocumentSourceListPage>;
  /**
   * Changed, moved and deleted items since the cursor. A cursor the source refuses throws
   * `cursor_expired`, never an empty list.
   */
  changes(
    input: DocumentSourceChangesInput,
    context: ConnectorContext
  ): Promise<DocumentSourceChanges>;
  /**
   * The bytes of one version of an item, streamed and never held whole. Every download address
   * and redirect passes `context.checkEgress` before a byte is read.
   */
  fetch(input: DocumentSourceFetchInput, context: ConnectorContext): AsyncIterable<Uint8Array>;
  /**
   * The folders inside one folder, so a person can choose a source's folders by name instead of
   * typing ids. Optional: without it the page asks for folder ids. Unlike the calls above, a
   * person with `connection.use` on the Connection calls it; it answers names and ids only.
   */
  folders?(
    input: DocumentSourceFoldersInput,
    context: ConnectorContext
  ): Promise<DocumentSourceFolderPage>;
  /** When the type's sources sync where they set nothing, and the shortest poll it allows. */
  schedule?: DocumentSourceSchedule;
}

/**
 * How a declaring type reads the operations a Connection declares. Both are pure: a save asks
 * `issues`, and only an operation without one is described.
 */
export interface DeclaredOperations {
  /** Why one accepted operation's declaration is refused. Paths are inside the operation. */
  issues(operation: ConnectionOperationConfig): AssetValidationIssue[];
  /** The operation as its catalog entry, for a declaration without an issue. */
  describe(operation: ConnectionOperationConfig): ConnectorOperationDescriptor;
}

/**
 * A Connector type has a catalog the release ships, reads one from the outside system, or
 * has each Connection declare its operations itself.
 */
export type ConnectorTypeDefinition = ConnectorTypeBase &
  (
    | {
        catalog: readonly ConnectorOperationDescriptor[];
        discover?: undefined;
        declared?: undefined;
      }
    | {
        catalog?: undefined;
        discover(context: ConnectorContext): Promise<readonly ConnectorOperationDescriptor[]>;
        declared?: undefined;
      }
    | { catalog?: undefined; discover?: undefined; declared: DeclaredOperations }
  );

/** The Connector types of this build. The assembly fills it; nothing adds a type at run time. */
export interface ConnectorTypeRegistry {
  readonly types: readonly ConnectorTypeDefinition[];
  get(type: string): ConnectorTypeDefinition | undefined;
}

/** Refuses a type id that is malformed or registered twice. */
export function createConnectorTypeRegistry(
  definitions: readonly ConnectorTypeDefinition[]
): ConnectorTypeRegistry {
  const byType = new Map<string, ConnectorTypeDefinition>();
  for (const definition of definitions) {
    if (!CONNECTOR_TYPE_PATTERN.test(definition.type)) {
      throw new AppError(
        "VALIDATION_FAILED",
        `Connector type '${definition.type}' must be lowercase words joined by underscores`
      );
    }
    const eventNames = new Set<string>();
    for (const event of definition.events ?? []) {
      if (
        !event.name.startsWith(`${definition.type}.`) ||
        !/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/u.test(event.name) ||
        eventNames.has(event.name) ||
        !event.subject ||
        !Number.isInteger(event.defaultQuietSeconds) ||
        event.defaultQuietSeconds < 0 ||
        (event.pollSeconds !== undefined &&
          (!Number.isInteger(event.pollSeconds) || event.pollSeconds <= 0))
      )
        throw new AppError(
          "VALIDATION_FAILED",
          `Connector type '${definition.type}' has an invalid or duplicate event declaration`
        );
      eventNames.add(event.name);
    }
    const { form } = definition;
    if (
      form !== undefined &&
      (!definition.authSchemes.includes(form.authScheme) ||
        form.fields.filter((field) => field.secret === true).length > 1)
    ) {
      throw new AppError(
        "VALIDATION_FAILED",
        `The form of Connector type '${definition.type}' must use one of its auth schemes and ask for one secret at most`
      );
    }
    if (form?.service !== undefined && !CONNECTION_SERVICE_PATTERN.test(form.service)) {
      throw new AppError(
        "VALIDATION_FAILED",
        `The form of Connector type '${definition.type}' names the service '${form.service}': a service is a lowercase slug, such as 'box'`
      );
    }
    if (byType.has(definition.type)) {
      throw new AppError(
        "VALIDATION_FAILED",
        `Connector type '${definition.type}' is registered more than once`
      );
    }
    byType.set(definition.type, definition);
  }
  const types = Object.freeze([...byType.values()]);
  return Object.freeze({ types, get: (type: string) => byType.get(type) });
}

/**
 * Whether calls of a Connection are personal calls: each person's own account (`user`), or a
 * type whose results are one person's to read (`privateResults`). The one rule for the context
 * gate, the mark of the conversation, the run's personal flag and its Operation Run.
 */
export function connectionCallsArePersonal(
  config: Pick<ConnectionConfig, "credentialMode">,
  type: Pick<ConnectorTypeDefinition, "privateResults"> | undefined
): boolean {
  return config.credentialMode === "user" || type?.privateResults === true;
}

/** The one exposure an operation of a type with `privateResults` accepts. */
const PRIVATE_RESULTS_EXPOSURE: ConnectionExposure = "agent";

/** The exposures an operation of a Connection of the type accepts. */
export function connectorTypeExposures(
  type: Pick<ConnectorTypeDefinition, "privateResults"> | undefined
): readonly ConnectionExposure[] {
  return type?.privateResults === true ? [PRIVATE_RESULTS_EXPOSURE] : CONNECTION_EXPOSURES;
}

/** The reasons a Connection is refused for, as the first word of an issue or a `reason`. */
export const CONNECTION_REFUSALS = {
  connectorTypeUnknown: "connector_type_unknown",
  credentialInSettings: "credential_in_settings",
  /** A Connection is written one at a time. A batch of the asset operations holds none yet. */
  batchUnavailable: "connection_batch_unavailable",
  /** A Connection of release config is changed in release config and nowhere else. */
  readOnlyOrigin: "read_only_origin",
  /** An agent carries a tool of the Connection, so it is not deleted. */
  inUse: "connection_in_use",
  /** The Connection's auth scheme sends no credential, so none is stored for it. */
  takesNoSecret: "connection_takes_no_secret",
  /** The instance names no key of the Secret Store, so no secret can be stored. */
  secretStoreUnavailable: "secret_store_unavailable",
  /**
   * The Connection is at another revision than the one a secret was entered for: its addresses
   * or client may have changed, so the secret is not stored.
   */
  changedSinceRead: "connection_changed",
  /** Apps do not send person context yet, so a Connection that sends it is not for Apps. */
  personContextAppUnavailable: "person_context_app_unavailable",
  /**
   * A Connection names a catalogue entry, or a part of one, that this instance does not offer:
   * the entry is not in `catalogue.entries`, it has no such part, or the part is of another type.
   */
  catalogueEntryNotOffered: "catalogue_entry_not_offered",
  /**
   * A Connection names a managed OAuth client (MS-APP-1) this instance does not have, or one
   * that the catalogue part it was installed from does not ask for, or at another address than
   * the part's fixed one.
   */
  managedClientUnavailable: "managed_client_unavailable",
  /**
   * A Connection on a managed OAuth client names another version of its catalogue entry than
   * the one this instance ships: it keeps the settings of the entry's current version only, so
   * it is updated to that version (relinked) before any other change.
   */
  catalogueUpdateRequired: "catalogue_update_required",
  /**
   * The Connection takes no test credential: it is a personal connection, its auth scheme does
   * not send a typed secret, or the test credential names an address its type has no setting for.
   */
  testCredentialUnsupported: "test_credential_unsupported",
  /**
   * A person's own token is set on a personal MCP Connection that sends a bearer token or a
   * header (PMCP-6), and nowhere else.
   */
  ownSecretUnsupported: "own_secret_unsupported",
  /**
   * A mailbox in the credential mode `user` is a person's own, added by them for themselves
   * (`ownerOnly`, MBX-P): there is no personal mailbox an admin sets up for many people.
   */
  personalMailboxOwnOnly: "personal_mailbox_own_only",
  /** The Connection holds no test credential to remove. */
  testCredentialNotSet: "test_credential_not_set",
  /**
   * An instance's OAuth app (OAUTH-APP) is set from a Connection that signs in with OAuth at a
   * server its settings name, on a client of its own: not a managed, discovered or DCR client.
   */
  oauthAppUnsupported: "oauth_app_unsupported",
  /**
   * The instance's OAuth app of a server is replaced with another client id while Connections
   * still sign in with the app's: they would be left without a client secret.
   */
  oauthAppInUse: "oauth_app_in_use"
} as const;

/** What a person is told where App exposure and a person context header meet. */
export const PERSON_CONTEXT_APP_UNAVAILABLE_MESSAGE =
  "Person context is not available in Apps yet. Remove App exposure or the person context header.";

/**
 * The person context header a Connection of this type sends, read from settings its schema
 * accepts. None where the type sends none or the settings are not the type's.
 */
export function personContextHeaderOf(
  type: ConnectorTypeDefinition | undefined,
  settings: JsonObject
): string | undefined {
  if (!type?.personContextHeaderName) return undefined;
  const parsed = type.settingsSchema.safeParse(settings);
  return parsed.success ? type.personContextHeaderName(parsed.data) : undefined;
}

/**
 * Refuses App exposure (`bridge`) on a Connection that sends person context. An App's data
 * may reach every viewer of it, and Apps do not yet keep one person's outside data from
 * another (APP-16). Every writer of a Connection asks it: an administrator's save and the
 * release seed.
 */
export function findPersonContextAppIssue(
  registry: ConnectorTypeRegistry,
  connection: Pick<ConnectionConfig, "connectorType" | "settings" | "operations">
): AssetValidationIssue | undefined {
  const type = registry.get(connection.connectorType);
  if (personContextHeaderOf(type, connection.settings) === undefined) return undefined;
  const index = connection.operations.findIndex((operation) =>
    operation.exposure.includes("bridge")
  );
  if (index < 0) return undefined;
  return {
    message: PERSON_CONTEXT_APP_UNAVAILABLE_MESSAGE,
    path: ["operations", index, "exposure"],
    code: CONNECTION_REFUSALS.personContextAppUnavailable
  };
}

/**
 * What the type refuses of the accepted operations: a declaration it does not read, or for a
 * declaring type, a declaration it does not accept.
 */
function declarationIssues(
  type: ConnectorTypeDefinition,
  operations: readonly ConnectionOperationConfig[]
): AssetValidationIssue[] {
  return operations.flatMap((operation, index): AssetValidationIssue[] => {
    const at = (issue: AssetValidationIssue): AssetValidationIssue => ({
      ...issue,
      path: ["operations", index, ...(issue.path ?? [])]
    });
    if (type.declared) {
      return type.declared.issues(operation).map(at);
    }
    return CONNECTION_DECLARATION_FIELDS.filter((field) => operation[field] !== undefined).map(
      (field) =>
        at({
          message: `Connector type '${type.type}' reads its operations from the outside system, so an operation declares no '${field}'`,
          path: [field]
        })
    );
  });
}

/**
 * What the Connector type of a Connection refuses it for: a type this build does not ship,
 * settings the type does not read, an auth scheme it does not offer, a declared operation it
 * does not accept. No issue repeats a value of the settings.
 */
/**
 * Whether the OAuth settings of a Connection whose type names its own authorization server fit
 * its auth scheme: both OAuth schemes need them, a sign-in also an authorization address, and
 * no other scheme carries them.
 */
function oauthSchemeIssues(
  endpoints: ConnectorOAuthEndpoints | undefined,
  authScheme: string
): AssetValidationIssue[] {
  const oauth =
    authScheme === CONNECTION_AUTH_SCHEME_OAUTH ||
    authScheme === CONNECTION_AUTH_SCHEME_OAUTH_CLIENT;
  if (oauth && endpoints === undefined) {
    return [
      {
        message: `The auth scheme '${authScheme}' needs 'settings.oauth' with the token address and the client id`,
        path: ["settings", "oauth"]
      }
    ];
  }
  if (!oauth && endpoints !== undefined) {
    return [
      {
        message: `'settings.oauth' is read only with the auth schemes '${CONNECTION_AUTH_SCHEME_OAUTH}' and '${CONNECTION_AUTH_SCHEME_OAUTH_CLIENT}'`,
        path: ["settings", "oauth"]
      }
    ];
  }
  if (
    authScheme === CONNECTION_AUTH_SCHEME_OAUTH_CLIENT &&
    endpoints?.managedClient !== undefined
  ) {
    return [
      {
        message: `${CONNECTION_REFUSALS.managedClientUnavailable}: a managed OAuth client signs people in; the client credentials grant uses the Connection's own client`,
        path: ["settings", "oauth", "managedClient"]
      }
    ];
  }
  if (authScheme === CONNECTION_AUTH_SCHEME_OAUTH && endpoints?.authorizationUrl === undefined) {
    return [
      {
        message: "A sign-in needs 'settings.oauth.authorizationUrl', where the person signs in",
        path: ["settings", "oauth", "authorizationUrl"]
      }
    ];
  }
  return [];
}

export function findConnectorTypeIssues(
  registry: ConnectorTypeRegistry,
  connection: Pick<
    ConnectionConfig,
    "connectorType" | "settings" | "authScheme" | "credentialMode" | "operations"
  >
): AssetValidationIssue[] {
  const type = registry.get(connection.connectorType);
  if (!type) {
    return [
      {
        message: `${CONNECTION_REFUSALS.connectorTypeUnknown}: this instance has no connector type '${connection.connectorType}'`,
        path: ["connectorType"]
      }
    ];
  }
  const issues: AssetValidationIssue[] = [];
  const settings = type.settingsSchema.safeParse(connection.settings);
  if (!settings.success) {
    for (const issue of settings.error.issues) {
      issues.push({ message: issue.message, path: ["settings", ...(issue.path ?? [])] });
    }
  }
  if (!type.authSchemes.includes(connection.authScheme)) {
    issues.push({
      message: `Connector type '${type.type}' offers the auth schemes: ${type.authSchemes.join(", ")}`,
      path: ["authScheme"]
    });
  } else if (settings.success && type.oauthEndpoints) {
    issues.push(...oauthSchemeIssues(type.oauthEndpoints(settings.data), connection.authScheme));
  }
  if (
    connection.credentialMode === "user" &&
    connection.authScheme === "oauth" &&
    type.personalSignIn !== true
  ) {
    issues.push({
      message: `personal_oauth_required: connector type '${type.type}' takes no personal sign-in`,
      path: ["credentialMode"]
    });
  }
  if (type.privateResults) {
    // Its results reach one person's own chat and nothing else: no App, Workflow or client.
    connection.operations.forEach((operation, index) => {
      const refused = operation.exposure.find((exposure) => exposure !== PRIVATE_RESULTS_EXPOSURE);
      if (refused === undefined) return;
      issues.push({
        message: `Connector type '${type.type}' answers what only its caller may read, so an operation accepts only the exposure '${PRIVATE_RESULTS_EXPOSURE}', not '${refused}'`,
        path: ["operations", index, "exposure"]
      });
    });
  }
  if (settings.success && type.operationRefusal) {
    const accepted = settings.data;
    connection.operations.forEach((operation, index) => {
      const message = type.operationRefusal?.(operation.name, accepted, connection.credentialMode);
      if (message !== undefined) issues.push({ message, path: ["operations", index, "name"] });
    });
  }
  return [...issues, ...declarationIssues(type, connection.operations)];
}
