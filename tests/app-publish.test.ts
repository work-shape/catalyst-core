import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi, afterEach } from "vitest";
import { z } from "zod";
import { appActionsSchema } from "@work-shape/catalyst-api-contract";
import { createAppActionToolSource } from "@work-shape/catalyst-server";
import { isFileSetId } from "@work-shape/catalyst-core";
import {
  clientInstanceId,
  errorSchema,
  SERVICE_HEADER,
  storeTestServicePrincipal
} from "./support/access-instance";
import { agentPublishes } from "./support/agent-publish-confirmation";
import { getTestJobs, testServerOptions } from "./support/test-instance";
import { action, appSource, resultSchema } from "./support/app-actions";
import { required } from "./support/assertions";
import {
  appFiles,
  expectStatus,
  fileWriteSchema,
  previewSchema,
  setupAppInstance,
  withScopes,
  type AppInstance
} from "./support/app-instance";
import { operationOf } from "./support/connection-operations";
import { findingsApp, setupFindingsApp, type FindingsWorld } from "./support/findings-app";
import type { TestCallInput, TestOperationName } from "./support/operations";

afterEach(() => vi.useRealTimers());

// An App from its first draft to the revision its workspace is served: who may write, who may
// publish, who is served which revision, and what a call leaves behind.

const createdSchema = z.object({
  id: z.string(),
  name: z.string(),
  workspaceId: z.string(),
  revision: z.number(),
  fileSetId: z.string()
});
const pointersSchema = z.object({
  draftRevision: z.number(),
  publishedRevision: z.number().optional(),
  replacedRevision: z.number().optional()
});

