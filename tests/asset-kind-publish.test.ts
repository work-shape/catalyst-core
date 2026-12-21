import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AppError, assetScopesEqual, defineAssetKind } from "@work-shape/catalyst-core";
import { workflowAssetKindOf, type WorkflowAssetKind } from "@work-shape/catalyst-server";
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

async function setupMove(onMove: NonNullable<WorkflowAssetKind["onMove"]>) {
  const banners = workflowAssetKindOf({ ...kind, publishOneAtATime: true, onMove });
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
  for (const action of ["app.read", "app.write"]) await t.grant(t.kai.id, action, { workspaceId });
  const move = (userId: string, operation: "assets.move" | "assets.move_check" = "assets.move") =>
    t.call(userId, operation, {
      params,
      payload: { workspaceId, to: { kind: "instance" } }
    });
  return { t, params, workspaceId, move };
}

describe("a kind that checks other published assets", () => {
  it("refuses a move check and filing, and supersedes a request if the rule changes", async () => {
    let blocked = true;
    const message = "The default banner must stay";
    const reason = "banner_must_stay";
    const { t, move } = await setupMove(async ({ publishedConfig, to }) => {
      if (blocked && publishedConfig?.default === true && to.kind === "instance")
        throw new AppError("CONFLICT", message, { reason });
    });
    for (const operation of ["assets.move_check", "assets.move"] as const) {
      const refused = await move(t.kai.id, operation);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(errorSchema.parse(refused.json()).error).toMatchObject({
        code: "CONFLICT",
        message,
        details: { reason }
      });
    }
    await expect(
      t.stores.approvals.listApprovalRequests({
        clientInstanceId,
        kinds: ["banner_move"],
        status: "pending",
        page: { limit: 1 }
      })
    ).resolves.toHaveLength(0);

    blocked = false;
    const requested = await move(t.kai.id);
    const { requestId } = z.object({ requestId: z.string() }).parse(requested.json());
    blocked = true;
    const view = await t.expectOk(t.admin.id, "approval_requests.get", { params: { requestId } });
    expect(view.json()).toMatchObject({ preview: { stale: message } });
    const decided = await t.expectOk(t.admin.id, "approval_requests.decide", {
      params: { requestId },
      payload: { decision: "approve" }
    });
    expect(decided.json()).toMatchObject({
      status: "superseded",
      applyResult: { reason, message }
    });
  });

  it("rolls back a direct or approved move when only the transaction sees a conflict", async () => {
    const { t, params, workspaceId, move } = await setupMove(
      async ({ stores, clientInstanceId, assetId, name, from, to, publishedConfig }) => {
        const current = await stores.configAssets.getConfigAsset({
          clientInstanceId,
          kind: kind.kind,
          name
        });
        expect(current?.id).toBe(assetId);
        if (current && assetScopesEqual(current.scope, from)) return;
        expect(current?.scope).toEqual(to);
        if (publishedConfig?.default === true)
          throw new AppError("CONFLICT", "The default banner must stay", {
            reason: "banner_must_stay"
          });
      }
    );
    const direct = await move(t.admin.id);
    expect(direct.statusCode, direct.body).toBe(409);
    expect(direct.body).toContain("banner_must_stay");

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

  it.each([true, false])(
    "refuses a publish if the asset moved after its owner was checked (one at a time: %s)",
    async (serialize) => {
      const params = { kind: kind.kind, name: "first" };
      const banners = workflowAssetKindOf({
        ...kind,
        ...(serialize ? { publishOneAtATime: true as const } : {}),
        // Move the draft after publish checks the right at its owner and before the pointer moves.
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
        payload: {
          workspaceId,
          config: { name: params.name, default: true },
          expectedRevision: null
        }
      });
      const published = await t.call(t.admin.id, "assets.publish", {
        params,
        payload: { workspaceId, revision: 1 }
      });
      expect(published.statusCode, published.body).toBe(409);
      expect(errorSchema.parse(published.json()).error).toMatchObject({
        code: "CONFLICT",
        details: { reason: "asset_owner_changed" }
      });
      const moved = await t.stores.configAssets.getConfigAsset({ clientInstanceId, ...params });
      expect(moved?.scope).toEqual({ kind: "instance" });
      expect(moved?.publishedRevision).toBeUndefined();
    }
  );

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
