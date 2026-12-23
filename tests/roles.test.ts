import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { roleSchema } from "@work-shape/catalyst-api-contract";
import { runCli } from "@work-shape/catalyst-cli";
import {
  MODULE_USE,
  ROLE_DEFAULT_ACTIONS,
  moduleRightId,
  type RoleGrant
} from "@work-shape/catalyst-core";
import { migrateDatabase } from "@work-shape/catalyst-postgres-store";
import {
  clientInstanceId,
  errorSchema,
  setupAccessInstance,
  skill,
  type AccessInstance
} from "./support/access-instance";
import { appFiles, expectStatus, setupAppInstance } from "./support/app-instance";
import { setupPersonalKeyInstance } from "./support/personal-api-keys";
import { createTestFetch } from "./support/test-instance";
import { fileTestDatabaseUrl } from "./support/test-database";
import { withTestSql } from "./support/test-sql";

// Roles as data (ADR-0028): `user` and `admin` are rows once a superadmin edits them, reset to
// the release's default, and reconciled at deploy; `superadmin` is the floor; custom roles
// give what they list.

const instances: AccessInstance[] = [];
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((t) => t.instance.close()));
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  );
});

async function setup(): Promise<AccessInstance> {
  const t = await setupAccessInstance();
  instances.push(t);
  return t;
}

const effectiveSchema = z.object({
  items: z.array(
    z.object({ action: z.string(), source: z.string(), roleId: z.string().optional() }).loose()
  )
});

async function role(t: AccessInstance, roleId: string) {
  return roleSchema.parse(
    (await t.expectOk(t.root.id, "roles.get", { params: { roleId } })).json()
  );
}

async function auditOf(t: AccessInstance, type: string) {
  return t.stores.audit.listAuditEvents({ clientInstanceId, type });
}

const instanceAllow = (action: string) => ({ action, effect: "allow", scopeKind: "instance" });

describe("built-in roles as data", () => {
  it("an edited user role changes what a user may do on the next call", async () => {
    const t = await setup();
    await t.expectRefused(t.kai.id, "usage.get_summary", {}, t.forbidden("usage.view", "no_grant"));

    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "user" },
      payload: { grants: [...ROLE_DEFAULT_ACTIONS.user, "usage.view"].map(instanceAllow) }
    });

    await t.expectOk(t.kai.id, "usage.get_summary");
    const effective = effectiveSchema.parse(
      (
        await t.expectOk(t.kai.id, "permissions.effective", {
          query: { holderKind: "user", holderId: t.kai.id }
        })
      ).json()
    );
    expect(
      effective.items
        .filter((entry) => entry.source === "role")
        .map((entry) => [entry.action, entry.roleId])
        .sort()
    ).toEqual([
      ["connection.add_own", "user"],
      ["usage.view", "user"]
    ]);
    expect(await role(t, "user")).toMatchObject({ equalsDefault: false, builtIn: true });
    const [event] = await auditOf(t, "role.updated");
    expect(event?.metadata).toMatchObject({
      roleId: "user",
      added: [instanceAllow("usage.view")],
      removed: []
    });
  });

  it("reset to default restores the release's bundle of admin", async () => {
    const t = await setup();
    const narrowed = ROLE_DEFAULT_ACTIONS.admin.filter((action) => action !== "audit.view");
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "admin" },
      payload: { grants: narrowed.map(instanceAllow) }
    });
    await t.expectRefused(
      t.admin.id,
      "audit_events.list",
      {},
      t.forbidden("audit.view", "no_grant")
    );

    const reset = roleSchema.parse(
      (await t.expectOk(t.root.id, "roles.reset", { params: { roleId: "admin" } })).json()
    );

    expect(reset.equalsDefault).toBe(true);
    expect(reset.grants.map((grant) => grant.action).sort()).toEqual(
      [...ROLE_DEFAULT_ACTIONS.admin].sort()
    );
    await t.expectOk(t.admin.id, "audit_events.list");
    const [event] = await auditOf(t, "role.reset");
    expect(event?.metadata).toMatchObject({
      roleId: "admin",
      added: [instanceAllow("audit.view")]
    });
  });

  it("shows superadmin read-only with the floor, and lets nobody write it", async () => {
    const t = await setup();
    const floor = await role(t, "superadmin");
    expect(floor.editable).toBe(false);
    expect(floor.grants.map((grant) => grant.action)).not.toContain("assets.release");
    expect(floor.grants.map((grant) => grant.action)).toContain("api_access.manage");
    for (const [operation, input] of [
      ["roles.update", { params: { roleId: "superadmin" }, payload: { grants: [] } }],
      ["roles.reset", { params: { roleId: "superadmin" } }],
      ["roles.delete", { params: { roleId: "superadmin" } }]
    ] as const) {
      await t.expectRefused(t.root.id, operation, input, {
        status: 403,
        code: "FORBIDDEN",
        details: { action: operation, reason: "holder_not_administrable" }
      });
    }
  });

  it("never lets a deny take users.manage on the instance from a superadmin", async () => {
    const t = await setup();
    await withTestSql(
      (sql) => sql`
        insert into permission_grants
          (id, client_instance_id, holder_kind, holder_id, action, scope_kind, effect, granted_by, created_at)
        values
          ('grant_deny_root', ${clientInstanceId}, 'user', ${t.root.id}, 'users.manage', 'instance', 'deny', ${t.admin.id}, now())`
    );
    await t.expectOk(t.root.id, "users.list");
  });
});

