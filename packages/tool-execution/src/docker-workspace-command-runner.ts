import { randomUUID } from "node:crypto";
import { lchown, readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  AGENT_WORKSPACE_PROFILE_IMAGE,
  BOX_COMMAND_ENV_KEYS,
  isMountableSkillName,
  SKILL_MOUNT_ROOT
} from "@work-shape/catalyst-core";
import { DockerBoxProvider } from "./box/docker-box-provider";
import { readDockerClientEnv } from "./env";
import { WorkspaceRunnerFailure } from "./workspace-command-errors";
import {
  DEFAULT_WORKSPACE_COMMAND_SHELL,
  DEFAULT_WORKSPACE_COMMAND_PATH,
  SANDBOX_DATA_DIRECTORIES,
  SANDBOX_SOURCE_DIRECTORY,
  runSpawnedProcess,
  type ProcessResult,
  type SandboxBoxes,
  type SandboxSkillFolder,
  type WorkspaceCommandProcessExecutor,
  type WorkspaceCommandProcessInput,
  type WorkspaceWriteQuota
} from "./workspace-command-executor";

// A command's environment holds what a box command's may: the same five keys.
const SANDBOX_ENV_KEYS = BOX_COMMAND_ENV_KEYS;
// Ends the version call of a check whose caller never aborts it. A provider check aborts it
// earlier, after `PROVIDER_CHECK_TIMEOUT_MS`.
const ENGINE_CHECK_TIMEOUT_SECONDS = 10;
const DEFAULT_DOCKER_WORKSPACE_COMMAND_MEMORY_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * The user and the group a command has in the runner container when the worker is root, which
 * it is in its own container. Both runner images create this user. It is fixed and is not a
 * setting: an operator who must know which user owns the files of a command reads it here.
 */
export const RUNNER_USER_ID = 10001;
export const RUNNER_GROUP_ID = 10001;

/** Who a command is in the runner container. Never root. */
export interface RunnerUser {
  uid: number;
  gid: number;
  /**
   * Whether the worker gives the workspace directory to this user before the command starts.
   * Only a worker that is root can, and only it has to: any other worker runs the command as
   * itself.
   */
  receivesWorkspace: boolean;
}

/**
 * The user of every command in the runner container. A worker that is root runs commands as
 * `RUNNER_USER_ID`. A worker that is not root, on a developer's machine, cannot give files
 * away, so the command runs as the worker's own user and the files stay its own. A platform
 * without user ids runs commands as `RUNNER_USER_ID` too. No case answers root.
 */
export function resolveRunnerUser(
  worker: { uid?: number; gid?: number } = {
    uid: process.getuid?.(),
    gid: process.getgid?.()
  }
): RunnerUser {
  if (worker.uid === undefined || worker.uid === 0) {
    return { uid: RUNNER_USER_ID, gid: RUNNER_GROUP_ID, receivesWorkspace: worker.uid === 0 };
  }
  return {
    uid: worker.uid,
    // A worker in the group of root keeps its user and gets the runner's group.
    gid: worker.gid === undefined || worker.gid === 0 ? RUNNER_GROUP_ID : worker.gid,
    receivesWorkspace: false
  };
}

/**
 * Gives a directory and everything in it to a user. A link is given away itself and is never
 * followed, so a link a command left cannot name a file outside the directory.
 */
async function giveDirectoryTo(directory: string, user: RunnerUser): Promise<void> {
  await lchown(directory, user.uid, user.gid);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await giveDirectoryTo(path, user);
    } else {
      await lchown(path, user.uid, user.gid);
    }
  }
}

export interface DockerWorkspaceCommandProcessExecutorOptions {
  image: string;
  dockerPath?: string;
  /** The Docker endpoint, such as `tcp://host:2376`. Absent means the Docker client's default. */
  endpoint?: string;
  networkMode?: "none";
  readOnlyRootFilesystem?: boolean;
  cpuCount?: number;
  memoryBytes?: number;
  pidsLimit?: number;
  containerNamePrefix?: string;
  commandClient?: DockerCommandClient;
  createContainerName?: (input: WorkspaceCommandProcessInput) => string;
  /** Who commands are in the container. Absent means `resolveRunnerUser()`. Root is refused. */
  runnerUser?: RunnerUser;
  /** How many boxes of agent steps run at once. Absent means no boxes. */
  boxSlots?: number;
  /**
   * The release's `agent-workspace` image: the runner with Chromium and Playwright, for a box
   * whose profile names it. Absent means such a box does not start.
   */
  agentWorkspaceImage?: string;
  /**
   * A box with network runs without the sandboxed runtime where the engine has none: a
   * development machine's setting (`infrastructure.sandbox.allowNetworkWithoutSandboxedRuntime`).
   */
  allowNetworkWithoutSandboxedRuntime?: boolean;
  /**
   * Whether an agent's command that comes with a `writeQuota` writes into a file system in
   * memory of that size instead of the worker's directories. On by default. Off only for tests
   * whose stand-in engine writes to the worker's directory itself.
   */
  writeQuota?: boolean;
}

