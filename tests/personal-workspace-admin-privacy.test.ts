import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  asUserId,
  legacyGrantRows,
  type CollaborationWorkspaceId
} from "@work-shape/catalyst-core";
import {
  agent,
  clientInstanceId,
  setupAccessInstance,
  skill,
  type AccessInstance
} from "./support/access-instance";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { required } from "./support/assertions";
import { withTestSql } from "./support/test-sql";

// A Personal Workspace is private, even to instance admins (ADR-0015, amendment 2026-10-08;
// asset scopes model 2026-10-28: "Personal means only me: nobody else sees or uses it, admins
// included"). A right held on the whole instance therefore never reaches into another person's
// Personal Workspace. It still reaches the holder's own, and every Shared Workspace.

const names = z.object({ items: z.array(z.object({ name: z.string() }).loose()) }).loose();

async function homeOf(t: AccessInstance, userId: string): Promise<CollaborationWorkspaceId> {
  return (
    await t.stores.workspaces.ensurePersonalWorkspace({
      clientInstanceId,
      userId: asUserId(userId)
    })
  ).id;
}

async function stored(
  t: AccessInstance,
  kind: "agent" | "skill",
  name: string,
  workspaceId: CollaborationWorkspaceId
) {
  await applyAtCurrentRevisions(t.stores.configAssets, {
    clientInstanceId,
    initialAgentAvailability: "hidden",
    mutations: [
      {
        type: "upsert",
        kind,
        name,
        config: kind === "agent" ? agent(name) : skill(name, `${name} content`),
        scope: { kind: "workspace" as const, workspaceId }
      }
    ]
  });
}

const revisionOf = async (t: AccessInstance, kind: string, name: string) =>
  required(await t.stores.configAssets.getConfigAsset({ clientInstanceId, kind, name })).revision;

const get = (t: AccessInstance, userId: string, kind: string, name: string, workspaceId: string) =>
  t.call(userId, "assets.get", { params: { kind, name }, query: { workspaceId } });

const listed = async (t: AccessInstance, userId: string, kind: string, workspaceId: string) => {
  const response = await t.call(userId, "assets.list", {
    params: { kind },
    query: { workspaceId }
  });
  return response.statusCode === 200
    ? names.parse(response.json()).items.map((item) => item.name)
    : [];
};

