import {
  BOX_PACKAGE_MIRROR_ENV,
  BOX_PACKAGE_MIRROR_KINDS,
  boxEgressRuleMatches,
  boxEgressRuleText,
  parseBoxEgressRule,
  parseBoxPackageMirror,
  type BoxPackageMirrorKind
} from "./box-egress";
import { AppError } from "./errors";
import type { BoxEgressRule, BoxNetwork } from "./box-provider";
import type { ClientInstanceId } from "./ids";
import type { ISODateString } from "./time";

// Execution profiles (agent-workspace.md, Execution profiles): what an admin controls about a
// box. The release ships `standard` (no network); an instance admin adds others, which hold
// the release's image by key, limits at or under the release's, and network `none` or an
// allowlist. A profile holds no secret: a mirror's address never carries a user or password.

/** The profile the release ships, and the one an agent step without `profile:` runs in. */
export const STANDARD_EXECUTION_PROFILE = "standard";

/** The image of a box by key; the release maps a key to its image. */
export const DEFAULT_EXECUTION_PROFILE_IMAGE = "runner";

/** The runner image with Chromium and Playwright for Python and Node (AW-6). */
export const AGENT_WORKSPACE_PROFILE_IMAGE = "agent-workspace";

/** The keys of the images every release ships for boxes. */
export const EXECUTION_PROFILE_IMAGES = [
  DEFAULT_EXECUTION_PROFILE_IMAGE,
  AGENT_WORKSPACE_PROFILE_IMAGE
] as const;

/** A profile's own limits. A limit left out is the release's. None may exceed the release's. */
export interface ExecutionProfileLimits {
  cpu?: number;
  memoryBytes?: number;
  pids?: number;
  diskBytes?: number;
  commandTimeoutSeconds?: number;
  lifetimeSeconds?: number;
  idleTimeoutSeconds?: number;
}

export const EXECUTION_PROFILE_LIMIT_KEYS = [
  "cpu",
  "memoryBytes",
  "pids",
  "diskBytes",
  "commandTimeoutSeconds",
  "lifetimeSeconds",
  "idleTimeoutSeconds"
] as const satisfies readonly (keyof ExecutionProfileLimits)[];

/** What an admin writes of a profile. */
export interface ExecutionProfileDefinition {
  description?: string;
  /** A key of the release's images: `runner` or `agent-workspace`. */
  image: string;
  limits: ExecutionProfileLimits;
  /** `allowlist` holds the rules an admin wrote, without the mirrors' hosts. */
  network: BoxNetwork;
  /** Registry mirrors by kind, each an `https` address. */
  packages: Partial<Record<BoxPackageMirrorKind, string>>;
}

export interface ExecutionProfile extends ExecutionProfileDefinition {
  name: string;
  /** `standard`, which the release ships and no admin changes or deletes. */
  fromRelease: boolean;
  /** Counts the profile's changes: a box's template revision, a warm pool's key. */
  revision: number;
  updatedAt?: ISODateString;
  updatedBy?: string;
}

/** The profiles an instance's admins added. `standard` is the release's and never stored. */
export interface ExecutionProfilesStore {
  listExecutionProfiles(input: { clientInstanceId: ClientInstanceId }): Promise<ExecutionProfile[]>;
  getExecutionProfile(input: {
    clientInstanceId: ClientInstanceId;
    name: string;
  }): Promise<ExecutionProfile | undefined>;
  /** Writes the profile, its revision one above the last. Answers it and what it replaced. */
  putExecutionProfile(input: {
    clientInstanceId: ClientInstanceId;
    name: string;
    definition: ExecutionProfileDefinition;
    updatedBy: string;
    now: ISODateString;
  }): Promise<{ profile: ExecutionProfile; previous?: ExecutionProfile }>;
  /** Removes the profile. Answers what was removed, or nothing where there was none. */
  deleteExecutionProfile(input: {
    clientInstanceId: ClientInstanceId;
    name: string;
  }): Promise<ExecutionProfile | undefined>;
  /**
   * Pins the network of each profile a Workflow revision's agent steps name, as it was when
   * the revision was published, in the publish's transaction. A later edit of a profile never
   * widens what that publish allowed.
   */
  pinExecutionProfiles(input: {
    clientInstanceId: ClientInstanceId;
    revisionId: string;
    pins: readonly { profile: string; network: BoxNetwork }[];
    now: ISODateString;
  }): Promise<void>;
  /** The network the publish of a revision pinned for a profile, or nothing where it pinned none. */
  getExecutionProfilePin(input: {
    clientInstanceId: ClientInstanceId;
    revisionId: string;
    profile: string;
  }): Promise<BoxNetwork | undefined>;
}

