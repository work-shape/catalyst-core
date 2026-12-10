import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BoxProviderError,
  DEFAULT_EXECUTION_PROFILE_IMAGE,
  boxNetworkWiderThan,
  mediaTypeOfFileName,
  readObjectBytes,
  type BoxFileIn,
  type BoxIsolation,
  type BoxProvider,
  type BoxRef,
  type ClientInstanceId,
  type Logger,
  type ExecutionWorkspace,
  type ObjectStorage,
  type PlatformStores,
  type RuntimeUnit,
  type RuntimeUnitId,
  type RuntimeUnitsStore,
  type WorkspaceCommand,
  type WorkspaceCommandChangedFile,
  type WorkspaceCommandError,
  type WorkspaceCommandOutput,
  type WorkspaceCommandPromotedArtifact,
  type WorkspaceFile
} from "@work-shape/catalyst-core";
import type { SkillFolderLease } from "../skill-folder-cache";
import { promoteWorkspaceFile } from "../workspace-artifact-promotion";
import { workspaceCommandError, WorkspaceRunnerFailure } from "../workspace-command-errors";
import { DEFAULT_WORKSPACE_COMMAND_PATH } from "../workspace-command-executor";
import { STANDARD_WORKSPACE_DIRECTORIES } from "../workspace-command-files";
import type { WorkspaceCommandTelemetry } from "../workspace-command-telemetry";
import { putWorkspaceFile, upsertStoredWorkspaceFile } from "../workspace-file-bytes";
import { normalizeWorkspaceDirectory, normalizeWorkspaceFilePath } from "../workspace-paths";
import { createWorkspaceChecksum } from "../workspace-tool-results";
import { STANDARD_BOX_PROFILE, type BoxProfile } from "./box-profile";
import {
  createExecutionProfileResolver,
  type ExecutionProfilePinReader,
  type ExecutionProfileResolver,
  type ResolvedExecutionProfile
} from "./execution-profile-resolver";
import { sweepRuntimeUnits, type RuntimeUnitSweepResult } from "./runtime-unit-sweep";

// A workspace command of an agent step runs in its run's box (agent-workspace.md). The
// Execution Workspace's manifest stays the record: before a command the box gets what the
// record changed since the last sync, and after it a fixed helper lists `/workspace` with
// inode, size and change time, and what differs from the last listing is read back. `ctime`,
// which `tar x`, `unzip` and `cp -p` cannot set back, unlike `mtime`.

const BOX_WORKSPACE = "/workspace";
const BOX_HOME = "/home/agent";
/** Folders a listing never enters and the sync never records or deletes. */
export const BOX_IGNORED_FOLDERS = ["node_modules", ".venv", "__pycache__", ".cache", ".git"];
const DEFAULT_MAX_WORKSPACE_BYTES = 100 * 1024 * 1024;
/** What the listing helper may print: some ten thousand files. */
const LISTING_MAX_BYTES = 16 * 1024 * 1024;
const LISTING_TIMEOUT_MS = 60_000;
/** How often a command waiting for a slot or a starting box looks again. */
const DEFAULT_WAIT_INTERVAL_MS = 2_000;
/** Boxes whose last sync this worker keeps. A box it forgot is synced whole once. */
const SYNC_STATES = 256;

/**
 * The fixed helper that lists the regular files of the workspace, `$WORKSPACE_DIR`:
 * `inode\tsize\tctime\tpath\0` per file. GNU find in the box; a development machine without
 * it runs the same listing in Python, isolated (`-I`) and from `/`, so no file of the
 * workspace is imported.
 */
const LISTING_SCRIPT = [
  `if find / -maxdepth 0 -printf '' >/dev/null 2>&1; then`,
  `  exec find "$WORKSPACE_DIR" -mindepth 1 \\( -type d \\( ${BOX_IGNORED_FOLDERS.map((name) => `-name '${name}'`).join(" -o ")} \\) -prune \\) -o -type f -printf '%i\\t%s\\t%C@\\t%P\\0'`,
  "fi",
  `exec python3 -I -c '
import os, stat, sys
root_dir = os.environ["WORKSPACE_DIR"]
skip = set(${JSON.stringify(BOX_IGNORED_FOLDERS)})
out = sys.stdout.buffer
for root, dirs, files in os.walk(root_dir):
    dirs[:] = [d for d in dirs if d not in skip]
    for name in files:
        path = os.path.join(root, name)
        info = os.lstat(path)
        if stat.S_ISREG(info.st_mode):
            out.write(("%d\\t%d\\t%d\\t%s\\0" % (info.st_ino, info.st_size, info.st_ctime_ns, os.path.relpath(path, root_dir))).encode("utf-8", "surrogateescape"))
'`
].join("\n");

