import { describe, expect, it } from "vitest";
import { WORKSPACE_OWNED_RIGHT_KINDS } from "@work-shape/catalyst-asset-schemas";
import {
  ACTIONS,
  AppError,
  PERMISSIONS,
  allowedLegacyPermissions,
  asClientInstanceId,
  asUserId,
  createActorAccess,
  evaluateAccess,
  legacyGrantRows,
  listAccessEntries,
  type AccessHolder,
  type AccessResource,
  type PermissionGrant,
  type PersistedAccess
} from "@work-shape/catalyst-core";

const clientInstanceId = asClientInstanceId("evaluator-test");
const otherClientInstanceId = asClientInstanceId("evaluator-other");

function holder(input: Partial<AccessHolder> = {}): AccessHolder {
  return {
    kind: "user",
    id: "kai",
    clientInstanceId,
    roles: ["user"],
    permissionRefs: [],
    ...input
  };
}

let nextGrant = 0;
function grant(input: Partial<PermissionGrant> = {}): PermissionGrant {
  nextGrant += 1;
  return {
    id: `grant-${nextGrant}`,
    clientInstanceId,
    holderKind: "user",
    holderId: "kai",
    action: "agent.write",
    effect: "allow",
    scopeKind: "instance",
    grantedBy: asUserId("admin"),
    createdAt: "2026-10-10T00:00:00.000Z",
    ...input
  };
}

/** The instance-wide rows a legacy list became (AP-4). */
function legacyRows(entries: string[]): PermissionGrant[] {
  return legacyGrantRows(entries).map((row) => grant(row));
}

/** The workspaces below are Shared Workspaces, which instance rights reach. */
const REACHED = ["workspace-1", "workspace-2", "kai", "other", "asset-1"];
function persisted(
  grants: PermissionGrant[] = [],
  holderActive = true,
  instanceReachWorkspaceIds: readonly string[] = REACHED
): PersistedAccess {
  return { holderActive, grants, instanceReachWorkspaceIds };
}

function decide(
  input: {
    holder?: AccessHolder;
    grants?: PermissionGrant[];
    action?: string;
    resource?: AccessResource;
    holderActive?: boolean;
    instanceReachWorkspaceIds?: readonly string[];
  } = {}
) {
  return evaluateAccess({
    holder: input.holder ?? holder(),
    persisted: persisted(input.grants, input.holderActive, input.instanceReachWorkspaceIds),
    action: input.action ?? "agent.write",
    ...(input.resource === undefined ? {} : { resource: input.resource })
  });
}

const allowedByGrant = { allowed: true, source: "grant" };
const noGrant = { allowed: false, reason: "no_grant" };
const denied = { allowed: false, reason: "denied" };

/** One resource every scope below covers, so that a pair of rows always meets on it. */
const sharedResource: AccessResource = {
  kind: "agent",
  name: "kai-helper",
  assetId: "asset-1",
  workspaceId: "workspace-1"
};
/** The same asset as the instance owns it: no workspace row covers it. */
const instanceResource: AccessResource = { kind: "agent", name: "kai-helper", assetId: "asset-1" };
const scopes = {
  instance: { scopeKind: "instance" },
  asset: { scopeKind: "asset", scopeId: "asset-1" },
  workspace: { scopeKind: "workspace", scopeId: "workspace-1" }
} as const satisfies Record<PermissionGrant["scopeKind"], Partial<PermissionGrant>>;
const scopeKinds = ["instance", "asset", "workspace"] as const;