export interface DockerCommandClient {
  run(input: DockerCommandRunInput): Promise<ProcessResult>;
  removeContainer?(name: string): Promise<void>;
  /**
   * Whether the engine ended a process of this container for its memory, as the engine itself
   * recorded it. Nothing where the engine cannot be asked or the container is gone.
   */
  wasOutOfMemory?(name: string): Promise<boolean | undefined>;
  /** The containers, running or not, whose name starts with `namePrefix`. */
  listContainers?(namePrefix: string): Promise<DockerContainerListing[]>;
  /** Whether the engine answers. A client without it is taken to answer. */
  engineAnswers?(signal: AbortSignal): Promise<boolean>;
  /** Removes a volume, and nothing when there is none or a container still uses it. */
  removeVolume?(name: string): Promise<void>;
}

export interface DockerContainerListing {
  name: string;
  /** Missing when the engine's answer could not be read as a time. */
  createdAtMs?: number;
}

export interface DockerCommandRunInput {
  args: string[];
  containerName: string;
  command: WorkspaceCommandProcessInput["command"];
  signal?: AbortSignal;
  /** Answered on the container's input stream, which `args` then keep open. */
  requests?: WorkspaceCommandProcessInput["requests"];
}

export interface DockerRunInvocation {
  args: string[];
  containerName: string;
  environment: Record<string, string>;
  /** The volume the command writes its workspace to, where it has a write quota. */
  quotaVolume?: string;
}

export class DockerWorkspaceCommandProcessExecutor implements WorkspaceCommandProcessExecutor {
  readonly dataPaths = SANDBOX_DATA_DIRECTORIES;
  readonly boxes?: SandboxBoxes;
  readonly mountsSkillFolders = true;
  readonly mountsProjectFolder = true;
  private readonly options: Required<
    Pick<
      DockerWorkspaceCommandProcessExecutorOptions,
      | "image"
      | "dockerPath"
      | "networkMode"
      | "readOnlyRootFilesystem"
      | "cpuCount"
      | "memoryBytes"
      | "pidsLimit"
      | "containerNamePrefix"
      | "writeQuota"
    >
  > & {
    commandClient: DockerCommandClient;
    createContainerName?: (input: WorkspaceCommandProcessInput) => string;
    runnerUser: RunnerUser;
  };

  constructor(options: DockerWorkspaceCommandProcessExecutorOptions) {
    this.options = {
      image: options.image,
      dockerPath: options.dockerPath ?? "docker",
      networkMode: options.networkMode ?? "none",
      readOnlyRootFilesystem: options.readOnlyRootFilesystem ?? true,
      cpuCount: options.cpuCount ?? 1,
      memoryBytes: options.memoryBytes ?? DEFAULT_DOCKER_WORKSPACE_COMMAND_MEMORY_BYTES,
      pidsLimit: options.pidsLimit ?? 128,
      containerNamePrefix: options.containerNamePrefix ?? "catalyst-workspace-command",
      commandClient:
        options.commandClient ??
        new DockerCliCommandClient({
          dockerPath: options.dockerPath ?? "docker",
          endpoint: options.endpoint
        }),
      createContainerName: options.createContainerName,
      runnerUser: options.runnerUser ?? resolveRunnerUser(),
      writeQuota: options.writeQuota ?? true
    };
    assertNotRoot(this.options.runnerUser);
    if (options.boxSlots !== undefined)
      this.boxes = {
        provider: new DockerBoxProvider({
          dockerPath: this.options.dockerPath,
          endpoint: options.endpoint,
          // The runner image carries the egress proxy of boxes with network.
          egressProxyImage: options.image,
          allowNetworkWithoutSandboxedRuntime: options.allowNetworkWithoutSandboxedRuntime ?? false
        }),
        slots: options.boxSlots,
        image: options.image,
        ...(options.agentWorkspaceImage
          ? { images: { [AGENT_WORKSPACE_PROFILE_IMAGE]: options.agentWorkspaceImage } }
          : {}),
        memoryBytes: options.memoryBytes ?? DEFAULT_DOCKER_WORKSPACE_COMMAND_MEMORY_BYTES
      };
  }

