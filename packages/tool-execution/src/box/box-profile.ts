// The execution profile a release ships (agent-workspace.md, Execution profiles): what a box of
// an agent step gets. Admin-defined profiles come with AW-5; until then every box is `standard`.

export interface BoxProfile {
  name: string;
  /** Bumped when what the profile fixes changes: a warm pool's key. */
  revision: number;
  cpu: number;
  /** The box's memory limit, which its file systems in memory share with its processes. */
  memoryBytes: number;
  pids: number;
  /** The size of the workspace, `/workspace`, a file system in the box's memory. */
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
  revision: 2,
  cpu: 1,
  memoryBytes: 4 * GIB,
  pids: 128,
  diskBytes: GIB,
  commandTimeoutSeconds: 15 * 60,
  lifetimeSeconds: 2 * 60 * 60,
  idleTimeoutSeconds: 15 * 60
};

/**
 * The processes of a box of the `agent-workspace` image. Chromium's browser, GPU, network and
 * renderer processes run some two hundred threads, which count as processes; at `standard`'s
 * 128 a page crashes as it opens. Its memory stays `standard`'s: three pages peak near 350 MiB.
 */
export const AGENT_WORKSPACE_PIDS = 512;

/** How many boxes run at once per instance where the sandbox entry names no `boxSlots`. */
export const DEFAULT_BOX_SLOTS = 1;

const MIB = 1024 * 1024;

/** The box's other file systems, all tmpfs and small: they live in the box's memory. */
export const BOX_HOME_BYTES = 128 * MIB;
export const BOX_TMP_BYTES = 64 * MIB;
export const BOX_SKILLS_BYTES = 128 * MIB;

/**
 * The standard profile within an instance's sandbox memory (`infrastructure.sandbox.memoryBytes`):
 * the box's memory limit is that memory, and its file systems, all tmpfs whose pages the kernel
 * charges to the box, live inside it. The workspace takes at most half of it, so a box's files
 * never add memory beyond what each sandbox gets.
 */
export function boxProfileWithin(memoryBytes: number): BoxProfile {
  return {
    ...STANDARD_BOX_PROFILE,
    memoryBytes,
    diskBytes: Math.min(STANDARD_BOX_PROFILE.diskBytes, Math.floor(memoryBytes / 2))
  };
}

/**
 * What an idle box holds within an instance's sandbox memory: its workspace, full. Its
 * processes run only during a command, which holds one of the command worker's slots and is
 * counted there; between commands only the files stay. The home, temporary and skills areas,
 * 384 MiB in all, are left out like the services beside the sandboxes.
 */
export function idleBoxBytesWithin(memoryBytes: number): number {
  return boxProfileWithin(memoryBytes).diskBytes;
}
