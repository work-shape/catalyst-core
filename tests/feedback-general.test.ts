import { afterEach, describe, expect, it } from "vitest";
import {
  asAgentRunId,
  asClientInstanceId,
  type CentralPolicySetting
} from "@work-shape/catalyst-core";
import { agent, setupAccessInstance, type AccessInstance } from "./support/access-instance";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { createTestConfig } from "./support/fixtures";
import { createToolCallingModel, TOOL_CALLING_MODEL_PROVIDER } from "./support/held-model";
import { createTestInstance, getTestConfig } from "./support/test-instance";
import { injectStartConversationRun } from "./support/chat-server-run-harness";
import { required, waitUntil } from "./support/assertions";

let access: AccessInstance | undefined;
afterEach(async () => {
  await access?.instance.close();
  access = undefined;
});

const input = { text: "Please make the search easier to find.", screen: "Inbox", path: "/inbox" };

describe("general feedback", () => {
  it("refuses the operation when its module is off", async () => {
    access = await setupAccessInstance();
    const response = await access.call(access.kai.id, "feedback.send_general", { payload: input });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { details: { reason: "module_off" } } });
  });

  it("stores the origin without an asset and reaches instance reviewers only", async () => {
    access = await setupAccessInstance({ modules: { feedback: { enabled: true } } });
    const at = access;
    const workspaceId = await at.sharedWorkspace("Team");
    await applyAtCurrentRevisions(at.stores.configAssets, {
      clientInstanceId: asClientInstanceId("demo-local"),
      mutations: [
        {
          type: "upsert",
          kind: "agent",
          name: "team-agent",
          config: agent("team-agent"),
          scope: { kind: "workspace", workspaceId }
        }
      ]
    });
    await at.grant(at.lena.id, "feedback.review", { workspaceId });
    // An instance reviewer still sees general feedback when an unrelated asset is denied.
    await at.grant(at.admin.id, "feedback.review", { workspaceId }, "deny");
    const response = await at.expectOk(at.kai.id, "feedback.send_general", { payload: input });
    const { id } = response.json<{ id: string }>();
    const stored = await at.stores.feedback.getFeedback({
      clientInstanceId: asClientInstanceId("demo-local"),
      id
    });
    expect(stored).toMatchObject({
      subjectKind: "general",
      from: { screen: "Inbox", path: "/inbox" },
      text: input.text
    });
    expect(stored).not.toHaveProperty("asset");
    const reviewed = await at.expectOk(at.admin.id, "feedback.list", {});
    expect(reviewed.json()).toMatchObject({
      items: [{ id, from: { screen: "Inbox", path: "/inbox" } }]
    });
    const list = await at.expectOk(at.admin.id, "approval_requests.list", {
      query: { status: "pending" }
    });
    const item = required(
      list
        .json<{ items: { id: string; kind: string; preview?: unknown }[] }>()
        .items.find((item) => item.kind === "feedback_review")
    );
    expect(item.preview).toMatchObject({
      subjectKind: "general",
      text: input.text,
      from: { screen: "Inbox", path: "/inbox" },
      author: { displayLabel: "Kai" }
    });
    expect(item.preview).not.toHaveProperty("about");
    const narrower = await at.expectOk(at.lena.id, "approval_requests.list", {
      query: { status: "pending" }
    });
    expect(
      narrower
        .json<{ items: { kind: string }[] }>()
        .items.filter((item) => item.kind === "feedback_review")
    ).toEqual([]);
    expect(
      (await at.call(at.lena.id, "feedback.get", { params: { feedbackId: id } })).statusCode
    ).toBe(404);
    expect(
      (await at.call(at.lena.id, "approval_requests.get", { params: { requestId: item.id } }))
        .statusCode
    ).toBe(404);
    const audit = await at.stores.audit.listAuditEvents({
      clientInstanceId: asClientInstanceId("demo-local"),
      type: "feedback.received"
    });
    expect(audit).toMatchObject([{ subject: id, metadata: { subjectKind: "general" } }]);
    expect(JSON.stringify(audit)).not.toContain(input.text);
    const invalid = await at.call(at.kai.id, "feedback.send_general", {
      payload: { ...input, path: "/inbox?private=value" }
    });
    expect(invalid.statusCode).toBe(422);
    expect(
      (await at.call(at.kai.id, "feedback.send_general", { payload: { text: input.text } }))
        .statusCode
    ).toBe(422);
  });
});

it("offers the tool to an agent with no listed tools, records its provenance and honors central confirmation", async () => {
  const model = createToolCallingModel();
  const config = createTestConfig({ toolNames: [], tools: [] });
  config.modules.feedback = { enabled: true };
  config.infrastructure.models = {
    local: { provider: TOOL_CALLING_MODEL_PROVIDER, model: "local" }
  };
  let policies: readonly CentralPolicySetting[] = [];
  const app = await createTestInstance({
    config,
    tools: [],
    capabilities: [model.capability],
    operations: { centralPolicySettings: () => policies }
  });
  try {
    const clientInstanceId = asClientInstanceId(getTestConfig(app).clientInstance.id);
    const created = await app.call("conversations.create", {
      payload: { title: "A service suggestion" }
    });
    const conversation = created.json<{ id: string; collaborationWorkspaceId: string }>();
    const start = () =>
      injectStartConversationRun(
        app,
        conversation.id,
        `/tool feedback.send_general ${JSON.stringify({ text: input.text })}`
      );
    const first = await start();
    await waitUntil(
      async () =>
        (
          await app.stores.agentRuns.getAgentRun({
            clientInstanceId,
            runId: asAgentRunId(first.run.id)
          })
        )?.status === "completed",
      "feedback tool completes"
    );
    const records = await app.stores.feedback.listFeedback({ clientInstanceId });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      subjectKind: "general",
      conversationId: conversation.id,
      agentRunId: first.run.id,
      sentByAgent: { name: "test_agent", conversationTitle: "A service suggestion" },
      from: { path: `/w/${conversation.collaborationWorkspaceId}/c/${conversation.id}` }
    });
    expect(records[0]).not.toHaveProperty("asset");
    const own = await app.call("feedback.list_own", {
      params: { conversationId: conversation.id }
    });
    expect(own.json()).toMatchObject({ items: [] });
    const runs = await app.stores.operationRuns.list({ clientInstanceId });
    expect(runs.filter((run) => run.operation === "feedback.send_general")).toMatchObject([
      {
        status: "done",
        origin: { kind: "agent", conversationId: conversation.id, agentRunId: first.run.id }
      }
    ]);
    policies = [{ operation: "feedback.send_general", value: "confirm" }];
    const second = await start();
    await waitUntil(
      async () =>
        (await app.stores.operationRuns.list({ clientInstanceId })).some(
          (run) =>
            run.operation === "feedback.send_general" &&
            run.origin.kind === "agent" &&
            run.origin.agentRunId === second.run.id &&
            run.status === "pending_confirmation"
        ),
      "central policy holds feedback"
    );
    expect(await app.stores.feedback.listFeedback({ clientInstanceId })).toHaveLength(1);
  } finally {
    await app.close();
  }
});