  /**
   * The one place a command starts: workspace commands and the Page build both come through
   * here, so both run as the runner's user.
   */
  async execute(input: WorkspaceCommandProcessInput): Promise<ProcessResult> {
    const quota = this.options.writeQuota && !input.sandboxLimits ? input.writeQuota : undefined;
    const invocation = createDockerRunInvocation(input, this.options, quota);
    if (this.options.runnerUser.receivesWorkspace) {
      const startedAt = Date.now();
      try {
        // The worker filled the directory as root. The command must be able to write there.
        await giveDirectoryTo(input.workspaceDirectory, this.options.runnerUser);
        if (input.projectDirectory) {
          await giveDirectoryTo(input.projectDirectory, this.options.runnerUser);
        }
        // The output directory is empty, and the command writes it. Its input stays root's.
        if (input.sandboxLimits && input.dataDirectories) {
          await lchown(
            input.dataDirectories.output,
            this.options.runnerUser.uid,
            this.options.runnerUser.gid
          );
        }
      } catch (error) {
        // The command does not start as root instead.
        return {
          exitCode: 1,
          stdoutPreview: "",
          stderrPreview: "",
          truncated: { stdout: false, stderr: false },
          durationMs: Date.now() - startedAt,
          spawnError: new Error(
            `The workspace directory could not be given to the runner's user ${this.options.runnerUser.uid}:${this.options.runnerUser.gid}: ${error instanceof Error ? error.message : String(error)}`
          )
        };
      }
    }
    if (quota && invocation.quotaVolume) {
      return this.executeWithinQuota(input, invocation, quota);
    }
    const result = dockerStartFailure(
      await this.options.commandClient.run({
        args: invocation.args,
        containerName: invocation.containerName,
        command: input.command,
        signal: input.signal,
        ...(input.requests ? { requests: input.requests } : {})
      })
    );
    if (!input.sandboxLimits) {
      if (result.cancelled || result.timeoutKind) {
        await this.options.commandClient.removeContainer?.(invocation.containerName);
      }
      return result;
    }
    // A command with limits of its own keeps its container when it ends, so that the engine
    // can be asked how it ended. An exit code of 137 is what a script may exit with itself.
    const ended = !result.cancelled && !result.timeoutKind && !result.spawnError;
    const outOfMemory = ended
      ? await this.options.commandClient.wasOutOfMemory?.(invocation.containerName)
      : undefined;
    await this.options.commandClient.removeContainer?.(invocation.containerName);
    return { ...result, ...(outOfMemory === undefined ? {} : { outOfMemory }) };
  }

  /**
   * An agent's command with a write quota works in a file system in memory of the quota's size,
   * a volume of the engine, and never on the worker's disk. A second container, the copier,
   * holds the volume for the whole command. The command's container first copies what the
   * worker filled in from a read-only view, so those files count against the command's own
   * memory limit and the host's memory budget holds. When the command has ended, the copier
   * replaces the worker's directories with what the volume holds. So the command can write no
   * more than the quota while it runs, and the worker reads back no more than that. The copier
   * runs fixed shell text and never what the command wrote.
   */
  private async executeWithinQuota(
    input: WorkspaceCommandProcessInput,
    invocation: DockerRunInvocation,
    quota: WorkspaceWriteQuota
  ): Promise<ProcessResult> {
    const { commandClient } = this.options;
    const volume = invocation.quotaVolume;
    if (!volume) throw new Error("A command within its write quota needs its volume.");
    const copier = createDockerCopierInvocation(input, this.options, quota, volume);
    let commandRun: Promise<ProcessResult> | undefined;
    let copied: ProcessResult;
    try {
      copied = dockerStartFailure(
        await commandClient.run({
          args: copier.args,
          containerName: copier.containerName,
          command: {
            id: `${input.command.id}-copy`,
            command: WRITE_QUOTA_COPIER_SCRIPT,
            limits: {
              timeoutSeconds: input.command.limits.timeoutSeconds + WRITE_QUOTA_COPY_SECONDS,
              maxStdoutBytes: 4 * 1024,
              maxStderrBytes: 16 * 1024
            }
          },
          requests: {
            endMark: `catalyst-copier-${randomUUID()}`,
            maxLineBytes: 64,
            maxLines: 1,
            answer: async (line) => {
              if (line !== WRITE_QUOTA_READY || commandRun) return WRITE_QUOTA_DROP;
              commandRun = commandClient
                .run({
                  args: invocation.args,
                  containerName: invocation.containerName,
                  command: input.command,
                  signal: input.signal
                })
                .then(dockerStartFailure);
              await commandRun;
              return WRITE_QUOTA_COPY;
            },
            refuse: () => WRITE_QUOTA_DROP
          }
        })
      );
    } finally {
      // The command's own container ends with it; the copier's volume once neither uses it.
      const ran = await commandRun?.catch(() => undefined);
      if (ran?.cancelled || ran?.timeoutKind) {
        await commandClient.removeContainer?.(invocation.containerName);
      }
      await commandClient.removeVolume?.(volume);
    }
    if (!commandRun) {
      // The command never started: the copier did not start or did not ask. The worker's
      // directories are as the worker left them.
      const detail = (copied.spawnError?.message ?? copied.stderrPreview).trim().slice(0, 500);
      return {
        exitCode: 1,
        stdoutPreview: "",
        stderrPreview: "",
        truncated: { stdout: false, stderr: false },
        durationMs: copied.durationMs,
        spawnError: new Error(
          `The workspace could not be placed in the command's write limit of ${String(quota.bytes)} bytes and ${String(quota.inodes)} files: ${detail}`
        )
      };
    }
    const result = await commandRun;
    if (copied.exitCode === WRITE_QUOTA_NOT_FILLED_EXIT_CODE && !copied.spawnError) {
      // The worker's directories are as the worker left them, and the command's writes are gone.
      const detail = result.stderrPreview.trim().slice(0, 500);
      return {
        ...result,
        exitCode: result.exitCode === 0 ? 1 : result.exitCode,
        spawnError: new Error(
          `The workspace was not copied whole into the command's write limit of ${String(quota.bytes)} bytes and ${String(quota.inodes)} files, so nothing the command wrote was kept: ${detail}`
        )
      };
    }
    if (copied.exitCode !== 0 || copied.spawnError || copied.timeoutKind || copied.cancelled) {
      // The worker's directories may hold part of what the command left: none of it is read.
      throw new WorkspaceRunnerFailure(
        "WORKSPACE_COMMAND_COPY_FAILED",
        "What the command wrote could not be brought back from its write limit.",
        "runner_error",
        { exitCode: copied.exitCode }
      );
    }
    return result;
  }