describe("an App with a draft and a published revision", () => {
  let t: AppInstance;
  beforeAll(async () => {
    t = await setupAppInstance({ explicitCredentials: true });
  });
  afterAll(async () => {
    await t.close();
  });

  const preview = (userId: string, app: string, mode: "draft" | "published") =>
    t.call(userId, "apps.preview", { params: { app }, payload: { mode } });
  /** What a person is shown who opens the App in a mode. */
  const shown = async (userId: string, app: string, mode: "draft" | "published") => {
    const response = await preview(userId, app, mode);
    expectStatus(response, 200);
    const answer = previewSchema.parse(response.json());
    return { ...answer, document: await t.open(answer.url) };
  };
  const created = async (name: string, marker: string) => {
    const response = await t.putApp(t.admin.id, name, appFiles(marker));
    expectStatus(response, 200);
    return fileWriteSchema.parse(response.json());
  };
  const stored = (name: string) =>
    t.stores.configAssets.getConfigAsset({ clientInstanceId, kind: "app", name });
  /** One call with the runs and the audit rows it left. */
  const traced = async (userId: string, operation: TestOperationName, input: TestCallInput) => {
    const correlationId = randomUUID();
    const before = await t.stores.operationRuns.list({ clientInstanceId });
    const response = await t.call(userId, operation, {
      ...input,
      headers: { ...input.headers, "x-correlation-id": correlationId }
    });
    const runs = (await t.stores.operationRuns.list({ clientInstanceId })).filter(
      (run) => !before.some((earlier) => earlier.id === run.id)
    );
    const audit = (await t.stores.audit.listAuditEvents({ clientInstanceId, limit: 200 }))
      .filter((event) => event.correlationId === correlationId)
      .sort((left, right) => left.type.localeCompare(right.type));
    return { response, runs, audit };
  };

  it("refuses a member who may not write Apps, names the right and leaves an audit row", async () => {
    const page = await t.storePage("from a page");
    const payload = {
      ...page,
      name: "from-page",
      title: "From a Page",
      workspaceId: t.workspaceId
    };

    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    const refused = await traced(t.kai.id, "apps.create_from_page", { payload });

    expectStatus(refused.response, 403);
    expect(errorSchema.parse(refused.response.json()).error).toMatchObject({
      code: "FORBIDDEN",
      details: { action: "app.write", reason: "no_grant" }
    });
    expect(refused.audit.map((event) => `${event.type}:${event.status}`)).toEqual([
      "operation.authorization_checked:denied",
      "operation.denied:denied"
    ]);
    expect(refused.runs.map((run) => run.denial)).toEqual([
      { kind: "forbidden", action: "app.write", reason: "no_grant" }
    ]);
    expect(await stored("from-page")).toBeUndefined();
  });

  it("saves a Page as an App with a draft and no published revision, from a copy of its files", async () => {
    const page = await t.storePage("from a page");
    const payload = { ...page, name: "offers", title: "Offers 2026", workspaceId: t.workspaceId };

    const response = await t.expectOk(t.admin.id, "apps.create_from_page", { payload });

    const app = createdSchema.parse(response.json());
    expect(app).toMatchObject({ name: "offers", workspaceId: t.workspaceId, revision: 1 });
    expect(await t.listed("offers")).toMatchObject({ revision: 1, draftRevision: 1 });
    expect((await t.listed("offers")).publishedRevision).toBeUndefined();
    const asset = await stored("offers");
    expect(asset).toMatchObject({
      id: app.id,
      scope: { kind: "workspace", workspaceId: t.workspaceId },
      fileSetId: app.fileSetId,
      config: { name: "offers", title: "Offers 2026" }
    });
    expect(asset?.publishedRevisionId).toBeUndefined();
    // The files are the App's own: below its prefix, beside the Page's.
    expect(t.objectKeys(app.id).length).toBeGreaterThan(0);
    const draft = await shown(t.admin.id, "offers", "draft");
    expect(draft).toMatchObject({
      fileSetId: app.fileSetId,
      revision: 1,
      interfacePath: `/w/${t.workspaceId}/app-drafts/offers`,
      document: { status: 200 }
    });
    expect(draft.document.body).toContain("from a page");
    // Nothing is published, so its users are served nothing yet.
    const unpublished = await preview(t.kai.id, "offers", "published");
    expectStatus(unpublished, 404);
    expect(errorSchema.parse(unpublished.json()).error.details).toEqual({
      reason: "not_published"
    });

    // The name is taken now, for a Page as for files.
    const again = await t.call(t.admin.id, "apps.create_from_page", { payload });
    expectStatus(again, 409);
    expect(errorSchema.parse(again.json()).error.details).toMatchObject({
      reason: "app_id_taken"
    });
  });

  it("keeps the App served after the conversation of its Page is deleted, and removes every file with the App", async () => {
    const page = await t.storePage("outlives its conversation");
    const app = createdSchema.parse(
      (
        await t.expectOk(t.admin.id, "apps.create_from_page", {
          payload: { ...page, name: "keeper", title: "Keeper", workspaceId: t.workspaceId }
        })
      ).json()
    );
    expectStatus(await t.publish(t.admin.id, "keeper", 1), 200);

    const deleted = await t.call(t.admin.id, "conversations.delete", {
      params: { conversationId: page.conversationId }
    });
    expect(deleted.statusCode).toBeLessThan(300);

    const served = await shown(t.kai.id, "keeper", "published");
    expect(served.document.status).toBe(200);
    expect(served.document.body).toContain("outlives its conversation");

    // A second revision, so the App holds more than one file set when it goes.
    const second = await t.putApp(t.admin.id, "keeper", appFiles("second"));
    expectStatus(second, 200);
    const fileSetIds = [app.fileSetId, fileWriteSchema.parse(second.json()).fileSetId];
    expect(t.objectKeys(app.id).length).toBeGreaterThan(0);

    const removed = await traced(t.admin.id, "assets.delete", {
      params: { kind: "app", name: "keeper" },
      payload: { expectedRevision: 2, workspaceId: t.workspaceId }
    });

    expectStatus(removed.response, 200);
    expect(await stored("keeper")).toBeUndefined();
    for (const fileSetId of fileSetIds) {
      expect(isFileSetId(fileSetId)).toBe(true);
      if (!isFileSetId(fileSetId)) continue;
      expect(
        await t.stores.pages.getAssetFileSet({ clientInstanceId, assetId: app.id, fileSetId })
      ).toBeUndefined();
      expect(
        await t.stores.pages.getServedFileSet({ clientInstanceId, fileSetId })
      ).toBeUndefined();
    }
    expect(t.objectKeys(app.id)).toEqual([]);
    expect((await t.open(served.url)).status).toBe(404);
    // What says that the App existed stays: the run of the delete and its audit row.
    expect(removed.runs).toHaveLength(1);
    expect(removed.audit.map((event) => event.type)).toContain("config_asset.deleted");
  });

  it("numbers every publish as a version of the App, a way back included, and no draft save", async () => {
    const name = "publication-versions";
    await created(name, "saved by Admin");
    const read = (userId: string) =>
      t.call(userId, "assets.get", {
        params: { kind: "app", name },
        query: { workspaceId: t.workspaceId }
      });
    const versions = async () => {
      const response = await t.call(t.admin.id, "assets.publications.list", {
        params: { kind: "app", name },
        query: { workspaceId: t.workspaceId }
      });
      expectStatus(response, 200);
      return z
        .object({
          items: z.array(
            z.object({
              number: z.number(),
              revision: z.number(),
              actor: z.object({ displayLabel: z.string() }).nullable(),
              publishedAt: z.string()
            })
          )
        })
        .parse(response.json())
        .items.map(({ number, revision, actor }) => ({
          number,
          revision,
          by: actor?.displayLabel
        }));
    };
    const before = (await read(t.admin.id)).json();
    expect(before).not.toHaveProperty("liveVersion");
    expect(before).not.toHaveProperty("draftChangedSinceLive");
    expect(await versions()).toEqual([]);

    const first = await traced(t.root.id, "assets.publish", {
      params: { kind: "app", name },
      payload: { revision: 1, workspaceId: t.workspaceId }
    });
    expectStatus(first.response, 200);
    expect(first.audit.find((row) => row.type === "app.published")?.metadata).toMatchObject({
      revision: 1,
      publication: 1
    });
    expect((await read(t.admin.id)).json()).toMatchObject({
      publishedRevision: 1,
      liveVersion: { number: 1, by: "Root" },
      draftChangedSinceLive: false
    });

    // Saves of the draft are no versions: the live one stays, and the draft says it changed.
    await t.putApp(t.admin.id, name, appFiles("newer draft by Admin"));
    await t.putApp(t.admin.id, name, appFiles("newest draft by Admin"));
    expect(await versions()).toEqual([{ number: 1, revision: 1, by: "Root" }]);
    expect((await read(t.admin.id)).json()).toMatchObject({
      draftRevision: 3,
      publishedRevision: 1,
      liveVersion: { number: 1 },
      draftChangedSinceLive: true
    });

    expectStatus(await t.publish(t.admin.id, name, 3), 200);
    // The way back to an earlier revision is a version of its own.
    expectStatus(await t.publish(t.admin.id, name, 1), 200);
    expect(await versions()).toEqual([
      { number: 3, revision: 1, by: "Admin" },
      { number: 2, revision: 3, by: "Admin" },
      { number: 1, revision: 1, by: "Root" }
    ]);
    expect((await read(t.admin.id)).json()).toMatchObject({
      publishedRevision: 1,
      liveVersion: { number: 3, by: "Admin" },
      draftChangedSinceLive: true
    });

    // A member's published-only read does not acquire the draft's version detail, nor its history.
    const member = (await read(t.kai.id)).json();
    expect(member).not.toHaveProperty("liveVersion");
    expect(member).not.toHaveProperty("draftChangedSinceLive");
    expectStatus(
      await t.call(t.kai.id, "assets.publications.list", {
        params: { kind: "app", name },
        query: { workspaceId: t.workspaceId }
      }),
      403
    );
    expectStatus(await read(t.lena.id), 403);
  });

  it("starts a recreated App's history with its new identity, even under the same name", async () => {
    const name = "recreated-history";
    await created(name, "old App");
    const old = await stored(name);
    if (!old) throw new Error("Missing old App");
    expectStatus(await t.publish(t.admin.id, name, 1), 200);
    expectStatus(await t.publish(t.admin.id, name, 1), 200);
    await t.expectOk(t.admin.id, "assets.delete", {
      params: { kind: "app", name },
      payload: { expectedRevision: 1, workspaceId: t.workspaceId }
    });
    await created(name, "new App");
    const fresh = await stored(name);
    if (!fresh) throw new Error("Missing new App");
    expect(fresh.id).not.toBe(old.id);
    const history = async () =>
      (
        await t.expectOk(t.admin.id, "assets.publications.list", {
          params: { kind: "app", name },
          query: { workspaceId: t.workspaceId }
        })
      ).json<{ items: { number: number }[] }>().items;
    expect(await history()).toEqual([]);
    expect(
      await t.stores.configAssets.listConfigAssetPublications({ clientInstanceId, assetId: old.id })
    ).toEqual([]);
    const revisions = await t.stores.configAssets.listConfigAssetRevisions({
      clientInstanceId,
      kind: "app",
      name
    });
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({ assetId: fresh.id, revision: 1 });
    expectStatus(await t.publish(t.admin.id, name, 1), 200);
    expect((await history()).map(({ number }) => number)).toEqual([1]);
  });

  it("names a publisher whose account is gone as a deleted account", async () => {
    const name = "publication-gone";
    await created(name, "saved by Admin");
    const app = await stored(name);
    await t.stores.configAssets.publishConfigAssetRevision({
      clientInstanceId,
      kind: "app",
      name,
      assetId: app?.id ?? "",
      revision: 1,
      revisionId: app?.activeRevisionId ?? "",
      actor: {
        displayLabel: "Erika Mustermann",
        userId: "usr_00000000-0000-4000-8000-000000000000",
        roles: []
      }
    });
    const read = await t.call(t.admin.id, "assets.get", {
      params: { kind: "app", name },
      query: { workspaceId: t.workspaceId }
    });
    expect(read.json()).toMatchObject({ liveVersion: { number: 1, by: "" } });
  });

  it("serves a member the published revision, moves with a publish and goes back with a publish of the earlier number", async () => {
    await created("catalog", "one");
    const first = await t.publish(t.admin.id, "catalog", 1);
    expectStatus(first, 200);
    expect(pointersSchema.parse(first.json())).toEqual({ draftRevision: 1, publishedRevision: 1 });

    const one = await shown(t.kai.id, "catalog", "published");
    expect(one).toMatchObject({
      revision: 1,
      interfacePath: `/w/${t.workspaceId}/apps/catalog`,
      document: { status: 200 }
    });
    expect(one.document.body).toContain("one");

    // A write moves the draft and nothing a member is served.
    const second = fileWriteSchema.parse(
      (await t.putApp(t.admin.id, "catalog", appFiles("two"))).json()
    );
    expect(second.revision).toBe(2);
    const still = await shown(t.kai.id, "catalog", "published");
    expect(still.fileSetId).toBe(one.fileSetId);
    expect((await shown(t.admin.id, "catalog", "draft")).document.body).toContain("two");

    const published = await traced(t.admin.id, "assets.publish", {
      params: { kind: "app", name: "catalog" },
      payload: { revision: 2, workspaceId: t.workspaceId }
    });
    expect(pointersSchema.parse(published.response.json())).toEqual({
      draftRevision: 2,
      publishedRevision: 2,
      replacedRevision: 1
    });
    expect(
      published.audit
        .filter((event) => event.type === "app.published")
        .map((event) => event.metadata)
    ).toEqual([
      expect.objectContaining({ kind: "app", name: "catalog", revision: 2, replacedRevision: 1 })
    ]);
    const two = await shown(t.kai.id, "catalog", "published");
    expect(two).toMatchObject({ revision: 2, fileSetId: second.fileSetId });
    expect(two.document.body).toContain("two");

    // An address for revision 2 that nobody has opened yet.
    const unopened = previewSchema.parse((await preview(t.kai.id, "catalog", "published")).json());
    const back = await t.publish(t.admin.id, "catalog", 1);
    expect(pointersSchema.parse(back.json())).toEqual({
      draftRevision: 2,
      publishedRevision: 1,
      replacedRevision: 2
    });
    const restored = await shown(t.kai.id, "catalog", "published");
    expect(restored).toMatchObject({ revision: 1, fileSetId: one.fileSetId });
    expect(restored.document.body).toContain("one");
    // An address for revision 2 stops with the publication it was for. One that was open is
    // checked again when its cached answer runs out.
    expect((await t.open(unopened.url)).status).toBe(404);
  });

  it("connects a draft only to the outside hosts its published revision lists, and a new App's draft to none", async () => {
    const connects = (policy: string) => /connect-src ([^;]*)/u.exec(policy)?.[1];
    const write = async (hosts: string[]) => {
      const response = await t.putApp(
        t.admin.id,
        "rates",
        appFiles("rates", { externalHosts: hosts })
      );
      expectStatus(response, 200);
      return fileWriteSchema.parse(response.json()).revision;
    };

    // Nothing is published, so nobody has looked at any host the draft lists.
    const first = await write(["api.example.com"]);
    const fresh = await shown(t.admin.id, "rates", "draft");
    expect(fresh.heldBackHosts).toEqual(["api.example.com"]);
    expect(connects(fresh.document.policy)).toBe("'none'");

    // The publish dialog names the host: from here on the published revision connects to it,
    // and so does a draft that is that revision.
    expectStatus(await t.publish(t.admin.id, "rates", first), 200);
    const live = await shown(t.kai.id, "rates", "published");
    expect(live.heldBackHosts).toEqual([]);
    expect(connects(live.document.policy)).toBe("https://api.example.com");
    expect(connects((await shown(t.admin.id, "rates", "draft")).document.policy)).toBe(
      "https://api.example.com"
    );

    // An agent adds a host to the draft. A stored manifest is the build's answer and is read
    // again: an entry that is no host name, or a name on the viewer's own network, never reaches
    // the policy, and a host listed twice is one host.
    const second = await write([
      "api.example.com",
      "collect.example.net",
      "x.test; script-src *",
      "printer.local",
      "collect.example.net"
    ]);
    const draft = await shown(t.admin.id, "rates", "draft");
    expect(draft.heldBackHosts).toEqual(["collect.example.net"]);
    expect(connects(draft.document.policy)).toBe("https://api.example.com");
    expect(draft.document.policy).not.toContain("script-src *");
    expect(connects((await shown(t.kai.id, "rates", "published")).document.policy)).toBe(
      "https://api.example.com"
    );

    // The host takes effect with the publish.
    expectStatus(await t.publish(t.admin.id, "rates", second), 200);
    const published = await shown(t.kai.id, "rates", "published");
    expect(connects(published.document.policy)).toBe(
      "https://api.example.com https://collect.example.net"
    );
    expect((await shown(t.admin.id, "rates", "draft")).heldBackHosts).toEqual([]);
  });

  it("refuses a publish to a writer without the publish right, with a session and with a key that holds write alone", async () => {
    await created("pricing", "one");
    const grant = await t.stores.access.createGrant({
      clientInstanceId,
      holderKind: "user",
      holderId: t.kai.id,
      action: "app.write",
      effect: "allow",
      scopeKind: "workspace",
      scopeId: t.workspaceId,
      grantedBy: t.admin.id
    });
    const publish = {
      params: { kind: "app", name: "pricing" },
      payload: { revision: 1, workspaceId: t.workspaceId }
    };

    // Kai writes the App. Publishing it is another right.
    const written = await t.putApp(t.kai.id, "pricing", appFiles("by kai"));
    expectStatus(written, 200);
    const bySession = await traced(t.kai.id, "assets.publish", publish);
    expectStatus(bySession.response, 403);
    expect(errorSchema.parse(bySession.response.json()).error.details).toEqual({
      action: "app.publish",
      reason: "no_grant"
    });
    expect(bySession.audit.map((event) => event.type)).toContain("operation.denied");

    // A key of somebody who may publish, that was given the scope to write and not to publish.
    const writeOnly = withScopes("config_assets:read", "config_assets:write");
    const byKeyWrite = await t.putApp(t.admin.id, "pricing", appFiles("by key"), writeOnly);
    expectStatus(byKeyWrite, 200);
    const byKey = await t.call(t.admin.id, "assets.publish", { ...publish, ...writeOnly });
    expectStatus(byKey, 403);
    expect(errorSchema.parse(byKey.json()).error.message).toContain("config_assets:publish");
    expect((await stored("pricing"))?.publishedRevisionId).toBeUndefined();

    const withPublish = await t.call(t.admin.id, "assets.publish", {
      ...publish,
      ...withScopes("config_assets:publish")
    });
    expectStatus(withPublish, 200);
    await t.stores.access.deleteGrant({ clientInstanceId, grantId: grant.id });
  });

  it("refuses somebody outside the workspace, a member's token on another file set, and a member the draft", async () => {
    await created("inside", "inside");
    await created("other", "other");
    await t.publish(t.admin.id, "inside", 1);
    await t.publish(t.admin.id, "other", 1);

    const outside = await preview(t.lena.id, "inside", "published");
    expectStatus(outside, 403);
    expect(errorSchema.parse(outside.json()).error.details).toEqual({
      action: "app.use",
      reason: "no_grant"
    });
    // An App that does not exist answers the same to somebody without the right.
    expectStatus(await preview(t.lena.id, "no-such-app", "published"), 403);

    const draft = await preview(t.kai.id, "inside", "draft");
    expectStatus(draft, 403);
    expect(errorSchema.parse(draft.json()).error.details).toEqual({
      action: "app.write",
      reason: "no_grant"
    });

    const mine = await shown(t.kai.id, "inside", "published");
    const theirs = await shown(t.kai.id, "other", "published");
    expect(mine.document.status).toBe(200);
    const token = mine.url.split("/")[3];
    const crossed = await t.open(`/app-content/${theirs.fileSetId}/${token}/`);
    expect(crossed.status).toBe(404);
    expect(crossed.body).not.toContain("other");

    // A draft that is ahead of the publication is not what a member's token opens either.
    const ahead = fileWriteSchema.parse(
      (await t.putApp(t.admin.id, "inside", appFiles("unpublished"))).json()
    );
    const draftAddress = await t.open(`/app-content/${ahead.fileSetId}/${token}/`);
    expect(draftAddress.status).toBe(404);
    expect(draftAddress.body).not.toContain("unpublished");
    const writer = await shown(t.admin.id, "inside", "draft");
    expect(writer.document.body).toContain("unpublished");
  });

  it("leaves one Operation Run per write, publish and discard, and no file content in a run", async () => {
    const marker = `content-${randomUUID()}`;
    const key = `put-${randomUUID()}`;
    const put = {
      params: { kind: "app", name: "ledger" },
      payload: { files: appFiles(marker), workspaceId: t.workspaceId, expectedRevision: null },
      headers: { "idempotency-key": key }
    };

    const written = await traced(t.admin.id, "assets.put", put);
    expectStatus(written.response, 200);
    const answer = fileWriteSchema.parse(written.response.json());
    expect(written.runs).toHaveLength(1);
    expect(written.runs[0]).toMatchObject({ operation: "assets.put", status: "done" });
    expect(JSON.stringify(written.runs)).not.toContain(marker);
    // What the run keeps of the files: the file set and the hashes.
    expect(written.runs[0]?.output?.value).toMatchObject({
      fileSetId: answer.fileSetId,
      files: answer.files
    });
    const idempotent = await t.stores.operationRuns.findByIdempotencyKey({
      clientInstanceId,
      actor: { kind: "user", id: t.admin.id },
      idempotencyKey: key
    });
    expect(idempotent?.id).toBe(written.runs[0]?.id);
    expect(JSON.stringify(idempotent)).not.toContain(marker);
    expect(JSON.stringify(written.audit)).not.toContain(marker);

    // The same call again is answered from the run and writes nothing.
    const runsBefore = (await t.stores.operationRuns.list({ clientInstanceId })).length;
    const replayed = await t.instance.call("assets.put", {
      ...put,
      headers: { ...put.headers, "x-test-user": t.admin.id }
    });
    expect(fileWriteSchema.parse(replayed.json())).toEqual(answer);
    expect(await t.stores.operationRuns.list({ clientInstanceId })).toHaveLength(runsBefore);
    expect((await t.listed("ledger")).revision).toBe(1);

    const published = await traced(t.admin.id, "assets.publish", {
      params: { kind: "app", name: "ledger" },
      payload: { revision: 1, workspaceId: t.workspaceId }
    });
    await t.putApp(t.admin.id, "ledger", appFiles("two"));
    const discarded = await traced(t.admin.id, "assets.discard_draft", {
      params: { kind: "app", name: "ledger" },
      payload: { expectedRevision: 2, workspaceId: t.workspaceId }
    });
    expect(
      [published, discarded].map(({ runs }) => runs.map((run) => [run.operation, run.status]))
    ).toEqual([[["assets.publish", "done"]], [["assets.discard_draft", "done"]]]);
  });

  it("creates the same revision through a person's session and through a person's token", async () => {
    const shapeOf = async (name: string, headers: Record<string, string>) => {
      const { response, runs } = await traced(t.admin.id, "assets.put", {
        params: { kind: "app", name },
        payload: { files: appFiles("same"), workspaceId: t.workspaceId },
        headers
      });
      expectStatus(response, 200);
      const answer = fileWriteSchema.parse(response.json());
      const asset = await stored(name);
      return {
        origin: runs.map((run) => run.origin.kind),
        shape: {
          revision: answer.revision,
          files: answer.files,
          scope: asset?.scope,
          status: asset?.status,
          published: asset?.publishedRevisionId,
          config: { ...asset?.config, name: "" }
        }
      };
    };

    const bySession = await shapeOf("by-session", {});
    const byToken = await shapeOf("by-token", { authorization: "Bearer person-token" });

    // A token that is no API credential is the person, as a session is: only a personal API
    // key or a service principal's credential is the CLI.
    expect([bySession.origin, byToken.origin]).toEqual([["user"], ["user"]]);
    expect(byToken.shape).toEqual(bySession.shape);
  });
});