interface ListedFile {
  /** `inode:size:ctime`: a file whose signature changed is read back. */
  signature: string;
  size: number;
}

interface SyncState {
  providerRef: string;
  /** The record as the box last held it: path to checksum. */
  record: Map<string, string>;
  /** The listing after the last command. */
  listing: Map<string, ListedFile>;
  /** The skills put into the box, by name and source version. */
  skills: string;
}

export interface BoxCommandsOptions {
  stores: Pick<PlatformStores, "files" | "executionWorkspaces">;
  runtimeUnits: RuntimeUnitsStore;
  byteStore: ObjectStorage;
  provider: BoxProvider;
  /** How many boxes of the instance run at once. */
  slots: number;
  /** The release's runner image: the image of the key `runner`. */
  image: string;
  /** The release's other images by key, such as `agent-workspace`. */
  images?: Readonly<Record<string, string>>;
  /** `standard` within the instance's sandbox memory. */
  profile?: BoxProfile;
  /** The profiles beside `standard`; without it every box runs in `standard`. */
  profiles?: ExecutionProfileResolver;
  /**
   * The instance holds production data (`instance.holdsProductionData`): a box with network
   * starts only where the provider runs boxes on another host.
   */
  networkNeedsSeparateHost?: boolean;
  /**
   * The network the publish of the run's Workflow revision allowed for a profile; nothing for
   * a test run, which runs what its tester sees. A box never reaches more than its pin.
   */
  pins?: ExecutionProfilePinReader;
  telemetry?: WorkspaceCommandTelemetry;
  now: () => string;
  /** Replaces the two seconds between two looks for a slot. For tests. */
  waitIntervalMs?: number;
}

export interface BoxCommandRun {
  output?: WorkspaceCommandOutput;
  error?: WorkspaceCommandError;
  cancelled?: boolean;
}

function boxFailure(code: string, message: string): WorkspaceRunnerFailure {
  return new WorkspaceRunnerFailure(code, message, "runner_error");
}

/** Whether the command still holds its unit's box: no later command took it over. */
type Fence = () => Promise<boolean>;

async function assertHeld(fence: Fence): Promise<void> {
  if (!(await fence()))
    throw new BoxProviderError("box_superseded", "A later command took over the box.");
}

/** At most this many refused hosts are named after a command. */
const BLOCKED_NOTES = 20;

/** Up to twenty paths, and how many more. */
function namePaths(paths: readonly string[]): string {
  const more = paths.length > 20 ? ` and ${String(paths.length - 20)} more` : "";
  return `${paths.slice(0, 20).join(", ")}${more}`;
}

export class BoxCommands {
  private readonly profiles: ExecutionProfileResolver;
  private readonly synced = new Map<RuntimeUnitId, SyncState>();
  private isolation?: Promise<BoxIsolation>;

  constructor(private readonly options: BoxCommandsOptions) {
    this.profiles =
      options.profiles ??
      createExecutionProfileResolver({ standard: options.profile ?? STANDARD_BOX_PROFILE });
  }

