// The execution profile a release ships (agent-workspace.md, Execution profiles): what a box of
// an agent step gets. Admin-defined profiles come with AW-5; until then every box is `standard`.

export interface BoxProfile {
  name: string;
  /** Bumped when what the profile fixes changes: a warm pool's key. */
  revision: number;
  cpu: number;
  memoryBytes: number;
  pids: number;
  /** The size of each of the box's file systems in memory, `/workspace` and `$HOME`. */
  diskBytes: number;
  /** The longest one command may run. */
  commandTimeoutSeconds: number;
  /** The hard lifetime of a box. */
  lifetimeSeconds: number;
  /** How long a box runs without a command before the sweep takes it. */
  idleTimeoutSeconds: number;
}

const GIB = 1024 * 1024 * 1024;

export const STANDARD_BOX_PROFILE: BoxProfile = {
  name: "standard",
  revision: 1,
  cpu: 1,
  memoryBytes: 4 * GIB,
  pids: 128,
  diskBytes: 2 * GIB,
  commandTimeoutSeconds: 15 * 60,
  lifetimeSeconds: 2 * 60 * 60,
  idleTimeoutSeconds: 15 * 60
};

/** How many boxes run at once per instance where the sandbox entry names no `boxSlots`. */
export const DEFAULT_BOX_SLOTS = 2;

/** The box's other file systems, all tmpfs beside the workspace's disk. */
export const BOX_HOME_BYTES = 512 * 1024 * 1024;
export const BOX_TMP_BYTES = 256 * 1024 * 1024;
export const BOX_SKILLS_BYTES = 256 * 1024 * 1024;

/**
 * What a box may hold in memory: its processes' memory and every file system it has, all
 * tmpfs, whose pages the kernel charges to the box. It is the container's memory limit, so
 * files never take the memory of the box's commands, and what the startup check of the host's
 * memory counts for each box slot.
 */
export function boxMemoryBytes(
  resources: Pick<BoxProfile, "memoryBytes" | "diskBytes"> = STANDARD_BOX_PROFILE
): number {
  return (
    resources.memoryBytes +
    resources.diskBytes +
    BOX_HOME_BYTES +
    2 * BOX_TMP_BYTES +
    BOX_SKILLS_BYTES
  );
}
