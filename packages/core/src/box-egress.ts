import type { BoxEgressRule } from "./box-provider";

// What a box with network may reach (agent-workspace.md, Execution profiles and The egress
// proxy): rules of a host name and a port, read here once for the profile an admin writes and
// for the CONNECT a box sends. A host is a name: never an address, never a range. A rule's host
// is an exact name or one leading `*.` label, which stands for exactly one label, as in a TLS
// certificate. Anything this grammar does not know is refused, never repaired.

/** The port of a rule that names none. */
export const BOX_EGRESS_DEFAULT_PORT = 443;

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
/** An IPv6 address, or what a resolver reads as an IPv4 one: decimal, octal or hex parts. */
const ADDRESS = /:|^(?:0x[0-9a-f]*|\d+)(?:\.(?:0x[0-9a-f]*|\d+)){0,3}\.?$/iu;
/** The last label starts with a letter: `0x7f.1` and `2130706433` are addresses to a resolver. */
const TOP_LABEL = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

/**
 * The host name in the one form it is compared in, lower case, or nothing where it is not a
 * name of at least two labels: an IPv4 or IPv6 address, a range, a name with a trailing dot,
 * an underscore or a numeric last label is no name here.
 */
export function boxEgressHostName(host: string): string | undefined {
  const name = host.toLowerCase();
  // An address fails the last label's rule, or the label rule for the colons of IPv6.
  if (name.length === 0 || name.length > 253) return undefined;
  const labels = name.split(".");
  const last = labels.at(-1) ?? "";
  if (labels.length < 2 || !TOP_LABEL.test(last)) return undefined;
  return labels.every((label) => LABEL.test(label)) ? name : undefined;
}

/** Why a rule of a profile is refused, as the refusal's `reason`. */
export type BoxEgressRuleIssue = "host_is_address" | "host_is_range" | "host_not_a_name" | "port";

/**
 * A rule as an admin writes it, read: the host lower case, the port 443 where it names none.
 * A wildcard covers one label under a name of at least two labels, so `*.com` is refused.
 */
export function parseBoxEgressRule(input: {
  host: string;
  port?: number;
}): { rule: BoxEgressRule } | { issue: BoxEgressRuleIssue } {
  const port = input.port ?? BOX_EGRESS_DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return { issue: "port" };
  const raw = input.host.trim();
  if (raw.includes("/")) return { issue: "host_is_range" };
  if (ADDRESS.test(raw.replace(/^\[|\]$/gu, ""))) return { issue: "host_is_address" };
  const wildcard = raw.startsWith("*.");
  const name = boxEgressHostName(wildcard ? raw.slice(2) : raw);
  if (!name) return { issue: "host_not_a_name" };
  return { rule: { host: wildcard ? `*.${name}` : name, port } };
}

/** Whether a rule admits a host name (as `boxEgressHostName` gives it) and a port. */
export function boxEgressRuleMatches(rule: BoxEgressRule, host: string, port: number): boolean {
  if (rule.port !== port) return false;
  if (!rule.host.startsWith("*.")) return rule.host === host;
  const suffix = rule.host.slice(1);
  if (!host.endsWith(suffix)) return false;
  const label = host.slice(0, -suffix.length);
  return label.length > 0 && !label.includes(".");
}

/** A rule as one word: `host:port`, the form of the sidecar's arguments and of the audit. */
export function boxEgressRuleText(rule: BoxEgressRule): string {
  return `${rule.host}:${String(rule.port)}`;
}

/**
 * The package registries a profile names, each with the variable that points the box's tool at
 * it. A mirror is a host on the allowlist: the platform runs none.
 */
export const BOX_PACKAGE_MIRROR_ENV = {
  pypi: "PIP_INDEX_URL",
  npm: "npm_config_registry"
} as const;

export type BoxPackageMirrorKind = keyof typeof BOX_PACKAGE_MIRROR_ENV;

export const BOX_PACKAGE_MIRROR_KINDS: readonly BoxPackageMirrorKind[] = ["pypi", "npm"];

/** Why a mirror's address is refused. */
export type BoxPackageMirrorIssue =
  "not_https" | "credentials" | "query" | "host_not_a_name" | "not_a_url";

/**
 * A mirror's address read: `https` only, never a user or a password (no credential ever enters
 * a box), its host a name. Answers the address as the box's tool reads it and the rule that
 * lets the box reach it.
 */
export function parseBoxPackageMirror(
  address: string
): { url: string; rule: BoxEgressRule } | { issue: BoxPackageMirrorIssue } {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { issue: "not_a_url" };
  }
  if (url.protocol !== "https:") return { issue: "not_https" };
  if (url.username !== "" || url.password !== "") return { issue: "credentials" };
  // The address is shown and stored as configuration: a token belongs in no part of it.
  if (url.search !== "" || address.includes("?")) return { issue: "query" };
  if (url.hash !== "") return { issue: "not_a_url" };
  const host = boxEgressHostName(url.hostname);
  if (!host) return { issue: "host_not_a_name" };
  const port = url.port === "" ? BOX_EGRESS_DEFAULT_PORT : Number(url.port);
  return { url: url.href, rule: { host, port } };
}

/**
 * Whether a Docker endpoint is this machine's own engine: a unix socket, `localhost` or a
 * loopback address. Such an endpoint is no separate sandbox host, whatever its scheme.
 */
export function sandboxEndpointIsLocal(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return true;
  }
  if (url.protocol === "unix:" || url.protocol === "npipe:" || url.hostname === "") return true;
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
    .replace(/\.$/u, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host === "::" ||
    /^127(?:\.\d{1,3}){3}$/u.test(host) ||
    /^::ffff:(?:127\.|7f[0-9a-f]{2}:)/u.test(host)
  );
}
