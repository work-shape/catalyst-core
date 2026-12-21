import { expect, it } from "vitest";
import { defineCapability } from "@work-shape/catalyst-capability-sdk";
import {
  asClientInstanceId,
  asCollaborationWorkspaceId,
  asConversationId,
  asUserId,
  defineModule
} from "@work-shape/catalyst-core";
import { drainRunEvents, injectStartConversationRun } from "./support/chat-server-run-harness";
import { createTestConfig } from "./support/fixtures";
import { createTestInstance, type TestInstance } from "./support/test-instance";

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
  const recordRef = { module: "documents", type: "order", id: "142" };
  const record = { title: "Restricted title", text: "Restricted data", page: "/orders/142" };
  let allowed = true;
  const app = await createTestInstance({
    config,
    env: {},
    tools: [],
    capabilities: [
      defineCapability({
        name: "stand-in",
        modules: [defineModule({ name: "documents" })],
        create: () => ({
          recordResolvers: [
            {
              module: recordRef.module,
              type: recordRef.type,
              resolve(id) {
                if (!allowed) throw new Error(record.title);
                return id === recordRef.id ? record : undefined;
              }
            }
          ]
        })
      })
    ]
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
    const otherRecord = { ...recordRef, id: "143" };
    expect(
      (
        await app.call("conversations.runs.create", {
          payload: { ...payload, conversation: { ...conversation, recordRef: otherRecord } }
        })
      ).statusCode
    ).toBe(409);
    await app.stores.conversations.setConversationSubject({
      clientInstanceId,
      conversationId,
      subject: { kind: "agent", name: "test_agent" }
    });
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
