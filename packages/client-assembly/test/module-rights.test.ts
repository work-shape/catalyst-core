import { expect, it } from "vitest";
import { z } from "zod";
import {
  MODULE_USE,
  allowsModuleRight,
  asClientInstanceId,
  asCollaborationWorkspaceId,
  asUserId,
  createAuthorizer,
  createModuleRegistry,
  createOperationRegistry,
  defineModule,
  holdsWorkflowApprovalRight,
  moduleRightCatalog,
  moduleRightId,
  ownModuleName,
  requireModuleRule,
  type AuthenticatedUser,
  type OperationRegistration,
  type PersistedAccess,
  type WorkflowManifest
} from "@work-shape/catalyst-core";
import { workflowModuleIssues } from "../src/workflow-module-operations";

const moduleName = ownModuleName("orders");
const workspaceId = asCollaborationWorkspaceId("team");
const op = {
  module: moduleName,
  name: "orders.get",
  title: "Get",
  description: "Read one order",
  auth: "principal",
  scope: null,
  effect: "reading",
  workflowStep: true,
  right: "read",
  inputSchema: z.object({}),
  outputSchema: z.string(),
  timeoutMs: 1000,
  moduleCall: { scope: "workspace", workspaceOf: () => workspaceId },
  resource: () => undefined,
  execute: async () => "ok"
} as const satisfies OperationRegistration;
const owner = defineModule({
  name: moduleName,
  rights: { read: "Read orders" },
  operations: [op.name]
});
const registered = createModuleRegistry([owner]);
const modules = registered.snapshot({ orders: { enabled: true } });
const off = registered.snapshot({});
const clientInstanceId = asClientInstanceId("instance");
const actor: AuthenticatedUser = {
  id: "person",
  externalUserId: "person",
  displayLabel: "User",
  roles: ["superadmin"],
  permissionRefs: [],
  clientInstanceId,
  authSource: "test"
};
const persisted: PersistedAccess = {
  holderActive: true,
  grants: [],
  liveSharedWorkspaceIds: [workspaceId]
};
const resource = { assetId: moduleRightId(moduleName, "read", workspaceId), workspaceId };

it("checks each field at registration and derives visibility without callbacks", () => {
  const registry = createOperationRegistry(modules);
  expect(() => registry.register({ ...op, right: undefined })).toThrow(/orders.get.*right/);
  expect(() => registry.register({ ...op, right: "typo" })).toThrow(/typo/);
  expect(() => registry.register({ ...op, title: "" })).toThrow(/title/);
  expect(() =>
    registry.register({ ...op, action: null, authorize: () => ({ allowed: true }) })
  ).toThrow(/moduleCall.visible/);
  expect(() => requireModuleRule(owner, "orders/lookup")).toThrow(/lookup.*right/);
  expect(() => requireModuleRule(defineModule({ name: moduleName }), "orders/record")).toThrow(
    /rights/
  );
  registry.register(op);
  expect(moduleRightCatalog(modules)).toEqual([
    { module: moduleName, right: "read", name: "Read orders", scope: "workspace" }
  ]);
  expect(moduleRightCatalog(off)).toEqual([]);
});

it("delegates only registered rights while execution still requires real membership", async () => {
  const access = (snapshot = modules, state = persisted) =>
    createAuthorizer({ loadPersistedAccess: async () => state }, snapshot).forActor(actor);
  const admin = await access();
  expect(admin.isMember(workspaceId)).toBe(false);
  expect(admin.authorizeTransfer(MODULE_USE, resource).allowed).toBe(true);
  expect(
    admin.authorizeTransfer(MODULE_USE, { assetId: "module:orders:unknown:team" }).allowed
  ).toBe(false);
  expect((await access(off)).authorizeTransfer(MODULE_USE, resource).allowed).toBe(false);
  const memberRule = requireModuleRule(
    defineModule({ name: moduleName, rights: "members" }),
    "list"
  );
  expect(allowsModuleRight(memberRule, admin, actor, workspaceId)).toBe(false);
  const member = { ...persisted, memberWorkspaceIds: [workspaceId] };
  expect(allowsModuleRight(memberRule, await access(modules, member), actor, workspaceId)).toBe(
    true
  );
  expect((await access(modules, { ...member, holderActive: false })).isMember(workspaceId)).toBe(
    false
  );
  expect(
    (await access(modules, { ...member, liveMemberWorkspaceIds: [] })).isMember(workspaceId)
  ).toBe(false);
  const deny = await access(modules, {
    ...member,
    grants: [
      {
        id: "deny",
        clientInstanceId,
        action: MODULE_USE,
        effect: "deny",
        scopeKind: "asset",
        scopeId: resource.assetId,
        holderKind: "user",
        holderId: actor.id,
        grantedBy: asUserId(actor.id),
        createdAt: "2026-01-01T00:00:00Z"
      }
    ]
  });
  expect(deny.authorizeTransfer(MODULE_USE, resource)).toEqual({
    allowed: false,
    reason: "denied"
  });
});

