import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { runCli } from "@work-shape/catalyst-cli";
import { executionProfileRelease, boxProfileWithin } from "@work-shape/catalyst-tool-execution";
import {
  clientInstanceId,
  setupAccessInstance,
  type AccessInstance
} from "./support/access-instance";
import { createTestFetch } from "./support/test-instance";

// Execution profiles (AW-5a): four operations behind the module `agentWorkspaces` and the right
// `execution_profiles.manage`, which administrators hold. A write is held to the release and
// recorded as `execution_profile.updated` with the profile's name and hosts.

const GIB = 1024 * 1024 * 1024;
const imageCeilings = {
  runner: expect.objectContaining({ pids: 128, memoryBytes: 4 * GIB }),
  "agent-workspace": expect.objectContaining({ pids: 512, memoryBytes: 4 * GIB })
};
const instances: AccessInstance[] = [];
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((t) => t.instance.close()));
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  );
});

async function setup(
  input: {
    module?: boolean;
    holdsProductionDataOnThisHost?: boolean;
    networkWithoutSandboxedRuntime?: boolean;
  } = {}
) {
  const t = await setupAccessInstance({
    modules: {
      workflows: { enabled: true },
      ...(input.module === false ? {} : { agentWorkspaces: { enabled: true } })
    },
    server: () => ({
      executionProfiles: executionProfileRelease({
        standard: boxProfileWithin(4 * GIB),
        ...(input.holdsProductionDataOnThisHost
          ? { networkRefusal: "separate_host_required" as const }
          : {}),
        ...(input.networkWithoutSandboxedRuntime ? { networkWithoutSandboxedRuntime: true } : {})
      })
    })
  });
  instances.push(t);
  return t;
}

const PACKAGES = {
  network: {
    mode: "allowlist",
    allow: [{ host: "files.pythonhosted.org" }, { host: "*.example.org", port: 8443 }]
  },
  packages: { pypi: "https://pypi.org/simple" },
  limits: { memoryBytes: GIB }
};

async function cli(t: AccessInstance, userId: string, args: string[], stdin = "") {
  const cwd = await mkdtemp(join(tmpdir(), "cli-profiles-"));
  directories.push(cwd);
  const forward = createTestFetch(t.instance, { "x-test-user": userId, "x-test-key": "personal" });
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli([...args, "--instance", "https://catalyst.test"], {
    cwd,
    env: { CATALYST_API_KEY: "test-cli-key" },
    stdin: Readable.from([stdin]),
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    fetchImpl: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (new URL(request.url).pathname === apiOperations["access_tokens.exchange"].path)
        return Response.json({
          accessToken: "test-access-token",
          expiresAt: new Date(Date.now() + 60_000).toISOString()
        });
      const headers = new Headers(request.headers);
      headers.delete("authorization");
      return forward(new Request(request, { headers }));
    }
  });
  return { code, out: out.join(""), err: err.join("") };
}

