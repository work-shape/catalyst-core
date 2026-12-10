import { z } from "zod";
import { lstat, mkdir, readdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  assertBoxCommandEnv,
  asRuntimeUnitId,
  isBoxRelativePath,
  type BoxCommand,
  type BoxCommandResult,
  type BoxFileArea,
  type BoxFileIn,
  type BoxFileOut,
  type BoxProvider,
  BoxProviderError,
  type BoxProviderCapabilities,
  type BoxRef,
  type BoxSpec,
  type BoxStatus
} from "@work-shape/catalyst-core";
import { runSpawnedProcess } from "../workspace-command-executor";

// A box for development and tests: a directory that stays, with `workspace`, `home` and
// `skills` in it, and commands as processes of the worker. It isolates nothing and claims
// nothing; config validation keeps the `local` sandbox to development. Its commands see the
// box's paths of the worker, not `/workspace`.

const MARKER = "box.json";
const markerSchema = z.object({ unitId: z.string().min(1), instanceId: z.string() });

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export class LocalBoxProvider implements BoxProvider {
  readonly name = "local";
  private readonly root: string;

  constructor(options: { rootDirectory?: string } = {}) {
    this.root = options.rootDirectory ?? join(tmpdir(), "catalyst-boxes");
  }

  capabilities(): Promise<BoxProviderCapabilities> {
    return Promise.resolve({
      sandboxedRuntime: false,
      separateHost: false,
      internalDnsSafe: false,
      diskQuota: false
    });
  }

  /** The directory of a box, and its areas in it. */
  paths(ref: { providerRef: string }) {
    const directory = join(this.root, ref.providerRef.replace(/[^A-Za-z0-9_.-]/gu, "-"));
    return {
      directory,
      workspace: join(directory, "workspace"),
      home: join(directory, "home"),
      skills: join(directory, "skills")
    };
  }

  async ensure(spec: BoxSpec): Promise<BoxRef> {
    if (spec.network.mode !== "none")
      throw new BoxProviderError(
        "network_not_supported_yet",
        "A box with network is not supported yet."
      );
    // Every box is new: what an earlier start of the unit left is removed.
    for (const box of await this.list({ instanceId: spec.instanceId }))
      if (box.unitId === spec.unitId) await this.discard(box);
    // A name of its own per start, so what a forgotten sync knew of an earlier start is never
    // taken for this one.
    const ref = {
      unitId: spec.unitId,
      providerRef: `box-${spec.unitId}-${randomBytes(3).toString("hex")}`
    };
    const paths = this.paths(ref);
    for (const directory of [paths.workspace, paths.home, paths.skills])
      await mkdir(directory, { recursive: true });
    await writeFile(
      join(paths.directory, MARKER),
      JSON.stringify({ unitId: spec.unitId, instanceId: spec.instanceId })
    );
    return ref;
  }

  async exec(
    ref: BoxRef,
    command: BoxCommand,
    options: { signal?: AbortSignal; stillHeld?: () => Promise<boolean> } = {}
  ): Promise<BoxCommandResult> {
    assertBoxCommandEnv(command.env);
    const paths = this.paths(ref);
    const [program, ...args] = command.argv;
    if (!program) throw new Error("A box command needs a program.");
    // The box's paths, as the worker sees them.
    const local = (value: string) =>
      value
        .replace(/^\/workspace(?=\/|$)/u, paths.workspace)
        .replace(/^\/home\/agent(?=\/|$)/u, paths.home)
        .replace(/^\/skills(?=\/|$)/u, paths.skills);
    const env = Object.fromEntries(
      Object.entries(command.env).map(([key, value]) => [key, local(value)])
    );
    const ran = await runSpawnedProcess({
      executable: program,
      args,
      cwd: local(command.cwd),
      env,
      timeoutSeconds: Math.max(1, Math.ceil(command.timeoutMs / 1000)),
      maxStdoutBytes: command.outputCapBytes,
      maxStderrBytes: command.outputCapBytes,
      ...(options.signal ? { signal: options.signal } : {})
    });
    if (ran.spawnError) throw ran.spawnError;
    if (options.stillHeld && !(await options.stillHeld()))
      throw new BoxProviderError("box_superseded", "A later command took over the box.");
    return {
      exitCode: ran.timeoutKind || ran.cancelled ? null : ran.exitCode,
      stdout: ran.stdoutPreview,
      stderr: ran.stderrPreview,
      truncated: ran.truncated.stdout || ran.truncated.stderr,
      timedOut: ran.timeoutKind !== undefined,
      outOfMemory: false,
      outOfProcesses: false,
      outOfDisk: false,
      durationMs: ran.durationMs,
      egressRefusals: []
    };
  }

  async putFiles(
    ref: BoxRef,
    files: AsyncIterable<BoxFileIn> | Iterable<BoxFileIn>,
    options: { area: BoxFileArea } = { area: "workspace" }
  ): Promise<void> {
    const paths = this.paths(ref);
    const area = options.area === "skills" ? paths.skills : paths.workspace;
    for await (const file of files) {
      if (!isBoxRelativePath(file.path)) throw new Error(`The path '${file.path}' is refused.`);
      const target = join(area, file.path);
      await mkdir(dirname(target), { recursive: true });
      await rm(target, { force: true, recursive: true });
      await writeFile(target, file.bytes);
      if (file.executable) await chmod(target, 0o755);
    }
  }

  async removeFiles(ref: BoxRef, paths: readonly string[]): Promise<void> {
    const { workspace } = this.paths(ref);
    for (const path of paths.filter(isBoxRelativePath))
      await rm(join(workspace, path), { force: true, recursive: true });
  }

  async *getFiles(
    ref: BoxRef,
    paths: readonly string[],
    limits: { maxBytes: number }
  ): AsyncIterable<BoxFileOut> {
    const { workspace } = this.paths(ref);
    let total = 0;
    for (const path of paths.filter(isBoxRelativePath)) {
      const target = join(workspace, path);
      const stats = await lstat(target).catch(() => undefined);
      if (!stats?.isFile()) continue;
      total += stats.size;
      if (total > limits.maxBytes)
        throw new Error("The files read from the box are larger than allowed.");
      const bytes = await readFile(target).catch(() => undefined);
      if (bytes) yield { path, bytes };
    }
  }

  async status(ref: BoxRef): Promise<BoxStatus> {
    const stats = await lstat(join(this.paths(ref).directory, MARKER)).catch(() => undefined);
    return stats ? "ready" : "gone";
  }

  async stop(): Promise<void> {
    // Nothing runs between commands.
  }

  async discard(ref: BoxRef): Promise<void> {
    await rm(this.paths(ref).directory, { recursive: true, force: true });
  }

  async list(selector: { instanceId: string }): Promise<readonly BoxRef[]> {
    const entries = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    const refs: BoxRef[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const marker = await readFile(join(this.root, entry.name, MARKER), "utf8").catch(
        () => undefined
      );
      if (!marker) continue;
      const parsed = markerSchema.safeParse(parseJson(marker));
      if (parsed.success && parsed.data.instanceId === selector.instanceId)
        refs.push({ unitId: asRuntimeUnitId(parsed.data.unitId), providerRef: entry.name });
    }
    return refs;
  }
}