it("keeps platform operations and tools ahead of a business prefix and reports removed functions", async () => {
  const snapshot = createModuleRegistry(
    [
      defineModule({ name: ownModuleName("mail"), rights: "members" }),
      defineModule({
        name: "documents",
        tools: ["mail.preview"],
        selfCheckedOperations: ["mail.open"]
      })
    ],
    { operations: ["mail.settings"], tools: ["mail.compose"] }
  ).snapshot({});
  const registry = createOperationRegistry(snapshot);
  registry.register({
    name: "mail.lookup",
    auth: "principal",
    action: "mail_sender.use",
    scope: null,
    effect: "reading",
    inputSchema: z.object({}),
    outputSchema: z.string(),
    resource: () => undefined,
    timeoutMs: 1000,
    execute: async () => "ok"
  });
  const manifest: WorkflowManifest = {
    id: "report",
    name: "Report",
    runAs: "worker",
    inputs: {},
    outputs: {},
    steps: ["send", "lookup", "preview", "open", "settings", "compose", "removed"].map((id) => ({
      id,
      type: "operation",
      name: id,
      operation: `mail.${id}`,
      input: {}
    }))
  };
  const issues = await workflowModuleIssues(manifest, {
    modules: snapshot,
    registry,
    actor,
    access: await createAuthorizer().forActor(actor),
    owner: async () => undefined,
    account: async () => undefined
  });
  expect(issues).toMatchObject([
    { code: "operation_not_callable", message: expect.stringContaining("mail.removed") }
  ]);
});

it("gives publish and the editor one anonymous refusal for a nested unavailable step", async () => {
  const manifest: WorkflowManifest = {
    id: "report",
    name: "Report",
    runAs: "worker",
    inputs: {},
    outputs: {},
    steps: [
      {
        type: "parallel",
        id: "both",
        name: "Both",
        branches: [
          {
            id: "first",
            name: "First",
            steps: [
              { type: "operation", id: "lookup", name: "Lookup", operation: op.name, input: {} }
            ]
          }
        ]
      }
    ]
  };
  const access = await createAuthorizer(
    { loadPersistedAccess: async () => ({ ...persisted, memberWorkspaceIds: [workspaceId] }) },
    modules
  ).forActor(actor);
  const registry = createOperationRegistry(modules);
  const options = {
    modules,
    registry,
    actor,
    access,
    owner: async () => ({ kind: "workspace" as const, workspaceId }),
    account: async () => access
  };
  const refusal = await workflowModuleIssues(manifest, options);
  expect(refusal).toMatchObject([
    {
      code: "operation_not_callable",
      path: "steps.lookup.operation",
      message: expect.stringMatching(/lookup.*orders.get/)
    }
  ]);
  for (const operation of [
    { ...op, auth: "user" as const },
    { ...op, workflowStep: undefined },
    { ...op, available: false }
  ]) {
    const invalid = createOperationRegistry(modules);
    invalid.register(operation);
    expect(await workflowModuleIssues(manifest, { ...options, registry: invalid })).toEqual(
      refusal
    );
  }
  registry.register(op);
  expect(await workflowModuleIssues(manifest, { ...options, modules: off })).toEqual(refusal);
  expect(
    await workflowModuleIssues(manifest, { ...options, account: async () => undefined })
  ).toEqual(refusal);
  expect(await workflowModuleIssues(manifest, options)).toEqual([]);
});

// EW-4: a workflow's approval addressed to a module's right goes to the members who hold it.
it("lets only members of the workspace decide an approval addressed to a module's right", async () => {
  const access = (state: PersistedAccess, roles = ["user"]) =>
    createAuthorizer({ loadPersistedAccess: async () => state }, modules).forActor({
      ...actor,
      roles
    });
  const asked = {
    right: "read",
    module: moduleName,
    kind: null,
    name: null,
    assetId: null,
    workspaceId
  };
  const member = { ...persisted, memberWorkspaceIds: [workspaceId] };
  const holding: PersistedAccess = {
    ...member,
    grants: [
      {
        id: "read",
        clientInstanceId,
        action: MODULE_USE,
        effect: "allow",
        scopeKind: "asset",
        scopeId: resource.assetId,
        holderKind: "user",
        holderId: actor.id,
        grantedBy: asUserId("admin"),
        createdAt: "2026-01-01T00:00:00Z"
      }
    ]
  };
  expect(holdsWorkflowApprovalRight(asked, await access(holding))).toBe(true);
  expect(holdsWorkflowApprovalRight(asked, await access(member))).toBe(false);
  // A superadmin who is no member, and a right of the same name in another workspace.
  expect(holdsWorkflowApprovalRight(asked, await access(persisted, ["superadmin"]))).toBe(false);
  expect(
    holdsWorkflowApprovalRight({ ...asked, workspaceId: "other" }, await access(holding))
  ).toBe(false);
});