describe("only a superadmin writes what only a superadmin hands out", () => {
  it("refuses an admin's edit or reset of a built-in role for want of its right, and records the refusal", async () => {
    const t = await setup();
    // `admin` does not hold `roles.edit_built_in` by default: the refusal names it.
    const rule = t.forbidden("roles.edit_built_in", "no_grant");
    await t.expectRefused(
      t.admin.id,
      "roles.update",
      { params: { roleId: "user" }, payload: { grants: [instanceAllow("usage.view")] } },
      rule
    );
    await t.expectRefused(t.admin.id, "roles.reset", { params: { roleId: "admin" } }, rule);
    await t.expectRefused(
      t.admin.id,
      "roles.pending.decide",
      { params: { roleId: "admin" }, payload: { action: "usage.view", decision: "apply" } },
      rule
    );
    expect((await role(t, "user")).equalsDefault).toBe(true);
    const runs = await withTestSql(
      (sql) =>
        sql`select operation, status from operation_runs where operation like 'roles.%' order by operation`
    );
    expect(runs).toEqual([
      { operation: "roles.pending.decide", status: "denied" },
      { operation: "roles.reset", status: "denied" },
      { operation: "roles.update", status: "denied" }
    ]);
    const denied = await auditOf(t, "operation.denied");
    expect(denied.map((event) => event.metadata?.operation).sort()).toEqual([
      "roles.pending.decide",
      "roles.reset",
      "roles.update"
    ]);
  });

  it("refuses an admin a custom role that carries a superadmin's right, and its assignment", async () => {
    const t = await setup();
    const keys = { name: "Keys", grants: [instanceAllow("api_access.manage")] };
    await t.expectRefused(
      t.admin.id,
      "roles.create",
      { payload: keys },
      {
        status: 403,
        code: "FORBIDDEN",
        details: { action: "roles.create", reason: "no_grant" }
      }
    );
    const created = roleSchema.parse(
      (await t.expectOk(t.root.id, "roles.create", { payload: keys })).json()
    );
    await t.expectRefused(
      t.admin.id,
      "users.update",
      { params: { userId: t.kai.id }, payload: { roles: ["user", created.id] } },
      { status: 403, code: "FORBIDDEN", details: { action: "users.update", reason: "no_grant" } }
    );
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: t.kai.id },
      payload: { roles: ["user", created.id] }
    });
  });
});

describe("editing the built-in roles is a right of its own (Felix, 2026-10-21)", () => {
  /** A custom role that writes roles and edits the built-in ones, held by Kai. */
  async function roleEditor(t: AccessInstance, further: string[] = []) {
    const editors = roleSchema.parse(
      (
        await t.expectOk(t.root.id, "roles.create", {
          payload: {
            name: "Role editors",
            grants: ["users.manage", "roles.edit_built_in", "usage.view", ...further].map(
              instanceAllow
            )
          }
        })
      ).json()
    );
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: t.kai.id },
      payload: { roles: ["user", editors.id] }
    });
    return editors;
  }

  it("sits with superadmin by default and with no other built-in role", () => {
    expect(ROLE_DEFAULT_ACTIONS.superadmin).toContain("roles.edit_built_in");
    expect(ROLE_DEFAULT_ACTIONS.admin).not.toContain("roles.edit_built_in");
    expect(ROLE_DEFAULT_ACTIONS.user).not.toContain("roles.edit_built_in");
  });

  it("lets a person granted it edit, reset and decide for user and admin without being a superadmin", async () => {
    const t = await setup();
    await t.expectOk(t.root.id, "permissions.grant", {
      payload: {
        holderKind: "user",
        holderId: t.admin.id,
        action: "roles.edit_built_in",
        scopeKind: "instance"
      }
    });

    await t.expectOk(t.admin.id, "roles.update", {
      params: { roleId: "user" },
      payload: { grants: [instanceAllow("usage.view")] }
    });
    await t.expectOk(t.kai.id, "usage.get_summary");
    await t.expectOk(t.admin.id, "roles.reset", { params: { roleId: "user" } });
    await t.expectRefused(t.kai.id, "usage.get_summary", {}, t.forbidden("usage.view", "no_grant"));
    // Past the rule, the decision answers for itself: nothing is pending.
    await t.expectRefused(
      t.admin.id,
      "roles.pending.decide",
      { params: { roleId: "admin" }, payload: { action: "usage.view", decision: "apply" } },
      { status: 404, code: "NOT_FOUND" }
    );
    const updated = await auditOf(t, "role.updated");
    expect(updated.map((event) => [event.actor?.userId, event.metadata?.roleId])).toEqual([
      [t.admin.id, "user"]
    ]);
    expect((await auditOf(t, "role.reset")).map((event) => event.actor?.userId)).toEqual([
      t.admin.id
    ]);
  });

  it("is given only by who holds it, to a person or a role", async () => {
    const t = await setup();
    const give = {
      payload: {
        holderKind: "user",
        holderId: t.lena.id,
        action: "roles.edit_built_in",
        scopeKind: "instance"
      }
    };
    await t.expectRefused(
      t.admin.id,
      "permissions.grant",
      give,
      t.forbidden("roles.edit_built_in", "no_grant")
    );
    await t.expectRefused(
      t.admin.id,
      "roles.create",
      { payload: { name: "Editors", grants: [instanceAllow("roles.edit_built_in")] } },
      t.forbidden("roles.edit_built_in", "no_grant")
    );
    // Its holder gives it on: into a role, and into a built-in role too.
    await roleEditor(t);
    await t.expectOk(t.kai.id, "roles.create", {
      payload: { name: "Editors", grants: [instanceAllow("roles.edit_built_in")] }
    });
    await t.expectOk(t.kai.id, "roles.update", {
      params: { roleId: "admin" },
      payload: {
        grants: [...ROLE_DEFAULT_ACTIONS.admin, "roles.edit_built_in"].map(instanceAllow)
      }
    });
    await t.expectOk(t.admin.id, "roles.reset", { params: { roleId: "user" } });
  });

  it("never lets its holder add to a built-in role a right they lack", async () => {
    const t = await setup();
    await roleEditor(t);
    // Kai holds `usage.view` and not `audit.view`.
    await t.expectOk(t.kai.id, "roles.update", {
      params: { roleId: "user" },
      payload: { grants: [instanceAllow("usage.view")] }
    });
    await t.expectRefused(
      t.kai.id,
      "roles.update",
      {
        params: { roleId: "user" },
        payload: { grants: [instanceAllow("usage.view"), instanceAllow("audit.view")] }
      },
      t.forbidden("audit.view", "no_grant")
    );
    // A deny of a right they lack is no way around it either.
    await t.expectRefused(
      t.kai.id,
      "roles.update",
      {
        params: { roleId: "user" },
        payload: { grants: [{ action: "audit.view", effect: "deny", scopeKind: "instance" }] }
      },
      t.forbidden("audit.view", "no_grant")
    );
    expect((await role(t, "user")).grants).toEqual([instanceAllow("usage.view")]);
  });

  it("keeps the superadmin's rights, the floor and the last superadmin out of its holder's reach", async () => {
    const t = await setup();
    await roleEditor(t);
    const superadminOnly = (operation: string) => ({
      status: 403,
      code: "FORBIDDEN",
      details: { action: operation, reason: "no_grant" }
    });
    // A right only a superadmin hands out stays theirs, also through a built-in role.
    await t.expectRefused(
      t.kai.id,
      "roles.update",
      {
        params: { roleId: "user" },
        payload: { grants: [instanceAllow("api_access.manage")] }
      },
      superadminOnly("roles.update")
    );
    // `superadmin` is never written, reset or deleted.
    for (const [operation, input] of [
      ["roles.update", { params: { roleId: "superadmin" }, payload: { grants: [] } }],
      ["roles.reset", { params: { roleId: "superadmin" } }],
      ["roles.delete", { params: { roleId: "superadmin" } }]
    ] as const) {
      await t.expectRefused(t.kai.id, operation, input, {
        status: 403,
        code: "FORBIDDEN",
        details: { action: operation, reason: "holder_not_administrable" }
      });
    }
    // Nor a superadmin's roles, so the last superadmin stays.
    await t.expectRefused(
      t.kai.id,
      "users.update",
      { params: { userId: t.root.id }, payload: { roles: ["user"] } },
      superadminOnly("users.update")
    );
    expect((await role(t, "superadmin")).editable).toBe(false);
  });

  it("is refused by a deny on its holder", async () => {
    const t = await setup();
    await roleEditor(t);
    await withTestSql(
      (sql) => sql`
        insert into permission_grants
          (id, client_instance_id, holder_kind, holder_id, action, scope_kind, effect, granted_by, created_at)
        values
          ('grant_deny_kai_roles', ${clientInstanceId}, 'user', ${t.kai.id}, 'roles.edit_built_in', 'instance', 'deny', ${t.root.id}, now())`
    );
    await t.expectRefused(
      t.kai.id,
      "roles.update",
      { params: { roleId: "user" }, payload: { grants: [instanceAllow("usage.view")] } },
      t.forbidden("roles.edit_built_in", "denied")
    );
  });
});