  /**
   * Runs a command in the box of `unitId`, starting the box where it does not run. Refused
   * where the unit is not the box of the command's own run.
   */
  async run(
    command: WorkspaceCommand,
    workspace: ExecutionWorkspace,
    unitId: RuntimeUnitId,
    input: { signal?: AbortSignal; skills?: () => Promise<SkillFolderLease | undefined> }
  ): Promise<BoxCommandRun> {
    const unit = await this.options.runtimeUnits.getRuntimeUnit({
      clientInstanceId: command.clientInstanceId,
      id: unitId
    });
    // The box of another run is never one of this command's: its files stay its run's.
    if (!unit || !command.agentRunId || unit.ownerAgentRunId !== command.agentRunId)
      throw boxFailure("WORKSPACE_BOX_REFUSED", "The box is not the box of this command's run.");
    const { runtimeUnits, provider } = this.options;
    const key = { clientInstanceId: unit.clientInstanceId, id: unit.id };
    const profile = await this.profiles.resolve(unit.clientInstanceId, unit.profileName);
    if (!profile)
      throw boxFailure(
        "execution_profile_missing",
        `The execution profile '${unit.profileName}' of this run's box no longer exists on the instance.`
      );
    const { ref, restarted } = await this.readyBox(unit, profile, input.signal);
    // From here the box is this command's: a command of a stalled worker no longer cleans it
    // up or syncs it, and this one stops where a later one took it over.
    const holder = { ...key, commandId: command.id };
    if (!(await runtimeUnits.holdRuntimeUnit({ ...holder, now: this.options.now() })))
      throw boxFailure("WORKSPACE_BOX_ENDED", "The box of this run ended before the command ran.");
    const fence: Fence = () => runtimeUnits.isRuntimeUnitHeld(holder);
    try {
      return await this.runInBox(command, workspace, ref, profile, restarted, input, fence);
    } catch (error) {
      if (!(error instanceof BoxProviderError)) throw error;
      if (error.code === "box_superseded" || !(await fence().catch(() => false)))
        throw boxFailure(
          "WORKSPACE_COMMAND_SUPERSEDED",
          "A later command of the run took over the box while this one ran."
        );
      // A box that is gone, or whose processes could not be ended, is never used again: the
      // next command starts a new one from the record.
      await runtimeUnits.stopRuntimeUnit(key).catch(() => undefined);
      await provider.discard(ref).catch(() => undefined);
      this.synced.delete(unit.id);
      throw boxFailure(
        "WORKSPACE_BOX_GONE",
        "The workspace's box failed during the command and was removed. Run the command again: a new box starts with the workspace's files."
      );
    } finally {
      // The sweep takes no box while its run has a command running; this marks the end.
      await runtimeUnits
        .releaseRuntimeUnit({ ...holder, now: this.options.now() })
        .catch(() => undefined);
    }
  }

  private async runInBox(
    command: WorkspaceCommand,
    workspace: ExecutionWorkspace,
    ref: BoxRef,
    profile: ResolvedExecutionProfile,
    restarted: boolean,
    input: { signal?: AbortSignal; skills?: () => Promise<SkillFolderLease | undefined> },
    fence: Fence
  ): Promise<BoxCommandRun> {
    const { provider } = this.options;
    const maxBytes = command.limits.maxWorkspaceBytes ?? DEFAULT_MAX_WORKSPACE_BYTES;
    const cwd = boxCwd(command.cwd);
    const before = await this.syncIn(command, workspace, ref, fence);
    const skillLease = await input.skills?.();
    try {
      await this.putSkills(ref, before.state, skillLease);
    } finally {
      skillLease?.release();
    }
    if (input.signal?.aborted) return { cancelled: true, error: cancelledError(input.signal) };
    const result = await provider.exec(
      ref,
      {
        argv: ["/bin/bash", "-c", command.command],
        cwd,
        env: {
          HOME: BOX_HOME,
          PATH: DEFAULT_WORKSPACE_COMMAND_PATH,
          TMPDIR: "/tmp",
          WORKSPACE_DIR: BOX_WORKSPACE,
          CATALYST_MAX_WORKSPACE_BYTES: String(maxBytes),
          ...profile.env
        },
        timeoutMs:
          Math.min(command.limits.timeoutSeconds, profile.box.commandTimeoutSeconds) * 1000,
        outputCapBytes: Math.max(
          command.limits.maxStdoutBytes ?? 64 * 1024,
          command.limits.maxStderrBytes ?? 64 * 1024
        )
      },
      { stillHeld: fence, ...(input.signal ? { signal: input.signal } : {}) }
    );
    await assertHeld(fence);
    const after = await this.syncOut(
      command,
      workspace,
      ref,
      before.state,
      before.dirty,
      maxBytes,
      fence
    );
    const promotedArtifacts = await this.promote(command, after.changed);
    const notes = [
      ...(restarted
        ? [
            "The box of this run was started again after it stood unused: the workspace's files are back, but packages installed earlier and files outside /workspace are gone."
          ]
        : []),
      ...after.notes,
      ...blockedNotes(result.egressRefusals)
    ];
    const output: WorkspaceCommandOutput = {
      exitCode: result.exitCode ?? 124,
      stdoutPreview: result.stdout,
      stderrPreview: result.stderr,
      durationMs: result.durationMs,
      changedFiles: after.changed.map((changed) => changed.output),
      promotedArtifacts,
      ...(notes.length > 0 ? { boxNotes: notes } : {}),
      truncated: { stdout: result.truncated, stderr: result.truncated }
    };
    if (input.signal?.aborted)
      return { output, cancelled: true, error: cancelledError(input.signal) };
    return {
      output,
      ...(commandError(command, result, profile.box.commandTimeoutSeconds) ?? {})
    };
  }