  /** Whether the Docker engine answers. It asks for the engine's version and starts nothing. */
  async engineAnswers(signal: AbortSignal): Promise<boolean> {
    return (await this.options.commandClient.engineAnswers?.(signal)) ?? true;
  }

  /**
   * A container outlives a worker that was killed: nothing is left to end it at its timeout.
   * Only containers older than `olderThanMs` are removed, so the commands of another worker on
   * the same engine, which are younger than their own timeout, stay.
   */
  async removeLeftovers(input: { idPrefix: string; olderThanMs: number }): Promise<number> {
    const { commandClient, containerNamePrefix } = this.options;
    if (!commandClient.listContainers || !commandClient.removeContainer) {
      return 0;
    }
    const prefix = sanitizeDockerName(`${containerNamePrefix}-${input.idPrefix}`);
    const cutoff = Date.now() - input.olderThanMs;
    let removed = 0;
    for (const container of await commandClient.listContainers(prefix)) {
      if (
        container.name.startsWith(prefix) &&
        container.createdAtMs !== undefined &&
        container.createdAtMs <= cutoff
      ) {
        await commandClient.removeContainer(container.name);
        removed += 1;
      }
    }
    return removed;
  }
}

/** What `docker run` exits with when it failed itself and no container ran. */
const DOCKER_RUN_FAILED_EXIT_CODE = 125;
// The Docker client's own lines, which a failed start writes to the error stream: a missing
// or refused image, a daemon that refused the container, an option it did not take.
const DOCKER_CLIENT_ERROR = /^(?:docker: |Unable to find image |Error response from daemon)/mu;
const DOCKER_START_FAILURE_DETAIL_LENGTH = 500;

/**
 * A `docker run` that exited 125 with the Docker client's own error never started the command:
 * the image could not be pulled, or the engine refused the container. That is the sandbox
 * failing to start, not the command failing, so it comes back as a `spawnError`. A script
 * that exits 125 itself writes no such line and keeps its exit code.
 */
export function dockerStartFailure(result: ProcessResult): ProcessResult {
  if (
    result.exitCode !== DOCKER_RUN_FAILED_EXIT_CODE ||
    result.spawnError ||
    result.cancelled ||
    result.timeoutKind ||
    !DOCKER_CLIENT_ERROR.test(result.stderrPreview)
  ) {
    return result;
  }
  const detail = result.stderrPreview.trim().slice(0, DOCKER_START_FAILURE_DETAIL_LENGTH);
  return {
    ...result,
    spawnError: new Error(`The runner container could not be started: ${detail}`)
  };
}