describe("reset, a pending right and a role's deny stay inside the rules (review, 2026-10-21)", () => {
  const rightsSchema = z.object({
    rights: z.array(
      z
        .object({
          action: z.string(),
          scopeKind: z.string(),
          scopeId: z.string().optional(),
          allowed: z.boolean()
        })
        .loose()
    )
  });

  /** What the holder may do, each right at its place, as the server decides it. */
  async function allowed(t: AccessInstance, userId: string): Promise<Set<string>> {
    const { rights } = rightsSchema.parse(
      (
        await t.expectOk(t.root.id, "permissions.rights", {
          query: { holderKind: "user", holderId: userId }
        })
      ).json()
    );
    return new Set(
      rights
        .filter((right) => right.allowed)
        .map((right) => `${right.action}@${right.scopeKind}:${right.scopeId ?? ""}`)
    );
  }

  const without = (actions: readonly string[], ...left: string[]) =>
    actions.filter((action) => !left.includes(action));

  /** Kai holds `admin`, as the superadmin narrowed it, and `roles.edit_built_in` of his own. */
  async function kaiEditsBuiltInRoles(t: AccessInstance, admin: readonly string[]) {
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "admin" },
      payload: { grants: admin.map(instanceAllow) }
    });
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: t.kai.id },
      payload: { roles: ["user", "admin"] }
    });
    await t.expectOk(t.root.id, "permissions.grant", {
      payload: {
        holderKind: "user",
        holderId: t.kai.id,
        action: "roles.edit_built_in",
        scopeKind: "instance"
      }
    });
  }

  async function setPending(roleId: string, pending: { action: string; change: string }[]) {
    await withTestSql(
      (sql) =>
        sql`update roles set pending_actions = ${JSON.stringify(pending)}::text::jsonb where id = ${roleId} and client_instance_id = ${clientInstanceId}`
    );
  }

  it("refuses a reset that gives back a right its caller lacks", async () => {
    const t = await setup();
    const narrowed = without(ROLE_DEFAULT_ACTIONS.admin, "audit.view");
    await kaiEditsBuiltInRoles(t, narrowed);
    const before = await allowed(t, t.kai.id);
    expect(before.has("audit.view@instance:")).toBe(false);

    await t.expectRefused(
      t.kai.id,
      "roles.reset",
      { params: { roleId: "admin" } },
      t.forbidden("audit.view", "no_grant")
    );
    await t.expectRefused(t.kai.id, "audit_events.list", {}, t.forbidden("audit.view", "no_grant"));
    expect((await role(t, "admin")).grants.map((grant) => grant.action).sort()).toEqual(
      [...narrowed].sort()
    );
    expect(await allowed(t, t.kai.id)).toEqual(before);
    // A superadmin resets it.
    await t.expectOk(t.root.id, "roles.reset", { params: { roleId: "admin" } });
    await t.expectOk(t.kai.id, "audit_events.list");
  });

  it("refuses to apply a pending right its caller lacks, and to lift the role's deny of it", async () => {
    const t = await setup();
    const narrowed = without(ROLE_DEFAULT_ACTIONS.admin, "audit.view", "usage.view");
    await kaiEditsBuiltInRoles(t, narrowed);
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "admin" },
      payload: {
        grants: [
          ...narrowed.map(instanceAllow),
          { action: "usage.view", effect: "deny", scopeKind: "instance" }
        ]
      }
    });
    await setPending("admin", [
      { action: "audit.view", change: "added" },
      { action: "usage.view", change: "added" }
    ]);
    const before = await allowed(t, t.kai.id);

    // Y = `audit.view`, which Kai lacks.
    await t.expectRefused(
      t.kai.id,
      "roles.pending.decide",
      { params: { roleId: "admin" }, payload: { action: "audit.view", decision: "apply" } },
      t.forbidden("audit.view", "no_grant")
    );
    // Applying `usage.view` would also lift the role's deny of it, which refuses Kai.
    await t.expectRefused(
      t.kai.id,
      "roles.pending.decide",
      { params: { roleId: "admin" }, payload: { action: "usage.view", decision: "apply" } },
      t.forbidden("usage.view", "denied")
    );
    const admin = await role(t, "admin");
    expect(admin.pendingActions).toHaveLength(2);
    expect(admin.grants).toContainEqual({
      action: "usage.view",
      effect: "deny",
      scopeKind: "instance"
    });
    expect(await allowed(t, t.kai.id)).toEqual(before);

    // Leaving a right out gives nothing, so it is Kai's to decide.
    await t.expectOk(t.kai.id, "roles.pending.decide", {
      params: { roleId: "admin" },
      payload: { action: "audit.view", decision: "dismiss" }
    });
    // A superadmin applies the other.
    await t.expectOk(t.root.id, "roles.pending.decide", {
      params: { roleId: "admin" },
      payload: { action: "usage.view", decision: "apply" }
    });
    expect((await role(t, "admin")).pendingActions).toEqual([]);
    await t.expectOk(t.kai.id, "usage.get_summary");
  });

  it("leaves nobody but a superadmin holding a right they lacked after a reset or an apply", async () => {
    const t = await setup();
    // Kai holds `usage.view` and `audit.view` through a role of his own, and `admin` without them.
    const narrowed = without(ROLE_DEFAULT_ACTIONS.admin, "usage.view", "audit.view");
    await kaiEditsBuiltInRoles(t, narrowed);
    const own = roleSchema.parse(
      (
        await t.expectOk(t.root.id, "roles.create", {
          payload: { name: "Kai's own", grants: ["usage.view", "audit.view"].map(instanceAllow) }
        })
      ).json()
    );
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: t.kai.id },
      payload: { roles: ["user", "admin", own.id] }
    });
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "user" },
      payload: { grants: [instanceAllow("audit.view"), instanceAllow("agent.read")] }
    });
    const actionsOf = async (roleId: string) =>
      (await role(t, roleId)).grants.map((grant) => `${grant.effect}:${grant.action}`).sort();

    // Each step changes a role for real, made by Kai, who is no superadmin.
    const steps: {
      roleId: string;
      /** What a superadmin or a release did before Kai's step. */
      prepare?: () => Promise<unknown>;
      run: () => Promise<unknown>;
    }[] = [
      // Takes away what `user` carried.
      {
        roleId: "user",
        run: () => t.expectOk(t.kai.id, "roles.reset", { params: { roleId: "user" } })
      },
      // Gives `admin` `usage.view` and `audit.view` back, which Kai holds.
      {
        roleId: "admin",
        run: () => t.expectOk(t.kai.id, "roles.reset", { params: { roleId: "admin" } })
      },
      // Adds a right a release brought, which Kai holds.
      {
        roleId: "admin",
        prepare: async () => {
          await t.expectOk(t.root.id, "roles.update", {
            params: { roleId: "admin" },
            payload: {
              grants: without(ROLE_DEFAULT_ACTIONS.admin, "audit.view").map(instanceAllow)
            }
          });
          await setPending("admin", [{ action: "audit.view", change: "added" }]);
        },
        run: () =>
          t.expectOk(t.kai.id, "roles.pending.decide", {
            params: { roleId: "admin" },
            payload: { action: "audit.view", decision: "apply" }
          })
      },
      // Takes away a right a release took out of the default.
      {
        roleId: "admin",
        prepare: () => setPending("admin", [{ action: "agent.read", change: "removed" }]),
        run: () =>
          t.expectOk(t.kai.id, "roles.pending.decide", {
            params: { roleId: "admin" },
            payload: { action: "agent.read", decision: "apply" }
          })
      }
    ];
    for (const step of steps) {
      await step.prepare?.();
      const before = await allowed(t, t.kai.id);
      const grantsBefore = await actionsOf(step.roleId);
      await step.run();
      expect(await actionsOf(step.roleId)).not.toEqual(grantsBefore);
      const after = await allowed(t, t.kai.id);
      expect([...after].filter((right) => !before.has(right))).toEqual([]);
    }
    expect(await actionsOf("user")).toEqual(
      ROLE_DEFAULT_ACTIONS.user.map((action) => `allow:${action}`)
    );
    expect(await actionsOf("admin")).toContain("allow:audit.view");
    expect(await actionsOf("admin")).not.toContain("allow:agent.read");

    // An apply Kai is refused changes nothing for him either.
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "admin" },
      payload: {
        grants: without(ROLE_DEFAULT_ACTIONS.admin, "operations.approve").map(instanceAllow)
      }
    });
    await setPending("admin", [{ action: "operations.approve", change: "added" }]);
    const before = await allowed(t, t.kai.id);
    expect(before.has("operations.approve@instance:")).toBe(false);
    await t.expectRefused(
      t.kai.id,
      "roles.pending.decide",
      { params: { roleId: "admin" }, payload: { action: "operations.approve", decision: "apply" } },
      t.forbidden("operations.approve", "no_grant")
    );
    expect(await allowed(t, t.kai.id)).toEqual(before);
  });

  it("takes only the allow away when a removal is applied, and keeps a deny written on purpose", async () => {
    const t = await setup();
    const editors = roleSchema.parse(
      (
        await t.expectOk(t.root.id, "roles.create", {
          payload: {
            name: "Role editors",
            grants: ["users.manage", "roles.edit_built_in", "usage.view"].map(instanceAllow)
          }
        })
      ).json()
    );
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: t.kai.id },
      payload: { roles: ["user", editors.id] }
    });
    // A superadmin replaced `usage.view` in admin with a refusal of it.
    const refusal = { action: "usage.view", effect: "deny", scopeKind: "instance" };
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "admin" },
      payload: {
        grants: [...without(ROLE_DEFAULT_ACTIONS.admin, "usage.view").map(instanceAllow), refusal]
      }
    });
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "user" },
      payload: { grants: [instanceAllow("usage.view")] }
    });
    // A release took `usage.view` out of admin's default.
    await setPending("admin", [{ action: "usage.view", change: "removed" }]);
    await t.expectOk(t.kai.id, "roles.pending.decide", {
      params: { roleId: "admin" },
      payload: { action: "usage.view", decision: "apply" }
    });
    const admin = await role(t, "admin");
    expect(admin.pendingActions).toEqual([]);
    expect(admin.grants).toContainEqual(refusal);
    // Admins hold `user`, which allows it; the refusal in `admin` still wins.
    await t.expectRefused(t.admin.id, "usage.get_summary", {}, t.forbidden("usage.view", "denied"));
  });

  it("never lets a role's deny take a right from a superadmin, so a superadmin can always repair user and admin", async () => {
    const t = await setup();
    const editors = roleSchema.parse(
      (
        await t.expectOk(t.root.id, "roles.create", {
          payload: {
            name: "Role editors",
            grants: ["users.manage", "roles.edit_built_in", "usage.view"].map(instanceAllow)
          }
        })
      ).json()
    );
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: t.kai.id },
      payload: { roles: ["user", editors.id] }
    });
    const deny = (action: string) => ({ action, effect: "deny", scopeKind: "instance" });
    // Kai holds both rights, so the rule of no escalation lets him refuse them in `user` and
    // `admin`, the roles every superadmin holds. `admin` first: the deny in `user` reaches Kai.
    for (const roleId of ["admin", "user"]) {
      const current = (await role(t, roleId)).grants.filter(
        (grant) => grant.action !== "usage.view"
      );
      await t.expectOk(t.kai.id, "roles.update", {
        params: { roleId },
        payload: { grants: [...current, deny("roles.edit_built_in"), deny("usage.view")] }
      });
    }
    // The deny reaches Kai, who holds `user`.
    await t.expectRefused(
      t.kai.id,
      "roles.update",
      { params: { roleId: "user" }, payload: { grants: [] } },
      t.forbidden("roles.edit_built_in", "denied")
    );
    await t.expectRefused(t.kai.id, "usage.get_summary", {}, t.forbidden("usage.view", "denied"));
    // It never reaches the superadmin, who still holds every right of the floor.
    const root = await allowed(t, t.root.id);
    expect(root.has("roles.edit_built_in@instance:")).toBe(true);
    await t.expectOk(t.root.id, "usage.get_summary");
    for (const roleId of ["user", "admin"]) {
      await t.expectOk(t.root.id, "roles.update", {
        params: { roleId },
        payload: { grants: [instanceAllow("usage.view")] }
      });
      await t.expectOk(t.root.id, "roles.reset", { params: { roleId } });
    }
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: editors.id },
      payload: { grants: [deny("usage.view"), deny("roles.edit_built_in")] }
    });
    expect(await allowed(t, t.root.id)).toEqual(root);
  });
});