  /** The box of a unit, started where none runs, once a slot is free. */
  private async readyBox(
    first: RuntimeUnit,
    profile: ResolvedExecutionProfile,
    signal: AbortSignal | undefined
  ): Promise<{ ref: BoxRef; restarted: boolean }> {
    const { runtimeUnits, provider } = this.options;
    const key = { clientInstanceId: first.clientInstanceId, id: first.id };
    let unit: RuntimeUnit | undefined = first;
    for (;;) {
      if (signal?.aborted)
        throw new WorkspaceRunnerFailure(
          "WORKSPACE_COMMAND_CANCELLED",
          "The command was cancelled while it waited for a workspace.",
          "cancelled"
        );
      if (!unit) throw boxFailure("WORKSPACE_BOX_REFUSED", "The box of this run is gone.");
      if (unit.state === "discarded" || unit.state === "failed")
        throw unit.endReason === "expired"
          ? boxFailure(
              "box_expired",
              "The box of this run reached its lifetime and is not started again."
            )
          : boxFailure("WORKSPACE_BOX_ENDED", "The box of this run has ended.");
      if (Date.parse(unit.expiresAt) <= Date.parse(this.options.now())) {
        const ended = await runtimeUnits.endRuntimeUnit({
          ...key,
          state: "discarded",
          endReason: "expired",
          now: this.options.now()
        });
        if (ended?.providerRef)
          await provider.discard({ unitId: unit.id, providerRef: ended.providerRef });
        unit = await runtimeUnits.getRuntimeUnit(key);
        continue;
      }
      if (unit.state === "ready" && unit.providerRef) {
        const ref = { unitId: unit.id, providerRef: unit.providerRef };
        if (await runtimeUnits.touchRuntimeUnit({ ...key, now: this.options.now() })) {
          if ((await provider.status(ref)) === "ready") return { ref, restarted: false };
          // It stopped by itself: the engine ended it, or the host restarted.
          await runtimeUnits.stopRuntimeUnit(key);
        }
        unit = await runtimeUnits.getRuntimeUnit(key);
        continue;
      }
      if (unit.state === "stopped") {
        const isolation = await this.chooseIsolation();
        const image = await this.startable(unit, profile);
        const claim = await runtimeUnits.claimRuntimeUnitStart({
          ...key,
          slots: this.options.slots,
          provider: provider.name,
          image,
          isolation,
          now: this.options.now()
        });
        if (claim === "claimed") return this.startBox(unit, profile, image, isolation);
        if (claim === "no_slot") await wait(this.waitInterval(), signal);
        unit = await runtimeUnits.getRuntimeUnit(key);
        continue;
      }
      // `starting`: another worker starts it, or one that was lost did, which the sweep ends.
      await wait(this.waitInterval(), signal);
      unit = await runtimeUnits.getRuntimeUnit(key);
    }
  }

  /**
   * The image a unit's box starts from, where the profile still lets it start: its network is
   * the one the unit was written with, and a box with network on an instance with production
   * data runs on another host.
   */
  private async startable(unit: RuntimeUnit, profile: ResolvedExecutionProfile): Promise<string> {
    if (profile.network.mode === "allowlist" && this.options.pins) {
      const pinned = await this.options.pins({
        clientInstanceId: unit.clientInstanceId,
        agentRunId: unit.ownerAgentRunId,
        profile: unit.profileName
      });
      if (pinned && boxNetworkWiderThan(profile.network, pinned))
        throw boxFailure(
          "execution_profile_changed",
          `The execution profile '${unit.profileName}' reaches more hosts than when this Workflow was published. Publish it again to allow them.`
        );
    }
    if (profile.network.mode !== unit.networkMode)
      throw boxFailure(
        "execution_profile_changed",
        `The execution profile '${unit.profileName}' changed its network since this run's box was first made. Start the run again.`
      );
    if (
      profile.network.mode === "allowlist" &&
      this.options.networkNeedsSeparateHost === true &&
      !(await this.options.provider.capabilities()).separateHost
    )
      throw boxFailure(
        "separate_host_required",
        "This instance holds production data: a box with network runs only on a separate sandbox host."
      );
    const image =
      profile.image === DEFAULT_EXECUTION_PROFILE_IMAGE
        ? this.options.image
        : this.options.images?.[profile.image];
    if (image === undefined)
      throw boxFailure(
        "execution_profile_image",
        `The image '${profile.image}' of the execution profile is not one this deployment supplies.`
      );
    return image;
  }

