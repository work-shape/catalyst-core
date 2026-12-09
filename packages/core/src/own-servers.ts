import { AppError } from "./errors";
import { isPersonInOwnSession, type AuthenticatedIdentity } from "./identity";
import type { AccessResource } from "./permissions";

// A person's own MCP server (PMCP, connections-and-secrets.md): a Connection of type `mcp` in
// the credential mode `user` with `ownerOnly`, which only the person who added it reads, uses,
// changes and deletes. An instance admin reads it, switches it off and deletes it, and nothing
// more. What a self-added server needs beyond a personal connection is decided here. A person's
// own mailbox (MBX-P) is added the same way: type `imap`, auth scheme `password`.

/** Why a self-added server, or the add of one, is refused. */
export const OWN_SERVER_REFUSALS = {
  /** The operator's switch `modules.connections.ownServers.enabled` is off. */
  off: "own_servers_off",
  /** The person holds `modules.connections.ownServers.perPerson` self-added servers. */
  limit: "own_servers_limit",
  /** A write would change `ownerOnly`, which the self-add create fixes. */
  ownerOnlyFixed: "owner_only_fixed",
  /** The right is the owner's alone, and the caller is somebody else. */
  notOwner: "not_owner",
  /** A proposal names an own-server catalogue entry the instance does not offer (PMCP-CAT). */
  entryUnknown: "own_server_entry_unknown",
  /**
   * A person without `connection.write` on the instance names a mail server for their own
   * mailbox that the operator did not name, or moves a mailbox they added to another server.
   */
  mailboxServerFixed: "own_mailbox_server_fixed"
} as const;

/**
 * `modules.connections.ownServers` where release config leaves a value out. On since the
 * interface that adds one (PMCP-5): an operator whose contract forbids it turns it off.
 */
export const DEFAULT_OWN_SERVERS = Object.freeze({
  enabled: true,
  perPerson: 25,
  publicHttps: true
});

/** The operator's settings of self-added servers, as the platform reads them. */
export interface OwnServersSettings {
  enabled: boolean;
  perPerson: number;
  publicHttps: boolean;
}

/**
 * The owner of a Connection only its owner uses, read from its definition, or nothing for any
 * other Connection. A definition that says `ownerOnly` and names no owner has an owner nobody
 * is, so it is nobody's.
 */
export function ownerOnlyOwnerOf(config: unknown): string | undefined {
  if (typeof config !== "object" || config === null) return undefined;
  if (Reflect.get(config, "ownerOnly") !== true) return undefined;
  const owner: unknown = Reflect.get(config, "ownerPrincipalId");
  return typeof owner === "string" && owner !== "" ? owner : "";
}

/** The owner-bound part of a right decided on the asset with this definition. */
export function ownerOnlyResource(config: unknown): Pick<AccessResource, "ownerOnly"> {
  const ownerId = ownerOnlyOwnerOf(config);
  return ownerId === undefined ? {} : { ownerOnly: { ownerId } };
}

/** Whether the actor is the person who owns the self-added server. */
export function isOwnServerOwner(
  actor: Pick<AuthenticatedIdentity, "id"> | { id: string } | undefined,
  config: unknown
): boolean {
  const owner = ownerOnlyOwnerOf(config);
  return owner !== undefined && owner !== "" && actor !== undefined && actor.id === owner;
}

/**
 * The Connector types a person adds for themselves (`ownerOnly`) and the auth schemes each
 * takes in the credential mode `user`: an MCP server signs in or takes the person's token
 * (PMCP), a mailbox takes the person's password (MBX-P). The password, like the token, is on
 * the owner's binding, never the Connection's.
 */
export const SELF_ADDED_CONNECTOR_TYPES: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    mcp: Object.freeze(["oauth", "bearer", "header"]),
    imap: Object.freeze(["password"])
  });

/** Whether a Connection of this type and auth scheme may be added by a person for themselves. */
export function isSelfAddable(connectorType: string, authScheme: string): boolean {
  return SELF_ADDED_CONNECTOR_TYPES[connectorType]?.includes(authScheme) === true;
}

/** The Connector type of a person's own mailbox (MBX-P): the one self-added type that is mail. */
export const OWN_MAILBOX_CONNECTOR_TYPE = "imap";

/** How many patterns `modules.connections.ownMailboxes.hosts` holds at most. */
export const OWN_MAILBOX_HOSTS_MAX = 50;