describe("custom roles", () => {
  it("grants what the role lists and nothing more", async () => {
    const t = await setup();
    await t.putAgent(t.admin.id, "listed");
    await t.putAgent(t.admin.id, "other");
    const listed = await t.assetId("agent", "listed");
    const created = roleSchema.parse(
      (
        await t.expectOk(t.admin.id, "roles.create", {
          payload: {
            name: "Buchhaltung",
            description: "Reads one agent and the usage",
            grants: [
              { action: "agent.read", scopeKind: "asset", scopeId: listed },
              instanceAllow("usage.view")
            ]
          }
        })
      ).json()
    );
    await t.expectOk(t.admin.id, "users.update", {
      params: { userId: t.kai.id },
      payload: { roles: ["user", created.id] }
    });

    await t.expectOk(t.kai.id, "assets.get", { params: { kind: "agent", name: "listed" } });
    await t.expectOk(t.kai.id, "usage.get_summary");
    await t.expectRefused(
      t.kai.id,
      "assets.get",
      { params: { kind: "agent", name: "other" } },
      t.forbidden("agent.read", "no_grant")
    );
    await t.expectRefused(t.kai.id, "audit_events.list", {}, t.forbidden("audit.view", "no_grant"));
    const effective = effectiveSchema.parse(
      (
        await t.expectOk(t.admin.id, "permissions.effective", {
          query: { holderKind: "user", holderId: t.kai.id }
        })
      ).json()
    );
    const fromRoles = effective.items.filter((entry) => entry.source === "role");
    expect(
      fromRoles
        .filter((entry) => entry.roleId === created.id)
        .map((entry) => entry.action)
        .sort()
    ).toEqual(["agent.read", "usage.view"]);
    // Beside it, only the `user` role's add of one's own MCP server (PMCP).
    expect(
      fromRoles
        .filter((entry) => entry.roleId !== created.id)
        .map((entry) => [entry.action, entry.roleId])
    ).toEqual([["connection.add_own", "user"]]);

    // A role a person holds is not deleted from under them; taken from them, it goes.
    await t.expectRefused(
      t.admin.id,
      "roles.delete",
      { params: { roleId: created.id } },
      {
        status: 409,
        code: "CONFLICT",
        details: { reason: "role_in_use" }
      }
    );
    await t.expectOk(t.admin.id, "users.update", {
      params: { userId: t.kai.id },
      payload: { roles: ["user"] }
    });
    await t.expectOk(t.admin.id, "roles.delete", { params: { roleId: created.id } });
    await t.expectRefused(t.kai.id, "usage.get_summary", {}, t.forbidden("usage.view", "no_grant"));
    expect((await auditOf(t, "role.deleted")).map((event) => event.metadata?.roleId)).toEqual([
      created.id
    ]);
    // Giving and taking the role are events of their own, with the person and the role only.
    for (const type of ["user.role_assigned", "user.role_removed"]) {
      expect(
        (await auditOf(t, type)).map((event) => ({
          subject: event.subject,
          metadata: event.metadata
        }))
      ).toEqual([
        {
          subject: t.kai.id,
          metadata: { roleId: created.id, operationRunId: expect.any(String) }
        }
      ]);
    }
  });

  it("lets every holder edit and publish the one agent and skill it names, and no other", async () => {
    const t = await setup();
    for (const name of ["newsroom", "other"]) await t.putAgent(t.admin.id, name);
    for (const name of ["newsroom-style", "other-style"]) {
      await t.expectOk(t.admin.id, "assets.put", {
        params: { kind: "skill", name },
        payload: { config: skill(name) }
      });
    }
    const onAsset = async (kind: string, name: string) => {
      const scopeId = await t.assetId(kind, name);
      return ["read", "write", "publish"].map((verb) => ({
        action: `${kind}.${verb}`,
        effect: "allow",
        scopeKind: "asset",
        scopeId
      }));
    };
    const grants = [
      ...(await onAsset("agent", "newsroom")),
      ...(await onAsset("skill", "newsroom-style"))
    ];
    const created = roleSchema.parse(
      (
        await t.expectOk(t.admin.id, "roles.create", {
          payload: { name: "Editorial", grants }
        })
      ).json()
    );
    expect(created.grants).toEqual(grants);
    // The event names the role and each grant by its ids, never an asset's content.
    const [event] = await auditOf(t, "role.created");
    expect(event?.metadata).toMatchObject({ roleId: created.id, added: grants, removed: [] });
    for (const holder of [t.kai, t.lena]) {
      await t.expectOk(t.admin.id, "users.update", {
        params: { userId: holder.id },
        payload: { roles: ["user", created.id] }
      });
    }

    const live = async (kind: string, name: string) => {
      const asset = await t.stores.configAssets.getConfigAsset({ clientInstanceId, kind, name });
      if (!asset) throw new Error(`No ${kind} '${name}'`);
      return asset;
    };
    const edit = async (userId: string, kind: string, name: string, change: string) => {
      const asset = await live(kind, name);
      return t.call(userId, "assets.put", {
        params: { kind, name },
        payload: {
          config:
            kind === "agent"
              ? { ...asset.config, instructions: change }
              : { ...asset.config, content: change },
          expectedRevision: asset.revision
        }
      });
    };
    const publish = async (userId: string, kind: string, name: string, revision: number) =>
      t.call(userId, "assets.publish", { params: { kind, name }, payload: { revision } });
    const revisionSchema = z
      .object({ revision: z.number(), draftRevision: z.number().optional() })
      .loose();

    for (const [holder, change] of [
      [t.kai, "Kai's change"],
      [t.lena, "Lena's change"]
    ] as const) {
      for (const [kind, name] of [
        ["agent", "newsroom"],
        ["skill", "newsroom-style"]
      ] as const) {
        const edited = await edit(holder.id, kind, name, change);
        expect(edited.statusCode, edited.body).toBe(200);
        const written = revisionSchema.parse(edited.json());
        // An agent's edit is its draft; a skill's is live for who may publish it (SKILL-LIVE-1).
        if (kind === "agent") {
          const published = await publish(
            holder.id,
            kind,
            name,
            written.draftRevision ?? written.revision
          );
          expect(published.statusCode, published.body).toBe(200);
        }
        const { config } = await live(kind, name);
        expect(kind === "agent" ? config?.instructions : config?.content).toBe(change);
      }
      for (const [kind, name] of [
        ["agent", "other"],
        ["skill", "other-style"]
      ] as const) {
        const before = await live(kind, name);
        const refused = await edit(holder.id, kind, name, "Not theirs");
        expect(refused.statusCode, refused.body).toBe(403);
        expect(errorSchema.parse(refused.json()).error.details).toMatchObject({
          action: `${kind}.write`
        });
        const notPublished = await publish(holder.id, kind, name, before.revision);
        expect(notPublished.statusCode, notPublished.body).toBe(403);
        expect(await live(kind, name)).toEqual(before);
      }
    }
  });

  it("gives the use of two Apps to a holder outside their workspace", async () => {
    const t = await setupAppInstance();
    instances.push(t);
    const apps: string[] = [];
    for (const name of ["ledger", "invoices"]) {
      expectStatus(await t.putApp(t.admin.id, name, appFiles(name, { name })), 200);
      const listed = await t.listed(name);
      expectStatus(await t.publish(t.admin.id, name, listed.draftRevision ?? listed.revision), 200);
      apps.push(await t.assetId("app", name));
    }
    const created = roleSchema.parse(
      (
        await t.expectOk(t.admin.id, "roles.create", {
          payload: {
            name: "Buchhaltung",
            grants: apps.map((scopeId) => ({ action: "app.use", scopeKind: "asset", scopeId }))
          }
        })
      ).json()
    );
    // `lena` is no member of the Apps' workspace: the role is where her use comes from.
    await t.expectOk(t.admin.id, "users.update", {
      params: { userId: t.lena.id },
      payload: { roles: ["user", created.id] }
    });
    const effective = effectiveSchema.parse(
      (
        await t.expectOk(t.admin.id, "permissions.effective", {
          query: { holderKind: "user", holderId: t.lena.id }
        })
      ).json()
    );
    expect(
      effective.items
        .filter((entry) => entry.source === "role")
        .map((entry) => [entry.action, entry.roleId])
    ).toEqual([
      ["connection.add_own", "user"],
      ["app.use", created.id],
      ["app.use", created.id]
    ]);
    // An App's use is on an App: an asset of another kind is no scope for it.
    await t.putAgent(t.admin.id, "helper");
    await t.expectRefused(
      t.admin.id,
      "roles.create",
      {
        payload: {
          name: "Wrong kind",
          grants: [
            { action: "app.use", scopeKind: "asset", scopeId: await t.assetId("agent", "helper") }
          ]
        }
      },
      { status: 422, code: "VALIDATION_FAILED", details: { reason: "invalid_scope" } }
    );
  });

  it("keeps role rows off the grant operations: a role is changed on the role", async () => {
    const t = await setup();
    const created = roleSchema.parse(
      (
        await t.expectOk(t.admin.id, "roles.create", {
          payload: { name: "Readers", grants: [instanceAllow("workflow.read")] }
        })
      ).json()
    );
    const listed = z.object({ items: z.array(z.object({ id: z.string() }).loose()) }).parse(
      (
        await t.expectOk(t.admin.id, "permissions.list", {
          query: { holderKind: "role", holderId: created.id }
        })
      ).json()
    );
    const invalidScope = {
      status: 422,
      code: "VALIDATION_FAILED",
      details: { reason: "invalid_scope" }
    };
    expect(listed.items).toHaveLength(1);
    await t.expectRefused(
      t.admin.id,
      "permissions.revoke",
      { params: { grantId: listed.items[0]?.id ?? "" } },
      invalidScope
    );
    await t.expectRefused(
      t.admin.id,
      "permissions.grant",
      {
        payload: {
          holderKind: "role",
          holderId: created.id,
          action: "audit.view",
          scopeKind: "instance"
        }
      },
      invalidScope
    );
    expect((await role(t, created.id)).grants).toEqual([instanceAllow("workflow.read")]);
  });

  it("refuses a role the instance does not have and a built-in role's name", async () => {
    const t = await setup();
    await t.expectRefused(
      t.admin.id,
      "users.update",
      { params: { userId: t.kai.id }, payload: { roles: ["user", "auditor"] } },
      { status: 422, code: "VALIDATION_FAILED", details: { reason: "unknown_role" } }
    );
    await t.expectRefused(
      t.admin.id,
      "roles.create",
      { payload: { name: "Admin", grants: [] } },
      { status: 409, code: "CONFLICT", details: { reason: "role_name_taken" } }
    );
  });
});

