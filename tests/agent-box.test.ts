import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  asClientInstanceId,
  asRuntimeUnitId,
  asToolCallId,
  asUserId,
  asWorkspaceCommandId,
  BoxProviderError,
  SHARED_CREDENTIAL_SUBJECT,
  StoreBackedAuditRecorder,
  type AgentRun,
  type BoxCommand,
  type BoxCommandResult,
  type BoxProvider,
  type BoxRef,
  type ClientInstanceId,
  type Conversation,
  type ToolExecutionContext
} from "@work-shape/catalyst-core";
import { createSecretStore, loadSecretKeyring } from "@work-shape/catalyst-connections";
import {
  createWorkspaceToolDefinitions,
  DockerBoxProvider,
  LocalBoxProvider,
  LocalWorkspaceCommandRunner,
  ToolRegistry,
  WorkspaceCommandService,
  type WorkspaceCommandProcessExecutor
} from "@work-shape/catalyst-tool-execution";
import { createTestInstance } from "./support/test-instance";
import { fileTestDatabaseUrl } from "./support/test-database";
import { MemoryObjectStorage } from "./support/memory-object-storage";
import { createTestToolRunner } from "./support/tool-runner";
import { inlineCommandResults } from "./support/workspace-command-jobs";
import { withTestSql } from "./support/test-sql";
import { required } from "./support/assertions";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { connection } from "./support/connections";
import { generateSecretStoreKey, generateTestSecret } from "./support/test-connector";

// An agent step's commands run in a box of its run (agent-workspace.md, AW-1): one box per run,
// its files the Execution Workspace's record, swept when the run ends. The local provider
// runs everywhere; the Docker provider runs where a runner image is given.

const execFileAsync = promisify(execFile);
const runnerImage = process.env.CATALYST_RUNNER_IMAGE;

const execOutputSchema = z.looseObject({
  commandId: z.string(),
  status: z.string(),
  exitCode: z.number().nullable(),
  stdoutPreview: z.string(),
  stderrPreview: z.string(),
  boxNotes: z.array(z.string()).optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional()
});
type ExecOutput = z.infer<typeof execOutputSchema>;

const probeSchema = z.looseObject({
  devices: z.array(z.string()),
  mounts: z.array(z.tuple([z.string(), z.string()]))
});

interface StepRun {
  run: AgentRun;
  conversation: Conversation;
  exec(command: string, options?: { timeoutSeconds?: number }): Promise<ExecOutput>;
  end(): Promise<void>;
  unit(): Promise<
    | {
        id: string;
        state: string;
        provider_ref: string | null;
        end_reason: string | null;
      }
    | undefined
  >;
}

