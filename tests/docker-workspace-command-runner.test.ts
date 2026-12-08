import { createTestInstance } from "./support/test-instance";
import { inlineCommandResults } from "./support/workspace-command-jobs";
import { runnerContainer } from "./support/runner-container";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  asClientInstanceId,
  asToolCallId,
  asWorkspaceCommandId,
  type AgentRunId,
  type ClientInstanceId,
  type Conversation,
  type ToolExecutionContext
} from "@work-shape/catalyst-core";

import {
  createDockerCopierInvocation,
  createDockerRunInvocation,
  DockerWorkspaceCommandProcessExecutor,
  LocalWorkspaceCommandRunner,
  parseDockerContainerListing,
  resolveRunnerUser,
  RUNNER_GROUP_ID,
  RUNNER_USER_ID,
  WorkspaceCommandService,
  WRITE_QUOTA_COPIER_SCRIPT,
  WRITE_QUOTA_FILL_SCRIPT,
  workspaceWriteQuota,
  type DockerCommandClient,
  type DockerCommandRunInput,
  type ProcessResult,
  type WorkspaceCommandProcessExecutor,
  type WorkspaceCommandProcessInput
} from "@work-shape/catalyst-tool-execution";
import { createFilesystemObjectStorage } from "@work-shape/catalyst-object-storage";

const cleanupDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    cleanupDirectories.map((directory) => rm(directory, { recursive: true, force: true }))
  );
  cleanupDirectories.length = 0;
});

describe("containers a killed worker left", () => {
  it("are read from the engine's list with the time they were made", () => {
    expect(
      parseDockerContainerListing(
        "catalyst-workspace-command-page-build-a\t2026-10-10 23:54:47 +0200 CEST\n" +
          "catalyst-workspace-command-page-build-b\tsome day\n\n"
      )
    ).toEqual([
      {
        name: "catalyst-workspace-command-page-build-a",
        createdAtMs: Date.parse("2026-10-10T21:54:47Z")
      },
      { name: "catalyst-workspace-command-page-build-b" }
    ]);
  });

  it("are removed by name when they are old enough, and only those of the asked commands", async () => {
    const minutesAgo = (minutes: number) => Date.now() - minutes * 60 * 1000;
    const removed: string[] = [];
    const asked: string[] = [];
    const executor = new DockerWorkspaceCommandProcessExecutor({
      image: "runner:test",
      commandClient: {
        run: () => Promise.reject(new Error("no command runs here")),
        removeContainer: async (name) => {
          removed.push(name);
        },
        listContainers: async (prefix) => {
          asked.push(prefix);
          return [
            { name: "catalyst-workspace-command-page-build-old", createdAtMs: minutesAgo(60) },
            // Another worker's build that still runs.
            { name: "catalyst-workspace-command-page-build-young", createdAtMs: minutesAgo(1) },
            // An engine that answered with something else is not trusted with a removal.
            { name: "catalyst-workspace-command-page-build-undated" },
            { name: "catalyst-workspace-command-wcmd_1", createdAtMs: minutesAgo(60) }
          ];
        }
      }
    });

    const count = await executor.removeLeftovers({
      idPrefix: "page-build-",
      olderThanMs: 15 * 60 * 1000
    });

    expect(asked).toEqual(["catalyst-workspace-command-page-build-"]);
    expect(removed).toEqual(["catalyst-workspace-command-page-build-old"]);
    expect(count).toBe(1);
  });
});

describe("a runner container that could not be started", () => {
  const execute = (result: ProcessResult) =>
    new DockerWorkspaceCommandProcessExecutor({
      image: "runner:test",
      commandClient: new FakeDockerCommandClient(async () => result),
      runnerUser: { uid: RUNNER_USER_ID, gid: RUNNER_GROUP_ID, receivesWorkspace: false }
    }).execute(dockerProcessInput());

  it("is a start failure of the sandbox when the image cannot be pulled", async () => {
    const result = await execute(
      processResult({
        exitCode: 125,
        stderrPreview:
          "Unable to find image 'registry.example.test/runner:1.0' locally\n" +
          'docker: Error response from daemon: Head "https://registry.example.test/v2/runner/manifests/1.0": unauthorized.\n'
      })
    );

    expect(result.spawnError?.message).toMatch(
      /^The runner container could not be started: Unable to find image/u
    );
  });

  it("is a start failure of the sandbox when the engine refuses the container", async () => {
    const result = await execute(
      processResult({
        exitCode: 125,
        stderrPreview: "docker: Error response from daemon: conflict.\n"
      })
    );

    expect(result.spawnError).toBeInstanceOf(Error);
  });

  it("is the command's own exit when a script exits 125 itself", async () => {
    const result = await execute(
      processResult({ exitCode: 125, stderrPreview: "my script gave up\n" })
    );

    expect(result.spawnError).toBeUndefined();
    expect(result.exitCode).toBe(125);
  });
});