describe("a role that denies", () => {
  const deniesUsage = async (t: AccessInstance) =>
    roleSchema.parse(
      (
        await t.expectOk(t.root.id, "roles.create", {
          payload: {
            name: "No usage",
            grants: [{ action: "usage.view", effect: "deny", scopeKind: "instance" }]
          }
        })
      ).json()
    );

  it("is never lifted by its holder", async () => {
    const t = await setup();
    const manager = await t.stores.users.createUser({
      clientInstanceId,
      displayLabel: "Manager",
      roles: ["user"],
      permissions: ["users.manage", "usage.view"]
    });
    const denied = await deniesUsage(t);
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: manager.id },
      payload: { roles: ["user", denied.id] }
    });
    await t.expectRefused(manager.id, "usage.get_summary", {}, t.forbidden("usage.view", "denied"));

    await t.expectRefused(
      manager.id,
      "users.update",
      { params: { userId: manager.id }, payload: { roles: ["user"] } },
      {
        status: 403,
        code: "FORBIDDEN",
        details: { action: "users.update", reason: "holder_not_administrable" }
      }
    );
    await t.expectRefused(manager.id, "usage.get_summary", {}, t.forbidden("usage.view", "denied"));
  });

  it("is lifted only by a holder of what the removal gives back", async () => {
    const t = await setup();
    const manager = await t.stores.users.createUser({
      clientInstanceId,
      displayLabel: "Manager",
      roles: ["user"],
      permissions: ["users.manage"]
    });
    const denied = await deniesUsage(t);
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: t.kai.id },
      payload: { roles: ["user", denied.id] }
    });

    await t.expectRefused(
      manager.id,
      "users.update",
      { params: { userId: t.kai.id }, payload: { roles: ["user"] } },
      t.forbidden("usage.view", "no_grant")
    );
    expect((await t.stores.users.getUser({ clientInstanceId, userId: t.kai.id }))?.roles).toEqual([
      "user",
      denied.id
    ]);
    await t.expectOk(t.admin.id, "users.update", {
      params: { userId: t.kai.id },
      payload: { roles: ["user"] }
    });
  });
});

