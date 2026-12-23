import { expect, it, vi } from "vitest";
import { z } from "zod";
import { defineCapability } from "@work-shape/catalyst-capability-sdk";
import {
  asAgentRunId,
  asClientInstanceId,
  asCollaborationWorkspaceId,
  asConversationId,
  asUserId,
  defineModule,
  ownModuleName,
  type CollaborationWorkspaceId,
  type OperationDefinition
} from "@work-shape/catalyst-core";
import { defineTool, toolSuccess } from "@work-shape/catalyst-tool-sdk";
import { required, waitUntil } from "./support/assertions";
import { drainRunEvents, injectStartConversationRun } from "./support/chat-server-run-harness";
import { createTestConfig } from "./support/fixtures";
import { createToolCallingModel, TOOL_CALLING_MODEL_PROVIDER } from "./support/held-model";
import { createTestInstance, type TestInstance } from "./support/test-instance";

const recordRef = { module: "documents", type: "order", id: "142" };
const record = { title: "Restricted title", text: "Restricted data", page: "/orders/142" };

function records(allowed: () => boolean) {
  return defineCapability({
    name: "stand-in",
    modules: [defineModule({ name: "documents" })],
    create: () => ({
      recordResolvers: [
        {
          module: recordRef.module,
          type: recordRef.type,
          resolve(id) {
            if (!allowed()) throw new Error(record.title);
            return id === recordRef.id ? record : undefined;
          }
        }
      ]
    })
  });
}

it("offers assigned module Operations in a record chat and resumes the same write", async () => {
  const ref = { ...recordRef, module: "orders" };
  const names = ["orders.read", "orders.save"];
  const model = createToolCallingModel();
  const config = createTestConfig({
    tools: names.map((name) => ({ name, enabled: true })),
    toolNames: names
  });
  config.modules = { orders: { enabled: true } };
  config.infrastructure.models = {
    local: { provider: TOOL_CALLING_MODEL_PROVIDER, model: "local" }
  };
  const clientInstanceId = asClientInstanceId(config.clientInstance.id);
  let owner: CollaborationWorkspaceId | undefined;
  const read = vi.fn(async () => ({ title: record.title }));
  const save = vi.fn(async () => ({ title: "Updated" }));
  const operation: OperationDefinition = {
    name: "orders.read",
    module: ref.module,
    title: "Read order",
    description: "Read an order by number.",
    auth: "user",
    action: null,
    authorize: (_, context) =>
      context.workspaceId === owner ? { allowed: true } : { allowed: false, reason: "no_grant" },
    scope: null,
    effect: "reading",
    inputSchema: z.object({ id: z.literal(ref.id) }),
    outputSchema: z.object({ title: z.string() }),
    resource: () => ({ kind: "order", id: ref.id }),
    moduleCall: { scope: "workspace", workspaceOf: () => owner, visible: () => true },
    agentTool: true,
    timeoutMs: 1000,
    execute: read
  };
  const orders = defineCapability({
    name: ref.module,
    modules: [
      defineModule({
        name: ownModuleName(ref.module),
        rights: "members",
        operations: names,
        tools: names
      })
    ],
    create: () => ({
      recordResolvers: [
        { module: ref.module, type: ref.type, workspaceOf: () => owner, resolve: () => record }
      ],
      operations: [
        operation,
        {
          ...operation,
          name: "orders.save",
          title: "Save order",
          description: "Save an order.",
          effect: "changing",
          execute: save
        }
      ]
    })
  });
  const app = await createTestInstance({
    config,
    env: {},
    tools: [],
    capabilities: [model.capability, orders]
  });
  try {
    const workspace = await app.call("workspaces.ensure_personal", {});
    expect(workspace.statusCode, workspace.body).toBe(200);
    owner = asCollaborationWorkspaceId(workspace.json<{ id: string }>().id);
    const created = await app.call("conversations.create", {
      payload: { recordRef: ref, collaborationWorkspaceId: owner }
    });
    expect(created.statusCode, created.body).toBe(200);
    const id = asConversationId(created.json<{ id: string }>().id);
    const message = names.map((name) => `/tool ${name} {"id":"142"}`).join("\n");
    const { run } = await injectStartConversationRun(app, id, message);
    const status = async () =>
      (
        await app.stores.agentRuns.getAgentRun({
          clientInstanceId,
          runId: asAgentRunId(run.id)
        })
      )?.status;
    await waitUntil(async () => (await status()) === "waiting_for_decision", "confirmation");
    const offered = model.requests.flatMap((request) => request.tools.map((tool) => tool.name));
    expect(offered).toEqual(expect.arrayContaining(names));
    expect(offered).not.toContain("operations.call_module");
    expect(read).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    const calls = async () =>
      (await app.stores.operationRuns.list({ clientInstanceId })).filter(
        (call) => call.origin.kind === "agent" && call.origin.agentRunId === run.id
      );
    const held = required((await calls()).find((call) => call.status === "pending_confirmation"));
    const decision = await app.call("operations.decide", {
      params: { runId: held.id },
      payload: { decision: "confirm" }
    });
    expect(decision.statusCode, decision.body).toBe(200);
    await waitUntil(async () => (await status()) === "completed", "confirmed write");
    expect(save).toHaveBeenCalledExactlyOnceWith(
      { id: ref.id },
      expect.objectContaining({ workspaceId: owner, runId: held.id })
    );
    expect(await calls()).toHaveLength(2);
  } finally {
    await app.close();
  }
});