describe("a command with a write quota", () => {
  const quota = { bytes: 10 * 1024 * 1024, inodes: 1_000 };
  const user = { uid: RUNNER_USER_ID, gid: RUNNER_GROUP_ID, receivesWorkspace: false };
  const volumeMount = (target: string) =>
    `type=volume,source=cmd-quota,target=${target},volume-driver=local,volume-opt=type=tmpfs,volume-opt=device=tmpfs,volume-nocopy,"volume-opt=o=size=10485760,nr_inodes=1000,uid=${RUNNER_USER_ID},gid=${RUNNER_GROUP_ID},mode=0700,nosuid,nodev"`;

  it("writes its workspace and project folder to a volume in memory of the quota's size, and nothing of the worker's disk", () => {
    const input = dockerProcessInput({
      projectDirectory: "/host/project-snapshot",
      writeQuota: quota
    });
    const invocation = createDockerRunInvocation(
      input,
      { image: "runner:test", runnerUser: user, createContainerName: () => "cmd" },
      quota
    );

    expect(invocation.quotaVolume).toBe("cmd-quota");
    // The worker's directories only read-only: the command copies them in as its own process,
    // so what the volume holds counts against the command's memory.
    expect(mountsOf(invocation.args)).toEqual([
      volumeMount("/workspace"),
      "type=bind,source=/host/workspace,target=/catalyst-source/workspace,readonly",
      "type=bind,source=/host/project-snapshot,target=/catalyst-source/project,readonly"
    ]);
    expect(invocation.args.slice(-4)).toEqual([
      "-c",
      WRITE_QUOTA_FILL_SCRIPT,
      input.command.command,
      "/workspace"
    ]);
    expect(invocation.args[invocation.args.indexOf("--workdir") + 1]).toBe("/workspace");

    // The copier alone writes the worker's directories, to empty them and copy the volume back.
    const copier = createDockerCopierInvocation(
      input,
      { image: "runner:test", runnerUser: user },
      quota,
      "cmd-quota"
    );
    expect(copier.containerName).toBe("cmd-quota-copy");
    expect(mountsOf(copier.args)).toEqual([
      volumeMount("/scratch"),
      "type=bind,source=/host/workspace,target=/host/workspace",
      "type=bind,source=/host/project-snapshot,target=/host/project"
    ]);
    expect(copier.args).toEqual(
      expect.arrayContaining([
        "--interactive",
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--user",
        `${RUNNER_USER_ID}:${RUNNER_GROUP_ID}`
      ])
    );
    // It writes nothing into the volume, so its memory does not grow with the quota.
    expect(copier.args[copier.args.indexOf("--memory") + 1]).toBe(String(256 * 1024 * 1024));
    expect(copier.args.at(-1)).toBe(WRITE_QUOTA_COPIER_SCRIPT);

    // A command with limits of its own keeps its scratch directory and has no volume.
    const own = createDockerRunInvocation(
      {
        ...input,
        sandboxLimits: { cpuCount: 1, memoryBytes: 1 << 30, pidsLimit: 8, scratchBytes: 1 << 20 }
      },
      { image: "runner:test", runnerUser: user, createContainerName: () => "cmd" },
      quota
    );
    expect(own.quotaVolume).toBeUndefined();
  });

  it("is as large as the workspace's limit, and the project's where the command has its folder", () => {
    const plain = workspaceWriteQuota(100 * 1024 * 1024);
    const withProject = workspaceWriteQuota(100 * 1024 * 1024, {
      maxProjectBytes: 2 * 1024 * 1024 * 1024,
      maxFiles: 500
    });
    expect(plain.bytes).toBeGreaterThan(100 * 1024 * 1024);
    expect(plain.bytes).toBeLessThan(200 * 1024 * 1024);
    expect(withProject.bytes - plain.bytes).toBe(2 * 1024 * 1024 * 1024);
    expect(withProject.inodes - plain.inodes).toBe(1_000);
  });

  it("runs the command while its copier holds the volume, and removes the volume after", async () => {
    const engine = new QuotaEngine({ copierExit: 0 });
    const result = await engine.executor().execute(dockerProcessInput({ writeQuota: quota }));

    expect(engine.started).toEqual(["cmd-quota-copy", "cmd"]);
    expect(result).toMatchObject({ exitCode: 0, stdoutPreview: "ran" });
    expect(result.spawnError).toBeUndefined();
    expect(engine.removedVolumes).toEqual(["cmd-quota"]);
  });

  it("does not start a command whose copier does not ask for it", async () => {
    const engine = new QuotaEngine({ copierExit: 3, askToRun: false });
    const result = await engine.executor().execute(dockerProcessInput({ writeQuota: quota }));

    expect(engine.started).toEqual(["cmd-quota-copy"]);
    expect(result.spawnError?.message).toContain(
      "could not be placed in the command's write limit"
    );
    expect(engine.removedVolumes).toEqual(["cmd-quota"]);
  });

  it("keeps nothing of a command whose workspace was not copied in whole", async () => {
    const engine = new QuotaEngine({ copierExit: 6, commandExit: 1 });
    const result = await engine.executor().execute(dockerProcessInput({ writeQuota: quota }));

    expect(engine.started).toEqual(["cmd-quota-copy", "cmd"]);
    expect(result.exitCode).toBe(1);
    expect(result.spawnError?.message).toContain("nothing the command wrote was kept");
    expect(engine.removedVolumes).toEqual(["cmd-quota"]);
  });

  it("reads nothing back when the copier could not copy what the command wrote", async () => {
    const engine = new QuotaEngine({ copierExit: 5 });
    await expect(
      engine.executor().execute(dockerProcessInput({ writeQuota: quota }))
    ).rejects.toMatchObject({ code: "WORKSPACE_COMMAND_COPY_FAILED" });
    expect(engine.started).toEqual(["cmd-quota-copy", "cmd"]);
    expect(engine.removedVolumes).toEqual(["cmd-quota"]);
  });
});