/**
 * Whether a profile's network as it is now reaches beyond what a publish pinned: network where
 * the pin had none, or a rule the pin does not cover. An exact host is covered by the same rule
 * or a wildcard over it; a wildcard only by the same wildcard. Narrower is never wider.
 */
export function boxNetworkWiderThan(live: BoxNetwork, pinned: BoxNetwork): boolean {
  if (live.mode === "none") return false;
  if (pinned.mode === "none") return true;
  return live.allow.some(
    (rule) =>
      !pinned.allow.some((pin) =>
        rule.host.startsWith("*.")
          ? pin.host === rule.host && pin.port === rule.port
          : boxEgressRuleMatches(pin, rule.host, rule.port)
      )
  );
}

/**
 * Every rule a box of the profile runs with: the admin's and one per mirror, each once. Network
 * `none` where there is none.
 */
export function executionProfileNetwork(definition: ExecutionProfileDefinition): BoxNetwork {
  if (definition.network.mode === "none") return { mode: "none" };
  const rules = new Map<string, BoxEgressRule>();
  for (const rule of definition.network.allow) rules.set(boxEgressRuleText(rule), rule);
  for (const kind of BOX_PACKAGE_MIRROR_KINDS) {
    const address = definition.packages[kind];
    if (address === undefined) continue;
    const mirror = parseBoxPackageMirror(address);
    if ("rule" in mirror) rules.set(boxEgressRuleText(mirror.rule), mirror.rule);
  }
  return { mode: "allowlist", allow: [...rules.values()] };
}

/** The hosts a box of the profile reaches, `host:port` each, for the audit and a question. */
export function executionProfileHosts(definition: ExecutionProfileDefinition): string[] {
  const network = executionProfileNetwork(definition);
  return network.mode === "none" ? [] : network.allow.map(boxEgressRuleText);
}

/** The variables that point the box's package tools at the profile's mirrors. */
export function executionProfileEnv(
  definition: ExecutionProfileDefinition
): Record<string, string> {
  return Object.fromEntries(
    BOX_PACKAGE_MIRROR_KINDS.flatMap((kind) => {
      const address = definition.packages[kind];
      const mirror = address === undefined ? undefined : parseBoxPackageMirror(address);
      return mirror && "url" in mirror ? [[BOX_PACKAGE_MIRROR_ENV[kind], mirror.url]] : [];
    })
  );
}

/** The most a profile's limit may be: the release's `standard` within this instance. */
export type ExecutionProfileCeilings = Required<ExecutionProfileLimits>;

/** What the release decides about the profiles of one instance. */
export interface ExecutionProfileRelease {
  /** The keys of the release's images a box may run. */
  images: readonly string[];
  ceilings: ExecutionProfileCeilings;
  /**
   * Ceilings of an image above the release's own, by its key: Chromium in `agent-workspace`
   * runs some two hundred threads, more processes than `runner` allows.
   */
  imageCeilings?: Readonly<Record<string, Partial<ExecutionProfileCeilings>>>;
  /** The revision of `standard`, which changes with the release. */
  standardRevision: number;
  /**
   * Why no profile of this instance may have network, where none may: an instance that holds
   * production data and runs its boxes on its own host.
   */
  networkRefusal?: "separate_host_required";
  /** Boxes with network run without the sandboxed runtime: a development machine's setting. */
  networkWithoutSandboxedRuntime?: boolean;
}