describe("module grants across releases", () => {
  const grant = (workspaceId: string, effect: RoleGrant["effect"] = "allow"): RoleGrant => ({
    action: MODULE_USE,
    scopeKind: "asset",
    scopeId: moduleRightId("orders", effect === "allow" ? "read" : "change", workspaceId),
    effect
  });

  // Rows written by a release that shipped the module. This instance has no such code.
  const save = (t: AccessInstance, grants: RoleGrant[], id = "readers") =>
    t.stores.roles.saveRole({
      clientInstanceId,
      id,
      name: id,
      builtIn: id === "user",
      ...(id === "user" ? { defaultActions: [] } : {}),
      grants,
      pendingActions: [],
      grantedBy: t.root.id
    });

  it("reconciles platform defaults without retiring module allows or denies on any role", async () => {
    const t = await setup();
    const team = await t.sharedWorkspace("Team");
    const grants = [grant(team), grant(team, "deny")];
    await save(t, grants, "user");
    await save(t, [...grants, { action: "retired.read", scopeKind: "instance", effect: "allow" }]);
    await migrateDatabase({ databaseUrl: await fileTestDatabaseUrl(), log: () => {} });
    for (const id of ["user", "readers"]) {
      const current = await role(t, id);
      expect(current.grants).toHaveLength(2);
      expect(current.grants).toEqual(expect.arrayContaining(grants));
    }
    expect((await role(t, "user")).pendingActions).toEqual(
      ROLE_DEFAULT_ACTIONS.user.map((action) => ({ action, change: "added" }))
    );
    const events = await auditOf(t, "role.reconciled");
    expect(events.flatMap((event) => event.metadata?.removedFromProduct ?? [])).toEqual([
      "retired.read"
    ]);
  });

  it.each(["user", "role"])(
    "lets a superadmin manage a person with an inert %s grant",
    async (source) => {
      const t = await setup();
      const params = { userId: t.kai.id };
      const row = grant(await t.sharedWorkspace("Team"));
      if (source === "role") {
        const saved = await save(t, [row]);
        await t.stores.users.updateUser({ clientInstanceId, ...params, roles: ["user", saved.id] });
      } else {
        await t.stores.access.createGrant({
          ...row,
          clientInstanceId,
          holderKind: "user",
          holderId: t.kai.id,
          grantedBy: t.root.id
        });
        // Even a direct deny on the administrator cannot lock out account repair.
        await t.stores.access.createGrant({
          ...row,
          clientInstanceId,
          holderKind: "user",
          holderId: t.root.id,
          effect: "deny",
          grantedBy: t.admin.id
        });
      }
      await t.expectOk(t.root.id, "users.update", { params, payload: { displayLabel: "Renamed" } });
      await t.expectOk(t.root.id, "users.update", { params, payload: { status: "disabled" } });
      await t.expectOk(t.root.id, "users.delete", { params });
    }
  );

  it("requires the same dormant right to give a role or change its holder", async () => {
    const t = await setup();
    const team = await t.sharedWorkspace("Team");
    const saved = await save(t, [grant(team)]);
    const params = { userId: t.kai.id };
    const assign = { params, payload: { roles: ["user", saved.id] } };
    const edit = { params, payload: { displayLabel: "Renamed" } };
    const giveAdmin = (id: string) =>
      t.stores.access.createGrant({
        ...grant(id),
        clientInstanceId,
        holderKind: "user",
        holderId: t.admin.id,
        grantedBy: t.root.id
      });
    await giveAdmin(await t.sharedWorkspace("Other"));
    await t.expectRefused(t.admin.id, "users.update", assign, t.forbidden(MODULE_USE, "no_grant"));
    await t.expectOk(t.root.id, "users.update", assign);
    await t.expectRefused(t.admin.id, "users.update", edit, t.forbidden(MODULE_USE, "no_grant"));
    await giveAdmin(team);
    await t.expectOk(t.admin.id, "users.update", edit);
    await t.expectOk(t.admin.id, "users.update", { ...assign, params: { userId: t.lena.id } });
  });

  it("ignores an orphaned workspace grant when administering an account", async () => {
    const t = await setup();
    const saved = await save(t, [grant("deleted")]);
    const params = { userId: t.kai.id };
    await t.stores.users.updateUser({ clientInstanceId, ...params, roles: ["user", saved.id] });
    await t.expectOk(t.admin.id, "users.update", { params, payload: { status: "disabled" } });
  });

  it("checks a dormant deny before lifting it and refuses to recreate it", async () => {
    const t = await setup();
    const row = grant(await t.sharedWorkspace("Team"), "deny");
    const stored = await t.stores.access.createGrant({
      ...row,
      clientInstanceId,
      holderKind: "user",
      holderId: t.kai.id,
      grantedBy: t.root.id
    });
    const remove = { params: { grantId: stored.id } };
    await t.expectRefused(
      t.admin.id,
      "permissions.revoke",
      remove,
      t.forbidden(MODULE_USE, "no_grant")
    );
    await t.expectOk(t.root.id, "permissions.revoke", remove);
    await t.expectRefused(
      t.root.id,
      "permissions.grant",
      {
        payload: { ...row, holderKind: "user", holderId: t.kai.id }
      },
      { status: 422, code: "VALIDATION_FAILED", details: { reason: "invalid_scope" } }
    );
  });
});