describe("access evaluator: what a row covers", () => {
  it("lets an instance row cover every resource and no resource at all", () => {
    const grants = [grant()];
    expect(decide({ grants })).toEqual(allowedByGrant);
    expect(decide({ grants, resource: { kind: "agent", name: "other-helper" } })).toEqual(
      allowedByGrant
    );
  });

  // NS-RETIRE: a row of a scope kind the evaluator does not know, such as one read from a
  // store that still had the retired kind, covers nothing, a name included.
  it("never lets a row of an unknown scope kind cover anything", () => {
    const row = grant();
    // A kind the types no longer name, as a stored row may still carry it.
    Reflect.set(row, "scopeKind", "prefix");
    const grants = [row];
    expect(decide({ grants, resource: sharedResource })).toEqual(noGrant);
    expect(decide({ grants, resource: { name: "kai-helper" } })).toEqual(noGrant);
    expect(decide({ grants })).toEqual(noGrant);
  });

  it("lets an asset row cover that asset and refuses another asset", () => {
    const grants = [grant(scopes.asset)];
    expect(decide({ grants, resource: { assetId: "asset-1" } })).toEqual(allowedByGrant);
    expect(decide({ grants, resource: { assetId: "asset-2" } })).toEqual(noGrant);
    expect(decide({ grants, resource: { workspaceId: "asset-1" } })).toEqual(noGrant);
    expect(decide({ grants, resource: { name: "asset-1" } })).toEqual(noGrant);
    expect(decide({ grants })).toEqual(noGrant);
  });

  it("lets a workspace row cover that workspace and refuses another workspace", () => {
    const grants = [grant(scopes.workspace)];
    expect(decide({ grants, resource: { workspaceId: "workspace-1" } })).toEqual(allowedByGrant);
    expect(decide({ grants, resource: { workspaceId: "workspace-2" } })).toEqual(noGrant);
    expect(decide({ grants, resource: { assetId: "workspace-1" } })).toEqual(noGrant);
    expect(decide({ grants })).toEqual(noGrant);
  });

  it("never lets an asset or workspace row without an id cover anything", () => {
    for (const scopeKind of ["asset", "workspace"] as const) {
      const grants = [grant({ scopeKind })];
      expect(decide({ grants, resource: sharedResource })).toEqual(noGrant);
      expect(decide({ grants, resource: {} })).toEqual(noGrant);
    }
  });

  it("applies a row only to the action it names", () => {
    const grants = [grant({ action: "agent.write" })];
    expect(decide({ grants, action: "agent.write" })).toEqual(allowedByGrant);
    expect(decide({ grants, action: "agent.delete" })).toEqual(noGrant);
    expect(decide({ grants, action: "skill.write" })).toEqual(noGrant);
  });
});