/** One pattern of `modules.connections.ownMailboxes.hosts`, as read. */
export type OwnMailboxHostPattern =
  | { host: string; port: number }
  | { /** The domain whose direct subdomains match: `*.domain`. */ domain: string; port: number };

const MAIL_HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
/** Plain IMAP: never a port of an own mailbox (MBX). */
const PLAIN_IMAP_PORT = 143;

/**
 * Reads one pattern of `modules.connections.ownMailboxes.hosts` (MBX-P): `host:port` or
 * `*.domain:port`, lower case, the port required and never 143. `*` is one whole label at the
 * left and nothing else, and the domain after it holds at least two labels. A string is the
 * sentence why it is refused.
 */
export function readOwnMailboxHostPattern(pattern: string): OwnMailboxHostPattern | string {
  const colon = pattern.lastIndexOf(":");
  if (colon <= 0) return "is host:port or *.domain:port, with the port";
  const name = pattern.slice(0, colon);
  const portText = pattern.slice(colon + 1);
  if (!/^[1-9]\d{0,4}$/u.test(portText) || Number(portText) > 65_535) {
    return "names no port from 1 to 65535";
  }
  const port = Number(portText);
  if (port === PLAIN_IMAP_PORT)
    return "names port 143, plain IMAP. A mailbox is read over implicit TLS";
  const wildcard = name.startsWith("*.");
  const rest = wildcard ? name.slice(2) : name;
  if (rest.length > 253) return "names a host longer than 253 characters";
  const labels = rest.split(".");
  if (!labels.every((label) => MAIL_HOST_LABEL.test(label))) {
    return "names a host that is not lower-case labels of letters, digits and hyphens; '*' stands only as the whole first label";
  }
  if (wildcard && labels.length < 2) {
    return "puts '*' before a domain of one label. The domain after '*.' holds at least two labels";
  }
  return wildcard ? { domain: rest, port } : { host: rest, port };
}

/**
 * Whether a target's host and port match a pattern: the host itself, or for `*.domain` one
 * label more and no more (`a.domain`, never `domain` or `a.b.domain`). The host is normalized.
 */
export function matchesOwnMailboxHost(
  pattern: OwnMailboxHostPattern,
  target: { host: string; port: number }
): boolean {
  if (pattern.port !== target.port) return false;
  if ("host" in pattern) return pattern.host === target.host;
  const suffix = `.${pattern.domain}`;
  if (!target.host.endsWith(suffix)) return false;
  const label = target.host.slice(0, -suffix.length);
  return MAIL_HOST_LABEL.test(label);
}

/** The port of a named mail server left out: IMAP over implicit TLS. */
export const OWN_MAILBOX_DEFAULT_PORT = 993;

/** How many named mail servers `modules.connections.ownMailboxes.servers` holds at most. */
export const OWN_MAILBOX_SERVERS_MAX = 20;

/**
 * A mail server the operator named for people's own mailboxes
 * (`modules.connections.ownMailboxes.servers`): a person adding a mailbox on it types only
 * their user name and password. It is admitted as egress for own mailboxes as an exact
 * `host:port` pattern would be.
 */
export interface OwnMailboxServer {
  /** Stable, lower case: what `connect_mine` and the add dialog name it by. */
  id: string;
  /** What people see, such as "Firmenpostfach". */
  label: string;
  host: string;
  port: number;
  /** The domain of the user names on it, such as `example.com`. */
  usernameHint?: string;
}

/**
 * The user name a person's add starts with on a named server: their e-mail address where its
 * domain is the server's `usernameHint`, or always where the server names none.
 */
export function ownMailboxUsernameFor(
  server: Pick<OwnMailboxServer, "usernameHint">,
  email: string | undefined
): string | undefined {
  const address = email?.trim();
  if (address === undefined || !address.includes("@")) return undefined;
  if (server.usernameHint === undefined) return address;
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  return domain === server.usernameHint.toLowerCase() ? address : undefined;
}

/**
 * The mail server the definition of a mailbox names: its host in lower case and its port, 993
 * where it names none. Nothing for a definition of another type or without a host.
 */
