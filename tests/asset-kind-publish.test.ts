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