describe("access evaluator: another person's Personal Workspace (ADR-0015)", () => {
  const theirs = { ...sharedResource, workspaceId: "lena-home" };
  // Kai's instance rights reach the Shared Workspace, not Lena's Personal Workspace.
  const reached = ["workspace-1"];

  it("lets no instance allow reach it, of any source, and still the same workspace's own rows", () => {
    const sources: { holder?: AccessHolder; grants?: PermissionGrant[] }[] = [
      { holder: holder({ roles: ["admin"] }) },
      { holder: holder({ roles: ["superadmin"] }) },
      { grants: [grant()] },
      {
        holder: holder({ kind: "service_principal", id: "sp-1", roles: [], tokenKeys: [] }),
        grants: [grant({ holderKind: "service_principal", holderId: "sp-1" })]
      }
    ];
    for (const source of sources) {
      expect(
        decide({ ...source, resource: sharedResource, instanceReachWorkspaceIds: reached })
      ).toMatchObject({ allowed: true });
      expect(decide({ ...source, resource: theirs, instanceReachWorkspaceIds: reached })).toEqual(
        noGrant
      );
    }
    expect(
      decide({
        grants: [grant({ scopeKind: "asset", scopeId: "asset-1" })],
        resource: theirs,
        instanceReachWorkspaceIds: reached
      })
    ).toEqual(allowedByGrant);
  });

  it("still refuses through an instance deny, and leaves deciding a request and reviewing feedback as they were", () => {
    const deny = grant({ effect: "deny" });
    const asset = grant({ scopeKind: "asset", scopeId: "asset-1" });
    expect(
      decide({ grants: [asset, deny], resource: theirs, instanceReachWorkspaceIds: reached })
    ).toEqual(denied);
    expect(
      decide({
        holder: holder({ roles: ["admin"] }),
        action: "agent.approve",
        resource: theirs,
        instanceReachWorkspaceIds: reached
      })
    ).toMatchObject({ allowed: true });
    // Feedback its owner sent on their own agent stays the reviewers' to open and close.
    expect(
      decide({
        holder: holder({ roles: ["admin"] }),
        action: "feedback.review",
        resource: theirs,
        instanceReachWorkspaceIds: reached
      })
    ).toMatchObject({ allowed: true });
  });

  it("reaches no workspace where the store names none, and gives no transfer there", () => {
    const resource = sharedResource;
    expect(
      evaluateAccess({
        holder: holder(),
        persisted: { holderActive: true, grants: [grant()] },
        action: "agent.write",
        resource
      })
    ).toEqual(noGrant);
    expect(
      evaluateAccess({
        holder: holder(),
        persisted: { holderActive: true, grants: [grant()] },
        action: "agent.write",
        resource: instanceResource
      })
    ).toEqual(allowedByGrant);
    const access = createActorAccess(holder(), persisted([grant()], true, reached));
    expect(access.authorizeTransfer("agent.write", theirs)).toEqual(noGrant);
    expect(access.authorizeTransfer("agent.write", sharedResource)).toEqual(allowedByGrant);
  });

  it("counts an instance allow there for deciding a held request only, and keeps denies, key scopes and an inactive holder", () => {
    const store = { kind: "data_store", name: "lena-store", assetId: "store-1" };
    const lenaStore = { ...store, workspaceId: "lena-home" };
    const publish = grant({ action: "data_store.publish" });
    const access = createActorAccess(holder(), persisted([publish], true, reached));
    expect(access.authorize("data_store.publish", lenaStore)).toEqual(noGrant);
    expect(access.authorizeDeciding("data_store.publish", lenaStore)).toEqual(allowedByGrant);
    expect(
      access.authorizeDeciding("data_store.publish", { ...store, workspaceId: "workspace-1" })
    ).toEqual(allowedByGrant);

    const deny = grant({ action: "data_store.publish", effect: "deny" });
    expect(
      createActorAccess(holder(), persisted([publish, deny], true, reached)).authorizeDeciding(
        "data_store.publish",
        lenaStore
      )
    ).toEqual(denied);
    expect(
      createActorAccess(holder(), persisted([publish], false, reached)).authorizeDeciding(
        "data_store.publish",
        lenaStore
      )
    ).toEqual({ allowed: false, reason: "holder_inactive" });
    expect(
      createActorAccess(holder(), persisted([publish], true, reached), [
        "agent.read"
      ]).authorizeDeciding("data_store.publish", lenaStore)
    ).toEqual({ allowed: false, reason: "outside_key_scope" });
    // Who holds nothing on the whole instance gains nothing by deciding.
    expect(
      createActorAccess(holder(), persisted([], true, reached)).authorizeDeciding(
        "data_store.publish",
        lenaStore
      )
    ).toEqual(noGrant);
  });
});

describe("access evaluator: whose rows apply", () => {
  it("ignores a row of another client instance", () => {
    const foreign = grant({ clientInstanceId: otherClientInstanceId });
    expect(decide({ grants: [foreign] })).toEqual(noGrant);
    expect(decide({ grants: [grant()] })).toEqual(allowedByGrant);
  });

  it("ignores a deny row of another client instance", () => {
    const foreignDeny = grant({ clientInstanceId: otherClientInstanceId, effect: "deny" });
    expect(decide({ grants: [grant(), foreignDeny] })).toEqual(allowedByGrant);
  });

  it("ignores a row of another holder and a row of the same id under another holder kind", () => {
    expect(decide({ grants: [grant({ holderId: "lena" })] })).toEqual(noGrant);
    expect(decide({ grants: [grant({ holderKind: "service_principal" })] })).toEqual(noGrant);

    const principal = holder({ kind: "service_principal", roles: [] });
    expect(decide({ holder: principal, grants: [grant()] })).toEqual(noGrant);
    expect(
      decide({ holder: principal, grants: [grant({ holderKind: "service_principal" })] })
    ).toEqual(allowedByGrant);
  });

  it("ignores a row whose action is not registered", () => {
    const grants = [grant({ action: "unregistered.action" }), grant({ action: "ref:demo-tools" })];
    expect(listAccessEntries(holder(), persisted(grants))).toEqual(
      listAccessEntries(holder(), persisted())
    );
    expect(decide({ grants, action: "unregistered.action" })).toEqual({
      allowed: false,
      reason: "unknown_action"
    });
  });
});

