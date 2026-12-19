import { expect, it } from "vitest";
import {
  createAuthorizer,
  type CollaborationWorkspaceId,
  type UserRecord
} from "@work-shape/catalyst-core";
import {
  BUCKET_A_PREDICATE,
  runPersonalWorkspaceLegacyReport
} from "../scripts/personal-workspace-legacy";
import {
  clientInstanceId,
  otherClientInstanceId,
  setupAccessInstance,
  type AccessInstance
} from "./support/access-instance";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { fileTestDatabaseUrl } from "./support/test-database";
import { withTestSql } from "./support/test-sql";

async function homeOf(t: AccessInstance, owner: UserRecord) {
  return (
    await t.stores.workspaces.ensurePersonalWorkspace({
      clientInstanceId,
      userId: owner.id
    })
  ).id;
}

async function stored(
  t: AccessInstance,
  workspaceId: CollaborationWorkspaceId,
  kind: string,
  name: string
) {
  await applyAtCurrentRevisions(t.stores.configAssets, {
    clientInstanceId,
    mutations: [
      { type: "upsert", kind, name, config: { name }, scope: { kind: "workspace", workspaceId } }
    ]
  });
  return { kind, name, workspaceId, assetId: await t.assetId(kind, name) };
}

async function report(personalBuilding: boolean) {
  const lines: string[] = [];
  expect(
    await runPersonalWorkspaceLegacyReport({
      databaseUrl: await fileTestDatabaseUrl(),
      personalBuilding,
      write: (line) => lines.push(line)
    })
  ).toBe(0);
  return lines;
}

it("counts only personal assets and removes exactly the non-owner allows written by others", async () => {
  const t = await setupAccessInstance({ editingLimits: { allowPersonalBuilding: true } });
  const home = await homeOf(t, t.kai);
  const notes = await stored(t, home, "skill", "private-notes");
  const page = await stored(t, home, "form_page", "private-page");
  await stored(t, home, "knowledge_base", "private-library");
  await stored(t, home, "unlisted_kind", "private-extra");
  const shared = await stored(t, await t.sharedWorkspace("Team"), "skill", "team-notes");
  const assistant = await t.assetId("agent", "assistant");

  // The API now refuses A and the store refuses E. Recreate both as legacy rows.
  const owner = t.kai.id;
  const other = t.lena.id;
  const admin = t.admin.id;
  await withTestSql(async (sql) => {
    await sql`
      insert into permission_grants
        (id, client_instance_id, holder_kind, holder_id, action, scope_kind, scope_id, effect, granted_by)
      values
        ('a', ${clientInstanceId}, 'user', ${other}, 'skill.read', 'asset', ${notes.assetId}, 'allow', ${admin}),
        ('b', ${clientInstanceId}, 'user', ${other}, 'skill.write', 'asset', ${notes.assetId}, 'allow', ${owner}),
        ('c', ${clientInstanceId}, 'user', ${owner}, 'app.write', 'asset', ${page.assetId}, 'allow', ${admin}),
        ('d', ${clientInstanceId}, 'user', ${other}, 'skill.delete', 'asset', ${notes.assetId}, 'deny', ${admin}),
        ('e', ${clientInstanceId}, 'user', ${other}, 'skill.delete', 'workspace', ${home}, 'allow', ${admin}),
        ('shared', ${clientInstanceId}, 'user', ${other}, 'skill.read', 'asset', ${shared.assetId}, 'allow', ${admin}),
        ('instance', ${clientInstanceId}, 'user', ${other}, 'agent.read', 'asset', ${assistant}, 'allow', ${admin})`;
    // A holder id equal to the owner's only makes a user the owner.
    for (const kind of ["role", "group", "service_principal"]) {
      await sql`
        insert into permission_grants
          (id, client_instance_id, holder_kind, holder_id, action, scope_kind, scope_id, effect, granted_by)
        values (${kind}, ${clientInstanceId}, ${kind}, ${owner}, 'skill.read', 'asset', ${notes.assetId}, 'allow', ${admin})`;
    }
  });

  // Exact lines also rule out any stored id, name, email or unlisted kind in the output.
  const counts =
    "A=4 B=1 C=1 D=1 E=1 unchecked=1 form_page.no-write=0 form_page.no-delete=1 " +
    "knowledge_base.no-write=1 knowledge_base.no-delete=1";
  expect(await report(true)).toEqual([
    `personal-building=on ${counts} skill.no-write=0 skill.no-delete=0`
  ]);
  expect(await report(false)).toEqual([
    `personal-building=off ${counts} skill.no-write=1 skill.no-delete=1`
  ]);

  const access = (user: UserRecord) =>
    createAuthorizer(t.stores.access).forActor({
      ...user,
      externalUserId: user.id,
      authSource: "test"
    });
  expect((await access(t.lena)).authorize("skill.read", notes).allowed).toBe(true);
  await withTestSql(async (sql) => {
    const deleted = await sql<{ id: string }[]>`
      delete from permission_grants where ${sql.unsafe(BUCKET_A_PREDICATE)} returning id`;
    expect(deleted.map((row) => row.id).sort()).toEqual([
      "a",
      "group",
      "role",
      "service_principal"
    ]);
  });
  const outside = await access(t.lena);
  expect(outside.authorize("skill.read", notes)).toEqual({ allowed: false, reason: "no_grant" });
  expect(outside.authorize("skill.write", notes).allowed).toBe(true);
  expect((await access(t.kai)).authorize("app.write", page).allowed).toBe(true);
  expect(outside.authorize("skill.delete", notes)).toEqual({ allowed: false, reason: "denied" });
  expect(outside.authorize("skill.read", shared).allowed).toBe(true);
  expect(outside.authorize("agent.read", { assetId: assistant }).allowed).toBe(true);
});

it("uses the owner's role defaults and never follows a grant across instances", async () => {
  const t = await setupAccessInstance();
  const home = await homeOf(t, t.admin);
  const page = await stored(t, home, "form_page", "admin-page");
  await stored(t, home, "knowledge_base", "admin-library");
  await withTestSql(async (sql) => {
    await sql`
      insert into permission_grants
        (id, client_instance_id, holder_kind, holder_id, action, scope_kind, scope_id, granted_by)
      values ('other', ${otherClientInstanceId}, 'role', 'user', 'app.read', 'asset', ${page.assetId}, 'admin')`;
  });
  const zero = "personal-building=off A=0 B=0 C=0 D=0 E=0 unchecked=0";
  expect(await report(false)).toEqual([
    zero,
    `${zero} form_page.no-write=0 form_page.no-delete=0 knowledge_base.no-write=0 knowledge_base.no-delete=0`
  ]);
});
