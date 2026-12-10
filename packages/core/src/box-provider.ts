import type { Brand } from "./ids";

// A box (agent-workspace.md, The box and its provider): one long-lived sandbox that one owner
// uses for a bounded time. Its file system stays between commands; its processes do not
// outlive the command that started them. The interface is written in the terms of a
// Kubernetes agent sandbox (`Sandbox`, `SandboxTemplate`, warm pools), so a second provider maps
// verb for verb. Nothing here names Docker: the provider decides how it enforces a spec.

/** The id of a row of `runtime_units`, and of the box a provider runs for it. */
export type RuntimeUnitId = Brand<string, "RuntimeUnitId">;

function isRuntimeUnitId(value: string): value is RuntimeUnitId {
  return value.length > 0;
}

export function asRuntimeUnitId(value: string): RuntimeUnitId {
  if (!isRuntimeUnitId(value)) throw new Error("A runtime unit id is never empty.");
  return value;
}

/** Where a box with network may connect, through its egress proxy (`box-egress.ts`). */
export interface BoxEgressRule {
  /** An exact name, or one leading `*.` label. Never an address. */
  host: string;
  port: number;
}

export type BoxNetwork = { mode: "none" } | { mode: "allowlist"; allow: readonly BoxEgressRule[] };

/** `sandboxed` is a stronger runtime than the engine's default, such as gVisor. */
export type BoxIsolation = "standard" | "sandboxed";

export interface BoxSpec {
  /** The runtime unit's id: the provider's name and labels of the box derive from it. */
  unitId: RuntimeUnitId;
  instanceId: string;
  /** What is fixed before a box is claimed: a template, and a warm pool's key. */
  template: { profile: string; revision: number };
  /** An image of the release's list, pinned by digest where the release pins it. */
  image: string;
  /** The hard end the provider enforces itself, a backstop when the sweep is down. */
  expiresAt: string;
  resources: { cpu: number; memoryBytes: number; pids: number; diskBytes: number };
  /** Intent only: each provider decides how it enforces it. */
  network: BoxNetwork;
  isolation: BoxIsolation;
}

/**
 * One command in a box. `env` passes only the keys of `BOX_COMMAND_ENV_KEYS`: no secret, no
 * platform token and no value of a Connection is ever a member of a command or a spec.
 */
export interface BoxCommand {
  argv: readonly string[];
  /** An absolute path in the box. */
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  /** The most bytes kept of each of the two output streams. */
  outputCapBytes: number;
}

export interface BoxCommandResult {
  /** Null where the command did not end by itself: its time was over. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  /** The kernel ended a process of the command for the box's memory. */
  outOfMemory: boolean;
  /** The command asked for a process beyond the box's process limit. */
  outOfProcesses: boolean;
  /** A file system of the box the command writes to was full when it ended. */
  outOfDisk: boolean;
  durationMs: number;
  /**
   * The tunnels the box's egress proxy refused during the command, host and port only: never a
   * path, a header or a byte of what was sent. Empty for a box without network.
   */
  egressRefusals: readonly BoxEgressRefusal[];
}

/** A connection out of a box that its egress proxy refused. */
export interface BoxEgressRefusal {
  /** The host the box asked for, where it was a name; empty where it was none. */
  host: string;
  port: number;
}

/** Opaque above the provider: only the provider reads `providerRef`. */
export interface BoxRef {
  unitId: RuntimeUnitId;
  providerRef: string;
}

export type BoxStatus = "starting" | "ready" | "stopped" | "gone" | "failed";

export interface BoxProviderCapabilities {
  /** The provider can run a box `sandboxed`. A box with network needs it. */
  sandboxedRuntime: boolean;
  /** Boxes run on another host than the instance. */
  separateHost: boolean;
  /** The engine keeps outside names from an internal network (CVE-2024-29018 fixed). */
  internalDnsSafe: boolean;
  /** The provider holds a box to `resources.diskBytes`. */
  diskQuota: boolean;
}

/** A file into a box: a path relative to its area, never absolute and never with `..`. */
export interface BoxFileIn {
  path: string;
  bytes: Uint8Array;
  /** Whether the file may be executed. */
  executable?: boolean;
}