describe("access evaluator: deny wins", () => {
  for (const denyScope of scopeKinds) {
    for (const allowScope of scopeKinds) {
      it(`lets a ${denyScope} deny win over a ${allowScope} allow where both cover the resource`, () => {
        const allow = grant(scopes[allowScope]);
        const deny = grant({ ...scopes[denyScope], effect: "deny" });
        const resource = sharedResource;
        expect(decide({ grants: [allow], resource })).toEqual(allowedByGrant);
        expect(decide({ grants: [allow, deny], resource })).toEqual(denied);
        expect(decide({ grants: [deny, allow], resource })).toEqual(denied);
      });
    }
  }

  it("leaves the allow standing where the deny does not cover the resource", () => {
    const grants = [
      grant(scopes.workspace),
      grant({ scopeKind: "asset", scopeId: "asset-1", effect: "deny" })
    ];
    expect(
      decide({
        grants,
        resource: { name: "kai-helper", assetId: "asset-1", workspaceId: "workspace-1" }
      })
    ).toEqual(denied);
    expect(
      decide({
        grants,
        resource: { name: "kai-other", assetId: "asset-2", workspaceId: "workspace-1" }
      })
    ).toEqual(allowedByGrant);
  });

  it("leaves another action standing beside a deny", () => {
    const grants = [
      grant({ action: "agent.write", effect: "deny" }),
      grant({ action: "agent.read" })
    ];
    expect(decide({ grants, action: "agent.write" })).toEqual(denied);
    expect(decide({ grants, action: "agent.read" })).toEqual(allowedByGrant);
  });

  it("refuses a role default when a row denies it, also for a superadmin", () => {
    const superadmin = holder({ roles: ["user", "admin", "superadmin"] });
    expect(decide({ holder: superadmin })).toEqual({ allowed: true, source: "role" });
    expect(decide({ holder: superadmin, grants: [grant({ effect: "deny" })] })).toEqual(denied);
  });

  it("never refuses a superadmin through a role's or a group's deny, and refuses everybody else (ADR-0028, 2026-10-21)", () => {
    const superadmin = holder({ roles: ["user", "admin", "superadmin"] });
    const admin = holder({ roles: ["user", "admin"] });
    const custom = "role_reviewers";
    const access = (who: AccessHolder, grants: PermissionGrant[], action: string) =>
      evaluateAccess({
        holder: { ...who, roles: [...who.roles, custom] },
        persisted: { holderActive: true, grants, storedRoleIds: ["user", "admin", custom] },
        action
      });
    for (const action of ["roles.edit_built_in", "users.manage", "audit.view"]) {
      for (const holderId of ["user", "admin", custom]) {
        const roleDeny = grant({ holderKind: "role", holderId, action, effect: "deny" });
        const adminAllows = [grant({ holderKind: "role", holderId: "admin", action }), roleDeny];
        expect(access(superadmin, adminAllows, action), `${holderId} ${action}`).toEqual({
          allowed: true,
          source: "role"
        });
        expect(access(admin, adminAllows, action), `${holderId} ${action}`).toEqual(denied);
      }
      const groupDeny = grant({
        holderKind: "group",
        holderId: "everyone",
        action,
        effect: "deny"
      });
      expect(access(superadmin, [groupDeny], action)).toEqual({ allowed: true, source: "role" });
    }
    // A deny on the person, which only a superadmin writes, reaches them, except on users.manage.
    expect(decide({ holder: superadmin, grants: [grant({ effect: "deny" })] })).toEqual(denied);
    expect(
      decide({
        holder: superadmin,
        action: "users.manage",
        grants: [grant({ action: "users.manage", effect: "deny" })]
      })
    ).toEqual({ allowed: true, source: "role" });
  });

  it("reads a legacy revocation, now instance deny rows, as a deny on every target, over a row and over a role", () => {
    const admin = holder({ roles: ["user", "admin"] });
    const revocation = legacyRows(["!config_assets.write"]);
    for (const action of ["agent.write", "agent.delete", "skill.write", "skill.delete"]) {
      expect(decide({ holder: admin, grants: [...revocation, grant({ action })], action })).toEqual(
        denied
      );
      expect(
        decide({
          holder: admin,
          grants: [...revocation, grant({ action, ...scopes.workspace })],
          action,
          resource: sharedResource
        })
      ).toEqual(denied);
    }
    expect(decide({ holder: admin, grants: revocation, action: "agent.read" })).toEqual({
      allowed: true,
      source: "role"
    });
  });
});