describe("another person's Personal Workspace, for an instance admin", () => {
  it("keeps its skill and agent unread, also for a superadmin, and readable for their owner", async () => {
    // Personal building on: the owner reads their own (PERSONAL-BUILD-1).
    const t = await setupAccessInstance({ editingLimits: { allowPersonalBuilding: true } });
    const kaiHome = await homeOf(t, t.kai.id);
    const team = await t.sharedWorkspace("Team");
    await stored(t, "skill", "kai-notes", kaiHome);
    await stored(t, "agent", "kai-helper", kaiHome);
    await stored(t, "skill", "team-notes", team);

    for (const outsider of [t.admin.id, t.root.id]) {
      for (const [kind, name] of [
        ["skill", "kai-notes"],
        ["agent", "kai-helper"]
      ] as const) {
        const response = await get(t, outsider, kind, name, kaiHome);
        expect([403, 404], `${kind} ${name}: ${response.body}`).toContain(response.statusCode);
        expect(response.body).not.toContain("kai-notes content");
      }
      expect(await listed(t, outsider, "skill", kaiHome)).not.toContain("kai-notes");
      expect(await listed(t, outsider, "agent", kaiHome)).not.toContain("kai-helper");
      // A Shared Workspace stays the admin's to look after.
      expect((await get(t, outsider, "skill", "team-notes", team)).statusCode).toBe(200);
    }
    const own = await get(t, t.kai.id, "skill", "kai-notes", kaiHome);
    expect(own.statusCode, own.body).toBe(200);
    expect(own.body).toContain("kai-notes content");
  });

  it("refuses writing, publishing and deleting what it owns", async () => {
    const t = await setupAccessInstance();
    const kaiHome = await homeOf(t, t.kai.id);
    await stored(t, "skill", "kai-notes", kaiHome);
    await stored(t, "agent", "kai-helper", kaiHome);

    for (const outsider of [t.admin.id, t.root.id]) {
      const agentRevision = await revisionOf(t, "agent", "kai-helper");
      const skillRevision = await revisionOf(t, "skill", "kai-notes");
      for (const [operation, kind, name, payload] of [
        [
          "assets.put",
          "agent",
          "kai-helper",
          { config: agent("kai-helper", { instructions: "Changed." }), workspaceId: kaiHome }
        ],
        [
          "assets.put",
          "skill",
          "kai-notes",
          { config: skill("kai-notes", "Changed."), workspaceId: kaiHome }
        ],
        [
          "assets.publish",
          "agent",
          "kai-helper",
          { revision: agentRevision, workspaceId: kaiHome }
        ],
        [
          "assets.delete",
          "agent",
          "kai-helper",
          { expectedRevision: agentRevision, workspaceId: kaiHome }
        ],
        [
          "assets.delete",
          "skill",
          "kai-notes",
          { expectedRevision: skillRevision, workspaceId: kaiHome }
        ]
      ] as const) {
        const response = await t.call(outsider, operation, { params: { kind, name }, payload });
        expect([403, 404], `${operation} ${kind}: ${response.body}`).toContain(response.statusCode);
      }
    }
    expect(await revisionOf(t, "agent", "kai-helper")).toBe(1);
    expect(await revisionOf(t, "skill", "kai-notes")).toBe(1);
  });

  it("leaves an admin's own Personal Workspace to the admin's instance rights", async () => {
    const t = await setupAccessInstance();
    const adminHome = await homeOf(t, t.admin.id);
    await stored(t, "skill", "admin-notes", adminHome);
    const response = await get(t, t.admin.id, "skill", "admin-notes", adminHome);
    expect(response.statusCode, response.body).toBe(200);
    await t.expectOk(t.admin.id, "assets.put", {
      params: { kind: "skill", name: "admin-notes" },
      payload: { config: skill("admin-notes", "Changed."), workspaceId: adminHome }
    });
    expect(await listed(t, t.admin.id, "skill", adminHome)).toContain("admin-notes");
  });

  it("gives a person's instance-wide right their own Personal Workspace and nobody else's", async () => {
    const t = await setupAccessInstance();
    const lenaHome = await homeOf(t, t.lena.id);
    const kaiHome = await homeOf(t, t.kai.id);
    await stored(t, "skill", "kai-notes", kaiHome);
    // The instance-wide rows a legacy list of rights became (AP-4): an instance Builder of skills.
    await withTestSql(async (sql) => {
      for (const row of legacyGrantRows(["config_assets.read", "config_assets.write"])) {
        await sql`
          insert into permission_grants
            (id, client_instance_id, holder_kind, holder_id, action, scope_kind, effect, granted_by, created_at)
          values (${`grant_${crypto.randomUUID()}`}, ${clientInstanceId}, 'user', ${t.lena.id},
            ${row.action}, 'instance', ${row.effect}, ${t.admin.id}, now())`;
      }
    });
    await t.expectOk(t.lena.id, "assets.put", {
      params: { kind: "skill", name: "lena-notes" },
      payload: { config: skill("lena-notes"), workspaceId: lenaHome }
    });
    const theirs = await t.call(t.lena.id, "assets.put", {
      params: { kind: "skill", name: "kai-notes" },
      payload: { config: skill("kai-notes", "Changed."), workspaceId: kaiHome }
    });
    expect([403, 404], theirs.body).toContain(theirs.statusCode);
    expect([403, 404]).toContain(
      (await get(t, t.lena.id, "skill", "kai-notes", kaiHome)).statusCode
    );
  });

  it("lets an admin neither grant a right on it nor offer its agent", async () => {
    const t = await setupAccessInstance();
    const kaiHome = await homeOf(t, t.kai.id);
    await stored(t, "skill", "kai-notes", kaiHome);
    await stored(t, "agent", "kai-helper", kaiHome);
    const granted = await t.call(t.admin.id, "permissions.grant", {
      payload: {
        holderKind: "user",
        holderId: t.lena.id,
        action: "skill.read",
        effect: "allow",
        scopeKind: "asset",
        scopeId: await t.assetId("skill", "kai-notes")
      }
    });
    expect([403, 404], granted.body).toContain(granted.statusCode);
    expect([403, 404]).toContain(
      (await get(t, t.lena.id, "skill", "kai-notes", kaiHome)).statusCode
    );
    const offered = await t.call(t.admin.id, "assets.set_availability", {
      params: { kind: "agent", name: "kai-helper" },
      payload: { mode: "all" }
    });
    expect([403, 404], offered.body).toContain(offered.statusCode);
  });

  it("still lets the superadmin delete the account, with what its Personal Workspace owns", async () => {
    const t = await setupAccessInstance();
    const kaiHome = await homeOf(t, t.kai.id);
    await stored(t, "skill", "kai-notes", kaiHome);
    await t.expectOk(t.root.id, "users.delete", { params: { userId: t.kai.id } });
  });
});