  private async startBox(
    unit: RuntimeUnit,
    profile: ResolvedExecutionProfile,
    image: string,
    isolation: BoxIsolation
  ): Promise<{ ref: BoxRef; restarted: boolean }> {
    const { runtimeUnits, provider } = this.options;
    const key = { clientInstanceId: unit.clientInstanceId, id: unit.id };
    this.synced.delete(unit.id);
    let ref: BoxRef;
    try {
      // What an earlier start left, which the sweep may not have taken yet.
      if (unit.providerRef)
        await provider.discard({ unitId: unit.id, providerRef: unit.providerRef });
      ref = await provider.ensure({
        unitId: unit.id,
        instanceId: unit.clientInstanceId,
        template: { profile: profile.box.name, revision: profile.box.revision },
        image,
        expiresAt: unit.expiresAt,
        resources: {
          cpu: profile.box.cpu,
          memoryBytes: profile.box.memoryBytes,
          pids: profile.box.pids,
          diskBytes: profile.box.diskBytes
        },
        network: profile.network,
        isolation
      });
      await provider.exec(ref, {
        argv: ["mkdir", "-p", ...STANDARD_WORKSPACE_DIRECTORIES],
        cwd: BOX_WORKSPACE,
        env: { PATH: DEFAULT_WORKSPACE_COMMAND_PATH, HOME: BOX_HOME },
        timeoutMs: 30_000,
        outputCapBytes: 4096
      });
    } catch (error) {
      await runtimeUnits.endRuntimeUnit({
        ...key,
        state: "failed",
        endReason: "start_failed",
        now: this.options.now()
      });
      if (error instanceof BoxProviderError)
        throw boxFailure(error.code, `The workspace's box could not be started: ${error.message}`);
      throw error;
    }
    if (
      !(await runtimeUnits.markRuntimeUnitReady({
        ...key,
        providerRef: ref.providerRef,
        now: this.options.now()
      }))
    ) {
      await provider.discard(ref);
      throw boxFailure("WORKSPACE_BOX_ENDED", "The box of this run ended while it started.");
    }
    return { ref, restarted: unit.lastUsedAt !== undefined };
  }

  /**
   * Every box runs `sandboxed` where the provider can; a box without network falls back to the
   * engine's default runtime with today's hardening.
   */
  private chooseIsolation(): Promise<BoxIsolation> {
    this.isolation ??= this.options.provider
      .capabilities()
      .then((capabilities) => (capabilities.sandboxedRuntime ? "sandboxed" : "standard"))
      .catch((error: unknown) => {
        this.isolation = undefined;
        throw error;
      });
    return this.isolation;
  }

  /** Puts what the record changed since the box's last sync, and removes what it deleted. */
  private async syncIn(
    command: WorkspaceCommand,
    workspace: ExecutionWorkspace,
    ref: BoxRef,
    fence: Fence
  ): Promise<{ state: SyncState; dirty: Set<string> }> {
    const { provider } = this.options;
    const record = (
      await this.options.stores.executionWorkspaces.listWorkspaceFiles({
        clientInstanceId: command.clientInstanceId,
        workspaceId: workspace.id
      })
    ).filter((file) => isBoxRecordPath(file.path));
    const known = this.synced.get(ref.unitId);
    let state: SyncState;
    let toPut: WorkspaceFile[];
    let toRemove: string[];
    if (known?.providerRef === ref.providerRef) {
      state = known;
      toPut = record.filter((file) => known.record.get(file.path) !== file.checksum);
      const kept = new Set(record.map((file) => file.path));
      toRemove = [...known.record.keys()].filter((path) => !kept.has(path));
    } else {
      // A box this worker has not synced: what it holds is made the record's, whole.
      const listing = await this.list(ref, fence);
      const kept = new Set(record.map((file) => file.path));
      state = { providerRef: ref.providerRef, record: new Map(), listing, skills: "" };
      toPut = record;
      toRemove = [...listing.keys()].filter((path) => !kept.has(path));
    }
    await assertHeld(fence);
    if (toRemove.length > 0) await provider.removeFiles(ref, toRemove);
    for (const path of toRemove) {
      state.record.delete(path);
      state.listing.delete(path);
    }
    if (toPut.length > 0) {
      const { byteStore } = this.options;
      await provider.putFiles(
        ref,
        (async function* (): AsyncGenerator<BoxFileIn> {
          for (const file of toPut)
            yield { path: file.path, bytes: await readObjectBytes(byteStore, file.objectKey) };
        })()
      );
    }
    for (const file of toPut) state.record.set(file.path, file.checksum);
    this.remember(ref.unitId, state);
    return { state, dirty: new Set(toPut.map((file) => file.path)) };
  }