describe("access evaluator: the classes of action", () => {
  it("answers a legacy key from the role and instance rows, never from a narrower row", () => {
    expect(decide({ action: "config_assets.write" })).toEqual(noGrant);
    expect(
      decide({ holder: holder({ roles: ["user", "admin"] }), action: "config_assets.write" })
    ).toEqual({ allowed: true, source: "role" });
    expect(
      decide({ grants: legacyRows(["config_assets.write"]), action: "config_assets.write" })
    ).toEqual(allowedByGrant);

    const narrow = ["agent.write", "agent.delete", "skill.write", "skill.delete"].map((action) =>
      grant({ action, ...scopes.workspace })
    );
    expect(decide({ grants: narrow, action: "config_assets.write" })).toEqual(noGrant);
  });

  it("answers a legacy key only when every action behind it is allowed", () => {
    const some = [grant({ action: "agent.write" }), grant({ action: "agent.delete" })];
    expect(decide({ grants: some, action: "config_assets.write" })).toEqual(noGrant);
    const all = [...some, grant({ action: "skill.write" }), grant({ action: "skill.delete" })];
    expect(decide({ grants: all, action: "config_assets.write" })).toEqual(allowedByGrant);
    expect(
      decide({
        grants: [...all, grant({ action: "skill.delete", effect: "deny" })],
        action: "config_assets.write"
      })
    ).toEqual(denied);
  });

  it("answers a reference from the holder's own list alone", () => {
    const withRef = holder({ permissionRefs: ["demo-tools"] });
    expect(decide({ holder: withRef, action: "ref:demo-tools" })).toEqual({
      allowed: true,
      source: "legacy_ref"
    });
    expect(decide({ holder: withRef, action: "ref:other-tools" })).toEqual(noGrant);
    expect(decide({ holder: withRef, action: "ref:" })).toEqual(noGrant);
    expect(decide({ holder: withRef, action: "demo-tools" })).toEqual({
      allowed: false,
      reason: "unknown_action"
    });

    const superadmin = holder({ roles: ["user", "admin", "superadmin"] });
    expect(decide({ holder: superadmin, action: "ref:demo-tools" })).toEqual(noGrant);
    expect(
      decide({ grants: [grant({ action: "ref:demo-tools" })], action: "ref:demo-tools" })
    ).toEqual(noGrant);
  });

  it("does not let a reference named like an action grant that action", () => {
    const tricky = holder({ permissionRefs: ["agent.write", "users.manage"] });
    expect(decide({ holder: tricky, action: "agent.write" })).toEqual(noGrant);
    expect(decide({ holder: tricky, action: "users.manage" })).toEqual(noGrant);
    expect(decide({ holder: tricky, action: "ref:agent.write" })).toEqual({
      allowed: true,
      source: "legacy_ref"
    });
  });

  it("refuses an action nobody registered, also for a superadmin", () => {
    const superadmin = holder({ roles: ["user", "admin", "superadmin"] });
    for (const action of ["unregistered.action", "", "*", "agent.*", "AGENT.WRITE"]) {
      expect(decide({ holder: superadmin, action })).toEqual({
        allowed: false,
        reason: "unknown_action"
      });
    }
  });

  it("writes no row for an entry of a legacy list that names no key", () => {
    expect(legacyGrantRows(["agent.write", "!agent.write", "nonsense", "!"])).toEqual([]);
    // What is left is the `user` role's one default: adding one's own MCP server (PMCP).
    expect(listAccessEntries(holder(), persisted()).map((entry) => entry.action)).toEqual([
      "connection.add_own"
    ]);
  });
});