export function createDockerRunInvocation(
  input: WorkspaceCommandProcessInput,
  options: Pick<
    DockerWorkspaceCommandProcessExecutorOptions,
    | "image"
    | "networkMode"
    | "readOnlyRootFilesystem"
    | "cpuCount"
    | "memoryBytes"
    | "pidsLimit"
    | "containerNamePrefix"
    | "createContainerName"
    | "runnerUser"
  >,
  /**
   * The command's write quota: its workspace and project folder are then a volume in memory of
   * that size, which the command fills from a read-only view of the worker's directories before
   * it runs, and its copier empties. Ignored for a command with limits of its own.
   */
  writeQuota?: WorkspaceWriteQuota
): DockerRunInvocation {
  const user = options.runnerUser ?? resolveRunnerUser();
  assertNotRoot(user);
  const containerName = sanitizeDockerName(
    options.createContainerName?.(input) ??
      `${options.containerNamePrefix ?? "catalyst-workspace-command"}-${input.command.id}-${randomUUID()}`
  );
  const environment = filterDockerSandboxEnvironment(input.env);
  const own = input.sandboxLimits;
  const scratch = own?.scratchBytes;
  const quotaVolume =
    writeQuota && !own ? sanitizeDockerName(`${containerName.slice(0, 120)}-quota`) : undefined;
  const args = [
    "run",
    // A command with a request channel reads its answers on its input stream.
    ...(input.requests ? ["--interactive"] : []),
    // The container of a command with limits of its own is removed by its worker, after the
    // engine was asked how it ended.
    ...(own ? [] : ["--rm"]),
    "--name",
    containerName,
    "--network",
    options.networkMode ?? "none",
    "--cpus",
    String(own?.cpuCount ?? options.cpuCount ?? 1),
    "--memory",
    String(
      own?.memoryBytes ?? options.memoryBytes ?? DEFAULT_DOCKER_WORKSPACE_COMMAND_MEMORY_BYTES
    ),
    // A command with limits of its own gets no swap beyond its memory, so a script that
    // allocates without end is ended at the limit and not after the host swapped for it.
    ...(own ? ["--memory-swap", String(own.memoryBytes)] : []),
    "--pids-limit",
    String(own?.pidsLimit ?? options.pidsLimit ?? 128),
    "--user",
    `${user.uid}:${user.gid}`,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--ipc",
    "none",
    "--tmpfs",
    `/tmp:rw,nosuid,nodev,size=64m,uid=${user.uid},gid=${user.gid}`,
    "--tmpfs",
    `/var/tmp:rw,nosuid,nodev,size=64m,uid=${user.uid},gid=${user.gid}`,
    ...(quotaVolume && writeQuota
      ? [
          // The workspace and the project folder in it are memory of the quota's size, filled
          // from the worker's directories, which are read-only here. Nothing of the worker's
          // disk is writable.
          "--mount",
          writeQuotaVolumeMount(quotaVolume, writeQuota, user, "/workspace"),
          "--mount",
          `type=bind,source=${input.workspaceDirectory},target=${QUOTA_SOURCE_WORKSPACE},readonly`,
          ...(input.projectDirectory
            ? [
                "--mount",
                `type=bind,source=${input.projectDirectory},target=${QUOTA_SOURCE_PROJECT},readonly`
              ]
            : [])
        ]
      : scratch === undefined
        ? ["--mount", `type=bind,source=${input.workspaceDirectory},target=/workspace`]
        : [
            // Nothing the command writes reaches the worker's disk: what the worker filled is
            // read-only, and the working directory is memory of a stated size.
            "--mount",
            `type=bind,source=${input.workspaceDirectory},target=${SANDBOX_SOURCE_DIRECTORY},readonly`,
            "--tmpfs",
            `/workspace:rw,nosuid,nodev,size=${String(scratch)},uid=${user.uid},gid=${user.gid}`
          ]),
    // The folder of each skill of the command's agent run, read-only, on either path. The
    // change scan reads `/workspace` alone, so nothing here becomes a workspace file.
    ...skillFolderMounts(input.skillFolders ?? []),
    ...(input.projectDirectory && !quotaVolume
      ? ["--mount", `type=bind,source=${input.projectDirectory},target=/workspace/project`]
      : []),
    // Only a command with limits of its own is handed data directories: what its worker wrote
    // for it, read-only, and one directory on the worker's disk that it writes. The worker
    // bounds what is written there and reads it back without following a link.
    ...(own && input.dataDirectories
      ? [
          "--mount",
          `type=bind,source=${input.dataDirectories.input},target=${SANDBOX_DATA_DIRECTORIES.input},readonly`,
          "--mount",
          `type=bind,source=${input.dataDirectories.output},target=${SANDBOX_DATA_DIRECTORIES.output}`
        ]
      : []),
    "--workdir",
    // The volume is empty when the container starts: the command enters its directory once
    // the workspace is copied in.
    quotaVolume ? "/workspace" : containerWorkspaceCwd(input.workspaceCwd)
  ];
  if (options.readOnlyRootFilesystem ?? true) {
    args.push("--read-only");
  }
  for (const [key, value] of Object.entries(environment).sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    args.push("--env", `${key}=${value}`);
  }
  if (quotaVolume) {
    args.push(
      options.image,
      DEFAULT_WORKSPACE_COMMAND_SHELL,
      "-c",
      WRITE_QUOTA_FILL_SCRIPT,
      input.command.command,
      containerWorkspaceCwd(input.workspaceCwd)
    );
  } else {
    args.push(options.image, DEFAULT_WORKSPACE_COMMAND_SHELL, "-c", input.command.command);
  }
  return {
    args,
    containerName,
    environment,
    ...(quotaVolume ? { quotaVolume } : {})
  };
}