describe("who may publish an App with actions closed to outside clients", () => {
  let t: FindingsWorld;
  beforeAll(async () => {
    t = await setupFindingsApp({ explicitCredentials: true });
  });
  afterAll(() => t.closeAll());

  const byKey = (name: string, revision: number) =>
    t.call(t.admin.id, "assets.publish", {
      params: { kind: "app", name },
      payload: { revision, workspaceId: t.workspaceId, audience: "workspace" },
      headers: { "x-test-key": "personal" }
    });

  it("hides a workspace-owned Connection like a missing operation when publishing an older App revision", async () => {
    const app = "connection-probe";
    const name = "private-source";
    await t.seed(name, { operations: [operationOf("echo", { exposure: ["bridge", "outside"] })] });
    const files = [
      ...appFiles(app, { id: app, kit: "1.1.0", connections: [name] }),
      {
        path: "actions/load.action.yaml",
        text: action([
          `connection: ${name}`,
          "operation: echo",
          "effect: reading",
          "input:",
          "  schema: { type: object, properties: {} }",
          "  mapping: {}"
        ])
      }
    ];
    expectStatus(await t.putApp(t.admin.id, app, files), 200);
    expectStatus(await t.putApp(t.admin.id, app, appFiles(app, { id: app })), 200);

    // Connections are instance-only today. Seed a foreign owner directly to cover the
    // publish guard even if a stored row has a scope the public move API cannot set.
    const other = await t.sharedWorkspace("Private team");
    const stores = t.stores.configAssets;
    const { id, scope, activeRevisionId } = required(
      await stores.getConfigAsset({ clientInstanceId, kind: "connection", name })
    );
    await stores.moveConfigAssets({
      clientInstanceId,
      to: { kind: "workspace", workspaceId: other },
      assets: [{ id, from: scope, activeRevisionId }]
    });
    const hidden = await byKey(app, 1);

    expectStatus(hidden, 404);
    expect(t.refusal(hidden).details).toEqual({ reason: "operation_unknown" });
    expect(hidden.body).not.toContain(other);
    expect(hidden.body).not.toContain("Private team");
    expect((await t.listed(app)).publishedRevision).toBeUndefined();
  });

  it("refuses a Service Principal credential even with App publish rights", async () => {
    const service = "svc_publisher";
    await storeTestServicePrincipal(service);
    await t.stores.access.createGrant({
      clientInstanceId,
      holderKind: "service_principal",
      holderId: service,
      action: "app.publish",
      effect: "allow",
      scopeKind: "workspace",
      scopeId: t.workspaceId,
      grantedBy: t.root.id
    });
    const refused = await t.call(t.admin.id, "assets.publish", {
      params: { kind: "app", name: "orders" },
      payload: { revision: 2, workspaceId: t.workspaceId, audience: "workspace" },
      headers: { [SERVICE_HEADER]: service }
    });
    expectStatus(refused, 403);
    expect(t.refusal(refused).details).toEqual({ reason: "reach_person_only", app: "orders" });
    expect((await t.listed("orders")).publishedRevision).toBe(1);
  });

  it("lets a person confirm their chat agent's publish of a closed App", async () => {
    const name = "agent-orders";
    expectStatus(await t.putApp(t.admin.id, name, appSource("draft", name)), 200);
    await t.withRight(t.kai.id, "app.publish", { workspaceId: t.workspaceId }, async () => {
      const call = await agentPublishes(
        t,
        t.workspaceId,
        {
          kind: "app",
          name,
          revision: 1,
          workspaceId: t.workspaceId,
          audience: "workspace"
        },
        "closed-app"
      );
      expect(await call.confirm()).toMatchObject({ execution: "done" });
    });
    expect((await t.listed(name)).publishedRevision).toBe(1);
  });

  it("refuses a key's unchanged bridge-only read beside an insert and lets the person publish", async () => {
    await t.seed("crm", { operations: [operationOf("echo", { exposure: ["bridge"] })] });
    // Both revisions read crm and insert into findings. Only the HTML changed.
    const response = await byKey("findings", 2);
    expectStatus(response, 403);
    expect(errorSchema.parse(response.json()).error).toMatchObject({
      code: "FORBIDDEN",
      details: { reason: "reach_person_only", app: "findings" },
      message: expect.stringContaining("the Connection 'crm'")
    });
    expect(await t.listed("findings")).toMatchObject({ publishedRevision: 1, draftRevision: 2 });
    expectStatus(await t.publish(t.admin.id, "findings", 2), 200);
    expect((await t.listed("findings")).publishedRevision).toBe(2);
  });

  it("lets a key publish the read and insert when the operation is also exposed to outside", async () => {
    await t.seed("crm", { operations: [operationOf("echo", { exposure: ["bridge", "outside"] })] });
    const name = "open-findings";
    expectStatus(await t.putApp(t.admin.id, name, findingsApp({ id: name, marker: name })), 200);
    expectStatus(await byKey(name, 1), 200);
  });

  const exposeRead = (outside: boolean) =>
    t.seed("crm", {
      operations: [
        operationOf("echo", { exposure: outside ? ["bridge", "outside"] : ["bridge"] }),
        operationOf("write", { effect: "changing", exposure: ["bridge", "outside"] })
      ]
    });

  it("publishes an older App revision with a same-workspace Data Store and an instance Connection", async () => {
    const app = "reachable-findings";
    await exposeRead(true);
    expectStatus(await t.putApp(t.admin.id, app, findingsApp({ id: app, marker: app })), 200);
    expectStatus(await t.putApp(t.admin.id, app, appFiles(app, { id: app })), 200);

    expectStatus(await byKey(app, 1), 200);
    expect(await t.listed(app)).toMatchObject({ publishedRevision: 1, draftRevision: 2 });
  });

  async function publishOpen(name: string, files = findingsApp({ id: name, marker: name })) {
    await exposeRead(true);
    expectStatus(await t.putApp(t.admin.id, name, files), 200);
    expectStatus(await byKey(name, 1), 200);
  }
  const insertInput = (run: string) => ({
    run,
    client: "sample",
    rule: "rate",
    revision: 1,
    severity: "error"
  });

  it.each(["load", "add_finding"])(
    "rechecks the whole App before %s when a Connection closes",
    async (action) => {
      const name = action === "load" ? "reach-read" : "reach-insert";
      await publishOpen(name);
      const frame = await t.openApp(t.admin.id, "published", name);
      const call = (key: string) =>
        action === "load"
          ? t.callAction(t.admin.id, frame, action, { text: key })
          : t.callAction(t.admin.id, frame, action, insertInput(key), { "idempotency-key": key });
      expectStatus(await call(name + "-open"), 200);

      await exposeRead(false);
      const before = { reads: t.handed.length, rows: (await t.findingRows()).length };
      const refused = await call(name + "-closed");
      const after = { reads: t.handed.length, rows: (await t.findingRows()).length };
      // The newest publication of the very same revision now belongs to a person.
      expectStatus(await t.publish(t.admin.id, name, 1), 200);
      expectStatus(await call(name + "-person"), 200);

      expectStatus(refused, 409);
      expect(t.refusal(refused)).toMatchObject({
        code: "CONFLICT",
        details: { reason: "reach_person_only", app: name },
        message: expect.stringContaining(name)
      });
      expect(refused.body).not.toContain("crm");
      expect(after).toEqual(before);
    }
  );

  it("denies every action in the published frame context when reach closes", async () => {
    const name = "reach-context";
    await publishOpen(name);
    const frame = await t.openApp(t.admin.id, "published", name);
    expect(await t.can(t.admin.id, frame)).toMatchObject({ list_findings: "allow" });
    await exposeRead(false);
    const response = await t.call(t.admin.id, "apps.sessions.context", {
      params: { pageSessionId: frame.pageSessionId },
      payload: frame.proof
    });
    expectStatus(response, 200);
    expect(response.json()).toEqual({
      can: { load: "deny", list_findings: "deny", add_finding: "deny" },
      reason: "reach_person_only"
    });
    expectStatus(await t.publish(t.admin.id, name, 1), 200);
    const lookup = vi.spyOn(t.stores.workflowNotices, "publishedByCredential");
    try {
      expect(await t.can(t.admin.id, frame)).toMatchObject({ list_findings: "allow" });
      expect(lookup).toHaveBeenCalledTimes(1);
    } finally {
      lookup.mockRestore();
    }
  });

  it("refuses a credential publication when the host lacks the App reach check", async () => {
    const name = "reach-no-kind";
    await publishOpen(name);
    const kinds = testServerOptions(t.instance)?.configAssets.kinds;
    if (!kinds) throw new Error("Missing kinds");
    const get = kinds.get;
    const missing = vi
      .spyOn(kinds, "get")
      .mockImplementation((kind) => (kind === "app" ? undefined : get(kind)));
    try {
      const result = await t.invoke(t.admin, "app.reach-no-kind.list_findings", {
        limit: 1,
        offset: 0
      });
      expect(result.result).toMatchObject({
        status: "failed",
        error: { code: "CONFLICT", details: { reason: "reach_person_only" } }
      });
      expect(JSON.stringify(result.result)).not.toContain(name);
      expect(result.run.error?.reason).toBe("reach_person_only");
    } finally {
      missing.mockRestore();
    }
  });

  it("denies closed published actions in the catalog with one lookup per App", async () => {
    const name = "reach-catalog";
    await publishOpen(name);
    await exposeRead(false);
    const lookup = vi.spyOn(t.stores.workflowNotices, "publishedByCredential");
    try {
      const response = await t.call(t.admin.id, "apps.actions.list", { query: { limit: 200 } });
      expectStatus(response, 200);
      const { apps } = appActionsSchema.parse(response.json());
      const actions = apps.find((app) => app.name === name)?.actions ?? [];
      expect(actions).toHaveLength(3);
      for (const action of actions) {
        expect(action).toMatchObject({ policy: "deny", agentTool: false });
      }
      expect(lookup).toHaveBeenCalledTimes(apps.length);
    } finally {
      lookup.mockRestore();
    }
  });

  it("omits a closed App's agent tools with one lookup for both actions", async () => {
    const name = "reach-tools";
    await publishOpen(name);
    const tools = createAppActionToolSource({
      checkAppReach: t.operationCalls.checkAppReach,
      clientInstanceId,
      store: t.stores.configAssets,
      modules: { isEnabled: () => true },
      targetTools: t.dataStores.toolSource
    });
    const describeTools = () =>
      tools.describe(["app.reach-tools.list_findings", "app.reach-tools.add_finding"], {});
    expect(await describeTools()).toHaveLength(2);
    await exposeRead(false);
    const lookup = vi.spyOn(t.stores.workflowNotices, "publishedByCredential");
    try {
      expect(await describeTools()).toEqual([]);
      expect(lookup).toHaveBeenCalledTimes(1);
    } finally {
      lookup.mockRestore();
    }
  });

  it("refuses a registry call of a different action when the read closes", async () => {
    const name = "reach-registry";
    await publishOpen(name);
    const query = () =>
      t.invoke(t.admin, "app.reach-registry.list_findings", { limit: 1, offset: 0 });
    expect((await query()).result.status).toBe("done");
    await exposeRead(false);
    expect((await query()).result).toMatchObject({
      status: "failed",
      error: { code: "CONFLICT", details: { reason: "reach_person_only", app: name } }
    });
    await exposeRead(true);
    expect((await query()).result.status).toBe("done");
  });

  it("checks a Connection call with a published App origin", async () => {
    const name = "reach-origin";
    await publishOpen(name);
    const asset = await t.stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: "app",
      name
    });
    if (!asset?.publishedRevisionId) throw new Error("Missing published revision");
    const appRevisionId = asset.publishedRevisionId;
    const call = () =>
      t.invoke(
        t.admin,
        "connection.crm.echo",
        { text: "read" },
        {
          origin: {
            kind: "app",
            appName: name,
            appRevisionId,
            pageSessionId: "frame",
            actionName: "load"
          }
        }
      );
    expect((await call()).result.status).toBe("done");
    await exposeRead(false);
    expect((await call()).result).toMatchObject({
      status: "failed",
      error: { code: "CONFLICT", details: { reason: "reach_person_only", app: name } }
    });
  });

  async function approveAndExpectRefusal(runId: string) {
    const { approvalRequestId } = await t.runOf(runId);
    if (!approvalRequestId) throw new Error("Missing approval request");
    expectStatus(
      await t.call(t.admin.id, "approval_requests.decide", {
        params: { requestId: approvalRequestId },
        payload: { decision: "approve" }
      }),
      200
    );
    await getTestJobs(t.instance).runDue();
    expect(await t.runOf(runId)).toMatchObject({
      status: "failed",
      error: { code: "CONFLICT", reason: "reach_person_only" }
    });
  }

  it("keeps the reach refusal when an approved Connection call with an App origin resumes", async () => {
    const name = "reach-origin-held";
    const files = appSource(name, name).filter(
      (file) => file.path !== "actions/agent-only.action.yaml"
    );
    await publishOpen(name, files);
    const app = await t.stores.configAssets.getConfigAsset({ clientInstanceId, kind: "app", name });
    if (!app?.publishedRevisionId) throw new Error("Missing published revision");
    const appRevisionId = app.publishedRevisionId;
    await t.withRight(t.kai.id, "connection.use", { assetId: t.crm }, async () => {
      const operation = "connection.crm.write";
      t.state.centralSettings = [{ operation, value: "approval" }];
      try {
        const held = await t.invoke(
          t.kai,
          operation,
          { note: name },
          {
            effect: "changing",
            idempotencyKey: name,
            origin: {
              kind: "app",
              appName: name,
              appRevisionId,
              pageSessionId: "frame",
              actionName: "save"
            }
          }
        );
        expect(held.result.status).toBe("pending_approval");
        await exposeRead(false);
        const before = t.handed.length;
        await approveAndExpectRefusal(held.run.id);
        expect(t.handed).toHaveLength(before);
      } finally {
        t.state.centralSettings = [];
      }
    });
  });

  it("uses one lookup and skips the reach scan for a person's App", async () => {
    const frame = await t.openApp(t.admin.id, "published", "findings");
    const lookup = vi.spyOn(t.stores.workflowNotices, "publishedByCredential");
    const reads = vi.mocked(t.stores.configAssets.getConfigAsset);
    const before = reads.mock.calls.length;
    try {
      expectStatus(
        await t.callAction(t.admin.id, frame, "list_findings", { limit: 1, offset: 0 }),
        200
      );
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(reads.mock.calls.slice(before).some(([input]) => input.kind === "connection")).toBe(
        false
      );
    } finally {
      lookup.mockRestore();
    }
  });

  it("rechecks a key's App when an approved insert resumes through the registry", async () => {
    const name = "reach-held";
    await publishOpen(name);
    const frame = await t.openApp(t.kai.id, "published", name);
    t.state.centralSettings = [{ operation: "app.reach-held.add_finding", value: "approval" }];
    try {
      const held = await t.callAction(t.kai.id, frame, "add_finding", insertInput(name), {
        "idempotency-key": name
      });
      expectStatus(held, 200);
      const { runId } = resultSchema.parse(held.json());
      await exposeRead(false);
      const before = await t.findingRows();
      await approveAndExpectRefusal(runId);
      expect(await t.findingRows()).toEqual(before);
    } finally {
      t.state.centralSettings = [];
    }
  });

  it("still serves a draft sharing the key's published file set after a Connection closes", async () => {
    const name = "reach-draft";
    await publishOpen(name);
    await exposeRead(false);
    const draft = await t.openApp(t.admin.id, "draft", name);
    expect(await t.can(t.admin.id, draft)).toMatchObject({ load: "allow" });
    expectStatus(await t.callAction(t.admin.id, draft, "load", { text: "draft" }), 200);
  });

  it("lets a key publish SQL alone even with a closed Connection listed", async () => {
    await t.seed("crm", { operations: [operationOf("echo", { exposure: ["bridge"] })] });
    const name = "sql-findings";
    const files = findingsApp({ id: name, marker: name }).filter(
      (file) => file.path !== "actions/load.action.yaml"
    );
    expectStatus(await t.putApp(t.admin.id, name, files), 200);
    expectStatus(await byKey(name, 1), 200);
  });
});
