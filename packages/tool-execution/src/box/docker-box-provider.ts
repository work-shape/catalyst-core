import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  BoxProviderError,
  assertBoxCommandEnv,
  asRuntimeUnitId,
  isBoxRelativePath,
  type BoxCommand,
  type BoxCommandResult,
  type BoxFileArea,
  type BoxFileIn,
  type BoxFileOut,
  type BoxProvider,
  type BoxProviderCapabilities,
  type BoxRef,
  type BoxSpec,
  type BoxStatus
} from "@work-shape/catalyst-core";
import { runSpawnedProcess } from "../workspace-command-executor";
import { BOX_HOME_BYTES, BOX_SKILLS_BYTES, BOX_TMP_BYTES } from "./box-profile";
import { readTar, writeTar } from "./box-tar";

// One container per box (agent-workspace.md, The Docker provider). The hardening of the
// per-command runner unchanged: no network, all capabilities dropped, no new privileges, no
// IPC, a read-only root. Beside it: `/workspace` and `/home/agent` are file systems in memory
// of the box user, sized by the spec, so the kernel holds the disk; `/skills` is root's and
// read-only to the box user. The container's own process is root's `sleep` under `--init`,
// which ends at the spec's `expiresAt`: the engine itself ends a box the sweep missed. Every
// command runs as the box user, and after it every process of that user is killed, which the
// root idle process survives.

/** The box user: the runner images' user, never root. */
export const BOX_USER = { uid: 10001, gid: 10001 } as const;
export const BOX_WORKSPACE = "/workspace";
export const BOX_HOME = "/home/agent";
export const BOX_SKILLS = "/skills";
/** Below this many free bytes a file system of the box counts as full. */
const FULL_DISK_BYTES = 64 * 1024;
/** Processes the cleanup may start beyond the limit when a command left the box full of them. */
const CLEANUP_PIDS = 64;
const ENGINE_CALL_MS = 60_000;
const FILE_CALL_MS = 5 * 60_000;
const NAME_PREFIX = "catalyst-box";
const LABEL_INSTANCE = "catalyst.instance";
const LABEL_UNIT = "catalyst.unit";
const LABEL_KIND = "catalyst.kind";
/**
 * What a tar stream adds to the bytes of the files in it: per file a header, a pax header with
 * the long name and times, and padding; at its end the last record.
 */
const TAR_BYTES_PER_FILE = 8 * 1024;
const TAR_END_BYTES = 20 * 1024;

export interface DockerBoxProviderOptions {
  dockerPath?: string;
  /** The engine, such as `tcp://host:2376`. Absent means the local one. */
  endpoint?: string;
  /** Only tests change it, for an image without the runner's user. */
  boxUser?: { uid: number; gid: number };
}

interface CallResult {
  exitCode: number;
  stdout: Buffer;
  stderr: string;
}

/** The counters of the box's control group that say how a command ended. */
interface BoxCounters {
  oomKills: number;
  pidsMax: number;
}

const COUNTERS_SCRIPT =
  'for f in memory.events pids.events; do sed "s/^/$f /" /sys/fs/cgroup/$f 2>/dev/null; done; exit 0';
const DISK_SCRIPT = `for d in ${BOX_WORKSPACE} ${BOX_HOME} /tmp /var/tmp; do printf 'disk %s %s\\n' "$d" "$(stat -f -c '%a %S' "$d" 2>/dev/null)"; done`;
/** Kills every process of the box user but itself, then reads how the command ended. */
const AFTER_SCRIPT = `kill -s KILL -- -1 2>/dev/null; ${COUNTERS_SCRIPT.replace("; exit 0", "")}; ${DISK_SCRIPT}; exit 0`;

export class DockerBoxProvider implements BoxProvider {
  readonly name = "docker";
  private readonly dockerPath: string;
  private readonly endpoint?: string;
  private readonly user: { uid: number; gid: number };
  private capabilitiesRead?: Promise<BoxProviderCapabilities>;
  /** The process limit of each box this provider started, for the cleanup. */
  private readonly pids = new Map<string, number>();