/** How long a copier may take beyond its command's timeout, to copy what the command wrote. */
const WRITE_QUOTA_COPY_SECONDS = 300;
/**
 * The copier's memory. It writes nothing into the volume: what the volume holds counts against
 * the memory of the command that wrote it, and the copier only reads it back to the disk.
 */
const WRITE_QUOTA_COPIER_MEMORY_BYTES = 256 * 1024 * 1024;
const WRITE_QUOTA_READY = "ready";
const WRITE_QUOTA_COPY = "copy";
const WRITE_QUOTA_DROP = "drop";
const COPIER_SCRATCH = "/scratch";
const COPIER_WORKSPACE = "/host/workspace";
const COPIER_PROJECT = "/host/project";
/** The mark of a workspace copied in whole, which the copier removes again. */
const WRITE_QUOTA_FILLED = ".catalyst-workspace-copied";
/** What the copier exits with where the command's workspace was not copied in whole. */
const WRITE_QUOTA_NOT_FILLED_EXIT_CODE = 6;
/** Where a command with a write quota sees the worker's directories, read-only. */
const QUOTA_SOURCE_WORKSPACE = "/catalyst-source/workspace";
const QUOTA_SOURCE_PROJECT = "/catalyst-source/project";

/**
 * What a command with a write quota runs first, as the command's own process: it copies the
 * worker's directories into the volume, enters the command's directory and replaces itself
 * with the command, which is `$0`; `$1` is the directory. The files it copies count against
 * the command's memory. A workspace that does not fit ends the command before it runs.
 */
export const WRITE_QUOTA_FILL_SCRIPT = [
  "fill() {",
  `  cp -a ${QUOTA_SOURCE_WORKSPACE}/. /workspace/ || return 1`,
  `  [ -d ${QUOTA_SOURCE_PROJECT} ] || return 0`,
  `  rm -rf /workspace/project && mkdir /workspace/project && cp -a ${QUOTA_SOURCE_PROJECT}/. /workspace/project/`,
  "}",
  // The copier copies back only where this mark is: never a workspace copied in part.
  `if ! fill 2>/dev/null || ! rm -f /workspace/${WRITE_QUOTA_FILLED} || ! : > /workspace/${WRITE_QUOTA_FILLED}; then`,
  `  rm -f /workspace/${WRITE_QUOTA_FILLED} 2>/dev/null`,
  '  echo "The workspace does not fit in the command\'s write limit or memory." >&2',
  "  exit 1",
  "fi",
  'mkdir -p -- "$1" && cd -- "$1" || exit 1',
  `exec ${DEFAULT_WORKSPACE_COMMAND_SHELL} -c "$0"`
].join("\n");

/**
 * What the copier runs. It asks whether the command ran, and if so empties the worker's
 * directories and copies the volume back: the workspace without its `project` folder, and that
 * folder into the project's directory. Links are copied as links and never followed, so the
 * worker's scan refuses them as before. The owner may read and write all it made, so a file
 * the command locked away is copied too.
 */
export const WRITE_QUOTA_COPIER_SCRIPT = [
  "set -u",
  "shopt -s dotglob nullglob",
  `printf '%s\\n' ${WRITE_QUOTA_READY}`,
  "IFS= read -r reply || exit 4",
  `[ "$reply" = ${WRITE_QUOTA_COPY} ] || exit 0`,
  `[ -f ${COPIER_SCRATCH}/${WRITE_QUOTA_FILLED} ] || exit ${String(WRITE_QUOTA_NOT_FILLED_EXIT_CODE)}`,
  `rm -f ${COPIER_SCRATCH}/${WRITE_QUOTA_FILLED} || exit 5`,
  `chmod -R u+rwX ${COPIER_SCRATCH} 2>/dev/null`,
  `find ${COPIER_WORKSPACE} -mindepth 1 -delete || exit 5`,
  `for entry in ${COPIER_SCRATCH}/*; do`,
  '  [ "${entry##*/}" = project ] && continue',
  `  cp -a -- "$entry" ${COPIER_WORKSPACE}/ || exit 5`,
  "done",
  `if [ -d ${COPIER_PROJECT} ]; then`,
  `  find ${COPIER_PROJECT} -mindepth 1 -delete || exit 5`,
  `  if [ -d ${COPIER_SCRATCH}/project ] && [ ! -L ${COPIER_SCRATCH}/project ]; then`,
  `    cp -a ${COPIER_SCRATCH}/project/. ${COPIER_PROJECT}/ || exit 5`,
  "  fi",
  "fi"
].join("\n");

/**
 * A volume of the engine in memory: at most `bytes` and `inodes`, owned by the runner's user.
 * The engine makes it with the first container that names it and drops its files when the
 * last container that uses it ends.
 */
