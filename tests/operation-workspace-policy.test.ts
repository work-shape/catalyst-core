import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  asCollaborationWorkspaceId,
  operationCallFromToolRequest,
  type CentralPolicySetting,
  type CollaborationWorkspaceId,
  type OperationCall,
  type OperationDefinition
} from "@work-shape/catalyst-core";
import { createAuditingEventEmitter, GuardrailRunner } from "@work-shape/catalyst-server";
import { executeApprovedOperation, runOperation } from "@work-shape/catalyst-tool-execution";
import { context, createCallPath, toolRequest } from "./support/data-tools-fixture";

const caller = asCollaborationWorkspaceId("caller");
const owner = asCollaborationWorkspaceId("owner");
const operation = "records.save";
const agent = operationCallFromToolRequest({
  request: toolRequest(operation, "assistant"),
  actor: context.user,
  operation,
  effect: "changing",
  correlationId: context.correlationId,
  workspaceId: caller
});
const app: OperationCall = {
  ...agent,
  origin: { kind: "app", appRevisionId: "rev", actionName: "save", pageSessionId: "page" },
  idempotencyKey: "save"
};

function fixture(
  workspaceId: CollaborationWorkspaceId | undefined,
  settings: CentralPolicySetting[]
) {
  const request = vi.fn(async () => ({ approvalRequestId: "request" }));
  const { deps } = createCallPath({
    agentToolNames: { assistant: [operation] },
    approvals: { request }
  });
  const execute = vi.fn(async () => ({}));
  const definition: OperationDefinition = {
    name: operation,
    effect: "changing",
    defaultPolicy: "approval",
    action: null,
    authorize: () => ({ allowed: true }),
    scope: null,
    auth: "user",
    inputSchema: z.unknown(),
    outputSchema: z.unknown(),
    resource: () => ({ kind: "record", id: "one", workspaceId }),
    timeoutMs: 1000,
    execute
  };
  deps.registry.register(definition);
  deps.policy.centralSettings = vi.fn(() => settings);
  return { deps, definition, request, execute };
}

describe("workspace policy on an operation", () => {
  it.each([
    ["agent", "approval", "deny", "denied"],
    ["app", "allow", "approval", "pending_approval"],
    ["app", "deny", "approval", "denied"],
    ["agent", "approval", "allow", "pending_approval"]
  ] as const)("%s call with caller %s and owner %s ends %s", async (origin, a, b, status) => {
    const { deps, request, execute } = fixture(owner, [
      { operation, workspaceId: caller, value: a },
      { operation, workspaceId: owner, assetKind: "record", value: b }
    ]);
    const { result, run } = await runOperation(origin === "agent" ? agent : app, deps);
    expect(result.status).toBe(status);
    expect(run).toMatchObject({ workspaceId: caller, status });
    expect(execute).not.toHaveBeenCalled();
    if (status === "pending_approval") {
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({
          call: expect.objectContaining({ workspaceId: caller }),
          resource: expect.objectContaining({ workspaceId: owner }),
          policySource: "central_setting"
        })
      );
    } else expect(request).not.toHaveBeenCalled();
  });

  it("keeps the direct policy when a module page supplies a workspace, including on recheck", async () => {
    const { deps, definition, execute } = fixture(undefined, [
      { operation, workspaceId: caller, value: "allow" }
    ]);
    const direct: OperationCall = { ...agent, workspaceId: undefined, origin: { kind: "user" } };
    expect((await runOperation(direct, deps)).result.status).toBe("pending_approval");
    const { run } = await runOperation(direct, deps, { fallbackWorkspaceId: caller });
    expect(run).toMatchObject({ status: "pending_approval", workspaceId: caller });
    definition.defaultPolicy = "deny";
    const end = await executeApprovedOperation(
      { runId: run.id, call: { ...direct, workspaceId: run.workspaceId }, workspaceFallback: true },
      { id: "approver", label: "Approver", at: new Date().toISOString() },
      deps
    );
    expect(end).toMatchObject({ execution: "refused", error: { code: "POLICY_DENIED" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it("uses the single workspace's allow once even with a stricter default", async () => {
    const { deps, execute } = fixture(caller, [{ operation, workspaceId: caller, value: "allow" }]);
    expect((await runOperation(agent, deps)).result.status).toBe("done");
    expect(deps.policy.centralSettings).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
  });

  it("checks both workspaces and the instance once each at the same event", async () => {
    const { deps } = fixture(owner, [{ operation, value: "allow" }]);
    const rule = {
      on: "operation.before_call",
      check: { kind: "pattern", pattern: "hello" },
      outcome: "block"
    } as const;
    const recordHits = vi.fn(async () => {});
    deps.events = createAuditingEventEmitter(
      deps.audit,
      new GuardrailRunner({
        clientInstanceId: deps.clientInstanceId,
        hits: { recordHits },
        models: { complete: vi.fn() },
        guardrails: {
          instance: rule,
          caller: { ...rule, filter: { workspace: caller } },
          other: { ...rule, filter: { workspace: "other" } }
        },
        assets: {
          listPublishedConfigAssets: async ({ clientInstanceId, kind }) => [
            {
              clientInstanceId,
              kind,
              id: "rule",
              name: "owner",
              scope: { kind: "workspace", workspaceId: owner },
              status: "active",
              activeRevisionId: "rev",
              revision: 1,
              publishedRevision: 1,
              config: null,
              publishedConfig: { name: "owner", displayName: "Owner", ...rule },
              createdAt: "2026-01-01",
              updatedAt: "2026-01-01"
            }
          ]
        }
      })
    );
    await runOperation(app, deps);
    expect(recordHits).toHaveBeenCalledOnce();
    expect(recordHits).toHaveBeenCalledWith(
      expect.objectContaining({
        hits: ["instance", "caller", "owner"].map((guardrailName) =>
          expect.objectContaining({ guardrailName })
        )
      })
    );
  });
});
