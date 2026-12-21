import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AppError, assetScopesEqual, defineAssetKind } from "@work-shape/catalyst-core";
import { workflowAssetKindOf } from "@work-shape/catalyst-server";
import { clientInstanceId, errorSchema, setupAccessInstance } from "./support/access-instance";
import { barrier } from "./support/assertions";

const kind = defineAssetKind({
  kind: "banner",
  plural: "banners",
  schema: z.strictObject({ name: z.string(), default: z.boolean() }),
  nameRule: { pattern: /^[a-z]+$/u, description: "lowercase" },
  actions: { read: "app.read", write: "app.write", delete: "app.delete", publish: "app.publish" },
  lifecycle: "draft_published",
  owners: ["workspace", "instance"],
  validate: () => [],
  summarize: ({ name }) => ({ name, title: name })
});

async function setup(options: { serialize: boolean; meet?: ReturnType<typeof barrier> }) {
  const banners = workflowAssetKindOf({
    ...kind,
    ...(options.serialize ? { publishOneAtATime: true as const } : {}),
    async onPublish({ stores, clientInstanceId, assetId, scope, config }) {
      if (config.default !== true) return;
      // Without serialization both pointers move before either hook reads. With it the
      // second hook cannot enter until the first commits, so bound the wait.
      if (options.meet) await Promise.race([options.meet.arrive(), delay(1000)]);
      const published = await stores.configAssets.listPublishedConfigAssets({
        clientInstanceId,
        kind: kind.kind,
        limit: 2
      });
      if (
        published.some(
          (other) =>
            other.id !== assetId &&
            assetScopesEqual(other.scope, scope) &&
            other.publishedConfig?.default === true
        )
      ) {
        throw new AppError("CONFLICT", "Another banner is the default", {
          reason: "banner_default_taken"
        });
      }
    }
  });
  const t = await setupAccessInstance({ furtherKinds: [banners] });
  const params = (name: string) => ({ kind: kind.kind, name });
  for (const name of ["first", "second"]) {
    await t.expectOk(t.admin.id, "assets.put", {
      params: params(name),
      payload: { config: { name, default: true }, expectedRevision: null }
    });
  }
  return {
    publish: (name: string) =>
      t.call(t.admin.id, "assets.publish", { params: params(name), payload: { revision: 1 } }),
    published: () =>
      t.stores.configAssets.listPublishedConfigAssets({
        clientInstanceId,
        kind: kind.kind,
        limit: 2
      })
  };
}

const conflict = { code: "CONFLICT", details: { reason: "banner_default_taken" } };

describe("a kind that checks other published assets", () => {
  it("rolls back a direct or approved move when the kind refuses the published revision", async () => {
    const banners = workflowAssetKindOf({
      ...kind,
      publishOneAtATime: true,
      async onMove({ stores, clientInstanceId, assetId, name, from, to, publishedConfig }) {
        const moved = await stores.configAssets.getConfigAsset({
          clientInstanceId,
          kind: kind.kind,
          name
        });
        expect(moved).toMatchObject({ id: assetId, scope: to });
        expect(from.kind).toBe("workspace");
        if (publishedConfig?.default === true)
          throw new AppError("CONFLICT", "The default banner must stay", {
            reason: "banner_must_stay"
          });
      }
    });
    const t = await setupAccessInstance({
      furtherKinds: [banners],
      modules: { apps: { enabled: true } }
    });
    const workspaceId = await t.sharedWorkspace("Team");
    const params = { kind: kind.kind, name: "first" };
    const write = (value: boolean, expectedRevision: number | null) =>
      t.expectOk(t.admin.id, "assets.put", {
        params,
        payload: { workspaceId, config: { name: params.name, default: value }, expectedRevision }
      });
    await write(true, null);
    await t.expectOk(t.admin.id, "assets.publish", {
      params,
      payload: { workspaceId, revision: 1 }
    });
    await write(false, 1);

    const move = (userId: string) =>
      t.call(userId, "assets.move", {
        params,
        payload: { workspaceId, to: { kind: "instance" } }
      });
    const direct = await move(t.admin.id);
    expect(direct.statusCode, direct.body).toBe(409);
    expect(direct.body).toContain("banner_must_stay");

    for (const action of ["app.read", "app.write"])
      await t.grant(t.kai.id, action, { workspaceId });
    const requested = await move(t.kai.id);
    expect(requested.statusCode, requested.body).toBe(200);
    const { requestId } = z.object({ requestId: z.string() }).parse(requested.json());
    const decided = await t.call(t.admin.id, "approval_requests.decide", {
      params: { requestId },
      payload: { decision: "approve" }
    });
    expect(decided.statusCode, decided.body).toBe(409);
    expect(decided.body).toContain("banner_must_stay");
    await expect(
      t.stores.configAssets.getConfigAsset({ clientInstanceId, ...params })
    ).resolves.toMatchObject({ scope: { kind: "workspace", workspaceId } });
  });

  it("refuses a publish if the asset moved after its owner was checked", async () => {
    const params = { kind: kind.kind, name: "first" };
    const banners = workflowAssetKindOf({
      ...kind,
      publishOneAtATime: true,
      // Move the draft after publish reads the owner but before it takes the kind lock.
      async checkOutsideBeforePublish() {
        await t.expectOk(t.admin.id, "assets.move", {
          params,
          payload: { workspaceId, to: { kind: "instance" } }
        });
      }
    });
    const t = await setupAccessInstance({ furtherKinds: [banners] });
    const workspaceId = await t.sharedWorkspace("Team");
    await t.expectOk(t.admin.id, "assets.put", {
      params,
      payload: { workspaceId, config: { name: params.name, default: true }, expectedRevision: null }
    });
    const published = await t.call(t.admin.id, "assets.publish", {
      params,
      payload: { workspaceId, revision: 1 }
    });
    expect(published.statusCode, published.body).toBe(409);
    expect(published.body).toContain("asset_moved_meanwhile");
    const moved = await t.stores.configAssets.getConfigAsset({ clientInstanceId, ...params });
    expect(moved?.scope).toEqual({ kind: "instance" });
    expect(moved?.publishedRevision).toBeUndefined();
  });

  it("commits only one of two concurrent defaults when publishing one at a time", async () => {
    const { publish, published } = await setup({ serialize: true, meet: barrier(2) });
    const results = await Promise.all([publish("first"), publish("second")]);
    results.sort((a, b) => a.statusCode - b.statusCode);
    expect(results.map((result) => result.statusCode)).toEqual([200, 409]);
    expect(errorSchema.parse(results[1]?.json()).error).toMatchObject(conflict);
    expect(await published()).toHaveLength(1);
  });

  it("refuses a second default published after the first", async () => {
    const { publish } = await setup({ serialize: true });
    expect((await publish("first")).statusCode).toBe(200);
    const second = await publish("second");
    expect(second.statusCode).toBe(409);
    expect(errorSchema.parse(second.json()).error).toMatchObject(conflict);
  });

  it("publishes a kind that does not opt in", async () => {
    const { publish } = await setup({ serialize: false });
    expect((await publish("first")).statusCode).toBe(200);
  });
});