describe("docker workspace command runner", () => {
  it("builds sandboxed docker run arguments without inherited secrets or Docker socket mounts", () => {
    const invocation = createDockerRunInvocation(
      {
        command: {
          id: asWorkspaceCommandId("wcmd_docker_args"),
          command: "node build.js",
          limits: { timeoutSeconds: 60 }
        },
        workspaceDirectory: "/host/workspace",
        workspaceCwd: "reports",
        cwd: "/host/workspace/reports",
        tempDirectory: "/host/tmp",
        env: {
          DATABASE_URL: "postgres://secret",
          OPENAI_API_KEY: "secret",
          AWS_SECRET_ACCESS_KEY: "secret",
          DOCKER_HOST: "unix:///var/run/docker.sock",
          HOME: "/internal/home",
          PATH: "/unsafe/bin",
          TMPDIR: "/internal/tmp",
          CATALYST_MAX_WORKSPACE_BYTES: "10485760",
          WORKSPACE_DIR: "/internal/workspace"
        }
      },
      {
        image: "runner:test",
        networkMode: "none",
        readOnlyRootFilesystem: true,
        cpuCount: 0.5,
        memoryBytes: 256 * 1024 * 1024,
        pidsLimit: 64,
        containerNamePrefix: "test",
        createContainerName: () => "test-container"
      }
    );

    expect(invocation.environment).toEqual({
      HOME: "/workspace",
      PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      TMPDIR: "/tmp",
      CATALYST_MAX_WORKSPACE_BYTES: "10485760",
      WORKSPACE_DIR: "/workspace"
    });
    expect(invocation.args).toEqual(
      expect.arrayContaining([
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--mount",
        "type=bind,source=/host/workspace,target=/workspace",
        "--workdir",
        "/workspace/reports",
        "runner:test",
        "/bin/bash",
        "-c",
        "node build.js"
      ])
    );
    const serializedArgs = invocation.args.join("\n");
    expect(serializedArgs).not.toContain("target=/workspace,rw");
    expect(serializedArgs).not.toMatch(
      /DATABASE_URL|OPENAI_API_KEY|AWS_SECRET_ACCESS_KEY|DOCKER_HOST/u
    );
    expect(serializedArgs).not.toContain("/var/run/docker.sock");
  });

  it("names a user on every docker run, and never root", () => {
    const userOf = (worker?: { uid?: number; gid?: number }) => {
      const args = createDockerRunInvocation(dockerProcessInput(), {
        image: "runner:test",
        ...(worker ? { runnerUser: resolveRunnerUser(worker) } : {})
      }).args;
      return {
        user: args[args.indexOf("--user") + 1],
        tmpfs: args.filter((_, index) => args[index - 1] === "--tmpfs"),
        // The user is an option of `docker run`, so it stands before the image.
        beforeImage: args.indexOf("--user") < args.indexOf("runner:test")
      };
    };

    // The worker of a deployment is root in its container.
    expect(userOf({ uid: 0, gid: 0 })).toEqual({
      user: `${RUNNER_USER_ID}:${RUNNER_GROUP_ID}`,
      tmpfs: [
        `/tmp:rw,nosuid,nodev,size=64m,uid=${RUNNER_USER_ID},gid=${RUNNER_GROUP_ID}`,
        `/var/tmp:rw,nosuid,nodev,size=64m,uid=${RUNNER_USER_ID},gid=${RUNNER_GROUP_ID}`
      ],
      beforeImage: true
    });
    expect(RUNNER_USER_ID).toBe(10001);
    expect(resolveRunnerUser({ uid: 0, gid: 0 }).receivesWorkspace).toBe(true);
    // A developer's worker runs commands as itself and gives nothing away.
    expect(userOf({ uid: 501, gid: 20 }).user).toBe("501:20");
    expect(resolveRunnerUser({ uid: 501, gid: 20 }).receivesWorkspace).toBe(false);
    // Neither the group of root nor a platform without user ids ends as root.
    expect(userOf({ uid: 501, gid: 0 }).user).toBe(`501:${RUNNER_GROUP_ID}`);
    expect(userOf({}).user).toBe(`${RUNNER_USER_ID}:${RUNNER_GROUP_ID}`);
    // Without a named user the invocation resolves one itself.
    expect(userOf().user).toMatch(/^[1-9]\d*:[1-9]\d*$/u);

    for (const root of [
      { uid: 0, gid: 0, receivesWorkspace: false },
      { uid: 0, gid: RUNNER_GROUP_ID, receivesWorkspace: true },
      { uid: RUNNER_USER_ID, gid: 0, receivesWorkspace: true }
    ]) {
      expect(() =>
        createDockerRunInvocation(dockerProcessInput(), { image: "runner:test", runnerUser: root })
      ).toThrow("never runs as root");
      expect(
        () => new DockerWorkspaceCommandProcessExecutor({ image: "runner:test", runnerUser: root })
      ).toThrow("never runs as root");
    }
  });

  it("gives the workspace to the runner's user before the command, or does not start it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "catalyst-runner-user-test-"));
    cleanupDirectories.push(directory);
    await mkdir(join(directory, "reports"));
    await writeFile(join(directory, "reports", "input.txt"), "filled by the worker");
    // A link a command left must not lead the worker to a file outside the workspace.
    const outside = join(await mkdtemp(join(tmpdir(), "catalyst-runner-outside-")), "kept.txt");
    cleanupDirectories.push(join(outside, ".."));
    await writeFile(outside, "not the command's");
    await symlink(outside, join(directory, "link"));
    const fakeDocker = new FakeDockerCommandClient(async () => processResult({ exitCode: 0 }));
    const self = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
    const execute = (runnerUser: { uid: number; gid: number; receivesWorkspace: boolean }) =>
      new DockerWorkspaceCommandProcessExecutor({
        image: "runner:test",
        commandClient: fakeDocker,
        runnerUser
      }).execute(dockerProcessInput({ workspaceDirectory: directory, cwd: directory }));

    const result = await execute({
      uid: RUNNER_USER_ID,
      gid: RUNNER_GROUP_ID,
      receivesWorkspace: true
    });

    if (self.uid === 0) {
      // A worker that is root: the files are the runner's before the command starts.
      expect(result.spawnError).toBeUndefined();
      expect(fakeDocker.runs).toHaveLength(1);
      for (const path of ["", "reports", "reports/input.txt", "link"]) {
        expect((await lstat(join(directory, path))).uid).toBe(RUNNER_USER_ID);
      }
      expect((await lstat(outside)).uid).toBe(0);
    } else {
      // A worker that cannot give the files away does not run the command as someone else.
      expect(result.spawnError?.message).toContain(
        `could not be given to the runner's user ${RUNNER_USER_ID}:${RUNNER_GROUP_ID}`
      );
      expect(fakeDocker.runs).toHaveLength(0);
    }
  });

  it("creates the runner's user in the image of the platform", async () => {
    const dockerfile = await readFile(
      new URL("../docker/vivd-client.Dockerfile", import.meta.url),
      "utf8"
    );
    const runner = dockerfile.slice(dockerfile.indexOf(" AS workspace-command-runner"));
    const stage = runner.slice(0, runner.indexOf("\nFROM "));
    expect(stage).toContain(`groupadd --gid ${RUNNER_GROUP_ID} catalyst-runner`);
    expect(stage).toContain(
      `useradd --uid ${RUNNER_USER_ID} --gid ${RUNNER_GROUP_ID} --home-dir /workspace`
    );
    expect(stage).toContain("ENV HOME=/workspace");
    expect(stage.split("\n").filter((line) => line.startsWith("USER "))).toEqual([
      `USER ${RUNNER_USER_ID}:${RUNNER_GROUP_ID}`
    ]);
  });

  it("mounts a project snapshot writable only when the runner supplied one", () => {
    const mounted = createDockerRunInvocation(
      dockerProcessInput({
        projectDirectory: "/host/project-snapshot"
      }),
      { image: "runner:test" }
    );
    expect(mounted.args).toContain(
      "type=bind,source=/host/project-snapshot,target=/workspace/project"
    );
    const plain = createDockerRunInvocation(dockerProcessInput(), { image: "runner:test" });
    expect(plain.args.some((arg) => arg.includes("target=/workspace/project"))).toBe(false);
  });

  it("defaults Docker runner containers to a 4 GiB memory limit", () => {
    const invocation = createDockerRunInvocation(dockerProcessInput(), {
      image: "runner:test"
    });

    const memoryArgIndex = invocation.args.indexOf("--memory");
    expect(invocation.args[memoryArgIndex + 1]).toBe(String(4 * 1024 * 1024 * 1024));
  });

  it("hands execution to Docker, captures output, and syncs files through the normal workspace lifecycle", async () => {
    const harness = await createDockerHarness({
      fakeResult: async (input) => {
        const workspaceDirectory = dockerWorkspaceSource(input.args);
        await writeFile(join(workspaceDirectory, "docker-output.txt"), "from docker", "utf8");
        return processResult({
          exitCode: 0,
          stdoutPreview: "created"
        });
      }
    });

    const result = await harness.exec("printf 'ignored by fake docker'");

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error("Expected docker-backed command result");
    }
    expect(harness.fakeDocker.runs).toHaveLength(1);
    expect(result.output).toMatchObject({
      status: "completed",
      exitCode: 0,
      stdoutPreview: "created",
      changedFiles: [expect.objectContaining({ path: "docker-output.txt", byteSize: 11 })]
    });
    const file = await harness.service.readFile({ path: "docker-output.txt" }, harness.context);
    expect(file.status).toBe("success");
    if (file.status !== "success") {
      throw new Error("Expected synced file to be readable");
    }
    expect(file.output?.contentPreview).toBe("from docker");
  });

  it("maps Docker timeout results to failed workspace commands and removes timed-out containers", async () => {
    const harness = await createDockerHarness({
      fakeResult: async () =>
        processResult({
          exitCode: 124,
          stderrPreview: "timed out",
          timeoutKind: "wall"
        })
    });

    const result = await harness.exec("sleep 600");

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error("Expected timeout command result");
    }
    expect(result.output).toMatchObject({
      status: "failed",
      exitCode: 124,
      stderrPreview: "timed out"
    });
    const command = await harness.store.executionWorkspaces.getWorkspaceCommand({
      clientInstanceId: harness.clientInstanceId,
      commandId: asWorkspaceCommandId(result.output!.commandId)
    });
    expect(command?.error).toMatchObject({
      code: "WORKSPACE_COMMAND_TIMEOUT",
      category: "timeout"
    });
    expect(harness.fakeDocker.removedContainers).toEqual(["fake-container"]);
  });

  it("removes cancelled Docker containers when active execution is aborted", async () => {
    const controller = new AbortController();
    const fakeDocker = new FakeDockerCommandClient(
      (input) =>
        new Promise((resolve) => {
          input.signal?.addEventListener(
            "abort",
            () =>
              resolve(
                processResult({
                  exitCode: 130,
                  cancelled: true,
                  cancellationReason:
                    typeof input.signal?.reason === "string" ? input.signal.reason : undefined
                })
              ),
            { once: true }
          );
        })
    );
    const executor = new DockerWorkspaceCommandProcessExecutor({
      image: "runner:test",
      commandClient: fakeDocker,
      createContainerName: () => "fake-container"
    });

    const running = executor.execute(
      dockerProcessInput({
        signal: controller.signal
      })
    );
    controller.abort("Workspace command worker is stopping");

    await expect(running).resolves.toMatchObject({
      cancelled: true,
      cancellationReason: "Workspace command worker is stopping"
    });
    expect(fakeDocker.removedContainers).toEqual(["fake-container"]);
  });
});

