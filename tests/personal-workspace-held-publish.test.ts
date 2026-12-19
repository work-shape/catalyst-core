import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DATA_STORE_ASSET_KIND,
  asUserId,
  type CollaborationWorkspaceId
} from "@work-shape/catalyst-core";
import { clientInstanceId } from "./support/access-instance";
import { expectStatus } from "./support/app-instance";
import { eventually, required } from "./support/assertions";
import { init, type StoreFile } from "./support/data-store-world";
import { findingsApp, setupFindingsApp, type FindingsWorld } from "./support/findings-app";
import { getTestJobs } from "./support/test-instance";

// A Personal Workspace is private, even to instance admins (ADR-0015), yet deciding a held
// request stays theirs (`*.approve`). A held publish of an App carries the Data Stores it binds
// and asks its decider `data_store.publish` on each (GOLIVE-1). Where the App and its store lie
// in the requester's own Personal Workspace, that further right is read as the deciding right
// is: an instance-wide allow counts for deciding, a deny still refuses, and nothing of the
// workspace opens to the decider by it. Before, nobody could decide such a request.

const storeManifest = (name: string): StoreFile => ({
  path: "store.yaml",
  text: `id: ${name}\nname: Store ${name}\n`
});
const addNote: StoreFile = {
  path: "migrations/0002_add_note.sql",
  text: "alter table findings add column note text;\n"
};
const heldSchema = z.object({
  status: z.literal("pending_approval"),
  approvalRequestId: z.string()
});
const canDecideSchema = z.object({ canDecide: z.boolean() }).loose();

/** The findings App bound to `store`, without the shared Connection a Personal Workspace cannot use. */
function personalApp(id: string, store: string) {
  return findingsApp({ id, marker: id, store, minSchema: 2 })
    .filter((file) => file.path !== "actions/load.action.yaml")
    .map((file) => {
      if (file.path !== "app.yaml" || !("text" in file)) return file;
      const { connections: _shared, ...manifest } = z
        .object({ connections: z.array(z.string()) })
        .loose()
        .parse(JSON.parse(file.text));
      return { ...file, text: JSON.stringify(manifest) };
    });
}