function writeQuotaVolumeMount(
  volume: string,
  quota: WorkspaceWriteQuota,
  user: RunnerUser,
  target: string
): string {
  const bytes = Math.max(1, Math.floor(quota.bytes));
  const inodes = Math.max(1, Math.floor(quota.inodes));
  return [
    "type=volume",
    `source=${volume}`,
    `target=${target}`,
    "volume-driver=local",
    "volume-opt=type=tmpfs",
    "volume-opt=device=tmpfs",
    // Never filled from what the image holds at the target.
    "volume-nocopy",
    // One field of the option list, quoted, since it holds commas itself.
    `"volume-opt=o=size=${String(bytes)},nr_inodes=${String(inodes)},uid=${String(user.uid)},gid=${String(user.gid)},mode=0700,nosuid,nodev"`
  ].join(",");
}

/**
 * The copier of a command with a write quota: the runner's user, no network, no capabilities,
 * the command's volume and the worker's directories of the command, and nothing else.
 */
export function createDockerCopierInvocation(
  input: WorkspaceCommandProcessInput,
  options: Pick<DockerWorkspaceCommandProcessExecutorOptions, "image" | "runnerUser">,
  quota: WorkspaceWriteQuota,
  volume: string
): DockerRunInvocation {
  const user = options.runnerUser ?? resolveRunnerUser();
  assertNotRoot(user);
  const containerName = sanitizeDockerName(`${volume.slice(0, 120)}-copy`);
  const args = [
    "run",
    "--interactive",
    "--rm",
    "--name",
    containerName,
    "--network",
    "none",
    "--cpus",
    "1",
    "--memory",
    String(WRITE_QUOTA_COPIER_MEMORY_BYTES),
    "--pids-limit",
    "32",
    "--user",
    `${user.uid}:${user.gid}`,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--ipc",
    "none",
    "--read-only",
    "--tmpfs",
    `/tmp:rw,nosuid,nodev,size=16m,uid=${user.uid},gid=${user.gid}`,
    "--mount",
    writeQuotaVolumeMount(volume, quota, user, COPIER_SCRATCH),
    "--mount",
    `type=bind,source=${input.workspaceDirectory},target=${COPIER_WORKSPACE}`,
    ...(input.projectDirectory
      ? ["--mount", `type=bind,source=${input.projectDirectory},target=${COPIER_PROJECT}`]
      : []),
    "--env",
    "PATH=" + DEFAULT_WORKSPACE_COMMAND_PATH,
    "--workdir",
    "/tmp",
    options.image,
    DEFAULT_WORKSPACE_COMMAND_SHELL,
    "-c",
    WRITE_QUOTA_COPIER_SCRIPT
  ];
  return { args, containerName, environment: { PATH: DEFAULT_WORKSPACE_COMMAND_PATH } };
}

export function filterDockerSandboxEnvironment(
  env: Record<string, string>
): Record<string, string> {
  const filtered: Record<string, string> = {};
  for (const key of SANDBOX_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) {
      filtered[key] = value;
    }
  }
  return {
    ...filtered,
    PATH: DEFAULT_WORKSPACE_COMMAND_PATH,
    HOME: "/workspace",
    TMPDIR: "/tmp",
    WORKSPACE_DIR: "/workspace"
  };
}

class DockerCliCommandClient implements DockerCommandClient {
  constructor(private readonly options: { dockerPath: string; endpoint?: string }) {}

  /** Arguments that address the configured endpoint, before the Docker command itself. */
  private get endpointArgs(): string[] {
    return this.options.endpoint ? ["--host", this.options.endpoint] : [];
  }

  /** Without an endpoint, no variable points the client at another engine. */
  private get dockerEnv(): Record<string, string> {
    return readDockerClientEnv(this.options.endpoint);
  }

  async run(input: DockerCommandRunInput): Promise<ProcessResult> {
    return runSpawnedProcess({
      executable: this.options.dockerPath,
      env: this.dockerEnv,
      args: [...this.endpointArgs, ...input.args],
      timeoutSeconds: input.command.limits.timeoutSeconds,
      idleTimeoutSeconds: input.command.limits.idleTimeoutSeconds,
      maxStdoutBytes: input.command.limits.maxStdoutBytes,
      maxStderrBytes: input.command.limits.maxStderrBytes,
      signal: input.signal,
      onTerminate: () => this.removeContainer(input.containerName),
      ...(input.requests ? { requests: input.requests } : {})
    });
  }

  async wasOutOfMemory(name: string): Promise<boolean | undefined> {
    const result = await runSpawnedProcess({
      executable: this.options.dockerPath,
      env: this.dockerEnv,
      args: [...this.endpointArgs, "inspect", "--format", "{{.State.OOMKilled}}", name],
      timeoutSeconds: 10,
      maxStdoutBytes: 64,
      maxStderrBytes: 1024
    });
    if (result.exitCode !== 0 || result.spawnError || result.timeoutKind) return undefined;
    const answer = result.stdoutPreview.trim();
    return answer === "true" ? true : answer === "false" ? false : undefined;
  }