async function createBoxHarness(input: { provider: BoxProvider; image: string; slots?: number }) {
  const clientInstanceId = asClientInstanceId(`agent_box_${randomUUID()}`);
  const stores = (await createTestInstance()).stores;
  const objects = new MemoryObjectStorage();
  const tempRoot = await mkdtemp(join(tmpdir(), "agent-box-"));
  const auditRecorder = new StoreBackedAuditRecorder({ clientInstanceId, store: stores.audit });
  const sandbox: WorkspaceCommandProcessExecutor = {
    boxes: {
      provider: input.provider,
      slots: input.slots ?? 2,
      image: input.image,
      memoryBytes: 4 * 1024 * 1024 * 1024
    },
    execute: () => Promise.reject(new Error("A step's command never runs on its own."))
  };
  const runner = new LocalWorkspaceCommandRunner({
    store: stores,
    byteStore: objects,
    tempRootDirectory: tempRoot,
    processExecutor: sandbox,
    auditRecorder,
    runtimeUnits: stores.runtimeUnits
  });
  const service = new WorkspaceCommandService({
    store: stores,
    objectStore: objects,
    fileStore: objects,
    auditRecorder,
    commandResults: inlineCommandResults(stores, { runner, auditRecorder }),
    execResultWaitMs: 0,
    boxes: { agentRuns: stores.agentRuns, runtimeUnits: stores.runtimeUnits }
  });
  const tools = createWorkspaceToolDefinitions({ service });
  const execution = createTestToolRunner({
    registry: new ToolRegistry({ tools }),
    getAgentToolNames: () => tools.map((tool) => tool.name),
    auditRecorder
  });
  const owner = await stores.users.resolveUserIdentity({
    clientInstanceId,
    authSource: "test",
    externalUserId: "step-owner",
    displayLabel: "Step owner",
    roles: ["user"],
    permissionRefs: [],
    permissions: []
  });
  const personal = await stores.workspaces.ensurePersonalWorkspace({
    clientInstanceId,
    userId: asUserId(owner.id)
  });
  const context: ToolExecutionContext = {
    clientInstanceId,
    correlationId: "corr_agent_box",
    user: {
      id: owner.id,
      externalUserId: "step-owner",
      displayLabel: "Step owner",
      roles: ["user"],
      permissionRefs: [],
      clientInstanceId,
      authSource: "test"
    }
  };

  async function newRun(): Promise<StepRun> {
    const conversation = await stores.conversations.createConversation({
      visibility: "workspace",
      clientInstanceId,
      collaborationWorkspaceId: personal.id,
      createdByUserId: owner.id,
      createdByExternalUserId: owner.id,
      title: "Agent step",
      retainedUntil: new Date(Date.now() + 86_400_000).toISOString()
    });
    const created = await stores.createAgentRunForTesting(conversation);
    // The run of an agent step: what makes its commands run in a box.
    await withTestSql(
      (sql) =>
        sql`update agent_runs set workflow_step_run_id = ${`wsr_${randomUUID()}`} where id = ${created.id}`
    );
    const run = required(
      await stores.agentRuns.getAgentRun({ clientInstanceId, runId: created.id })
    );
    return {
      run,
      conversation,
      async exec(command, options = {}) {
        const result = await execution(
          {
            toolName: "workspace.exec",
            toolCallId: asToolCallId(`toolcall_${randomUUID()}`),
            agentRunId: run.id,
            conversationId: conversation.id,
            agentName: "step_agent",
            input: { command, summary: "Run a step", ...options }
          },
          context
        );
        if (result.status !== "success")
          throw new Error(`workspace.exec failed: ${JSON.stringify(result)}`);
        return execOutputSchema.parse(result.output);
      },
      async end() {
        const at = new Date().toISOString();
        await stores.agentRuns.updateAgentRunStatus({
          clientInstanceId,
          runId: run.id,
          status: "completed",
          updatedAt: at,
          completedAt: at
        });
      },
      async unit() {
        const rows = await withTestSql(
          (sql) => sql<
            { id: string; state: string; provider_ref: string | null; end_reason: string | null }[]
          >`select id, state, provider_ref, end_reason from runtime_units
            where owner_agent_run_id = ${run.id} order by created_at desc limit 1`
        );
        return rows[0];
      }
    };
  }

  return {
    clientInstanceId,
    provider: input.provider,
    stores,
    runner,
    objects,
    newRun,
    sweep: () => required(runner.boxes).sweep(clientInstanceId),
    async workspaceFiles(run: StepRun) {
      const workspace = required(
        await stores.executionWorkspaces.getExecutionWorkspaceForConversation({
          clientInstanceId,
          conversationId: run.conversation.id
        })
      );
      return stores.executionWorkspaces.listWorkspaceFiles({
        clientInstanceId,
        workspaceId: workspace.id
      });
    },
    async close() {
      for (const box of await input.provider.list({ instanceId: clientInstanceId }))
        await input.provider.discard(box);
      await rm(tempRoot, { recursive: true, force: true });
    }
  };
}

type BoxHarness = Awaited<ReturnType<typeof createBoxHarness>>;

/** Rows of the runtime table and the audit of an instance, as text. */
async function recordsOf(clientInstanceId: ClientInstanceId): Promise<string> {
  return withTestSql(async (sql) => {
    const units =
      await sql`select * from runtime_units where client_instance_id = ${clientInstanceId}`;
    const audit =
      await sql`select * from audit_events where client_instance_id = ${clientInstanceId}`;
    return JSON.stringify({ units, audit });
  });
}