  /** Puts the run's skills into the box's skills area once per set. */
  private async putSkills(
    ref: BoxRef,
    state: SyncState,
    lease: SkillFolderLease | undefined
  ): Promise<void> {
    const folders = lease?.folders ?? [];
    const key = folders.map((folder) => `${folder.name}:${folder.directory}`).join("\n");
    if (key === state.skills) return;
    const files: BoxFileIn[] = [];
    for (const folder of folders) {
      for (const path of await filesBelow(folder.directory))
        files.push({
          path: `${folder.name}/${path}`,
          bytes: await readFile(join(folder.directory, path))
        });
    }
    await this.options.provider.putFiles(ref, files, { area: "skills" });
    state.skills = key;
  }

  /**
   * Lists the box after the command, reads back what differs from the last listing and records
   * it; deletes from the record what is gone. A file beyond the workspace's limit is left in
   * the box unrecorded, and the result names it.
   */
  private async syncOut(
    command: WorkspaceCommand,
    workspace: ExecutionWorkspace,
    ref: BoxRef,
    state: SyncState,
    dirty: ReadonlySet<string>,
    maxBytes: number,
    fence: Fence
  ): Promise<{
    changed: Array<{ file: WorkspaceFile; output: WorkspaceCommandChangedFile }>;
    notes: string[];
  }> {
    const { stores, byteStore, telemetry, now } = this.options;
    // What the box held of the record before the command: only those paths can the command
    // have deleted. A file a file tool recorded meanwhile was never in the box.
    const inBox = new Set(state.record.keys());
    const listing = await this.list(ref, fence);
    const record = new Map(
      (
        await stores.executionWorkspaces.listWorkspaceFiles({
          clientInstanceId: command.clientInstanceId,
          workspaceId: workspace.id
        })
      ).map((file) => [file.path, file])
    );
    const notes: string[] = [];
    const unrecorded: string[] = [];
    const toRead: string[] = [];
    let total = 0;
    for (const [path, listed] of [...listing].sort(([left], [right]) =>
      left.localeCompare(right)
    )) {
      if (!isBoxRecordPath(path)) continue;
      // A file that is not recorded takes nothing of the record's bound.
      if (!isRecordablePath(path) || total + listed.size > maxBytes) {
        unrecorded.push(path);
        continue;
      }
      total += listed.size;
      if (dirty.has(path) || state.listing.get(path)?.signature !== listed.signature)
        toRead.push(path);
    }
    const changed: Array<{ file: WorkspaceFile; output: WorkspaceCommandChangedFile }> = [];
    const asked = new Set(toRead);
    const readPaths = new Set<string>();
    // Nothing runs in the box now: the files are as listed, and no more bytes can come.
    const readBytes = toRead.reduce((sum, path) => sum + (listing.get(path)?.size ?? 0), 0);
    await assertHeld(fence);
    for await (const read of this.options.provider.getFiles(ref, toRead, {
      maxBytes: readBytes
    })) {
      if (!asked.has(read.path) || readPaths.has(read.path)) continue;
      readPaths.add(read.path);
      const checksum = createWorkspaceChecksum(read.bytes);
      const known = record.get(read.path);
      state.record.set(read.path, checksum);
      if (known?.checksum === checksum && known.byteSize === read.bytes.byteLength) continue;
      const mimeType = mediaTypeOfFileName(read.path);
      const stored = await putWorkspaceFile(byteStore, {
        clientInstanceId: command.clientInstanceId,
        conversationId: workspace.conversationId,
        workspaceId: workspace.id,
        commandId: command.id,
        path: read.path,
        bytes: read.bytes,
        checksum,
        mimeType
      });
      const file = await upsertStoredWorkspaceFile(
        stores.executionWorkspaces,
        byteStore,
        telemetry,
        {
          clientInstanceId: command.clientInstanceId,
          workspaceId: workspace.id,
          path: read.path,
          objectKey: stored.objectKey,
          byteSize: read.bytes.byteLength,
          checksum,
          mimeType,
          metadata: { ...known?.metadata, source: "workspace.exec" },
          lastCommandId: command.id,
          updatedAt: now()
        }
      );
      changed.push({
        file,
        output: {
          path: read.path,
          byteSize: read.bytes.byteLength,
          checksum,
          objectKey: stored.objectKey,
          mimeType
        }
      });
    }
    await assertHeld(fence);
    for (const path of record.keys()) {
      if (!inBox.has(path) || !isBoxRecordPath(path) || listing.has(path) || isIgnored(path))
        continue;
      await stores.executionWorkspaces.deleteWorkspaceFile({
        clientInstanceId: command.clientInstanceId,
        workspaceId: workspace.id,
        path,
        lastCommandId: command.id,
        deletedAt: now()
      });
      state.record.delete(path);
    }
    if (unrecorded.length > 0)
      notes.push(
        `These files stay in the box but are not saved to the workspace, which keeps at most ${String(Math.floor(maxBytes / (1024 * 1024)))} MiB; nothing can file or show them, and an older saved copy may remain: ${namePaths(unrecorded)}.`
      );
    // A file the box user cannot read stays in the box unsaved; the next command tries again.
    const unread = toRead.filter((path) => !readPaths.has(path));
    for (const path of unread) listing.delete(path);
    if (unread.length > 0)
      notes.push(
        `These files could not be read, so they are not saved to the workspace and an older saved copy may remain; make them readable to save them: ${namePaths(unread)}.`
      );
    state.listing = listing;
    this.remember(ref.unitId, state);
    return { changed, notes };
  }