describe("a release that changes a default", () => {
  it("leaves an edited admin as it is with the new action pending, and moves an unedited one", async () => {
    const t = await setup();
    // As an older release left them: its default of `admin` had no `usage.view`, its `user`
    // held it. A superadmin narrowed `admin` further; `user` still equals that default.
    const older = ROLE_DEFAULT_ACTIONS.admin.filter((action) => action !== "usage.view");
    const edited = older.filter((action) => action !== "audit.view");
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "admin" },
      payload: { grants: edited.map(instanceAllow) }
    });
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "user" },
      payload: { grants: [instanceAllow("usage.view")] }
    });
    await withTestSql(async (sql) => {
      await sql`update roles set default_actions = ${JSON.stringify(older)}::text::jsonb where id = 'admin'`;
      await sql`update roles set default_actions = '["usage.view"]'::jsonb where id = 'user'`;
    });

    await migrateDatabase({ databaseUrl: await fileTestDatabaseUrl(), log: () => {} });

    const admin = await role(t, "admin");
    expect(admin.grants.map((grant) => grant.action).sort()).toEqual([...edited].sort());
    expect(admin.pendingActions).toEqual([{ action: "usage.view", change: "added" }]);
    await t.expectRefused(
      t.admin.id,
      "usage.get_summary",
      {},
      t.forbidden("usage.view", "no_grant")
    );
    await t.expectOk(t.root.id, "usage.get_summary");
    // `user` took the release's default, which no longer holds `usage.view`.
    expect(await role(t, "user")).toMatchObject({
      grants: ROLE_DEFAULT_ACTIONS.user.map(instanceAllow),
      equalsDefault: true
    });
    await t.expectRefused(t.kai.id, "usage.get_summary", {}, t.forbidden("usage.view", "no_grant"));
    const reconciled = await auditOf(t, "role.reconciled");
    expect(
      reconciled
        .map((event) => event.metadata ?? {})
        .sort((a, b) => String(a.roleId).localeCompare(String(b.roleId)))
    ).toEqual([
      { roleId: "admin", edited: true, added: ["usage.view"], removed: [] },
      {
        roleId: "user",
        edited: false,
        added: [...ROLE_DEFAULT_ACTIONS.user],
        removed: ["usage.view"]
      }
    ]);

    // A second run of the step finds nothing to change.
    await migrateDatabase({ databaseUrl: await fileTestDatabaseUrl(), log: () => {} });
    expect(await auditOf(t, "role.reconciled")).toHaveLength(2);

    await t.expectOk(t.root.id, "roles.pending.decide", {
      params: { roleId: "admin" },
      payload: { action: "usage.view", decision: "apply" }
    });
    expect((await role(t, "admin")).pendingActions).toEqual([]);
    await t.expectOk(t.admin.id, "usage.get_summary");
  });
});