describe("access evaluator: an inactive holder", () => {
  it("holds nothing from any source", () => {
    const superadmin = holder({
      roles: ["user", "admin", "superadmin"],
      permissionRefs: ["demo-tools"]
    });
    const grants = [grant(), ...legacyRows(["config_assets.release"])];
    for (const action of [...ACTIONS, ...PERMISSIONS, "ref:demo-tools", "unregistered.action"]) {
      expect(decide({ holder: superadmin, grants, action, holderActive: false })).toEqual({
        allowed: false,
        reason: "holder_inactive"
      });
    }
    expect(decide({ holder: superadmin, grants, holderActive: true })).toEqual({
      allowed: true,
      source: "role"
    });
  });
});

describe("access evaluator: role defaults", () => {
  it("gives a plain user only the add of their own MCP server, an admin no release, no API access, no built-in role edits, no user deletion, no job retry and no System pages, a superadmin all but release, and no role a project", () => {
    const allowedFor = (roles: string[]) =>
      ACTIONS.filter((action) => decide({ holder: holder({ roles }), action }).allowed);

    expect(allowedFor(["user"])).toEqual(["connection.add_own"]);
    expect(allowedFor(["user", "admin"])).toEqual(
      ACTIONS.filter(
        (action) =>
          action !== "assets.release" &&
          action !== "api_access.manage" &&
          action !== "agent_models.manage" &&
          action !== "roles.edit_built_in" &&
          action !== "users.delete" &&
          action !== "jobs.retry" &&
          action !== "system.view" &&
          !action.startsWith("project.")
      )
    );
    // A project is reached through membership alone (PRJ-1): no instance role carries it.
    expect(allowedFor(["user", "admin", "superadmin"])).toEqual(
      ACTIONS.filter((action) => action !== "assets.release" && !action.startsWith("project."))
    );
    expect(allowedFor(["owner"])).toEqual([]);
  });
});

