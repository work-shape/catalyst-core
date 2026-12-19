import { describe, expect, it } from "vitest";
import {
  asClientInstanceId,
  asUserId,
  createActorAccess,
  type AccessHolder,
  type ApprovalFurtherRight,
  type PermissionGrant
} from "@work-shape/catalyst-core";
import { furtherRightDecision } from "@work-shape/catalyst-server";

// A further right a held request asks of who decides it (`furtherRightDecision`). Only
// `data_store.publish`, asked beside an `*.approve` right, is read as the deciding right is:
// an instance-wide allow counts inside another person's Personal Workspace for deciding.
// Every other pairing reads the right as every call does, so it stays sealed there.

const clientInstanceId = asClientInstanceId("further-right-test");
const admin: AccessHolder = {
  kind: "user",
  id: "admin",
  clientInstanceId,
  roles: ["user"],
  permissionRefs: []
};
const row = (action: string, effect: "allow" | "deny" = "allow"): PermissionGrant => ({
  id: `${action}-${effect}`,
  clientInstanceId,
  holderKind: "user",
  holderId: "admin",
  action,
  effect,
  scopeKind: "instance",
  grantedBy: asUserId("root"),
  createdAt: "2026-12-19T00:00:00.000Z"
});
/** The admin's instance rights reach the Shared Workspace `team`, not Kai's or Lena's home. */
const accessOf = (grants: PermissionGrant[]) =>
  createActorAccess(admin, { holderActive: true, grants, instanceReachWorkspaceIds: ["team"] });

const store = (workspaceId: string): ApprovalFurtherRight => ({
  permission: "data_store.publish",
  resource: { kind: "data_store", name: "notes", assetId: "store-1", workspaceId }
});
const source = (workspaceId: string): ApprovalFurtherRight => ({
  permission: "connection.write",
  resource: { kind: "connection", name: "mail", assetId: "conn-1", workspaceId }
});

describe("a held request's further right", () => {
  it("counts an instance-wide data_store.publish in a Personal Workspace beside an approve right", () => {
    const access = accessOf([row("data_store.publish")]);
    expect(furtherRightDecision("app.approve", store("kai-home"), access)).toMatchObject({
      allowed: true
    });
    expect(furtherRightDecision("app.approve", store("team"), access)).toMatchObject({
      allowed: true
    });
  });

  it("keeps a deny refusing, and gives nothing to who holds nothing", () => {
    expect(
      furtherRightDecision(
        "app.approve",
        store("kai-home"),
        accessOf([row("data_store.publish"), row("data_store.publish", "deny")])
      )
    ).toEqual({ allowed: false, reason: "denied" });
    expect(furtherRightDecision("app.approve", store("kai-home"), accessOf([]))).toEqual({
      allowed: false,
      reason: "no_grant"
    });
  });

  it("stays sealed beside a deciding right that is itself sealed there, such as a move's write", () => {
    expect(
      furtherRightDecision("app.write", store("kai-home"), accessOf([row("data_store.publish")]))
    ).toEqual({ allowed: false, reason: "no_grant" });
  });

  it("stays sealed for a source a held call hands data on from, which only its owner confirms", () => {
    const access = accessOf([row("connection.write")]);
    expect(furtherRightDecision("operations.approve", source("lena-home"), access)).toEqual({
      allowed: false,
      reason: "no_grant"
    });
    expect(furtherRightDecision("operations.approve", source("team"), access)).toMatchObject({
      allowed: true
    });
  });
});