/** The `--mount` values of a `docker run`, in order. */
function mountsOf(args: string[]): string[] {
  return args.flatMap((arg, at) => (arg === "--mount" ? [args[at + 1] ?? ""] : []));
}

/** An engine that plays a copier and its command: the copier asks once, then exits. */
class QuotaEngine implements DockerCommandClient {
  readonly started: string[] = [];
  readonly removedVolumes: string[] = [];

  constructor(
    private readonly options: { copierExit: number; askToRun?: boolean; commandExit?: number }
  ) {}

  executor(): DockerWorkspaceCommandProcessExecutor {
    return new DockerWorkspaceCommandProcessExecutor({
      image: "runner:test",
      commandClient: this,
      createContainerName: () => "cmd",
      runnerUser: { uid: RUNNER_USER_ID, gid: RUNNER_GROUP_ID, receivesWorkspace: false }
    });
  }

  async run(input: DockerCommandRunInput): Promise<ProcessResult> {
    this.started.push(input.containerName);
    if (!input.requests) {
      return processResult({ exitCode: this.options.commandExit ?? 0, stdoutPreview: "ran" });
    }
    if (this.options.askToRun ?? true) {
      expect(await input.requests.answer("ready")).toBe("copy");
    }
    return processResult({ exitCode: this.options.copierExit });
  }

