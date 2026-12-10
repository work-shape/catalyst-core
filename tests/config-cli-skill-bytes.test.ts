import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { runCli } from "@work-shape/catalyst-cli";
import { agent } from "./support/access-instance";
import { content, hash, useSkillCliWorlds } from "./support/skill-config-cli";

describe("CLI skill folder bytes", () => {
  const { fixture } = useSkillCliWorlds();
  it("validates and round-trips every file and records its hash", async () => {
    const f = await fixture(),
      source = await f.copy(),
      target = await f.copy(false);
    const pushed = await f.run(source, "push");
    expect(pushed, pushed.err).toMatchObject({ code: 0 });
    expect(f.calls.filter((call) => call.operation === "assets.put")).toHaveLength(1);
    expect(await f.run(target, "pull", { only: ["skill:form"] })).toMatchObject({ code: 0 });
    expect(
      f.calls.some(
        (call) => call.operation === "assets.get" && call.url.searchParams.get("files") === "true"
      )
    ).toBe(true);
    for (const [path, bytes] of Object.entries(content))
      expect(hash(await readFile(join(target, "skills/form", path)))).toBe(hash(bytes));
    const state = JSON.parse(await readFile(join(target, ".catalyst-state.json"), "utf8"));
    expect(state.instances.local.assets["skill:form"].files).toMatchInlineSnapshot(`
      {
        "SKILL.md": "282480d3888adc7e6349298093040f941e9ee646de6f5e3f6f225661cf98b53e",
        "assets/logo.png": "ffdb519b788f33bddc8647611c3a24cc5e1a9ef5780c1f6f828a637c309ad8f1",
        "assets/template.pdf": "3b2cdcec27c018687f822c4d1a0a3eeb2725e397638e05faf671b94ebecbc9e2",
        "references/r.md": "601b40061a9410b6b18d0828f574ca18949f0cf4e9bbb81a77a1a567e8fad31b",
        "scripts/fill_form.py": "52282584fac65eee263b81a3f2fc23f49090827af5c610b1789ff4de620a6533",
      }
    `);
    expect(state.instances.local.assets["skill:form"].files).toEqual(
      Object.fromEntries(Object.entries(content).map(([path, bytes]) => [path, hash(bytes)]))
    );
  });

  it("writes a new skill with files before an agent in the same push that names it", async () => {
    const f = await fixture(),
      source = await f.copy();
    const manifest = join(source, "catalyst.yaml");
    await writeFile(
      manifest,
      (await readFile(manifest, "utf8")).replace("agents: []", "agents: [agents/*.agent.yaml]")
    );
    await mkdir(join(source, "agents"));
    await writeFile(
      join(source, "agents/helper.agent.yaml"),
      "name: helper\ndisplayName: helper\ninstructions: Help.\nmodelProviderId: local\ntoolNames:\n  - read_skill\nskillNames:\n  - form\n"
    );
    // The instance's own default agent: a workspace's first agent does not become it.
    const main = await f.world.api.call("assets.put", {
      params: { kind: "agent", name: "main" },
      payload: { config: agent("main"), expectedRevision: null }
    });
    expect(main.statusCode, main.body).toBe(200);
    const pushed = await f.run(source, "push");
    expect(pushed, pushed.err).toMatchObject({ code: 0 });
    const order = f.calls.flatMap((call) =>
      call.operation === "assets.put" || call.operation === "assets.sync" ? [call.operation] : []
    );
    expect(order).toEqual(["assets.put", "assets.sync"]);
  });

  it("diffs a binary change by hash and writes one whole folder", async () => {
    const f = await fixture(),
      source = await f.copy();
    expect(await f.run(source, "push")).toMatchObject({ code: 0 });
    await writeFile(join(source, "skills/form/assets/logo.png"), Buffer.from([0, 1, 2]));
    expect(await f.run(source, "diff")).toMatchObject({
      code: 1,
      out: expect.stringContaining("binary, 6 B → 3 B")
    });
    f.calls.length = 0;
    expect(await f.run(source, "push", { only: ["skill:form"] })).toMatchObject({ code: 0 });
    expect(f.calls.filter((call) => call.operation === "assets.put")).toHaveLength(1);
    expect(f.calls.filter((call) => call.operation === "assets.sync")).toHaveLength(0);
    await rm(join(source, "skills/form/assets/logo.png"));
    const diffed = await f.run(source, "diff");
    expect(diffed).toMatchObject({ code: 1, out: expect.stringContaining("binary, 3 B → 0 B") });
  });

  it("batches resource-only edits and shows UTF-8 script diffs", async () => {
    const f = await fixture(),
      target = await f.copy();
    expect(await f.run(target, "push")).toMatchObject({ code: 0 });
    await writeFile(join(target, "skills/form/references/r.md"), "# Changed reference\n");
    f.calls.length = 0;
    expect(await f.run(target, "push")).toMatchObject({ code: 0 });
    expect(f.calls.filter((call) => call.operation === "assets.put")).toHaveLength(0);
    expect(f.calls.filter((call) => call.operation === "assets.sync")).toHaveLength(1);
    await writeFile(join(target, "skills/form/scripts/fill_form.py"), "print('changed')\n");
    expect(await f.run(target, "diff")).toMatchObject({
      code: 1,
      out: expect.stringContaining("+print('changed')")
    });
  });

  it("reports a stale folder's conflict and scoped pull without overwriting local bytes", async () => {
    const f = await fixture(),
      source = await f.copy(),
      target = await f.copy(false);
    expect(await f.run(source, "push")).toMatchObject({ code: 0 });
    expect(await f.run(target, "pull")).toMatchObject({ code: 0 });
    await writeFile(join(source, "skills/form/assets/logo.png"), Buffer.from([0, 9]));
    expect(await f.run(source, "push")).toMatchObject({ code: 0 });
    const mine = Buffer.from([0, 8]);
    await writeFile(join(target, "skills/form/assets/logo.png"), mine);
    f.calls.length = 0;
    // The other push wrote a live revision, which this working copy has not seen: the instance
    // refuses the folder.
    const refused = await f.run(target, "push");
    expect(refused).toMatchObject({
      code: 1,
      err: expect.stringContaining("catalyst config pull --only skill:form")
    });
    expect(await readFile(join(target, "skills/form/assets/logo.png"))).toEqual(mine);
  });

  it("skill put --from writes revision one with all five files and excludes state", async () => {
    const f = await fixture(),
      source = await f.copy();
    for (const name of [".catalyst-state.json", ".catalyst-skill.json"])
      await writeFile(join(source, "skills/form", name), "{}");
    const out: string[] = [],
      err: string[] = [];
    const code = await runCli(
      [
        "skill",
        "put",
        "form",
        "--from",
        "skills/form",
        "--if-revision",
        "new",
        "--instance",
        "https://catalyst.test",
        "--workspace",
        f.workspaceId
      ],
      {
        cwd: source,
        env: { CATALYST_API_KEY: "test" },
        fetchImpl: f.fetchImpl,
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text)
      }
    );
    expect({ code, err: err.join("") }).toMatchObject({ code: 0 });
    expect(out.join("")).toContain("revision 1");
    expect(f.calls.find((call) => call.operation === "assets.put")?.body.files).toHaveLength(5);
    expect(await f.run(source, "pull")).toMatchObject({ code: 0 });
    for (const [path, bytes] of Object.entries(content))
      expect(await readFile(join(source, "skills/form", path))).toEqual(bytes);
  });

  it("validates folder bytes on the server without creating an asset", async () => {
    const f = await fixture();
    const response = await f.world.api.call("assets.validate", {
      params: { kind: "skill" },
      payload: {
        config: { name: "form" },
        files: [
          { path: "SKILL.md", text: content["SKILL.md"].toString("utf8") },
          {
            path: "assets/bad.bin",
            base64: Buffer.from([0x7f, 0x45, 0x4c, 0x46]).toString("base64")
          }
        ]
      }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      valid: false,
      issues: [{ path: ["assets/bad.bin"], code: "skill_file_executable" }]
    });
    const missing = await f.world.api.call("assets.get", {
      params: { kind: "skill", name: "form" },
      query: { workspaceId: f.workspaceId }
    });
    expect(missing.statusCode).toBe(404);
  });

  it.each(["approval", "race"])(
    "reports a folder %s, written before the batch",
    async (failure) => {
      const f = await fixture(),
        source = await f.copy();
      expect(await f.run(source, "push")).toMatchObject({ code: 0 });
      const statePath = join(source, ".catalyst-state.json");
      const before = JSON.parse(await readFile(statePath, "utf8"));
      await mkdir(join(source, "skills/notes"));
      await writeFile(
        join(source, "skills/notes/SKILL.md"),
        "---\nname: notes\ndescription: Notes.\n---\n\n# Notes\n"
      );
      const mine = Buffer.from([0, 8]);
      await writeFile(join(source, "skills/form/assets/logo.png"), mine);
      const fetchImpl: typeof fetch = async (input, init) => {
        const request = new Request(input, init);
        if (request.method === "PUT") {
          if (failure === "approval")
            return Response.json(
              {
                id: "held-folder",
                operation: "assets.put",
                effect: "changing",
                status: "pending_approval",
                actor: { kind: "user", id: "user-1", label: "User" },
                origin: { kind: "cli" },
                target: "live",
                inputHash: "hash",
                attempt: 1,
                correlationId: "correlation",
                createdAt: "2026-10-23T00:00:00Z",
                href: apiOperations["operations.get_run"].buildPath({
                  params: { runId: "held-folder" }
                })
              },
              { status: 202 }
            );
          return Response.json(
            {
              error: {
                code: failure === "race" ? "REVISION_CONFLICT" : "VALIDATION_FAILED",
                message: "Folder refused",
                details: {
                  reason: "refused",
                  conflicts:
                    failure === "race" ? [{ kind: "skill", name: "form", currentRevision: 2 }] : []
                }
              }
            },
            { status: failure === "race" ? 409 : 422 }
          );
        }
        return f.fetchImpl(request);
      };
      const result = await f.run(source, "push", { fetchImpl });
      expect(result.code).toBe(1);
      expect(result.err).toContain("skill:form");
      // A race skips the folder and the batch follows; the others stop the push before the batch.
      expect(result.err).toContain(failure === "race" ? "Skipped;" : "applied");
      if (failure === "approval") expect(result.err).toContain("held-folder");
      if (failure === "race")
        expect(result.err).toContain("catalyst config pull --only skill:form");
      const after = JSON.parse(await readFile(statePath, "utf8"));
      expect(after.instances.local.assets["skill:form"]).toEqual(
        before.instances.local.assets["skill:form"]
      );
      expect(after.instances.local.assets["skill:notes"]?.revision).toBe(
        failure === "race" ? 1 : undefined
      );
      expect(await readFile(join(source, "skills/form/assets/logo.png"))).toEqual(mine);
    }
  );
});