  async engineAnswers(signal: AbortSignal): Promise<boolean> {
    const result = await runSpawnedProcess({
      executable: this.options.dockerPath,
      env: this.dockerEnv,
      args: [...this.endpointArgs, "version", "--format", "{{.Server.Version}}"],
      timeoutSeconds: ENGINE_CHECK_TIMEOUT_SECONDS,
      maxStdoutBytes: 1024,
      maxStderrBytes: 1024,
      signal
    });
    return result.exitCode === 0 && !result.spawnError && !result.cancelled && !result.timeoutKind;
  }

  async listContainers(namePrefix: string): Promise<DockerContainerListing[]> {
    const result = await runSpawnedProcess({
      executable: this.options.dockerPath,
      env: this.dockerEnv,
      args: [
        ...this.endpointArgs,
        "ps",
        "--all",
        "--filter",
        `name=^${namePrefix}`,
        "--format",
        "{{.Names}}\t{{.CreatedAt}}"
      ],
      timeoutSeconds: CONTAINER_LIST_TIMEOUT_SECONDS,
      maxStdoutBytes: CONTAINER_LIST_MAX_BYTES,
      maxStderrBytes: 1024
    });
    if (result.exitCode !== 0 || result.spawnError || result.timeoutKind) {
      return [];
    }
    return parseDockerContainerListing(result.stdoutPreview);
  }

  async removeContainer(name: string): Promise<void> {
    await runSpawnedProcess({
      executable: this.options.dockerPath,
      env: this.dockerEnv,
      args: [...this.endpointArgs, "rm", "-f", name],
      timeoutSeconds: 10,
      maxStdoutBytes: 1024,
      maxStderrBytes: 1024
    });
  }

  async removeVolume(name: string): Promise<void> {
    await runSpawnedProcess({
      executable: this.options.dockerPath,
      env: this.dockerEnv,
      args: [...this.endpointArgs, "volume", "rm", "-f", name],
      timeoutSeconds: 10,
      maxStdoutBytes: 1024,
      maxStderrBytes: 1024
    });
  }
}

/** How long the engine may take to list containers. */
const CONTAINER_LIST_TIMEOUT_SECONDS = 10;
/** How much of the list is read: some thousand names. */
const CONTAINER_LIST_MAX_BYTES = 256 * 1024;

/**
 * Reads lines of `<name>\t<created>` as `docker ps` prints them, the time as
 * `2026-10-10 23:54:47 +0200 CEST`.
 */
export function parseDockerContainerListing(output: string): DockerContainerListing[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const [name = "", created = ""] = line.split("\t");
      const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})/u.exec(created);
      const createdAtMs = match
        ? Date.parse(`${match[1]}T${match[2]}${match[3]}:${match[4]}`)
        : Number.NaN;
      return { name, ...(Number.isNaN(createdAtMs) ? {} : { createdAtMs }) };
    });
}

/**
 * One read-only bind per skill at `/skills/<name>`. A name is one segment of the skill name
 * rule and a source an absolute path that the option list of `--mount` reads as one value, so
 * neither can name another target or add an option. Anything else is refused, not mounted.
 */
function skillFolderMounts(folders: readonly SandboxSkillFolder[]): string[] {
  const names = new Set<string>();
  const args: string[] = [];
  for (const folder of folders) {
    if (!isMountableSkillName(folder.name) || names.has(folder.name)) {
      throw new Error(`The skill folder '${folder.name}' cannot be mounted.`);
    }
    if (!isAbsolute(folder.directory) || /[,"'\u0000-\u001f\u007f]/u.test(folder.directory)) {
      throw new Error(
        `The folder of the skill '${folder.name}' has a path that cannot be mounted.`
      );
    }
    names.add(folder.name);
    args.push(
      "--mount",
      `type=bind,source=${folder.directory},target=${SKILL_MOUNT_ROOT}/${folder.name},readonly`
    );
  }
  return args;
}

function assertNotRoot(user: RunnerUser): void {
  if (
    !Number.isInteger(user.uid) ||
    !Number.isInteger(user.gid) ||
    user.uid <= 0 ||
    user.gid <= 0
  ) {
    throw new Error("A command in the runner container never runs as root.");
  }
}

function containerWorkspaceCwd(workspaceCwd: string): string {
  if (workspaceCwd === ".") {
    return "/workspace";
  }
  return `/workspace/${workspaceCwd}`;
}

function sanitizeDockerName(name: string): string {
  return name.replace(/[^A-Za-z0-9_.-]/gu, "-").slice(0, 128);
}