  async removeVolume(name: string): Promise<void> {
    this.removedVolumes.push(name);
  }
}

// The same with a Docker engine and the runner image of a release. It runs only where an image
// is named, and must run once on Linux as root, which is what the worker of a deployment is:
// CATALYST_RUNNER_IMAGE=<image> pnpm exec vitest run tests/docker-workspace-command-runner.test.ts
const runnerImage = process.env.CATALYST_RUNNER_IMAGE;

describe.skipIf(!runnerImage)("a command in the runner image", () => {
  it("is not root, writes where a command may, and leaves files the worker reads and removes", async () => {
    const container = runnerContainer(runnerImage ?? "");
    const harness = await createDockerHarness({ executor: container.executor });
    const expected = container.user;

    const result = await harness.exec(
      [
        "set -eu",
        'echo "uid=$(id -u) gid=$(id -g) home=$HOME"',
        // Capabilities of the process: none effective, none it could gain.
        "grep -E '^Cap(Eff|Prm|Bnd):' /proc/self/status | tr -s '\\t\\n' ' '",
        "mkdir -p reports && id -u > reports/who.txt",
        'touch "$HOME/.profile-probe" /tmp/probe /var/tmp/probe',
        "if touch /usr/local/bin/probe 2>/dev/null; then echo root-filesystem-writable; fi"
      ].join("\n")
    );

    if (result.status !== "success" || !result.output) {
      throw new Error(`The command did not run: ${JSON.stringify(result)}`);
    }
    expect(result.output).toMatchObject({ status: "completed", exitCode: 0 });
    const stdout = result.output.stdoutPreview;
    expect(stdout).toContain(`uid=${expected.uid} gid=${expected.gid} home=/workspace`);
    expect(stdout).not.toContain("uid=0 ");
    expect(stdout).toContain("CapEff: 0000000000000000");
    expect(stdout).toContain("CapBnd: 0000000000000000");
    expect(stdout).not.toContain("root-filesystem-writable");
    // The worker read what the command wrote.
    const file = await harness.service.readFile({ path: "reports/who.txt" }, harness.context);
    if (file.status !== "success") {
      throw new Error(`The worker did not read the file: ${JSON.stringify(file)}`);
    }
    expect(file.output?.contentPreview?.trim()).toBe(String(expected.uid));
    // And removed it: nothing of the command is left under the worker's directory.
    expect(await readdir(harness.commandsDirectory)).toEqual([]);

    // The next command finds the file in its copy of the workspace, in the directory it names,
    // and the mark of a whole copy never becomes a workspace file.
    const again = await harness.exec("cat who.txt && touch more.txt", { cwd: "reports" });
    if (again.status !== "success" || !again.output) {
      throw new Error(`The second command did not run: ${JSON.stringify(again)}`);
    }
    expect(again.output).toMatchObject({ status: "completed", exitCode: 0 });
    expect(again.output.stdoutPreview.trim()).toBe(String(expected.uid));
    const more = await harness.service.readFile({ path: "reports/more.txt" }, harness.context);
    expect(more.status).toBe("success");
    const mark = await harness.service.readFile(
      { path: ".catalyst-workspace-copied" },
      harness.context
    );
    expect(mark.status).not.toBe("success");
  }, 120_000);

  it("holds the workspace it copies in to the command's memory, and keeps nothing where it does not fit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "catalyst-quota-memory-"));
    cleanupDirectories.push(directory);
    // Larger than the command's memory and the same again of swap, which the engine allows.
    const large = Buffer.alloc(200 * 1024 * 1024, 1);
    await writeFile(join(directory, "large.bin"), large);
    const executor = new DockerWorkspaceCommandProcessExecutor({
      image: runnerImage ?? "",
      networkMode: "none",
      memoryBytes: 64 * 1024 * 1024
    });

    const result = await executor.execute({
      command: {
        id: "quota-memory",
        command: "echo ran > ran.txt && echo ran",
        limits: { timeoutSeconds: 120 }
      },
      workspaceDirectory: directory,
      workspaceCwd: ".",
      cwd: directory,
      tempDirectory: join(directory, "tmp"),
      env: {},
      writeQuota: { bytes: 512 * 1024 * 1024, inodes: 1_000 }
    });

    expect(result.stdoutPreview).not.toContain("ran");
    expect(result.spawnError?.message).toContain("nothing the command wrote was kept");
    // The worker's directory is as the worker left it.
    expect((await readdir(directory)).sort()).toEqual(["large.bin"]);
    expect((await readFile(join(directory, "large.bin"))).equals(large)).toBe(true);
  }, 180_000);

  it("cannot write past its write quota while it runs, and another workspace keeps working", async () => {
    const container = runnerContainer(runnerImage ?? "");
    const filling = await createDockerHarness({ executor: container.executor });
    const other = await filling.otherChat();
    const quota = workspaceWriteQuota(undefined);

    const [filled, worked] = await Promise.all([
      filling.exec(
        [
          "set -u",
          // Three times the quota in bytes, then more files than it has room for.
          `dd if=/dev/zero of=big bs=1M count=${String(Math.ceil((3 * quota.bytes) / (1 << 20)))} 2>/tmp/dd.txt; echo "dd=$?"`,
          "grep -c 'No space left on device' /tmp/dd.txt",
          'echo "big=$(stat -c %s big)"',
          "rm -f big",
          "mkdir many && cd many",
          `for i in $(seq 1 ${String(quota.inodes + 1_000)}); do : > "f$i" 2>/dev/null || { echo "files=$i"; break; }; done`,
          "cd .. && rm -rf many && echo done > kept.txt"
        ].join("\n")
      ),
      other.exec("sleep 2 && echo works > other.txt")
    ]);

    if (filled.status !== "success" || !filled.output) {
      throw new Error(`The command did not run: ${JSON.stringify(filled)}`);
    }
    const stdout = filled.output.stdoutPreview;
    expect(stdout).not.toContain("dd=0");
    expect(stdout).toMatch(/^1$/mu);
    const big = Number(/big=(\d+)/u.exec(stdout)?.[1]);
    expect(big).toBeGreaterThan(0);
    expect(big).toBeLessThanOrEqual(quota.bytes);
    const files = Number(/files=(\d+)/u.exec(stdout)?.[1]);
    expect(files).toBeGreaterThan(0);
    expect(files).toBeLessThanOrEqual(quota.inodes);
    expect(filled.output).toMatchObject({ status: "completed", exitCode: 0 });
    const kept = await filling.service.readFile({ path: "kept.txt" }, filling.context);
    expect(kept.status === "success" && kept.output?.contentPreview?.trim()).toBe("done");

    if (worked.status !== "success" || !worked.output) {
      throw new Error(`The other command did not run: ${JSON.stringify(worked)}`);
    }
    expect(worked.output).toMatchObject({ status: "completed", exitCode: 0 });
    const file = await filling.service.readFile({ path: "other.txt" }, other.context);
    expect(file.status === "success" && file.output?.contentPreview?.trim()).toBe("works");
    expect(await readdir(filling.commandsDirectory)).toEqual([]);
  }, 180_000);
});

