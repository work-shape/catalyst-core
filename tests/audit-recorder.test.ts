import { describe, expect, it } from "vitest";
import {
  EVENTS,
  bindAudit,
  isJsonObject,
  type AuditEventInput,
  type AuthenticatedUser,
  type ClientInstanceId,
  type JsonObject,
  type PlatformEventDefinition
} from "@work-shape/catalyst-core";

const clientInstanceId = "instance_audit" as ClientInstanceId;
const user: AuthenticatedUser = {
  id: "user_1",
  externalUserId: "ext_1",
  displayLabel: "Person One",
  roles: ["user"],
  permissionRefs: [],
  clientInstanceId,
  authSource: "test"
};

function capturing() {
  const rows: AuditEventInput[] = [];
  const write = async (row: AuditEventInput) => {
    rows.push(row);
    return { ...row, id: "audit_1" as never, createdAt: new Date().toISOString() };
  };
  return { rows, write };
}

describe("bound audit recorder", () => {
  it("writes the call's actor, correlation id and run on a successful row", async () => {
    const { rows, write } = capturing();
    const audit = bindAudit(write, {
      clientInstanceId,
      actor: user,
      correlationId: "corr_1",
      runId: "oprun_1"
    });
    await audit.record("user.identity_deleted", {
      subject: "user_2",
      payload: { authSource: "test" }
    });
    expect(rows).toEqual([
      {
        clientInstanceId,
        type: "user.identity_deleted",
        status: "success",
        actor: expect.objectContaining({ userId: "user_1", displayLabel: "Person One" }),
        subject: "user_2",
        correlationId: "corr_1",
        metadata: { authSource: "test", operationRunId: "oprun_1" }
      }
    ]);
  });

  it("refuses a payload its event's schema does not describe, before anything is written", async () => {
    const { rows, write } = capturing();
    const audit = bindAudit(write, { clientInstanceId, correlationId: "corr_1" });
    await expect(
      audit.record("asset.repository_adopted", {
        payload: { assetId: "asset_1", revisions: 2, commits: -1, title: "Secret plan" }
      })
    ).rejects.toThrow(
      "The payload of the audit event 'asset.repository_adopted' breaks its schema: payload.title is not declared; payload.commits is below 0"
    );
    expect(rows).toEqual([]);
  });

  it("knows every keyword the registered payload schemas use", () => {
    const checked = [
      "type",
      "enum",
      "const",
      "minimum",
      "maxItems",
      "items",
      "required",
      "properties",
      "additionalProperties"
    ];
    const used = new Set<string>();
    const visit = (schema: JsonObject) => {
      for (const [keyword, rule] of Object.entries(schema)) {
        used.add(keyword);
        if (keyword === "items" && isJsonObject(rule)) visit(rule);
        if (keyword === "properties" && isJsonObject(rule))
          for (const field of Object.values(rule)) if (isJsonObject(field)) visit(field);
      }
    };
    const definitions: PlatformEventDefinition[] = Object.values(EVENTS);
    for (const { payload } of definitions) if (payload) visit(payload);
    expect([...used].filter((keyword) => !checked.includes(keyword))).toEqual([]);
  });
});
