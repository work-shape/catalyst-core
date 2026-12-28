import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  asAgentRunId,
  asCollaborationWorkspaceId,
  createPlatformId,
  operationCallFromToolRequest,
  type CentralPolicySetting,
  type CollaborationWorkspaceId,
  type OperationCall,
  type OperationCallRuntime,
  type OperationDefinition
} from "@work-shape/catalyst-core";
import {
  createAuditingEventEmitter,
  GuardrailRunner,
  registerSubagentOperation
} from "@work-shape/catalyst-server";
import {
  createProposeSkillChangeTool,
  executeApprovedOperation,
  executeConfirmedOperation,
  registerToolOperations,
  runOperation
} from "@work-shape/catalyst-tool-execution";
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
  const { deps, runs } = createCallPath({
    agentToolNames: { assistant: [operation] },
    approvals: { request }
  });
  const execute = vi.fn(async () => ({}));
  const definition: OperationDefinition = {
    name: operation,
    effect: "changing",
    changeClass: "reversible",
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
  deps.policy.centralSettings = () => settings;
  return { deps, runs, definition, request, execute };
}

const set = (
  workspaceId: CollaborationWorkspaceId,
  value: CentralPolicySetting["value"]
): CentralPolicySetting => ({ operation, workspaceId, assetKind: "record", value });

/** The run's own worker makes the call, so it can wait for its person. */
const worker: OperationCallRuntime = {
  runFence: {
    runId: asAgentRunId("run_data_tools"),
    lease: { jobId: createPlatformId<"JobId">("job"), leaseToken: "lease" }
  },
  firstPartyRun: true
};