  constructor(options: DockerBoxProviderOptions = {}) {
    this.dockerPath = options.dockerPath ?? "docker";
    this.endpoint = options.endpoint;
    this.user = options.boxUser ?? BOX_USER;
    if (this.user.uid <= 0 || this.user.gid <= 0)
      throw new Error("A box's commands never run as root.");
  }

  capabilities(): Promise<BoxProviderCapabilities> {
    this.capabilitiesRead ??= this.readCapabilities().catch((error: unknown) => {
      this.capabilitiesRead = undefined;
      throw error;
    });
    return this.capabilitiesRead;
  }

  private async readCapabilities(): Promise<BoxProviderCapabilities> {
    const [runtimes, version] = await Promise.all([
      this.call(["info", "--format", "{{json .Runtimes}}"], { timeoutMs: ENGINE_CALL_MS }),
      this.call(["version", "--format", "{{.Server.Version}}"], { timeoutMs: ENGINE_CALL_MS })
    ]);
    if (runtimes.exitCode !== 0 || version.exitCode !== 0)
      throw new BoxProviderError("box_start_failed", "The Docker engine did not answer.");
    const parsed = runtimesSchema.safeParse(parseJson(runtimes.stdout.toString("utf8")));
    const names = parsed.success ? Object.keys(parsed.data) : [];
    return {
      sandboxedRuntime: names.includes("runsc"),
      separateHost: this.endpoint !== undefined,
      internalDnsSafe: engineKeepsInternalDns(version.stdout.toString("utf8").trim()),
      diskQuota: true
    };
  }

  async ensure(spec: BoxSpec): Promise<BoxRef> {
    if (spec.network.mode !== "none")
      throw new BoxProviderError(
        "network_not_supported_yet",
        "A box with network is not supported yet."
      );
    if (spec.isolation === "sandboxed" && !(await this.capabilities()).sandboxedRuntime)
      throw new BoxProviderError(
        "sandboxed_runtime_unavailable",
        "The engine has no sandboxed runtime."
      );
    // Never one that runs already: a start that was lost may have left one, whose processes
    // and files nobody knows. Every box is new.
    for (const box of await this.listByLabel(`${LABEL_UNIT}=${spec.unitId}`))
      await this.removeContainer(box.name);
    const name = dockerName(`${NAME_PREFIX}-${spec.unitId}-${randomBytes(3).toString("hex")}`);
    const seconds = Math.max(1, Math.ceil((Date.parse(spec.expiresAt) - Date.now()) / 1000));
    const { uid, gid } = this.user;
    // The workspace takes at most half of the box's memory, which its files share.
    const workspaceBytes = Math.min(
      spec.resources.diskBytes,
      Math.floor(spec.resources.memoryBytes / 2)
    );
    const started = await this.call(
      [
        "run",
        "--detach",
        "--name",
        name,
        "--label",
        `${LABEL_INSTANCE}=${spec.instanceId}`,
        "--label",
        `${LABEL_UNIT}=${spec.unitId}`,
        "--label",
        `${LABEL_KIND}=agent_box`,
        ...(spec.isolation === "sandboxed" ? ["--runtime", "runsc"] : []),
        "--init",
        "--user",
        "0:0",
        "--network",
        "none",
        "--cpus",
        String(spec.resources.cpu),
        // The box's file systems are memory too, which the kernel charges to the box: they live
        // inside its limit, so a box never takes more than the memory it is given.
        "--memory",
        String(spec.resources.memoryBytes),
        // No swap beyond the memory: a command that allocates without end is ended at it.
        "--memory-swap",
        String(spec.resources.memoryBytes),
        "--pids-limit",
        String(spec.resources.pids),
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--ipc",
        "none",
        "--read-only",
        "--tmpfs",
        `/tmp:rw,nosuid,nodev,size=${String(BOX_TMP_BYTES)},mode=1777`,
        "--tmpfs",
        `/var/tmp:rw,nosuid,nodev,size=${String(BOX_TMP_BYTES)},mode=1777`,
        "--tmpfs",
        `${BOX_WORKSPACE}:rw,nosuid,nodev,size=${String(workspaceBytes)},uid=${String(uid)},gid=${String(gid)},mode=0700`,
        "--tmpfs",
        `${BOX_HOME}:rw,nosuid,nodev,size=${String(BOX_HOME_BYTES)},uid=${String(uid)},gid=${String(gid)},mode=0700`,
        "--tmpfs",
        `${BOX_SKILLS}:rw,nosuid,nodev,size=${String(BOX_SKILLS_BYTES)},mode=0755`,
        "--workdir",
        BOX_WORKSPACE,
        "--stop-timeout",
        "1",
        spec.image,
        "sleep",
        String(seconds)
      ],
      { timeoutMs: FILE_CALL_MS }
    );
    if (started.exitCode !== 0) {
      await this.removeContainer(name).catch(() => undefined);
      throw new BoxProviderError(
        "box_start_failed",
        `The box could not be started: ${started.stderr.trim().slice(0, 500)}`
      );
    }
    this.pids.set(name, spec.resources.pids);
    return { unitId: spec.unitId, providerRef: name };
  }