describe("an agent step's box", () => {
  const harnesses: BoxHarness[] = [];
  const roots: string[] = [];
  afterEach(async () => {
    for (const harness of harnesses.splice(0)) await harness.close();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
  async function localHarness(slots?: number) {
    const root = await mkdtemp(join(tmpdir(), "agent-boxes-"));
    roots.push(root);
    const harness = await createBoxHarness({
      provider: new LocalBoxProvider({ rootDirectory: root }),
      image: "local",
      ...(slots ? { slots } : {})
    });
    harnesses.push(harness);
    return harness;
  }

  it("keeps a step's files and home between its commands, and records its output files", async () => {
    const harness = await localHarness();
    const step = await harness.newRun();
    const marker = `marker-${randomUUID()}`;
    const written = await step.exec(
      `mkdir -p out && echo ${marker}-content > out/result-${marker}.txt && echo kept > "$HOME/note.txt" && echo ${marker}-output`
    );
    expect(written).toMatchObject({ status: "completed", exitCode: 0 });
    const read = await step.exec(`cat out/result-${marker}.txt "$HOME/note.txt"`);
    expect(read.stdoutPreview).toBe(`${marker}-content\nkept\n`);
    expect((await harness.workspaceFiles(step)).map((file) => file.path)).toContain(
      `out/result-${marker}.txt`
    );
    const unit = required(await step.unit());
    expect(unit.state).toBe("ready");
    // Neither the runtime table nor the audit holds output, content or a file name.
    expect(await recordsOf(harness.clientInstanceId)).not.toContain(marker);
  });

  it("records the files beside one too large for the workspace, and names that one", async () => {
    const harness = await localHarness();
    const step = await harness.newRun();
    const made = await step.exec("head -c 157286400 /dev/zero > a-big.bin && echo small > b.txt");
    const paths = (await harness.workspaceFiles(step)).map((file) => file.path);
    expect(paths).toContain("b.txt");
    expect(paths).not.toContain("a-big.bin");
    expect(made.boxNotes?.join(" ")).toContain("a-big.bin");
  });

  it("takes a box whose start never finished, though a command waits for it", async () => {
    const harness = await localHarness();
    const step = await harness.newRun();
    await step.exec("true");
    await withTestSql(
      (sql) =>
        sql`update runtime_units set state = 'starting', provider_ref = null, last_used_at = now() - interval '11 minutes' where owner_agent_run_id = ${step.run.id}`
    );
    await harness.sweep();
    expect(required(await step.unit()).state).toBe("stopped");
    expect((await step.exec("echo again")).stdoutPreview).toBe("again\n");
  });

  it("deletes from the record what a command removed", async () => {
    const harness = await localHarness();
    const step = await harness.newRun();
    await step.exec("echo one > gone.txt");
    expect((await harness.workspaceFiles(step)).map((file) => file.path)).toContain("gone.txt");
    await step.exec("rm gone.txt");
    expect((await harness.workspaceFiles(step)).map((file) => file.path)).not.toContain("gone.txt");
  });

  it("starts an idle box again from the record and says what is gone", async () => {
    const harness = await localHarness();
    const step = await harness.newRun();
    await step.exec('echo saved > saved.txt && echo home > "$HOME/h.txt"');
    await withTestSql(
      (sql) =>
        sql`update runtime_units set last_used_at = now() - interval '1 hour' where owner_agent_run_id = ${step.run.id}`
    );
    await harness.sweep();
    expect(required(await step.unit()).state).toBe("stopped");
    const again = await step.exec('cat saved.txt; test -e "$HOME/h.txt" || echo no-home');
    expect(again.stdoutPreview).toBe("saved\nno-home\n");
    expect(again.boxNotes?.join(" ")).toContain("started again");
  });

  it("refuses a command once the box passed its lifetime", async () => {
    const harness = await localHarness();
    const step = await harness.newRun();
    await step.exec("true");
    await withTestSql(
      (sql) =>
        sql`update runtime_units set expires_at = now() - interval '1 second' where owner_agent_run_id = ${step.run.id}`
    );
    const late = await step.exec("echo late");
    expect(late).toMatchObject({ status: "failed", error: { code: "box_expired" } });
    expect(required(await step.unit())).toMatchObject({
      state: "discarded",
      end_reason: "expired"
    });
  });

  it("sweeps the box of an ended run and a labelled box no row names", async () => {
    const harness = await localHarness();
    const step = await harness.newRun();
    await step.exec("echo x > x.txt");
    await step.end();
    const stray = asRuntimeUnitId(`box_${randomUUID()}`);
    const provider = providerOf(harness);
    await provider.ensure(boxSpec(stray, harness.clientInstanceId, "local"));
    const swept = await harness.sweep();
    expect(swept).toMatchObject({ ended: 1, strays: 1, failed: 0 });
    expect(await provider.list({ instanceId: harness.clientInstanceId })).toEqual([]);
    expect(required(await step.unit())).toMatchObject({
      state: "discarded",
      end_reason: "owner_ended"
    });
  });

  it("never runs a command of one run in another run's box", async () => {
    const harness = await localHarness();
    const first = await harness.newRun();
    const second = await harness.newRun();
    await first.exec("echo mine > mine.txt");
    const theirs = await second.exec("ls -A");
    expect(theirs.stdoutPreview).not.toContain("mine.txt");
    const firstUnit = asRuntimeUnitId(required(await first.unit()).id);
    const command = required(
      await harness.stores.executionWorkspaces.getWorkspaceCommand({
        clientInstanceId: harness.clientInstanceId,
        commandId: asWorkspaceCommandId(theirs.commandId)
      })
    );
    const workspace = required(
      await harness.stores.executionWorkspaces.getExecutionWorkspace({
        clientInstanceId: harness.clientInstanceId,
        workspaceId: command.workspaceId
      })
    );
    await expect(
      required(harness.runner.boxes).run(command, workspace, firstUnit, {})
    ).rejects.toMatchObject({ code: "WORKSPACE_BOX_REFUSED" });
  });

  it("lets a late command neither end nor sync the box a later command took over", async () => {
    const harness = await localHarness();
    const step = await harness.newRun();
    await step.exec("true");
    const late = step.exec("sleep 2; echo late > late.txt");
    await new Promise((resolve) => setTimeout(resolve, 800));
    // A later command of the run took the box while this one's worker stalled.
    await withTestSql(
      (sql) =>
        sql`update runtime_units set running_command_id = 'wcmd_later' where owner_agent_run_id = ${step.run.id}`
    );
    expect(await late).toMatchObject({
      status: "failed",
      error: { code: "WORKSPACE_COMMAND_SUPERSEDED" }
    });
    expect((await harness.workspaceFiles(step)).map((file) => file.path)).not.toContain("late.txt");
    expect(required(await step.unit()).state).toBe("ready");
  });

  it("removes a box whose command could not be cleaned up, and starts a new one", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-boxes-"));
    roots.push(root);
    const provider = new CleanUpFailingProvider({ rootDirectory: root });
    const harness = await createBoxHarness({ provider, image: "local" });
    harnesses.push(harness);
    const step = await harness.newRun();
    await step.exec("echo kept > kept.txt");
    const before = required(required(await step.unit()).provider_ref);
    provider.failNext = true;
    expect(await step.exec("echo once")).toMatchObject({
      status: "failed",
      error: { code: "WORKSPACE_BOX_GONE" }
    });
    expect(required(await step.unit()).state).toBe("stopped");
    expect(await provider.list({ instanceId: harness.clientInstanceId })).toEqual([]);
    const again = await step.exec("cat kept.txt");
    expect(again.stdoutPreview).toBe("kept\n");
    expect(required(await step.unit()).provider_ref).not.toBe(before);
  });

  it("starts every box new, never taking up one an earlier start left", async () => {
    const harness = await localHarness();
    await expectFreshBoxes(harness, "local");
  });

  it("refuses a box with network", async () => {
    const harness = await localHarness();
    await expectNetworkRefused(harness, "local");
    await expectNetworkRefused(
      { ...harness, provider: new DockerBoxProvider({ dockerPath: "/nonexistent/docker" }) },
      "local"
    );
  });

  it("starts a box only where a slot is free", async () => {
    const harness = await localHarness(1);
    const first = await harness.newRun();
    const second = await harness.newRun();
    await first.exec("true");
    const units = harness.stores.runtimeUnits;
    const now = new Date();
    const waiting = await units.ensureAgentBoxUnit({
      clientInstanceId: harness.clientInstanceId,
      ownerAgentRunId: second.run.id,
      profileName: "standard",
      networkMode: "none",
      expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
      idleTimeoutSeconds: 900,
      now: now.toISOString()
    });
    const claim = (at: Date) =>
      units.claimRuntimeUnitStart({
        clientInstanceId: harness.clientInstanceId,
        id: waiting.id,
        slots: 1,
        provider: "local",
        image: "local",
        isolation: "standard",
        now: at.toISOString()
      });
    expect(await claim(now)).toBe("no_slot");
    await first.end();
    await harness.sweep();
    expect(await claim(new Date())).toBe("claimed");
  });
});

function providerOf(harness: BoxHarness): BoxProvider {
  return harness.provider;
}

/** A local provider whose next command fails as its cleanup would on a broken engine. */
class CleanUpFailingProvider extends LocalBoxProvider {
  failNext = false;

  override async exec(
    ref: BoxRef,
    command: BoxCommand,
    options?: { signal?: AbortSignal; stillHeld?: () => Promise<boolean> }
  ): Promise<BoxCommandResult> {
    const result = await super.exec(ref, command, options);
    if (this.failNext && command.argv[0] === "/bin/bash") {
      this.failNext = false;
      throw new BoxProviderError("box_io_failed", "The box's processes could not be ended.");
    }
    return result;
  }
}

async function expectFreshBoxes(
  harness: Pick<BoxHarness, "provider" | "clientInstanceId">,
  image: string
): Promise<void> {
  const unitId = asRuntimeUnitId(`box_${randomUUID()}`);
  const first = await harness.provider.ensure(boxSpec(unitId, harness.clientInstanceId, image));
  // The start that made `first` was lost: the next one never takes up its box.
  const second = await harness.provider.ensure(boxSpec(unitId, harness.clientInstanceId, image));
  expect(second.providerRef).not.toBe(first.providerRef);
  expect(
    (await harness.provider.list({ instanceId: harness.clientInstanceId })).map(
      (box) => box.providerRef
    )
  ).toEqual([second.providerRef]);
}

async function expectNetworkRefused(
  harness: Pick<BoxHarness, "provider" | "clientInstanceId">,
  image: string
): Promise<void> {
  const spec = {
    ...boxSpec(asRuntimeUnitId(`box_${randomUUID()}`), harness.clientInstanceId, image),
    network: { mode: "allowlist" as const, allow: [{ host: "example.org", port: 443 }] }
  };
  await expect(harness.provider.ensure(spec)).rejects.toMatchObject({
    code: "network_not_supported_yet"
  });
}

function boxSpec(unitId: ReturnType<typeof asRuntimeUnitId>, instanceId: string, image: string) {
  return {
    unitId,
    instanceId,
    template: { profile: "standard", revision: 1 },
    image,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    resources: { cpu: 1, memoryBytes: 512 * 1024 * 1024, pids: 64, diskBytes: 64 * 1024 * 1024 },
    network: { mode: "none" as const },
    isolation: "standard" as const
  };
}

const ISOLATION_PROBE = `python3 - <<'PY'
import ctypes, json, os, socket, subprocess
reached = []
for host, port in [("169.254.169.254", 80), ("172.17.0.1", 5432), ("172.17.0.1", 2375),
                   ("172.17.0.1", 2376), ("172.17.0.1", 3000), ("1.1.1.1", 443)]:
    try:
        socket.create_connection((host, port), timeout=2).close()
        reached.append(f"{host}:{port}")
    except OSError:
        pass
try:
    socket.getaddrinfo("host.docker.internal", 80)
    reached.append("dns")
except OSError:
    pass
def fails(argv):
    try:
        return subprocess.run(argv, capture_output=True).returncode != 0
    except OSError:
        return True
try:
    socket.socket(socket.AF_INET, socket.SOCK_RAW, socket.IPPROTO_ICMP).close()
    raw = True
except OSError:
    raw = False
libc = ctypes.CDLL(None, use_errno=True)
status = dict(line.split(":\\t", 1) for line in open("/proc/self/status").read().splitlines() if ":\\t" in line)
mounts = []
for line in open("/proc/self/mountinfo"):
    left, right = line.split(" - ")
    point, fstype = left.split()[4], right.split()[0]
    mounts.append([point, fstype])
print(json.dumps({
    "reached": reached,
    # Every interface but loopback that is up; the kernel's idle tunnel devices are down.
    "interfaces": sorted(i for i in os.listdir("/sys/class/net") if i == "lo" or (os.path.isfile(f"/sys/class/net/{i}/operstate") and open(f"/sys/class/net/{i}/operstate").read().strip() != "down")),
    "routes": [line.split()[0] for line in open("/proc/net/route").read().splitlines()[1:]],
    "sockets": [p for p in ["/var/run/docker.sock", "/run/docker.sock", "/run/containerd/containerd.sock"] if os.path.exists(p)],
    "capEff": status["CapEff"].strip(),
    "capBnd": status["CapBnd"].strip(),
    "devices": sorted(os.listdir("/dev")),
    "mountFails": fails(["mount", "-t", "tmpfs", "none", "/tmp"]),
    "unshareFails": fails(["unshare", "-U", "-r", "true"]) and fails(["unshare", "-n", "true"]),
    "ptraceInit": libc.ptrace(16, 1, 0, 0),
    "rawSocket": raw,
    "mounts": mounts,
    "uid": os.getuid(),
}))
PY`;

describe.skipIf(!runnerImage)("an agent step's box in the runner image", () => {
  const harnesses: BoxHarness[] = [];
  afterEach(async () => {
    for (const harness of harnesses.splice(0)) await harness.close();
  });
  async function dockerHarness() {
    const harness = await createBoxHarness({
      provider: new DockerBoxProvider(),
      image: required(runnerImage)
    });
    harnesses.push(harness);
    return harness;
  }

  it("keeps files and home between commands and ends what a command left running", async () => {
    const harness = await dockerHarness();
    const step = await harness.newRun();
    const first = await step.exec(
      'mkdir -p out && echo done > out/report.txt && echo kept > "$HOME/note.txt" && nohup sleep 999 >/dev/null 2>&1 &'
    );
    expect(first).toMatchObject({ status: "completed", exitCode: 0 });
    const second = await step.exec(
      'cat out/report.txt "$HOME/note.txt"; pgrep -u "$(id -u)" -x sleep || echo no-sleep; id -u'
    );
    expect(second.stdoutPreview).toBe("done\nkept\nno-sleep\n10001\n");
    expect((await harness.workspaceFiles(step)).map((file) => file.path)).toContain(
      "out/report.txt"
    );
  });

  it("keeps the skills area root's and read-only to the box user", async () => {
    const harness = await dockerHarness();
    const step = await harness.newRun();
    const look = await step.exec(
      "stat -c %u /skills; touch /skills/added 2>/dev/null && echo wrote || echo refused; mkdir /skills/more 2>/dev/null && echo made || echo refused"
    );
    expect(look.stdoutPreview).toBe("0\nrefused\nrefused\n");
  });

  it("records both names of a hard link and names a file the box user cannot read", async () => {
    const harness = await dockerHarness();
    const step = await harness.newRun();
    const made = await step.exec(
      "echo same > first.txt && ln first.txt second.txt && echo hidden > closed.txt && chmod 000 closed.txt"
    );
    const files = await harness.workspaceFiles(step);
    expect(files.map((file) => file.path).sort()).toEqual(["first.txt", "second.txt"]);
    expect(files.every((file) => file.byteSize === 5)).toBe(true);
    expect(made.boxNotes?.join(" ")).toContain("closed.txt");
  });

  it("starts every box new, never taking up one an earlier start left", async () => {
    const harness = await dockerHarness();
    await expectFreshBoxes(harness, required(runnerImage));
  });

  it("reaches no network, socket, device or capability, and holds no secret", async () => {
    const harness = await dockerHarness();
    const step = await harness.newRun();
    const secret = `box-secret-${randomUUID()}`;
    process.env.CATALYST_BOX_TEST_SECRET = secret;
    try {
      // A Connection with its credential in the Secret Store, and the key that opens it.
      const storeKey = generateSecretStoreKey();
      const keyring = await loadSecretKeyring({
        keys: [{ id: "k1", ref: "STORE_KEY" }],
        secrets: { resolve: () => Promise.resolve(storeKey) }
      });
      const { clientInstanceId } = harness;
      await applyAtCurrentRevisions(harness.stores.configAssets, {
        clientInstanceId,
        mutations: [
          { type: "upsert", kind: "connection", name: "vault", config: connection("vault") }
        ]
      });
      const asset = required(
        await harness.stores.configAssets.getConfigAsset({
          clientInstanceId,
          kind: "connection",
          name: "vault"
        })
      );
      const credential = generateTestSecret();
      await createSecretStore({ clientInstanceId, keyring, store: harness.stores.connections }).put(
        {
          binding: { connectionAssetId: asset.id, subject: SHARED_CREDENTIAL_SUBJECT },
          value: credential,
          source: "runtime"
        }
      );
      const needles = [secret, credential, storeKey];
      const databasePassword = new URL(await fileTestDatabaseUrl()).password;
      if (databasePassword.length >= 6) needles.push(databasePassword);
      const probe = await step.exec(ISOLATION_PROBE, { timeoutSeconds: 120 });
      expect(probe.exitCode, probe.stderrPreview).toBe(0);
      const found: unknown = JSON.parse(probe.stdoutPreview);
      expect(found).toMatchObject({
        reached: [],
        interfaces: ["lo"],
        routes: [],
        sockets: [],
        capEff: "0000000000000000",
        capBnd: "0000000000000000",
        mountFails: true,
        unshareFails: true,
        ptraceInit: -1,
        rawSocket: false,
        uid: 10001
      });
      const devices = new Set([
        "core",
        "fd",
        "full",
        "mqueue",
        "null",
        "ptmx",
        "pts",
        "random",
        "shm",
        "stderr",
        "stdin",
        "stdout",
        "tty",
        "urandom",
        "zero",
        "console"
      ]);
      const { devices: present, mounts } = probeSchema.parse(found);
      expect(present.filter((device) => !devices.has(device))).toEqual([]);
      // Docker's own files for names are the only files of the host in a box.
      const hostFileMounts = new Set(["/etc/hosts", "/etc/hostname", "/etc/resolv.conf"]);
      const ownTypes = new Set([
        "overlay",
        "proc",
        "tmpfs",
        "devpts",
        "mqueue",
        "sysfs",
        "cgroup2",
        "cgroup"
      ]);
      expect(
        mounts.filter(([point, type]) => !ownTypes.has(type) && !hostFileMounts.has(point))
      ).toEqual([]);
      // The secrets, looked for in every file, environment and command line of the box.
      // A value put into a file of the box first shows that the search finds what is there.
      const control = `control-${randomUUID()}`;
      const toBase64 = (value: string) => Buffer.from(value).toString("base64");
      await step.exec(`printf %s ${toBase64(control)} | base64 -d > control.txt`);
      const encoded = [control, ...needles].map(toBase64);
      // Read in one process that holds the secrets only decoded, so no command line has them.
      const search = await step.exec(
        `python3 - ${encoded.join(" ")} <<'PY'
import base64, os, sys
needles = [base64.b64decode(value) for value in sys.argv[1:]]
found = [0] * len(needles)
for root, dirs, files in os.walk("/"):
    if root in ("/proc", "/sys", "/dev"):
        dirs[:] = []
        continue
    for name in files:
        path = os.path.join(root, name)
        try:
            if os.path.islink(path) or not os.path.isfile(path): continue
            data = open(path, "rb").read()
        except OSError:
            continue
        found = [count + (needle in data) for count, needle in zip(found, needles)]
for pid in filter(str.isdigit, os.listdir("/proc")):
    for part in ("environ", "cmdline"):
        try:
            data = open(f"/proc/{pid}/{part}", "rb").read()
        except OSError:
            continue
        found = [count + (needle in data) for count, needle in zip(found, needles)]
print(" ".join(map(str, found)))
PY`,
        { timeoutSeconds: 300 }
      );
      const [controlCount, ...secretCounts] = search.stdoutPreview.trim().split(" ").map(Number);
      expect(controlCount, search.stderrPreview).toBeGreaterThan(0);
      expect(secretCounts).toEqual(needles.map(() => 0));
      const ref = required(required(await step.unit()).provider_ref);
      const { stdout } = await execFileAsync("docker", ["inspect", ref]);
      for (const needle of needles) expect(stdout).not.toContain(needle);
    } finally {
      delete process.env.CATALYST_BOX_TEST_SECRET;
    }
  }, 600_000);

  it("ends each limit with its own code and answers the next command", async () => {
    const harness = await dockerHarness();
    const step = await harness.newRun();
    const alive = async () => expect((await step.exec("echo alive")).stdoutPreview).toBe("alive\n");

    const forks = await step.exec("python3 -c 'import os\nwhile True:\n    os.fork()'", {
      timeoutSeconds: 60
    });
    expect(forks.error?.code).toBe("WORKSPACE_COMMAND_PROCESS_LIMIT");
    await alive();
    const memory = await step.exec(
      "python3 -c 'b = []\nwhile True:\n    b.append(bytearray(64 * 1024 ** 2))'",
      { timeoutSeconds: 120 }
    );
    expect(memory.error?.code).toBe("WORKSPACE_COMMAND_OUT_OF_MEMORY");
    await alive();
    const disk = await step.exec("dd if=/dev/zero of=big.bin bs=1M count=4096", {
      timeoutSeconds: 120
    });
    expect(disk.error?.code).toBe("WORKSPACE_COMMAND_DISK_FULL");
    expect(disk.boxNotes?.join(" ")).toContain("big.bin");
    expect((await step.exec("rm big.bin && echo alive")).stdoutPreview).toBe("alive\n");
    const slow = await step.exec("sleep 60", { timeoutSeconds: 2 });
    expect(slow.error?.code).toBe("WORKSPACE_COMMAND_TIMEOUT");
    await alive();
  }, 600_000);

  it("keeps the files of one run from the box of another", async () => {
    const harness = await dockerHarness();
    const first = await harness.newRun();
    const second = await harness.newRun();
    const name = `private-${randomUUID()}.txt`;
    await first.exec(`echo mine > ${name}`);
    const look = await second.exec(`find / -name '${name}' 2>/dev/null; ls -A /workspace`);
    expect(look.stdoutPreview).not.toContain(name);
    expect(required(await first.unit()).provider_ref).not.toBe(
      required(await second.unit()).provider_ref
    );
  });

  it("takes the box of a run whose worker died mid-command, and a labelled stray", async () => {
    const harness = await dockerHarness();
    const step = await harness.newRun();
    await step.exec("true");
    const provider = providerOf(harness);
    const unit = required(await step.unit());
    const ref = { unitId: asRuntimeUnitId(unit.id), providerRef: required(unit.provider_ref) };
    // A command in flight whose worker is gone: nothing ever finishes it.
    const inFlight = provider
      .exec(ref, {
        argv: ["sleep", "300"],
        cwd: "/workspace",
        env: {},
        timeoutMs: 300_000,
        outputCapBytes: 1024
      })
      .catch(() => undefined);
    const stray = asRuntimeUnitId(`box_${randomUUID()}`);
    await provider.ensure(boxSpec(stray, harness.clientInstanceId, required(runnerImage)));
    await step.end();
    const swept = await harness.sweep();
    expect(swept).toMatchObject({ ended: 1, strays: 1, failed: 0 });
    expect(await provider.list({ instanceId: harness.clientInstanceId })).toEqual([]);
    await inFlight;
  }, 120_000);
});