  private async promote(
    command: WorkspaceCommand,
    changed: Array<{ file: WorkspaceFile; output: WorkspaceCommandChangedFile }>
  ): Promise<WorkspaceCommandPromotedArtifact[]> {
    const promoted: WorkspaceCommandPromotedArtifact[] = [];
    for (const expected of command.expectedOutputs) {
      if (!expected.promote) continue;
      const match = changed.find((file) => file.output.path === expected.path);
      if (!match?.output.objectKey) continue;
      const artifact = await promoteWorkspaceFile(this.options.stores, {
        file: match.file,
        kind: expected.kind ?? "workspace.file",
        filename: expected.path.split("/").pop() ?? expected.path,
        mimeType: match.output.mimeType ?? "application/octet-stream",
        commandId: command.id,
        now: this.options.now
      });
      match.output.artifactId = artifact.id;
      promoted.push({
        artifactId: artifact.id,
        path: match.output.path,
        kind: artifact.kind,
        mimeType: artifact.mimeType
      });
    }
    return promoted;
  }

  /** The regular files of the box's workspace, by the fixed helper. */
  private async list(ref: BoxRef, fence: Fence): Promise<Map<string, ListedFile>> {
    const result = await this.options.provider.exec(
      ref,
      {
        argv: ["/bin/sh", "-c", LISTING_SCRIPT],
        cwd: "/",
        env: { PATH: DEFAULT_WORKSPACE_COMMAND_PATH, HOME: BOX_HOME, WORKSPACE_DIR: BOX_WORKSPACE },
        timeoutMs: LISTING_TIMEOUT_MS,
        outputCapBytes: LISTING_MAX_BYTES
      },
      { stillHeld: fence }
    );
    if (result.exitCode !== 0 || result.truncated)
      throw boxFailure(
        "WORKSPACE_BOX_LISTING_FAILED",
        result.truncated
          ? "The workspace holds too many files to list."
          : "The files of the workspace could not be listed."
      );
    const listing = new Map<string, ListedFile>();
    for (const record of result.stdout.split("\0")) {
      if (record === "") continue;
      const [inode = "", size = "", ctime = "", ...rest] = record.split("\t");
      const path = rest.join("\t");
      const bytes = Number(size);
      if (path === "" || !Number.isFinite(bytes)) continue;
      listing.set(path, { signature: `${inode}:${size}:${ctime}`, size: bytes });
    }
    return withoutBrowserProfiles(listing);
  }

  private waitInterval(): number {
    return this.options.waitIntervalMs ?? DEFAULT_WAIT_INTERVAL_MS;
  }

  private remember(unitId: RuntimeUnitId, state: SyncState): void {
    this.synced.delete(unitId);
    this.synced.set(unitId, state);
    if (this.synced.size > SYNC_STATES) {
      const oldest = this.synced.keys().next().value;
      if (oldest !== undefined) this.synced.delete(oldest);
    }
  }

  /** One pass of the sweep of this instance's boxes. */
  sweep(
    clientInstanceId: ClientInstanceId,
    logger?: Pick<Logger, "warn">
  ): Promise<RuntimeUnitSweepResult> {
    return sweepRuntimeUnits({
      clientInstanceId,
      runtimeUnits: this.options.runtimeUnits,
      provider: this.options.provider,
      now: this.options.now,
      ...(logger ? { logger } : {}),
      onDiscarded: (unitId) => this.synced.delete(unitId)
    });
  }
}

/**
 * One note per host the box's egress proxy refused during the command, so the agent and the run
 * page see why a download failed: host and port, nothing of what was asked.
 */