describe("workspace policy on an operation", () => {
  // The operation's default asks for an approval: an owner that set nothing never adds it.
  it.each([
    ["agent", "allow", undefined, "done"],
    ["app", "allow", undefined, "done"],
    ["agent", undefined, undefined, "pending_approval"],
    ["agent", "allow", "allow", "done"],
    ["agent", "approval", "allow", "pending_approval"],
    ["agent", undefined, "allow", "pending_approval"],
    ["agent", "deny", "allow", "denied"],
    ["agent", "allow", "confirm", "pending_confirmation"],
    ["agent", "allow", "deny", "denied"],
    ["app", "allow", "approval", "pending_approval"],
    ["app", "allow", "deny", "denied"]
  ] as const)("%s call with caller %s and owner %s ends %s", async (origin, a, b, status) => {
    const { deps, execute } = fixture(owner, [
      ...(a ? [set(caller, a)] : []),
      ...(b ? [set(owner, b)] : [])
    ]);
    const { result, run } = await runOperation(origin === "agent" ? agent : app, deps, worker);
    expect(result.status).toBe(status);
    expect(run).toMatchObject({ workspaceId: caller, status });
    expect(execute).toHaveBeenCalledTimes(status === "done" ? 1 : 0);
  });

  it("asks where the owner asks, also for a person who always allows the operation", async () => {
    const settings: CentralPolicySetting[] = [set(caller, "confirm")];
    const { deps } = fixture(owner, settings);
    deps.policy.personSetting = async () => "always_allow";
    expect((await runOperation(agent, deps, worker)).result.status).toBe("done");
    settings.push(set(owner, "confirm"));
    const { result } = await runOperation(agent, deps, worker);
    expect(result.status).toBe("pending_confirmation");
    expect(result).not.toHaveProperty("alwaysAllow");
  });

  it("holds a Workflow agent's granted call to what the owner set", async () => {
    const settings: CentralPolicySetting[] = [set(caller, "confirm")];
    const { deps } = fixture(owner, settings);
    deps.policy.withinGrant = async () => true;
    const step: OperationCallRuntime = { ...worker, workflowAgent: true };
    expect((await runOperation(agent, deps, step)).result.status).toBe("done");
    settings.push(set(owner, "confirm"));
    expect((await runOperation(agent, deps, step)).result.status).toBe("denied");
  });

  it.each([
    [undefined, { execution: "done" }],
    ["deny", { execution: "refused", error: { code: "POLICY_DENIED" } }]
  ] as const)(
    "asks a confirmed call again: an owner who then set %s ends it %o",
    async (raised, expected) => {
      const settings: CentralPolicySetting[] = [set(caller, "allow"), set(owner, "confirm")];
      const { deps, runs, execute } = fixture(owner, settings);
      const { run } = await runOperation(agent, deps, worker);
      expect(run.status).toBe("pending_confirmation");
      runs.runs[0] = {
        ...run,
        decision: { mode: "confirmed", by: context.user.id, at: new Date().toISOString() }
      };
      if (raised) settings.push(set(owner, raised));
      const end = await executeConfirmedOperation({ runId: run.id, call: agent }, deps, {
        runtime: { runFence: worker.runFence }
      });
      expect(end).toMatchObject(expected);
      expect(execute).toHaveBeenCalledTimes(raised ? 0 : 1);
    }
  );

  it("reads the stored owner of a resource its operation declares without one", async () => {
    const { deps } = fixture(undefined, [set(caller, "allow"), set(owner, "deny")]);
    deps.resolveResource = async (resource) => ({
      resource: resource && { ...resource, assetId: "one", workspaceId: owner }
    });
    expect((await runOperation(agent, deps)).result.status).toBe("denied");
  });

  it("holds a call to the owner of what it touches beside its resource, under either name", async () => {
    const settings: CentralPolicySetting[] = [set(caller, "allow")];
    const { deps, definition } = fixture(caller, settings);
    definition.touches = () => ({
      operation: "assets.put",
      resource: { kind: "workflow", id: "one", workspaceId: owner }
    });
    expect((await runOperation(agent, deps)).result.status).toBe("done");
    for (const name of [operation, "assets.put"]) {
      settings.splice(1, 1, { operation: name, workspaceId: owner, value: "deny" });
      expect((await runOperation(agent, deps)).result.status).toBe("denied");
    }
  });

  // The App's own floor asks the App's workspace, and a Page of a chat has none: what the
  // call's workspace set for the operation the action stands for is read from what it touches.
  it.each(["agent", "app"] as const)(
    "holds an %s call to what its own workspace set for the operation it stands for there",
    async (origin) => {
      const settings: CentralPolicySetting[] = [set(caller, "allow")];
      const { deps, definition } = fixture(undefined, settings);
      const touched = (workspaceId: CollaborationWorkspaceId) => () => ({
        operation: "assets.put",
        resource: { kind: "workflow", id: "one", workspaceId }
      });
      definition.touches = touched(caller);
      let calls = 0;
      const end = async () => {
        const call = { ...(origin === "agent" ? agent : app), idempotencyKey: `call-${++calls}` };
        return (await runOperation(call, deps, worker)).result.status;
      };
      expect(await end()).toBe("done");
      settings.push({ operation: "assets.put", workspaceId: caller, value: "approval" });
      expect(await end()).toBe("pending_approval");
      settings.splice(1, 1, { operation: "assets.*", workspaceId: caller, value: "deny" });
      expect(await end()).toBe("denied");
      // Another kind of asset, or what another workspace owns, is not meant.
      settings.splice(1, 1, {
        operation: "assets.put",
        workspaceId: caller,
        assetKind: "agent",
        value: "deny"
      });
      expect(await end()).toBe("done");
      settings.splice(1, 1, { operation: "assets.put", workspaceId: caller, value: "deny" });
      definition.touches = touched(owner);
      expect(await end()).toBe("done");
    }
  );

  it("lets a person always allow what their own workspace asks under the call's own name", async () => {
    const { deps, definition } = fixture(caller, [set(caller, "confirm")]);
    definition.touches = () => ({
      operation: "assets.put",
      resource: { kind: "record", id: "one", workspaceId: caller }
    });
    deps.policy.personSetting = async () => "always_allow";
    expect((await runOperation(agent, deps, worker)).result.status).toBe("done");
  });

  it("holds an agent that starts itself, or proposes a new skill, to the workspace that owns it", async () => {
    const { deps } = createCallPath({
      agentToolNames: { assistant: ["agents.run", "propose_skill_change"] }
    });
    deps.resolveResource = async (resource) => ({
      resource:
        resource?.kind === "agent" && resource.name === "assistant"
          ? { ...resource, assetId: "assistant", workspaceId: owner }
          : resource
    });
    // The owner refuses both before they run, so what carries them out is never asked.
    const refuse = (): never => {
      throw new Error("The call went past the policy");
    };
    const unused = {
      clientInstanceId: context.clientInstanceId,
      agentAvailable: refuse,
      get assetSource() {
        return refuse();
      },
      get config() {
        return refuse();
      },
      get creator() {
        return refuse();
      },
      get policy() {
        return refuse();
      },
      get stores() {
        return refuse();
      }
    };
    registerSubagentOperation(deps.registry, unused);
    registerToolOperations(deps.registry, [createProposeSkillChangeTool(unused)], {
      clientInstanceId: context.clientInstanceId
    });
    const skill = { title: "Guide", description: "A guide", content: "Guidance." };
    const calls = {
      "agents.run": { description: "Itself", task: "Research." },
      propose_skill_change: {
        skillName: "guide",
        summary: "New",
        operations: [{ type: "create_skill", name: "guide", ...skill }]
      }
    };
    for (const [name, input] of Object.entries(calls)) {
      deps.policy.centralSettings = () => [
        { operation: name, value: "allow" },
        { operation: name, workspaceId: owner, value: "deny" }
      ];
      const call = operationCallFromToolRequest({
        request: { ...toolRequest(name, "assistant"), input },
        actor: context.user,
        operation: name,
        effect: "changing",
        correlationId: context.correlationId,
        workspaceId: caller
      });
      const { result } = await runOperation(call, deps);
      expect(result, name).toMatchObject({ status: "denied", reason: { kind: "policy" } });
    }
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
    const { result } = await runOperation(app, deps);
    expect(result).toMatchObject({ status: "denied", reason: { kind: "guardrail" } });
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