  async exec(
    ref: BoxRef,
    command: BoxCommand,
    options: { signal?: AbortSignal; stillHeld?: () => Promise<boolean> } = {}
  ): Promise<BoxCommandResult> {
    assertBoxCommandEnv(command.env);
    if (command.argv.length === 0) throw new Error("A box command needs a program.");
    const before = parseCounters(
      (await this.boxCall(["exec", ref.providerRef, "/bin/sh", "-c", COUNTERS_SCRIPT])).stdout
    );
    const startedAt = Date.now();
    const envArgs = Object.entries(command.env)
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([key, value]) => ["--env", `${key}=${value}`]);
    const ran = await runSpawnedProcess({
      executable: this.dockerPath,
      args: [
        ...this.endpointArgs(),
        "exec",
        "--user",
        `${String(this.user.uid)}:${String(this.user.gid)}`,
        "--workdir",
        command.cwd,
        ...envArgs,
        ref.providerRef,
        ...command.argv
      ],
      timeoutSeconds: Math.max(1, Math.ceil(command.timeoutMs / 1000)),
      maxStdoutBytes: command.outputCapBytes,
      maxStderrBytes: command.outputCapBytes,
      ...(options.signal ? { signal: options.signal } : {})
    });
    const durationMs = Date.now() - startedAt;
    // The processes are ended only while the box is still this command's: a late worker never
    // ends those of the command that took the box over.
    if (options.stillHeld && !(await options.stillHeld()))
      throw new BoxProviderError("box_superseded", "A later command took over the box.");
    const after = await this.cleanUp(ref);
    if (ran.spawnError) throw ran.spawnError;
    // A box that went away during the command is known by the clean-up above, which fails as
    // `box_gone`: the command's own output may say anything.
    return {
      exitCode: ran.timeoutKind || ran.cancelled ? null : ran.exitCode,
      stdout: ran.stdoutPreview,
      stderr: ran.stderrPreview,
      truncated: ran.truncated.stdout || ran.truncated.stderr,
      timedOut: ran.timeoutKind !== undefined,
      outOfMemory: before && after.counters ? after.counters.oomKills > before.oomKills : false,
      outOfProcesses: before && after.counters ? after.counters.pidsMax > before.pidsMax : false,
      outOfDisk: after.diskFull,
      durationMs
    };
  }

  /**
   * Kills every process of the box user but the idle process. A command that left the box at
   * its process limit leaves no room for the kill, so the limit is raised for it and set back.
   */
  private async cleanUp(
    ref: BoxRef
  ): Promise<{ counters: BoxCounters | undefined; diskFull: boolean }> {
    const after = () =>
      this.call(
        [
          "exec",
          "--user",
          `${String(this.user.uid)}:${String(this.user.gid)}`,
          ref.providerRef,
          "/bin/bash",
          "-c",
          AFTER_SCRIPT
        ],
        { timeoutMs: ENGINE_CALL_MS }
      );
    let result = await after();
    if (result.exitCode !== 0 && !isGone(result.stderr)) {
      const limit = this.pids.get(ref.providerRef) ?? (await this.readPidsLimit(ref));
      await this.call(["update", "--pids-limit", String(limit + CLEANUP_PIDS), ref.providerRef], {
        timeoutMs: ENGINE_CALL_MS
      });
      try {
        result = await after();
      } finally {
        await this.call(["update", "--pids-limit", String(limit), ref.providerRef], {
          timeoutMs: ENGINE_CALL_MS
        });
      }
    }
    if (result.exitCode !== 0) {
      if (isGone(result.stderr)) throw new BoxProviderError("box_gone", "The box no longer runs.");
      throw new BoxProviderError(
        "box_io_failed",
        "The processes of the last command could not be ended."
      );
    }
    const text = result.stdout.toString("utf8");
    return { counters: parseCounters(result.stdout), diskFull: parseDiskFull(text) };
  }

  private async readPidsLimit(ref: BoxRef): Promise<number> {
    const read = await this.call(
      ["inspect", "--format", "{{.HostConfig.PidsLimit}}", ref.providerRef],
      { timeoutMs: ENGINE_CALL_MS }
    );
    const limit = Number(read.stdout.toString("utf8").trim());
    return Number.isInteger(limit) && limit > 0 ? limit : 128;
  }

  async putFiles(
    ref: BoxRef,
    files: AsyncIterable<BoxFileIn> | Iterable<BoxFileIn>,
    options: { area: BoxFileArea } = { area: "workspace" }
  ): Promise<void> {
    const collected: BoxFileIn[] = [];
    for await (const file of files) {
      if (!isBoxRelativePath(file.path))
        throw new BoxProviderError(
          "box_io_failed",
          `The path '${file.path}' cannot go into a box.`
        );
      collected.push(file);
    }
    if (collected.length === 0) return;
    const skills = options.area === "skills";
    // The skills area is root's: only root writes it, and the box user reads it.
    const user = skills ? "0:0" : `${String(this.user.uid)}:${String(this.user.gid)}`;
    const result = await this.call(
      [
        "exec",
        "--interactive",
        "--user",
        user,
        ref.providerRef,
        "tar",
        "-x",
        "-f",
        "-",
        "-C",
        skills ? BOX_SKILLS : BOX_WORKSPACE,
        "--no-same-owner",
        "--no-same-permissions"
      ],
      { input: writeTar(collected), timeoutMs: FILE_CALL_MS }
    );
    if (result.exitCode !== 0) {
      if (isGone(result.stderr)) throw new BoxProviderError("box_gone", "The box no longer runs.");
      throw new BoxProviderError(
        "box_io_failed",
        `Files could not be put into the box: ${result.stderr.trim().slice(0, 300)}`
      );
    }
  }

  async removeFiles(ref: BoxRef, paths: readonly string[]): Promise<void> {
    const safe = paths.filter(isBoxRelativePath);
    if (safe.length === 0) return;
    const result = await this.call(
      [
        "exec",
        "--interactive",
        "--user",
        `${String(this.user.uid)}:${String(this.user.gid)}`,
        "--workdir",
        BOX_WORKSPACE,
        ref.providerRef,
        "xargs",
        "-0",
        "-r",
        "rm",
        "-rf",
        "--"
      ],
      { input: [Buffer.from(safe.join("\0"), "utf8")], timeoutMs: FILE_CALL_MS }
    );
    if (result.exitCode !== 0)
      throw new BoxProviderError("box_io_failed", "Files could not be removed from the box.");
  }

  async *getFiles(
    ref: BoxRef,
    paths: readonly string[],
    limits: { maxBytes: number }
  ): AsyncIterable<BoxFileOut> {
    const safe = paths.filter(isBoxRelativePath);
    if (safe.length === 0) return;
    const child = spawn(
      this.dockerPath,
      [
        ...this.endpointArgs(),
        "exec",
        "--interactive",
        "--user",
        `${String(this.user.uid)}:${String(this.user.gid)}`,
        "--workdir",
        BOX_WORKSPACE,
        ref.providerRef,
        "tar",
        "-c",
        "-f",
        "-",
        "--format=posix",
        "--no-recursion",
        // A second name of a file comes with its bytes, never as a link to the first.
        "--hard-dereference",
        "--null",
        // A name that starts with `-` is a name, never an option.
        "--verbatim-files-from",
        "-T",
        "-"
      ],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString("utf8");
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(Buffer.from(safe.join("\0"), "utf8"));
    const exited = new Promise<number>((resolve) => {
      child.on("close", (code) => resolve(code ?? 1));
      child.on("error", () => resolve(127));
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), FILE_CALL_MS);
    try {
      yield* readTar(child.stdout as AsyncIterable<Buffer>, {
        maxFileBytes: limits.maxBytes,
        maxTotalBytes: limits.maxBytes + safe.length * TAR_BYTES_PER_FILE + TAR_END_BYTES
      });
    } finally {
      child.stdout.destroy();
      clearTimeout(timer);
    }
    // tar exits 1 where a file changed as it read it, and 2 where one was gone: what it read
    // is whole, and what it did not read is left out.
    const code = await exited;
    if (code > 2 || isGone(stderr))
      throw new BoxProviderError("box_io_failed", "Files could not be read from the box.");
  }

  async status(ref: BoxRef): Promise<BoxStatus> {
    const result = await this.call(["inspect", "--format", "{{.State.Status}}", ref.providerRef], {
      timeoutMs: ENGINE_CALL_MS
    });
    if (result.exitCode !== 0) {
      if (isGone(result.stderr)) return "gone";
      throw new BoxProviderError("box_io_failed", "The engine did not say how the box is.");
    }
    switch (result.stdout.toString("utf8").trim()) {
      case "running":
        return "ready";
      case "created":
      case "restarting":
        return "starting";
      case "exited":
      case "paused":
        return "stopped";
      default:
        return "failed";
    }
  }

  async stop(ref: BoxRef): Promise<void> {
    await this.call(["stop", "--time", "1", ref.providerRef], { timeoutMs: ENGINE_CALL_MS });
  }

  async discard(ref: BoxRef): Promise<void> {
    await this.removeContainer(ref.providerRef);
    this.pids.delete(ref.providerRef);
  }

  async list(selector: { instanceId: string }): Promise<readonly BoxRef[]> {
    const boxes = await this.listByLabel(`${LABEL_INSTANCE}=${selector.instanceId}`);
    return boxes
      .filter((box) => box.unitId !== "")
      .map((box) => ({ unitId: asRuntimeUnitId(box.unitId), providerRef: box.name }));
  }

  private async listByLabel(
    label: string
  ): Promise<Array<{ name: string; unitId: string; instanceId: string; running: boolean }>> {
    const result = await this.call(
      [
        "ps",
        "--all",
        "--filter",
        `label=${label}`,
        "--filter",
        `label=${LABEL_UNIT}`,
        "--format",
        `{{.Names}}\t{{.Label "${LABEL_UNIT}"}}\t{{.Label "${LABEL_INSTANCE}"}}\t{{.State}}`
      ],
      { timeoutMs: ENGINE_CALL_MS }
    );
    if (result.exitCode !== 0)
      throw new BoxProviderError("box_io_failed", "The engine did not list the boxes.");
    return result.stdout
      .toString("utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => {
        const [name = "", unitId = "", instanceId = "", state = ""] = line.split("\t");
        return { name, unitId, instanceId, running: state === "running" };
      });
  }

  private async removeContainer(name: string): Promise<void> {
    const result = await this.call(["rm", "--force", "--volumes", name], {
      timeoutMs: ENGINE_CALL_MS
    });
    if (result.exitCode !== 0 && !isGone(result.stderr))
      throw new BoxProviderError("box_io_failed", "The engine did not remove the box.");
  }

  /** A call of the engine on the box that fails as `box_gone` where it no longer runs. */
  private async boxCall(args: string[]): Promise<CallResult> {
    const result = await this.call(args, { timeoutMs: ENGINE_CALL_MS });
    if (result.exitCode !== 0 && isGone(result.stderr))
      throw new BoxProviderError("box_gone", "The box no longer runs.");
    return result;
  }

  private endpointArgs(): string[] {
    return this.endpoint ? ["--host", this.endpoint] : [];
  }

  /** One call of the Docker client, its input streamed in and its output held. */
  private call(
    args: string[],
    options: { input?: Iterable<Buffer>; timeoutMs: number }
  ): Promise<CallResult> {
    return new Promise((resolve) => {
      const child = spawn(this.dockerPath, [...this.endpointArgs(), ...args], {
        stdio: ["pipe", "pipe", "pipe"]
      });
      const out: Buffer[] = [];
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 16 * 1024) stderr += chunk.toString("utf8");
      });
      child.stdin.on("error", () => undefined);
      const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs);
      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ exitCode: 127, stdout: Buffer.alloc(0), stderr: error.message });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? 1, stdout: Buffer.concat(out), stderr });
      });
      // A write that fails ends the call: the engine's exit then says what went wrong.
      (async () => {
        for (const chunk of options.input ?? []) {
          if (!child.stdin.write(chunk))
            await new Promise<void>((done) => {
              child.stdin.once("drain", done);
              child.stdin.once("close", done);
            });
        }
        child.stdin.end();
      })().catch(() => child.kill("SIGKILL"));
    });
  }
}