async function createDockerHarness(input: {
  fakeResult?: (input: DockerCommandRunInput) => Promise<ProcessResult>;
  executor?: WorkspaceCommandProcessExecutor;
}) {
  const clientInstanceId = asClientInstanceId(`docker_runner_${globalThis.crypto.randomUUID()}`);
  const ownerUserId = "user-1";
  const store = (await createTestInstance()).stores;
  const conversation = await store.createConversationForTesting({
    clientInstanceId,
    createdByUserId: ownerUserId,
    createdByExternalUserId: ownerUserId,
    title: "Docker workspace runner test",
    retainedUntil: "2026-07-29T00:00:00.000Z"
  });
  const rootDirectory = await mkdtemp(join(tmpdir(), "catalyst-docker-runner-test-"));
  cleanupDirectories.push(rootDirectory);
  const byteStore = createFilesystemObjectStorage(join(rootDirectory, "objects"));
  const fakeDocker = new FakeDockerCommandClient(
    input.fakeResult ?? (() => Promise.reject(new Error("no fake result was given")))
  );
  const commandsDirectory = join(rootDirectory, "commands");
  const runner = new LocalWorkspaceCommandRunner({
    store,
    byteStore,
    tempRootDirectory: commandsDirectory,
    processExecutor:
      input.executor ??
      new DockerWorkspaceCommandProcessExecutor({
        image: "runner:test",
        commandClient: fakeDocker,
        createContainerName: () => "fake-container",
        // The stand-in engine writes to the worker's directory itself.
        writeQuota: false
      })
  });
  const service = new WorkspaceCommandService({
    store,
    objectStore: byteStore,
    commandResults: inlineCommandResults(store, { runner })
  });
  const context = createToolContext(
    clientInstanceId,
    conversation,

    (await store.createAgentRunForTesting(conversation)).id
  );
  return {
    clientInstanceId,
    store,
    service,
    context,
    fakeDocker,
    commandsDirectory,
    async exec(command: string, options: { cwd?: string } = {}) {
      return service.exec({ command, ...options }, context);
    },
    /** A second chat of the same instance, with a workspace of its own. */
    async otherChat() {
      const other = await store.createConversationForTesting({
        clientInstanceId,
        createdByUserId: ownerUserId,
        createdByExternalUserId: ownerUserId,
        title: "Docker workspace runner test, second chat",
        retainedUntil: "2026-07-29T00:00:00.000Z"
      });
      const otherContext = createToolContext(
        clientInstanceId,
        other,
        (await store.createAgentRunForTesting(other)).id
      );
      return {
        context: otherContext,
        exec: (command: string) => service.exec({ command }, otherContext)
      };
    }
  };
}