describe("the release that adds one's own MCP server (PMCP-2)", () => {
  it("leaves an edited `user` role as it is, with `connection.add_own` pending for a superadmin to decide", async () => {
    const t = await setup();
    // As the release before PMCP-2 left them: `user` held nothing by default, and an admin
    // gave it `usage.view`.
    await t.expectOk(t.root.id, "roles.update", {
      params: { roleId: "user" },
      payload: { grants: [instanceAllow("usage.view")] }
    });
    await withTestSql(async (sql) => {
      await sql`update roles set default_actions = '[]'::jsonb where id = 'user'`;
    });

    await migrateDatabase({ databaseUrl: await fileTestDatabaseUrl(), log: () => {} });

    expect(await role(t, "user")).toMatchObject({
      grants: [instanceAllow("usage.view")],
      equalsDefault: false,
      pendingActions: [{ action: "connection.add_own", change: "added" }]
    });
    // Until a superadmin applies it, nobody holds it by the role.
    const effective = effectiveSchema.parse(
      (
        await t.expectOk(t.admin.id, "permissions.effective", {
          query: { holderKind: "user", holderId: t.kai.id }
        })
      ).json()
    );
    expect(effective.items.map((entry) => entry.action)).not.toContain("connection.add_own");
  });
});

describe("the last superadmin", () => {
  it("is never demoted or deactivated through the API", async () => {
    const t = await setup();
    const last = { status: 422, code: "VALIDATION_FAILED", details: { reason: "last_superadmin" } };
    await t.expectRefused(
      t.root.id,
      "users.update",
      { params: { userId: t.root.id }, payload: { roles: ["user", "admin"] } },
      last
    );
    await t.expectRefused(
      t.root.id,
      "users.update",
      { params: { userId: t.root.id }, payload: { status: "disabled" } },
      last
    );
    // With a second one, either may go.
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: t.admin.id },
      payload: { roles: ["user", "admin", "superadmin"] }
    });
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: t.root.id },
      payload: { roles: ["user", "admin"] }
    });
  });

  it("never deletes their own account", async () => {
    const t = await setup();
    await t.expectRefused(
      t.root.id,
      "me.delete",
      {},
      {
        status: 422,
        code: "VALIDATION_FAILED",
        details: { reason: "last_superadmin" }
      }
    );
    expect((await t.stores.users.getUser({ clientInstanceId, userId: t.root.id }))?.status).toBe(
      "active"
    );
    // With a second one, either may go.
    await t.expectOk(t.root.id, "users.update", {
      params: { userId: t.admin.id },
      payload: { roles: ["user", "admin", "superadmin"] }
    });
    const deleted = await t.call(t.root.id, "me.delete");
    expect(deleted.statusCode, JSON.stringify(deleted.json())).toBeLessThan(300);
  });

  it("is never demoted through the CLI", async () => {
    // The CLI reaches user administration only with a personal key, and no key carries
    // `users.manage` or its scope: the call is refused before the operation, and the role stays. A key that
    // did reach it would run the same operation, and so the same check, as the API does.
    const t = await setupPersonalKeyInstance();
    instances.push(t);
    const issued = await t.issue(["agent.read"], t.root.id);
    const cwd = await mkdtemp(join(tmpdir(), "roles-cli-"));
    directories.push(cwd);
    const err: string[] = [];
    const code = await runCli(["call", "users.update", "--instance", "https://catalyst.test"], {
      cwd,
      env: { CATALYST_API_KEY: issued.secret },
      fetchImpl: createTestFetch(t.instance),
      stdin: Readable.from([
        JSON.stringify({ params: { userId: t.root.id }, body: { roles: ["user", "admin"] } })
      ]),
      stdout: () => {},
      stderr: (text) => err.push(text)
    });
    expect(code).not.toBe(0);
    expect(err.join("")).toContain("Missing auth scope 'user_admin:write'");
    const [stored] = await withTestSql(
      (sql) => sql`select roles from product_users where id = ${t.root.id}`
    );
    expect(stored?.roles).toContain("superadmin");
  });
});