describe("execution profiles", () => {
  it("are an administrator's, written through the API and the CLI and audited with their hosts", async () => {
    const t = await setup();
    const put = await t.expectOk(t.admin.id, "execution_profiles.put", {
      params: { name: "packages" },
      payload: PACKAGES
    });
    expect(put.json()).toMatchObject({
      name: "packages",
      fromRelease: false,
      revision: 1,
      hosts: ["files.pythonhosted.org:443", "*.example.org:8443", "pypi.org:443"]
    });
    const viaCli = await cli(
      t,
      t.admin.id,
      ["execution-profile", "put", "packages", "--from", "-"],
      JSON.stringify({ network: { mode: "none" } })
    );
    expect(viaCli.err).toBe("");
    expect(viaCli.code).toBe(0);
    const listed = await cli(t, t.admin.id, ["execution-profile", "list"]);
    expect(listed.out).toContain("standard");
    await t.expectOk(t.admin.id, "execution_profiles.delete", { params: { name: "packages" } });

    const events = (await t.stores.audit.listAuditEvents({ clientInstanceId, limit: 50 })).filter(
      (event) => event.type === "execution_profile.updated"
    );
    expect(
      events.map((event) => ({ actor: event.actor?.userId, metadata: event.metadata }))
    ).toEqual(
      expect.arrayContaining([
        {
          actor: t.admin.id,
          metadata: expect.objectContaining({
            name: "packages",
            removed: false,
            hosts: ["files.pythonhosted.org:443", "*.example.org:8443", "pypi.org:443"]
          })
        },
        {
          actor: t.admin.id,
          metadata: expect.objectContaining({
            name: "packages",
            removed: false,
            hosts: [],
            previousHosts: ["files.pythonhosted.org:443", "*.example.org:8443", "pypi.org:443"]
          })
        },
        {
          actor: t.admin.id,
          metadata: expect.objectContaining({ name: "packages", removed: true, hosts: [] })
        }
      ])
    );
    expect(events).toHaveLength(3);
  });

  it("refuses a person without the right, through the API and the CLI", async () => {
    const t = await setup();
    for (const [operation, input] of [
      ["execution_profiles.put", { params: { name: "packages" }, payload: PACKAGES }],
      ["execution_profiles.list", {}]
    ] as const)
      await t.expectRefused(t.kai.id, operation, input, { status: 403, code: "FORBIDDEN" });
    const viaCli = await cli(t, t.kai.id, ["execution-profile", "list"]);
    expect(viaCli.code).toBe(1);
    expect(await t.stores.executionProfiles.listExecutionProfiles({ clientInstanceId })).toEqual(
      []
    );
  });

  it("refuses an address, a range, a limit above the release, `standard` and a malformed name", async () => {
    const t = await setup();
    const refused = (payload: unknown, name = "packages") =>
      t.call(t.admin.id, "execution_profiles.put", { params: { name }, payload });
    const reasons = [];
    for (const [payload, name] of [
      [{ network: { mode: "allowlist", allow: [{ host: "169.254.169.254" }] } }, "packages"],
      [{ network: { mode: "allowlist", allow: [{ host: "[::1]" }] } }, "packages"],
      [{ network: { mode: "allowlist", allow: [{ host: "10.0.0.0/8" }] } }, "packages"],
      [{ network: { mode: "allowlist", allow: [{ host: "*.*.example.org" }] } }, "packages"],
      [{ limits: { memoryBytes: 64 * GIB } }, "packages"],
      [{ packages: { pypi: "https://pypi.org/simple" } }, "packages"],
      [{}, "standard"],
      [{}, "Packages_1"]
    ] as const) {
      const response = await refused(payload, name);
      expect(response.statusCode, JSON.stringify(payload)).toBe(422);
      reasons.push(
        response.json<{ error: { details?: { reason?: string } } }>().error.details?.reason
      );
    }
    expect(reasons).toEqual([
      "host_is_address",
      "host_is_address",
      "host_is_range",
      "host_not_a_name",
      "above_ceiling",
      "mirror_needs_network",
      "release_profile",
      "profile_name"
    ]);
  });

  it("has no network on an instance with production data whose boxes run on its own host", async () => {
    const t = await setup({ holdsProductionDataOnThisHost: true });
    await t.expectRefused(
      t.admin.id,
      "execution_profiles.put",
      { params: { name: "packages" }, payload: PACKAGES },
      { status: 422, code: "VALIDATION_FAILED" }
    );
    await t.expectOk(t.admin.id, "execution_profiles.put", {
      params: { name: "quiet" },
      payload: { limits: { memoryBytes: GIB } }
    });
    // The list says so before anyone writes a profile with network (AW-5b).
    const listed = await t.expectOk(t.admin.id, "execution_profiles.list");
    expect(listed.json().release).toEqual({
      images: ["runner", "agent-workspace"],
      imageCeilings,
      networkWithoutSandboxedRuntime: false,
      networkRefusal: "separate_host_required"
    });
  });

  it("tells with the list what the release decides: its image limits and the development switch", async () => {
    const plain = await setup();
    expect(
      (await plain.expectOk(plain.admin.id, "execution_profiles.list")).json().release
    ).toEqual({
      images: ["runner", "agent-workspace"],
      imageCeilings,
      networkWithoutSandboxedRuntime: false
    });
    const development = await setup({ networkWithoutSandboxedRuntime: true });
    const listed = await development.expectOk(development.admin.id, "execution_profiles.list");
    expect(listed.json().release).toEqual({
      images: ["runner", "agent-workspace"],
      imageCeilings,
      networkWithoutSandboxedRuntime: true
    });
    // The runner's limits stay unchanged.
    expect(listed.json().items[0]).toMatchObject({
      name: "standard",
      fromRelease: true,
      limits: { memoryBytes: 4 * GIB }
    });
  });

  it("are not there while the module is off", async () => {
    const t = await setup({ module: false });
    const response = await t.call(t.admin.id, "execution_profiles.list");
    expect(response.statusCode).toBe(404);
  });
});