class FakeDockerCommandClient implements DockerCommandClient {
  readonly runs: DockerCommandRunInput[] = [];
  readonly removedContainers: string[] = [];

  constructor(
    private readonly fakeResult: (input: DockerCommandRunInput) => Promise<ProcessResult>
  ) {}

  async run(input: DockerCommandRunInput): Promise<ProcessResult> {
    this.runs.push(input);
    return this.fakeResult(input);
  }

  async removeContainer(name: string): Promise<void> {
    this.removedContainers.push(name);
  }
}

function dockerWorkspaceSource(args: string[]): string {
  const mount = args[args.indexOf("--mount") + 1];
  if (!mount) {
    throw new Error("Docker invocation did not include a workspace mount");
  }
  const source = mount
    .split(",")
    .find((part) => part.startsWith("source="))
    ?.slice("source=".length);
  if (!source) {
    throw new Error("Docker workspace mount source was missing");
  }
  return source;
}

function processResult(input: Partial<ProcessResult> & { exitCode: number }): ProcessResult {
  return {
    stdoutPreview: "",
    stderrPreview: "",
    durationMs: 25,
    truncated: {
      stdout: false,
      stderr: false
    },
    ...input
  };
}

function dockerProcessInput(
  input: Partial<WorkspaceCommandProcessInput> = {}
): WorkspaceCommandProcessInput {
  return {
    command: {
      id: asWorkspaceCommandId("wcmd_docker_cancel"),
      command: "sleep 600",
      limits: { timeoutSeconds: 60 }
    },
    workspaceDirectory: "/host/workspace",
    workspaceCwd: ".",
    cwd: "/host/workspace",
    tempDirectory: "/host/tmp",
    env: {},
    ...input
  };
}

function createToolContext(
  clientInstanceId: ClientInstanceId,
  conversation: Conversation,
  agentRunId: AgentRunId
): ToolExecutionContext {
  return {
    clientInstanceId,
    correlationId: "corr_docker_runner",
    user: {
      id: "user-1",
      externalUserId: "user-1",
      displayLabel: "Docker Runner User",
      roles: ["user"],
      permissionRefs: [],
      clientInstanceId,
      authSource: "test"
    },
    toolRequest: {
      toolName: "workspace.exec",
      toolCallId: asToolCallId(`toolcall_${globalThis.crypto.randomUUID()}`),
      agentRunId,
      conversationId: conversation.id,
      agentName: "workspace_agent",
      input: {}
    }
  };
}