describe("actor access", () => {
  it("throws the action and the reason, and nothing else, when a right is missing", () => {
    const access = createActorAccess(
      holder(),
      persisted([grant(scopes.workspace), grant({ action: "skill.write", effect: "deny" })])
    );

    expect(() => access.require("agent.write", { workspaceId: "workspace-1" })).not.toThrow();
    for (const [action, reason] of [
      ["agent.write", "no_grant"],
      ["skill.write", "denied"],
      ["unregistered.action", "unknown_action"]
    ] as const) {
      let thrown: unknown;
      try {
        access.require(action, { workspaceId: "workspace-2" });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(AppError);
      expect(thrown).toMatchObject({
        code: "FORBIDDEN",
        statusCode: 403,
        message: `Missing the right '${action}'`,
        details: { action, reason }
      });
    }
  });

  it("lists the legacy keys a holder holds in full", () => {
    const access = createActorAccess(
      holder({ roles: ["user", "admin"] }),
      persisted([
        ...legacyRows(["!usage.view", "config_assets.release"]),
        grant({ action: "audit.view", effect: "deny" })
      ])
    );
    expect(allowedLegacyPermissions(access)).toEqual([
      "agent_skills.approve",
      "config_assets.read",
      "config_assets.write",
      "config_assets.release",
      "users.manage"
    ]);
  });
});

describe("resource use through workspace availability (AVAIL-1)", () => {
  it.each(["knowledge_base", "connection"] as const)(
    "inherits only %s.use and retains explicit denies and key bounds",
    (kind) => {
      const resource = { kind, name: "handbook", assetId: "asset-available" };
      const state: PersistedAccess = {
        holderActive: true,
        grants: [],
        memberWorkspaceIds: ["nordlicht"],
        availableAssets: [{ kind, assetId: resource.assetId }]
      };
      const access = createActorAccess(holder(), state);
      expect(access.authorize(`${kind}.use`, resource)).toEqual({
        allowed: true,
        source: "membership"
      });
      for (const verb of ["read", "write", "delete"])
        expect(access.authorize(`${kind}.${verb}`, resource)).toEqual(noGrant);
      expect(access.authorize(`${kind}.use`, { ...resource, assetId: "elsewhere" })).toEqual(
        noGrant
      );
      expect(
        createActorAccess(holder(), { ...state, availableAssets: [] }).authorize(
          `${kind}.use`,
          resource
        )
      ).toEqual(noGrant);
      const deniedAccess = createActorAccess(holder(), {
        ...state,
        grants: [
          grant({
            action: `${kind}.use`,
            effect: "deny",
            scopeKind: "asset",
            scopeId: resource.assetId
          })
        ]
      });
      expect(deniedAccess.authorize(`${kind}.use`, resource)).toEqual(denied);
      expect(
        createActorAccess(holder(), state, ["agent.read"]).authorize(`${kind}.use`, resource)
      ).toEqual({ allowed: false, reason: "outside_key_scope" });
    }
  );
});

describe("workspace bundles (WS-BUILD-1)", () => {
  const inWorkspace: AccessResource = { kind: "agent", assetId: "asset-1", workspaceId: "kai" };
  const builder = grant({ action: "builder", scopeKind: "workspace", scopeId: "kai" });
  const publisher = grant({ action: "publisher", scopeKind: "workspace", scopeId: "kai" });

  it("lets Builder read and write every kind its workspace owns, and nothing elsewhere", () => {
    for (const kind of WORKSPACE_OWNED_RIGHT_KINDS) {
      for (const verb of ["read", "write"]) {
        const action = `${kind}.${verb}`;
        expect(decide({ grants: [builder], action, resource: inWorkspace })).toEqual(
          allowedByGrant
        );
        expect(
          decide({ grants: [builder], action, resource: { ...inWorkspace, workspaceId: "other" } })
        ).toEqual(noGrant);
        expect(decide({ grants: [builder], action, resource: instanceResource })).toEqual(noGrant);
      }
    }
  });

  it("gives Builder no delete, no publish, no approve and no use", () => {
    for (const action of ["agent.delete", "agent.publish", "skill.approve", "app.use"]) {
      expect(decide({ grants: [builder], action, resource: inWorkspace })).toEqual(noGrant);
    }
  });

  it("lets Publisher publish what its workspace owns, never a guardrail or a Workflow", () => {
    for (const action of ["agent.publish", "app.publish", "data_store.publish"]) {
      expect(decide({ grants: [publisher], action, resource: inWorkspace })).toEqual(
        allowedByGrant
      );
    }
    for (const action of ["guardrail.publish", "workflow.publish", "agent.write", "app.delete"]) {
      expect(decide({ grants: [publisher], action, resource: inWorkspace })).toEqual(noGrant);
    }
  });

  it("lets Publisher delete its workspace's skills and nothing else (SKILL-DEL-1)", () => {
    const skill: AccessResource = { kind: "skill", assetId: "skill-1", workspaceId: "kai" };
    expect(decide({ grants: [publisher], action: "skill.delete", resource: skill })).toEqual(
      allowedByGrant
    );
    expect(
      decide({
        grants: [publisher],
        action: "skill.delete",
        resource: { ...skill, workspaceId: "other" }
      })
    ).toEqual(noGrant);
    expect(decide({ grants: [builder], action: "skill.delete", resource: skill })).toEqual(noGrant);
    for (const kind of WORKSPACE_OWNED_RIGHT_KINDS.filter((owned) => owned !== "skill")) {
      const action = `${kind}.delete`;
      expect(decide({ grants: [publisher], action, resource: inWorkspace }), action).toEqual(
        noGrant
      );
    }
  });

  it("reaches a kind a later release lets a workspace own without a new row (check 35)", () => {
    // No workspace owns a Workflow yet; once one does, its asset carries the workspace.
    const workflow: AccessResource = { kind: "workflow", assetId: "wf-1", workspaceId: "kai" };
    expect(decide({ grants: [builder], action: "workflow.write", resource: workflow })).toEqual(
      allowedByGrant
    );
  });

  it("carries nothing from a bundle row outside a workspace", () => {
    const outside: Partial<PermissionGrant>[] = [scopes.instance, scopes.asset];
    for (const scope of outside) {
      const row = grant({ action: "builder", ...scope });
      expect(decide({ grants: [row], resource: inWorkspace })).toEqual(noGrant);
    }
  });

  it("lets a deny on one agent refuse a Builder there and nowhere else (check 34)", () => {
    const grants = [
      builder,
      grant({ action: "agent.write", effect: "deny", scopeKind: "asset", scopeId: "asset-1" })
    ];
    expect(decide({ grants, resource: inWorkspace })).toEqual(denied);
    expect(decide({ grants, resource: { ...inWorkspace, assetId: "asset-2" } })).toEqual(
      allowedByGrant
    );
  });

  it("carries no right on a Connection, which no workspace owns (PMCP-1, check 82)", () => {
    const connectionIn: AccessResource = { kind: "connection", workspaceId: "kai" };
    // No role: the `user` role's `connection.add_own` (PMCP-2) is the role's, not the bundle's.
    const access = createActorAccess(holder({ roles: [] }), persisted([builder, publisher]));
    for (const action of ACTIONS.filter((name) => name.startsWith("connection."))) {
      for (const resource of [connectionIn, { workspaceId: "kai" }]) {
        expect(access.authorize(action, resource), action).toEqual(noGrant);
      }
      expect(access.holdsGrantAt(action, ["workspace"]), action).toBe(false);
    }
    // What the workspace owns is unchanged: Builder still writes its agents, skills, Apps and
    // Workflows, and Publisher still publishes them.
    for (const kind of ["agent", "skill", "app", "workflow"]) {
      const resource: AccessResource = { kind, assetId: `${kind}-1`, workspaceId: "kai" };
      for (const verb of ["read", "write"]) {
        expect(access.authorize(`${kind}.${verb}`, resource), kind).toEqual(allowedByGrant);
        expect(access.holdsGrantAt(`${kind}.${verb}`, ["workspace"]), kind).toBe(true);
      }
    }
    for (const action of ["agent.publish", "skill.publish", "app.publish"]) {
      expect(access.authorize(action, { workspaceId: "kai" }), action).toEqual(allowedByGrant);
    }
    // A denied Builder is no denial of a Connection right, which the bundle never carried.
    const refused = createActorAccess(holder(), persisted([{ ...builder, effect: "deny" }]));
    expect(refused.denials("connection.write")).toEqual([]);
    expect(refused.denials("agent.write")).toEqual([
      expect.objectContaining({ action: "builder", scopeId: "kai" })
    ]);
  });

  it("answers held rows and denials through the bundle", () => {
    const access = createActorAccess(holder(), persisted([builder]));
    expect(access.holdsGrantAt("agent.write", ["workspace"])).toBe(true);
    expect(access.holdsGrantAt("agent.delete", ["workspace"])).toBe(false);
    const refused = createActorAccess(holder(), persisted([{ ...builder, effect: "deny" }]));
    expect(refused.denials("skill.write")).toEqual([
      expect.objectContaining({ action: "builder", scopeId: "kai" })
    ]);
    expect(refused.authorize("skill.write", inWorkspace)).toEqual(denied);
  });
});