const runtimesSchema = z.record(z.string(), z.unknown());

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Whether the engine's answer says the container is gone or not running. */
function isGone(stderr: string): boolean {
  return /No such container|is not running|is restarting|container .* is paused/iu.test(stderr);
}

/** The counters, or nothing where they could not be read: no command is judged by those. */
function parseCounters(stdout: Buffer): BoxCounters | undefined {
  let oomKills: number | undefined;
  let pidsMax: number | undefined;
  for (const line of stdout.toString("utf8").split("\n")) {
    const [file, key, value] = line.trim().split(/\s+/u);
    const count = Number(value);
    if (!Number.isFinite(count)) continue;
    if (file === "memory.events" && key === "oom_kill") oomKills = count;
    if (file === "pids.events" && key === "max") pidsMax = count;
  }
  return oomKills === undefined || pidsMax === undefined ? undefined : { oomKills, pidsMax };
}

function parseDiskFull(stdout: string): boolean {
  return stdout.split("\n").some((line) => {
    const [word, , free, size] = line.trim().split(/\s+/u);
    if (word !== "disk") return false;
    const freeBytes = Number(free) * Number(size);
    return Number.isFinite(freeBytes) && freeBytes < FULL_DISK_BYTES;
  });
}

/**
 * Whether an engine of this version keeps outside names from an internal network: 26.0.0 and
 * later, 25.0.5 and later 25, 23.0.11 and later 23 (CVE-2024-29018). 24 was never fixed.
 */
export function engineKeepsInternalDns(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(version);
  if (!match) return false;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (major >= 26) return true;
  if (major === 25) return minor > 0 || patch >= 5;
  if (major === 23) return minor > 0 || patch >= 11;
  return false;
}

function dockerName(name: string): string {
  return name.replace(/[^A-Za-z0-9_.-]/gu, "-").slice(0, 128);
}