it("denies the confirmed operation when the record is unavailable on resume", async () => {
  const execute = vi.fn(() => toolSuccess({}));
  const change = defineTool({
    name: "demo.change",
    effect: "changing",
    permission: { mode: "allow" },
    description: "Change an item.",
    inputSchema: z.object({}),
    execute
  });
  const config = createTestConfig({
    tools: [{ name: change.name, enabled: true }],
    toolNames: [change.name]
  });
  config.modules = { documents: { enabled: true } };
  config.infrastructure.models = {
    local: { provider: TOOL_CALLING_MODEL_PROVIDER, model: "local" }
  };
  const clientInstanceId = asClientInstanceId(config.clientInstance.id);
  let allowed = true;
  const app = await createTestInstance({
    config,
    env: {},
    tools: [change],
    capabilities: [createToolCallingModel().capability, records(() => allowed)],
    operations: {
      centralPolicySettings: () => [{ operation: change.name, value: "confirm" as const }]
    }
  });
  try {
    const created = await app.call("conversations.create", { payload: { recordRef } });
    expect(created.statusCode, created.body).toBe(200);
    const { id } = created.json<{ id: string }>();
    const { run } = await injectStartConversationRun(app, id, "/tool demo.change {}");
    const status = async () =>
      (
        await app.stores.agentRuns.getAgentRun({
          clientInstanceId,
          runId: asAgentRunId(run.id)
        })
      )?.status;
    await waitUntil(async () => (await status()) === "waiting_for_decision", "confirmation");
    const waiting = required(
      (await app.stores.operationRuns.list({ clientInstanceId })).find(
        (call) => call.origin.kind === "agent" && call.origin.agentRunId === run.id
      )
    );
    expect(waiting.status).toBe("pending_confirmation");
    allowed = false;
    const decision = await app.call("operations.decide", {
      params: { runId: waiting.id },
      payload: { decision: "confirm" }
    });
    expect(decision.statusCode, decision.body).toBe(200);
    await waitUntil(async () => (await status()) === "completed", "refused resume");
    expect(await app.stores.operationRuns.get({ clientInstanceId, id: waiting.id })).toMatchObject({
      status: "denied",
      decision: { mode: "confirmed" },
      error: { reason: "record_unavailable" }
    });
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

it("keeps a private pointer through subject changes, filters before paging and forgets it on deletion", async () => {
  const config = createTestConfig({
    developmentAuth: {
      enabled: true,
      defaultUserId: "owner",
      users: [
        {
          id: "owner",
          externalUserId: "owner",
          displayLabel: "Owner",
          roles: ["user", "admin", "superadmin"]
        },
        { id: "other", externalUserId: "other", displayLabel: "Other", roles: ["user"] }
      ]
    }
  });
  config.modules = { documents: { enabled: true } };
  const clientInstanceId = asClientInstanceId(config.clientInstance.id);
  let allowed = true;
  const app = await createTestInstance({
    config,
    env: {},
    tools: [],
    capabilities: [records(() => allowed)]
  });
  const ok = async (call: ReturnType<TestInstance["call"]>) => {
    const response = await call;
    expect(response.statusCode, response.body).toBe(200);
    return response;
  };
  try {
    const other = (await ok(app.call("me.get", {}, "other"))).json<{ id: string }>();
    const workspace = (
      await ok(app.call("workspaces.create", { payload: { name: "Team" } }))
    ).json<{ id: string }>();
    const collaborationWorkspaceId = asCollaborationWorkspaceId(workspace.id);
    await app.stores.workspaces.addMembership({
      clientInstanceId,
      collaborationWorkspaceId,
      userId: asUserId(other.id),
      role: "member"
    });
    const conversation = { collaborationWorkspaceId, recordRef };
    const payload = { conversation, idempotencyKey: "create", message: { text: "Hello" } };
    const started = (await ok(app.call("conversations.runs.create", { payload }))).json<{
      conversation: { id: string };
      run: { id: string };
    }>();
    expect(started.conversation).toMatchObject({ visibility: "private", recordRef });
    const conversationId = asConversationId(started.conversation.id);
    const params = { conversationId };
    await drainRunEvents(app, conversationId, started.run.id);
    const thread = async () => ok(app.call("conversations.thread.get", { params }));
    const opened = await thread();
    expect(opened.headers["cache-control"]).toContain("no-store");
    expect(opened.json()).toMatchObject({
      conversation: { recordTitle: record.title, recordPage: record.page }
    });
    const otherRecord = { ...recordRef, id: "143" };
    expect(
      (
        await app.call("conversations.runs.create", {
          payload: { ...payload, conversation: { ...conversation, recordRef: otherRecord } }
        })
      ).statusCode
    ).toBe(409);
    const renamed = await ok(
      app.call("conversations.rename", { params, payload: { title: "Renamed" } })
    );
    const openSubject = () =>
      ok(
        app.call("conversations.subject.open", {
          params,
          headers: { "idempotency-key": "subject" },
          payload: { kind: "agent", name: "test_agent" }
        })
      );
    const about = await openSubject();
    for (const answer of [renamed, about]) {
      expect(answer.headers["cache-control"]).toContain("no-store");
      expect(answer.json()).toMatchObject({ recordTitle: record.title, recordPage: record.page });
    }
    // The kept Operation Run holds no title: a repeated call is answered from it.
    allowed = false;
    const repeated = await openSubject();
    expect(repeated.headers["idempotent-replayed"]).toBe("true");
    expect(repeated.body).not.toContain(record.title);
    allowed = true;
    expect(
      await app.stores.conversations.getConversation(clientInstanceId, conversationId)
    ).toMatchObject({ recordRef, subject: { kind: "agent" } });
    expect(
      (await app.call("conversations.add_person", { params, payload: { userId: other.id } }))
        .statusCode
    ).toBe(422);
    expect((await app.call("conversations.messages.list", { params }, "other")).statusCode).toBe(
      404
    );
    await expect(
      app.stores.conversations.listMessages({ clientInstanceId, conversationId, forSharing: true })
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    const plain = (
      await ok(app.call("conversations.create", { payload: { collaborationWorkspaceId } }))
    ).json<{ id: string }>();
    const run = await injectStartConversationRun(app, plain.id, "Another chat");
    await drainRunEvents(app, plain.id, run.run.id);
    const query = {
      collaborationWorkspaceId,
      recordModule: recordRef.module,
      recordType: recordRef.type,
      recordId: recordRef.id,
      limit: 1
    };
    const listed = async (as?: string) =>
      (await ok(app.call("conversations.list", { query }, as))).json<{ items: unknown[] }>().items;
    expect(await listed()).toEqual([
      expect.objectContaining({
        id: conversationId,
        recordTitle: record.title,
        recordPage: record.page
      })
    ]);
    expect(await listed("other")).toEqual([]);
    const all = await ok(app.call("conversations.list", { query: { collaborationWorkspaceId } }));
    expect(all.headers["cache-control"]).toContain("no-store");
    expect(all.body).toContain(record.title);
    expect(all.body).not.toContain(record.text);
    const missing = await app.call("conversations.create", {
      payload: { ...conversation, recordRef: otherRecord }
    });
    allowed = false;
    const reopened = (await thread()).json<{ conversation: unknown }>();
    expect(reopened.conversation).not.toHaveProperty("recordTitle");
    expect(reopened.conversation).not.toHaveProperty("recordPage");
    const refused = await app.call("conversations.create", { payload: conversation });
    for (const response of [missing, refused]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({
        error: { details: { reason: "record_unavailable" } }
      });
      expect(response.body).not.toContain(record.title);
    }
    const items = await listed();
    expect(items).toMatchObject([{ id: conversationId, recordRef }]);
    expect(items[0]).not.toHaveProperty("recordTitle");
    expect(items[0]).not.toHaveProperty("recordPage");
    const next = await injectStartConversationRun(app, conversationId, "Read again");
    await drainRunEvents(app, conversationId, next.run.id);
    const history = await app.stores.conversations.listMessages({
      clientInstanceId,
      conversationId
    });
    expect(history.at(-1)?.text).toBe(
      config.localization.defaultLocale === "de"
        ? "Der Datensatz ist nicht verfügbar."
        : "The record is not available."
    );
    await app.stores.conversations.deleteConversation({
      clientInstanceId,
      conversationId,
      deletedAt: new Date().toISOString()
    });
    expect(
      await app.stores.conversations.getConversation(clientInstanceId, conversationId)
    ).not.toHaveProperty("recordRef");
  } finally {
    await app.close();
  }
});