export function ownMailboxTargetOf(config: unknown): { host: string; port: number } | undefined {
  if (typeof config !== "object" || config === null) return undefined;
  if (Reflect.get(config, "connectorType") !== OWN_MAILBOX_CONNECTOR_TYPE) return undefined;
  const settings: unknown = Reflect.get(config, "settings");
  if (typeof settings !== "object" || settings === null) return undefined;
  const host: unknown = Reflect.get(settings, "host");
  const port: unknown = Reflect.get(settings, "port");
  if (typeof host !== "string") return undefined;
  return {
    host: host.trim().toLowerCase(),
    port: typeof port === "number" ? port : OWN_MAILBOX_DEFAULT_PORT
  };
}

/**
 * Whether a write of a person's own mailbox names a mail server its writer may not choose
 * (MBX-P-SRV): whoever does not hold `connection.write` on the instance adds a mailbox only on
 * a server the operator named, and never moves one they added to another host or port. User
 * name, title and tools stay theirs to change.
 */
export function namesOwnMailboxServerFreely(input: {
  /** The stored definition, `undefined` for a create. */
  current: unknown;
  next: unknown;
  servers: readonly Pick<OwnMailboxServer, "host" | "port">[];
}): boolean {
  const next = ownMailboxTargetOf(input.next);
  if (next === undefined) return false;
  const same = (server: { host: string; port: number }) =>
    server.host === next.host && server.port === next.port;
  if (input.current === undefined) return !input.servers.some(same);
  const current = ownMailboxTargetOf(input.current);
  return current !== undefined && !same(current);
}

export function ownMailboxServerFixedError(): AppError {
  return new AppError(
    "FORBIDDEN",
    `${OWN_SERVER_REFUSALS.mailboxServerFixed}: an admin sets the mail server of a person's own mailbox. Add the mailbox on a server the instance names, with your own user name and password`,
    { reason: OWN_SERVER_REFUSALS.mailboxServerFixed },
    { exposeMessage: true }
  );
}

/** Whether people's own servers are on: the operator's switch, or the release default. */
export function ownServersOn(settings: Pick<OwnServersSettings, "enabled"> | undefined): boolean {
  return settings?.enabled ?? DEFAULT_OWN_SERVERS.enabled;
}

/**
 * Refuses with `own_servers_off` what would contact a person's own server, a call, a test, a
 * discovery or a sign-in, while the operator's switch is off. Any other Connection passes.
 */
export function requireOwnServersOn(
  config: unknown,
  settings: Pick<OwnServersSettings, "enabled"> | undefined
): void {
  if (ownerOnlyOwnerOf(config) !== undefined && !ownServersOn(settings)) {
    throw ownServersOffError();
  }
}

/**
 * Whether the actor is a person signed in to the instance in a first-party session: no key, no
 * CLI, no Service Principal, no embedding host's session and no one acting for another.
 */
export function isFirstPartyPerson(actor: AuthenticatedIdentity | undefined): boolean {
  return (
    actor !== undefined &&
    isPersonInOwnSession(actor) &&
    actor.authenticationMethod === "session-cookie"
  );
}

export function ownServersOffError(): AppError {
  return new AppError(
    "FORBIDDEN",
    `${OWN_SERVER_REFUSALS.off}: this instance does not let people add their own MCP servers`,
    { reason: OWN_SERVER_REFUSALS.off },
    { exposeMessage: true }
  );
}

export function ownServersLimitError(perPerson: number): AppError {
  return new AppError(
    "CONFLICT",
    `${OWN_SERVER_REFUSALS.limit}: a person adds at most ${perPerson} own MCP servers on this instance. Remove one first`,
    { reason: OWN_SERVER_REFUSALS.limit, limit: perPerson },
    { exposeMessage: true }
  );
}

export function ownerOnlyFixedError(): AppError {
  return new AppError(
    "CONFLICT",
    `${OWN_SERVER_REFUSALS.ownerOnlyFixed}: whether only its owner uses a Connection is fixed when it is added`,
    { reason: OWN_SERVER_REFUSALS.ownerOnlyFixed },
    { exposeMessage: true }
  );
}

/** A refusal of what is the owner's alone on a person's own server. */
export function notOwnerError(what: string): AppError {
  return new AppError(
    "FORBIDDEN",
    `${OWN_SERVER_REFUSALS.notOwner}: only the person who added this Connection for themselves ${what}`,
    { reason: OWN_SERVER_REFUSALS.notOwner },
    { exposeMessage: true }
  );
}