/** The most each limit of a profile of this image may be. */
export function executionProfileCeilings(
  release: Pick<ExecutionProfileRelease, "ceilings" | "imageCeilings">,
  image: string
): ExecutionProfileCeilings {
  return { ...release.ceilings, ...release.imageCeilings?.[image] };
}

/** `standard` as the release ships it within this instance. */
export function standardExecutionProfile(release: ExecutionProfileRelease): ExecutionProfile {
  return {
    name: STANDARD_EXECUTION_PROFILE,
    fromRelease: true,
    revision: release.standardRevision,
    image: DEFAULT_EXECUTION_PROFILE_IMAGE,
    limits: { ...release.ceilings },
    network: { mode: "none" },
    packages: {}
  };
}

function refused(message: string, details: Record<string, string | number>): AppError {
  return new AppError("VALIDATION_FAILED", message, details);
}

/**
 * A profile as an admin wrote it, checked against the release: an image of its list, limits at
 * or under its own, rules of host names and ports, mirrors that are `https` addresses without a
 * credential. Answers the definition as it is stored; refuses with a `reason` otherwise.
 */
export function checkExecutionProfileDefinition(
  name: string,
  input: ExecutionProfileDefinition,
  release: ExecutionProfileRelease
): ExecutionProfileDefinition {
  if (name === STANDARD_EXECUTION_PROFILE)
    throw refused("'standard' is the release's profile and is not changed or removed.", {
      reason: "release_profile"
    });
  if (!release.images.includes(input.image))
    throw refused(
      `The image '${input.image}' is not one of this release: ${release.images.join(", ")}.`,
      { reason: "image_not_in_release", image: input.image }
    );
  const ceilings = executionProfileCeilings(release, input.image);
  const limits: ExecutionProfileLimits = {};
  for (const key of EXECUTION_PROFILE_LIMIT_KEYS) {
    const value = input.limits[key];
    if (value === undefined) continue;
    if (!(value > 0) || value > ceilings[key])
      throw refused(
        `The limit '${key}' may be at most ${String(ceilings[key])}, the release's for this instance.`,
        { reason: "above_ceiling", limit: key, ceiling: ceilings[key] }
      );
    limits[key] = value;
  }
  const packages: Partial<Record<BoxPackageMirrorKind, string>> = {};
  for (const kind of BOX_PACKAGE_MIRROR_KINDS) {
    const address = input.packages[kind];
    if (address === undefined) continue;
    const mirror = parseBoxPackageMirror(address);
    if ("issue" in mirror)
      throw refused(
        `The ${kind} mirror must be an https address of a host name, without a user, password or query.`,
        { reason: `mirror_${mirror.issue}`, mirror: kind }
      );
    packages[kind] = mirror.url;
  }
  let network: BoxNetwork = { mode: "none" };
  if (input.network.mode === "allowlist") {
    const allow: BoxEgressRule[] = [];
    for (const written of input.network.allow) {
      const parsed = parseBoxEgressRule(written);
      if ("issue" in parsed)
        throw refused(
          `'${written.host}' is no rule: a rule is a host name, or one leading '*.' label under a name, and a port. Never an address or a range.`,
          { reason: parsed.issue, host: written.host.slice(0, 256) }
        );
      allow.push(parsed.rule);
    }
    network = { mode: "allowlist", allow };
  } else if (Object.keys(packages).length > 0) {
    throw refused("A package mirror is a host a box reaches: set the network to 'allowlist'.", {
      reason: "mirror_needs_network"
    });
  }
  const definition: ExecutionProfileDefinition = {
    ...(input.description === undefined ? {} : { description: input.description }),
    image: input.image,
    limits,
    network,
    packages
  };
  const reached = executionProfileNetwork(definition);
  if (reached.mode === "allowlist") {
    if (reached.allow.length === 0)
      throw refused("An allowlist names at least one host or a package mirror.", {
        reason: "allowlist_empty"
      });
    if (release.networkRefusal)
      throw refused(
        "This instance holds production data: boxes with network run only on a separate sandbox host, 'infrastructure.sandbox.endpoint'.",
        { reason: release.networkRefusal }
      );
  }
  return definition;
}