export interface BoxFileOut {
  path: string;
  bytes: Uint8Array;
}

/**
 * Where `putFiles` writes: `workspace` is the box user's, `skills` is the provider's,
 * read-only to the box user.
 */
export type BoxFileArea = "workspace" | "skills";

export interface BoxProvider {
  /** `docker`, later `kubernetes`. */
  readonly name: string;
  capabilities(): Promise<BoxProviderCapabilities>;
  /** Idempotent on `spec.unitId`: starts the box or returns the running one. */
  ensure(spec: BoxSpec): Promise<BoxRef>;
  /**
   * Runs one command to its end, bounded by `timeoutMs`; aborting `signal` ends it early.
   * Afterwards, however it ended, every process of the box user but the box's idle process is
   * ended. One command at a time.
   */
  exec(
    ref: BoxRef,
    command: BoxCommand,
    options?: {
      signal?: AbortSignal;
      /**
       * Whether the box is still this command's. Asked before the processes are ended after the
       * command: where it is not, they are left to the command that holds it, and the exec fails
       * as `box_superseded`.
       */
      stillHeld?: () => Promise<boolean>;
    }
  ): Promise<BoxCommandResult>;
  putFiles(
    ref: BoxRef,
    files: AsyncIterable<BoxFileIn> | Iterable<BoxFileIn>,
    options?: { area: BoxFileArea }
  ): Promise<void>;
  /** Removes files of the workspace area. A path that is not there is no error. */
  removeFiles(ref: BoxRef, paths: readonly string[]): Promise<void>;
  /**
   * The regular files of the workspace area among `paths`. A path that is not one, or that
   * cannot be read, is left out. Files of more than `maxBytes` in all fail the read.
   */
  getFiles(
    ref: BoxRef,
    paths: readonly string[],
    limits: { maxBytes: number }
  ): AsyncIterable<BoxFileOut>;
  status(ref: BoxRef): Promise<BoxStatus>;
  /** Ends the box's processes and keeps what it holds on a volume. */
  stop(ref: BoxRef): Promise<void>;
  /** Removes everything the provider created for the box. Idempotent. */
  discard(ref: BoxRef): Promise<void>;
  /** The boxes the provider holds for an instance, running or not: the sweep's truth. */
  list(selector: { instanceId: string }): Promise<readonly BoxRef[]>;
}

/** The keys a box command's environment may hold. A provider refuses any other. */
export const BOX_COMMAND_ENV_KEYS: ReadonlySet<string> = new Set([
  "HOME",
  "PATH",
  "TMPDIR",
  "WORKSPACE_DIR",
  "CATALYST_MAX_WORKSPACE_BYTES",
  // A profile's package mirrors (`BOX_PACKAGE_MIRROR_ENV`): addresses, never a credential.
  "PIP_INDEX_URL",
  "npm_config_registry"
]);

/** Refuses a command whose environment holds a key outside `BOX_COMMAND_ENV_KEYS`. */
export function assertBoxCommandEnv(env: Record<string, string>): void {
  const refused = Object.keys(env).filter((key) => !BOX_COMMAND_ENV_KEYS.has(key));
  if (refused.length > 0)
    throw new Error(`A box command's environment may not hold ${refused.sort().join(", ")}.`);
}

/** A path relative to a box area: plain segments, no `..`, `.`, empty segment or NUL. */
export function isBoxRelativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\0")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/**
 * Why a provider refused or failed a box. `box_gone` is a box that no longer runs, which its
 * owner starts again; the rest end the command that asked.
 */
export type BoxProviderErrorCode =
  | "network_not_supported_yet"
  | "sandboxed_runtime_unavailable"
  // A box with network on an engine that forwards outside names from an internal network.
  | "internal_dns_unsafe"
  // A box with network on an instance that holds production data, without a sandbox host.
  | "separate_host_required"
  | "box_start_failed"
  | "box_gone"
  | "box_io_failed"
  | "box_superseded";

export class BoxProviderError extends Error {
  constructor(
    readonly code: BoxProviderErrorCode,
    message: string
  ) {
    super(message);
    this.name = "BoxProviderError";
  }
}