describe("a held publish from a person's own Personal Workspace", () => {
  let t: FindingsWorld;
  let kaiHome: CollaborationWorkspaceId;
  beforeAll(async () => {
    t = await setupFindingsApp({ explicitCredentials: true });
    kaiHome = (
      await t.stores.workspaces.ensurePersonalWorkspace({
        clientInstanceId,
        userId: asUserId(t.kai.id)
      })
    ).id;
  });
  afterAll(() => t.closeAll());

  const asset = (kind: string, name: string) =>
    t.stores.configAssets.getConfigAsset({ clientInstanceId, kind, name });

  /** A grant row, written as a store write (setup, not under test). */
  const holds = (
    holderId: string,
    action: string,
    scope: { scopeKind: "instance" } | { scopeKind: "asset"; scopeId: string },
    effect: "allow" | "deny" = "allow"
  ) =>
    t.stores.access.createGrant({
      clientInstanceId,
      holderKind: "user",
      holderId,
      action,
      effect,
      ...scope,
      grantedBy: asUserId(t.root.id)
    });
  const everywhere = { scopeKind: "instance" as const };

  /**
   * Kai, who builds and publishes Apps on the whole instance (so in their own Personal
   * Workspace too, which no grant names) and approves nothing, publishes an App with its store
   * there while a setting holds every publish of a Data Store. Runs `work` with the request
   * and takes the rights and the setting back.
   */
  async function heldInKaiHome(
    app: string,
    work: (held: { requestId: string; storeId: string; appRevision: number }) => Promise<void>
  ) {
    const store = `${app}-store`;
    await t.publishStore(store, [storeManifest(store), init], kaiHome);
    const storeRevision = await t.draftStore(store, [storeManifest(store), init, addNote], kaiHome);
    const storeId = required(await asset(DATA_STORE_ASSET_KIND, store)).id;
    const onStore = { scopeKind: "asset" as const, scopeId: storeId };
    const rows = [
      await holds(t.kai.id, "app.write", everywhere),
      await holds(t.kai.id, "app.publish", everywhere),
      await holds(t.kai.id, "data_store.publish", onStore),
      await holds(t.kai.id, "data_store.read", onStore),
      await holds(t.kai.id, "data_store.insert", onStore)
    ];
    t.state.centralSettings = [
      { operation: "assets.publish", value: "approval", assetKind: DATA_STORE_ASSET_KIND }
    ];
    try {
      const written = await t.call(t.kai.id, "assets.put", {
        params: { kind: "app", name: app },
        payload: { files: personalApp(app, store), workspaceId: kaiHome }
      });
      expectStatus(written, 200);
      const { revision } = z.object({ revision: z.number() }).parse(written.json());
      const held = await t.call(t.kai.id, "assets.publish", {
        params: { kind: "app", name: app },
        payload: {
          revision,
          workspaceId: kaiHome,
          audience: "workspace",
          dataStores: [{ name: store, revision: storeRevision }]
        }
      });
      expectStatus(held, 202);
      const { approvalRequestId } = heldSchema.parse(held.json());
      await work({ requestId: approvalRequestId, storeId, appRevision: revision });
    } finally {
      t.state.centralSettings = [];
      for (const row of rows)
        await t.stores.access.deleteGrant({ clientInstanceId, grantId: row.id });
    }
  }

  const filed = (userId: string, requestId: string) =>
    t.call(userId, "approval_requests.get", { params: { requestId } });
  const canDecide = async (userId: string, requestId: string) => {
    const response = await filed(userId, requestId);
    return response.statusCode === 200 && canDecideSchema.parse(response.json()).canDecide;
  };
  const decide = (userId: string, requestId: string) =>
    t.call(userId, "approval_requests.decide", {
      params: { requestId },
      payload: { decision: "approve" }
    });

  it("is decided by the superadmin and makes the App and its store live, without showing the store's content", async () => {
    await heldInKaiHome("kai-held-app", async ({ requestId, appRevision }) => {
      const view = await filed(t.root.id, requestId);
      expectStatus(view, 200);
      expect(canDecideSchema.parse(view.json()).canDecide).toBe(true);
      // The preview names the store's changed file, never its statements.
      expect(view.body).not.toContain("alter table");

      expectStatus(await decide(t.root.id, requestId), 200);
      await getTestJobs(t.instance).runDue();
      await eventually(async () => {
        expect((await asset("app", "kai-held-app"))?.publishedRevision).toBe(appRevision);
      }, 30_000);
    });
    expect(
      (await asset(DATA_STORE_ASSET_KIND, "kai-held-app-store"))?.publishedRevision
    ).toBeGreaterThan(1);
  });

  it("opens nothing of the workspace to who decides: the store and the App stay unread and unpublished by them", async () => {
    await heldInKaiHome("kai-closed-app", async ({ requestId, storeId }) => {
      expect(await canDecide(t.root.id, requestId)).toBe(true);
      for (const [kind, name] of [
        [DATA_STORE_ASSET_KIND, "kai-closed-app-store"],
        ["app", "kai-closed-app"]
      ] as const) {
        const read = await t.call(t.root.id, "assets.get", {
          params: { kind, name },
          query: { workspaceId: kaiHome }
        });
        expect([403, 404], `${kind} ${name}: ${read.body}`).toContain(read.statusCode);
      }
      const revision = required(await asset("app", "kai-closed-app")).revision;
      const published = await t.call(t.root.id, "assets.publish", {
        params: { kind: "app", name: "kai-closed-app" },
        payload: { revision, workspaceId: kaiHome, audience: "workspace" }
      });
      expect([403, 404], published.body).toContain(published.statusCode);
      expect((await asset("app", "kai-closed-app"))?.publishedRevision).toBeUndefined();
      expect((await asset(DATA_STORE_ASSET_KIND, "kai-closed-app-store"))?.id).toBe(storeId);
    });
  });

  it("still refuses an admin a deny on data_store.publish covers, and a holder of app.approve alone", async () => {
    await heldInKaiHome("kai-denied-app", async ({ requestId }) => {
      const deny = await holds(t.admin.id, "data_store.publish", everywhere, "deny");
      try {
        expect(await canDecide(t.admin.id, requestId)).toBe(false);
        expect([403, 404]).toContain((await decide(t.admin.id, requestId)).statusCode);
      } finally {
        await t.stores.access.deleteGrant({ clientInstanceId, grantId: deny.id });
      }
      expect(await canDecide(t.admin.id, requestId)).toBe(true);

      // Lena approves every App's publish and may not publish a store (GOLIVE-1).
      const approver = await holds(t.lena.id, "app.approve", everywhere);
      try {
        expect(await canDecide(t.lena.id, requestId)).toBe(false);
        expect([403, 404]).toContain((await decide(t.lena.id, requestId)).statusCode);
      } finally {
        await t.stores.access.deleteGrant({ clientInstanceId, grantId: approver.id });
      }
      expect((await asset("app", "kai-denied-app"))?.publishedRevision).toBeUndefined();
    });
  });
});