function blockedNotes(refusals: readonly { host: string; port: number }[]): string[] {
  const hosts = [
    ...new Set(
      refusals.map((refusal) =>
        refusal.host === ""
          ? `an address (port ${String(refusal.port)})`
          : `${refusal.host}:${String(refusal.port)}`
      )
    )
  ];
  const more =
    hosts.length > BLOCKED_NOTES ? [`blocked: ${String(hosts.length - BLOCKED_NOTES)} more`] : [];
  return [...hosts.slice(0, BLOCKED_NOTES).map((host) => `blocked: ${host}`), ...more];
}

/** The error of a command by how it ended, each limit with its own code. */
function commandError(
  command: WorkspaceCommand,
  result: {
    exitCode: number | null;
    timedOut: boolean;
    outOfMemory: boolean;
    outOfProcesses: boolean;
    outOfDisk: boolean;
  },
  commandTimeoutSeconds: number
): { error: WorkspaceCommandError } | undefined {
  if (result.timedOut)
    return {
      error: workspaceCommandError(
        "WORKSPACE_COMMAND_TIMEOUT",
        "Workspace command exceeded the configured timeout",
        "timeout",
        { timeoutSeconds: Math.min(command.limits.timeoutSeconds, commandTimeoutSeconds) }
      )
    };
  if (result.outOfMemory)
    return {
      error: workspaceCommandError(
        "WORKSPACE_COMMAND_OUT_OF_MEMORY",
        "A process of the command was ended because the box ran out of memory",
        "runner_error"
      )
    };
  if (result.outOfProcesses)
    return {
      error: workspaceCommandError(
        "WORKSPACE_COMMAND_PROCESS_LIMIT",
        "The command started more processes than the box allows",
        "runner_error"
      )
    };
  if (result.exitCode !== 0 && result.outOfDisk)
    return {
      error: workspaceCommandError(
        "WORKSPACE_COMMAND_DISK_FULL",
        "The box's disk is full: delete files before writing more",
        "runner_error"
      )
    };
  if (result.exitCode !== 0)
    return {
      error: workspaceCommandError(
        "WORKSPACE_COMMAND_EXIT_NONZERO",
        `Workspace command exited with code ${String(result.exitCode)}`,
        "runner_error",
        { exitCode: result.exitCode }
      )
    };
  return undefined;
}

function cancelledError(signal: AbortSignal): WorkspaceCommandError {
  const reason = signal.reason;
  return workspaceCommandError(
    "WORKSPACE_COMMAND_CANCELLED",
    typeof reason === "string" ? reason : "Workspace command was cancelled",
    "cancelled"
  );
}

function boxCwd(cwd: string | undefined): string {
  if (!cwd) return BOX_WORKSPACE;
  const normalized = normalizeWorkspaceDirectory(cwd, { maxPathLength: 512 });
  if (normalized.status === "failed")
    throw new WorkspaceRunnerFailure("WORKSPACE_CWD_REJECTED", normalized.message, "runner_error");
  return normalized.value === "." ? BOX_WORKSPACE : `${BOX_WORKSPACE}/${normalized.value}`;
}

/** A path the box's sync keeps: every path but the project folder, which a step never has. */
function isBoxRecordPath(path: string): boolean {
  return path !== "project" && !path.startsWith("project/");
}

/** A path the record can hold. */
function isRecordablePath(path: string): boolean {
  return normalizeWorkspaceFilePath(path, { maxPathLength: 512 }).status === "success";
}

function isIgnored(path: string): boolean {
  return path.split("/").some((segment) => BOX_IGNORED_FOLDERS.includes(segment));
}

/**
 * The listing without the folders a browser keeps a profile in, such as one a script named
 * with `--user-data-dir` under the workspace (AW-6): its cookies and logins are never saved as
 * files of the step. Chromium marks such a folder with `Local State` and keeps its cookies in
 * `Default/Cookies`.
 */
export function withoutBrowserProfiles<T>(listing: Map<string, T>): Map<string, T> {
  const profiles = new Set<string>();
  for (const path of listing.keys()) {
    const segments = path.split("/");
    const name = segments.at(-1);
    if (name === "Local State" && segments.length > 1)
      profiles.add(segments.slice(0, -1).join("/"));
    if (name === "Cookies" && segments.at(-2) === "Default" && segments.length > 2)
      profiles.add(segments.slice(0, -2).join("/"));
  }
  if (profiles.size === 0) return listing;
  const inProfile = (path: string) =>
    [...profiles].some((profile) => path.startsWith(`${profile}/`));
  return new Map([...listing].filter(([path]) => !inProfile(path)));
}

async function filesBelow(directory: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await filesBelow(directory, path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function wait(milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, milliseconds);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}
