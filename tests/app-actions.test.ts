import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { createAppActionToolSource } from "@work-shape/catalyst-server";
import { createConnectionToolSource } from "@work-shape/catalyst-connections";
import { APP_ACTION_INPUT_MAX_BYTES, asConversationId } from "@work-shape/catalyst-core";
import { clientInstanceId } from "./support/access-instance";
import { expectStatus } from "./support/app-instance";
import {
  action,
  appSource,
  resultSchema,
  setupAppActions,
  type AppActionsInstance
} from "./support/app-actions";
import { agentOrigin, operationOf } from "./support/connection-operations";
import { removedFrameConnectionCallPath } from "./support/retired-api-paths";
import { callTestPath } from "./support/test-instance";
import { withTestSql } from "./support/test-sql";

// A named action of a Page or an App, called by its frame through the interface, on real rows:
// the real build compiles the action, the real call path runs it, and the Connector type
// records what it was handed. `kai` is a member of the App's workspace and holds nothing else.
//
// Every test here fails without the change: before it the instance had no route a frame's call
// could reach, no operation `app.<id>.<action>` resolved, and the manifest of a stored App
// held no compiled action.

describe("a call a frame makes through the interface", () => {
  let t: AppActionsInstance;
  let crm: string;
  beforeAll(async () => {
    t = await setupAppActions();
    crm = t.crm;
  });
  afterAll(() => t.closeAll());

  const openApp: AppActionsInstance["openApp"] = (...args) => t.openApp(...args);
  const openPage: AppActionsInstance["openPage"] = (...args) => t.openPage(...args);
  const callAction: AppActionsInstance["callAction"] = (...args) => t.callAction(...args);
  const can: AppActionsInstance["can"] = (...args) => t.can(...args);
  const refusal: AppActionsInstance["refusal"] = (response) => t.refusal(response);
  const runs: AppActionsInstance["runs"] = () => t.runs();
  const runOf: AppActionsInstance["runOf"] = (id) => t.runOf(id);
  const withRight: AppActionsInstance["withRight"] = (...args) => t.withRight(...args);

  it("reads through a published action for a member who may use the Connection: one run each call, with the origin app and no model call", async () => {
    await withRight(t.kai.id, "connection.use", { assetId: crm }, async () => {
      const frame = await openApp(t.kai.id, "published");
      const before = { executed: t.handed.length, runs: (await runs()).length };

      const response = await callAction(t.kai.id, frame, "load", { text: "s3-42-marker" });

      expectStatus(response, 200);
      const answer = resultSchema.parse(response.json());
      expect(answer).toEqual({
        runId: response.headers["operation-run-id"],
        status: "done",
        result: { text: "s3-42-marker" }
      });
      // The connector was handed the mapped input and the credential of the Connection.
      expect(t.executed.at(-1)).toEqual({
        operation: "echo",
        input: { text: "s3-42-marker" },
        secret: t.secret
      });
      const run = await runOf(answer.runId);
      expect(run).toMatchObject({
        operation: "app.orders.load",
        effect: "reading",
        status: "done",
        actor: { kind: "user", id: t.kai.id },
        workspaceId: t.workspaceId,
        origin: {
          kind: "app",
          actionName: "load",
          pageSessionId: frame.pageSessionId,
          appRevisionId: expect.any(String),
          target: { connection: "crm", operation: "echo" }
        }
      });
      // The run names what was touched and holds neither the input nor the result.
      expect(run.output).toBeUndefined();
      expect(JSON.stringify(run)).not.toContain("s3-42-marker");

      // A refresh is one more call: one more run, and nothing else.
      const again = await callAction(t.kai.id, frame, "load", { text: "s3-42-marker" });
      expectStatus(again, 200);
      expect(resultSchema.parse(again.json()).runId).not.toBe(answer.runId);
      expect((await runs()).length - before.runs).toBe(2);
      expect(t.handed.length - before.executed).toBe(2);
      const kept = await withTestSql(async (sql) => ({
        usage: await sql`select count(*)::int as count from model_usage_events`,
        audit:
          await sql`select count(*)::int as count from audit_events where audit_events::text like '%s3-42-marker%'`
      }));
      expect(kept.usage[0]?.count).toBe(0);
      expect(kept.audit[0]?.count).toBe(0);
    });
  });

  it("refuses a viewer without the right on the Connection, in a Page, a draft and a published App alike, before the connector runs", async () => {
    // `kai` may open the Page and the published App. A draft is shown to somebody who writes
    // the App: a builder who holds the rights of the kind and is denied this Connection.
    const builder = await t.stores.users.createUser({
      clientInstanceId,
      displayLabel: "Builder",
      roles: ["user", "admin"],
      permissions: []
    });
    await t.grant(builder.id, "connection.use", { assetId: crm }, "deny");
    {
      const page = await openPage(t.kai.id);
      const { pageId } = page;
      const frames = {
        page: { viewer: t.kai.id, frame: page },
        draft: { viewer: builder.id, frame: await openApp(builder.id, "draft") },
        published: { viewer: t.kai.id, frame: await openApp(t.kai.id, "published") }
      };
      for (const [where, { viewer, frame }] of Object.entries(frames)) {
        const handed = t.handed.length;

        const response = await callAction(viewer, frame, "load", { text: "hello" });

        expect(response.statusCode, where).toBe(403);
        expect(refusal(response), where).toMatchObject({
          code: "FORBIDDEN",
          details: { action: "connection.use" }
        });
        // Fix round 7 and 13: the refusal names its run, and says that it is the missing
        // right to use a Connection, so the interface words it in the viewer's language. The
        // Connection's label is told to who may read the Connection, here the builder, and
        // never to a member who may not. Fails without: neither field was sent.
        expect(refusal(response).details, where).toEqual({
          action: "connection.use",
          reason: expect.any(String),
          connectionUseDenied: true,
          frame: where === "page" ? "page" : "app",
          operationRunId: response.headers["operation-run-id"],
          ...(viewer === builder.id ? { connectionLabel: expect.any(String) } : {})
        });
        expect(t.handed.length, where).toBe(handed);
        expect(await runOf(response.headers["operation-run-id"]), where).toMatchObject({
          // A Page's action runs under the Page's own id, never as `app.<manifest id>.…`:
          // the manifest id is free text and could be the name of a published App.
          operation: where === "page" ? `page_action.${pageId}.load` : "app.orders.load",
          status: "denied",
          actor: { kind: "user", id: viewer },
          denial: { kind: "forbidden", action: "connection.use" }
        });
        expect((await can(viewer, frame)).load, where).toBe("deny");
      }
    }
  });

  // Replaces e2e/app-actions.spec.ts (09ba98a28), "a tile of a published App reads rows through
  // a named action with the viewer's rights": the member granted `connection.read` on the
  // Connection itself, with no admin role, is told the Connection's label in the refusal.
  it("names the Connection to a viewer who holds connection.read on it directly and no role", async () => {
    expect(t.kai.roles).toEqual(["user"]);
    await withRight(t.kai.id, "connection.read", { assetId: crm }, async () => {
      const frame = await openApp(t.kai.id, "published");
      const handed = t.handed.length;

      const response = await callAction(t.kai.id, frame, "load", { text: "hello" });

      expect(response.statusCode).toBe(403);
      expect(refusal(response).details).toMatchObject({
        action: "connection.use",
        connectionUseDenied: true,
        frame: "app",
        connectionLabel: "Connection crm"
      });
      expect(t.handed.length).toBe(handed);
    });
  });

  // A draft of an App simulates a changing action instead (ADR-0031): app-draft-safe-mode.test.ts.
  it("carries out no changing action in a Page: draft_safe_mode, no run and no call", async () => {
    const frame = await openPage(t.admin.id);
    const before = { handed: t.handed.length, runs: (await runs()).length };

    const response = await callAction(
      t.admin.id,
      frame,
      "save",
      { note: "x" },
      { "idempotency-key": "safe-page" }
    );

    expect(response.statusCode).toBe(409);
    expect(refusal(response)).toMatchObject({
      code: "CONFLICT",
      details: { reason: "draft_safe_mode" }
    });
    expect(response.headers["operation-run-id"]).toBeUndefined();
    expect({ handed: t.handed.length, runs: (await runs()).length }).toEqual(before);
    // The frame is told so before it asks, and a read stays possible.
    expect(await can(t.admin.id, frame)).toMatchObject({ save: "deny", load: "allow" });
    expectStatus(await callAction(t.admin.id, frame, "load", { text: "read" }), 200);
  });

  it("asks a changing action of a published App for an Idempotency-Key, and runs two calls with one key once", async () => {
    const frame = await openApp(t.admin.id, "published");
    const before = { handed: t.handed.length, runs: (await runs()).length };

    const withoutKey = await callAction(t.admin.id, frame, "save", { note: "first" });
    expect(withoutKey.statusCode).toBe(422);
    expect(refusal(withoutKey).message).toContain("Idempotency-Key");
    expect({ handed: t.handed.length, runs: (await runs()).length }).toEqual(before);

    const key = { "idempotency-key": "save-once" };
    const first = await callAction(t.admin.id, frame, "save", { note: "first" }, key);
    const second = await callAction(t.admin.id, frame, "save", { note: "first" }, key);

    expectStatus(first, 200);
    expectStatus(second, 200);
    const answer = resultSchema.parse(first.json());
    expect(answer).toMatchObject({ status: "done", result: { note: "first", source: "app" } });
    expect(resultSchema.parse(second.json())).toEqual(answer);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(t.handed.length - before.handed).toBe(1);
    expect((await runs()).length - before.runs).toBe(1);
    expect(await runOf(answer.runId)).toMatchObject({
      operation: "app.orders.save",
      effect: "changing",
      status: "done",
      origin: { kind: "app", target: { connection: "crm", operation: "write" } }
    });
    // The same key with another input is another call and is refused.
    const other = await callAction(t.admin.id, frame, "save", { note: "second" }, key);
    expect(refusal(other).code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("refuses an operation that is exposed to agents alone", async () => {
    const frame = await openApp(t.admin.id, "published");
    const handed = t.handed.length;
    const asAction = await callAction(t.admin.id, frame, "agent-only", { text: "x" });

    expect(asAction.statusCode).toBe(403);
    expect(refusal(asAction)).toMatchObject({
      code: "FORBIDDEN",
      details: { action: "connection_exposure:bridge", reason: "no_grant" }
    });
    expect(await runOf(asAction.headers["operation-run-id"])).toMatchObject({
      status: "denied"
    });
    expect(t.handed.length).toBe(handed);
    expect((await can(t.admin.id, frame))["agent-only"]).toBe("deny");
  });

  // Fails before the removal: the route ran the Connection's operation for any frame.
  it("has no direct call of a Connection: a frame reaches a Connection through a named action alone", async () => {
    const frame = await openApp(t.admin.id, "published");
    const before = { handed: t.handed.length, runs: (await runs()).length };

    expect(Object.keys(apiOperations)).not.toContain("apps.sessions.call_connection");
    const direct = await callTestPath(
      t.instance,
      "POST",
      removedFrameConnectionCallPath(frame.pageSessionId),
      { "x-dev-user-id": t.admin.id }
    );
    // No route answers, so the refusal is not the page session's own.
    expect(direct.statusCode).toBe(404);
    expect(JSON.stringify(direct.json())).not.toContain("session_invalid");
    expect({ handed: t.handed.length, runs: (await runs()).length }).toEqual(before);
  });

  it("is never looser than the Connection's operation: an approval set on it holds the action's call, whatever is set on the action", async () => {
    const frame = await openApp(t.admin.id, "published");
    const handed = t.handed.length;
    t.state.centralSettings = [
      { operation: "connection.crm.write", value: "approval" },
      { operation: "app.*", value: "allow" }
    ];
    try {
      expect(await can(t.admin.id, frame)).toMatchObject({ save: "approval", load: "allow" });

      const response = await callAction(
        t.admin.id,
        frame,
        "save",
        { note: "held" },
        { "idempotency-key": "save-held" }
      );

      expectStatus(response, 200);
      const answer = resultSchema.parse(response.json());
      expect(answer).toEqual({ runId: answer.runId, status: "pending_approval" });
      expect(await runOf(answer.runId)).toMatchObject({
        operation: "app.orders.save",
        status: "pending_approval"
      });
      expect(t.handed.length).toBe(handed);
    } finally {
      t.state.centralSettings = [];
    }
    expect((await can(t.admin.id, frame)).save).toBe("confirm");
  });

  it("holds a Page's action, and an agent's call of another workspace's App, to what the workspace they are called from set for the Connection's operation", async () => {
    const page = await openPage(t.kai.id);
    const conversation = await t.stores.conversations.getConversation(
      clientInstanceId,
      asConversationId(page.conversationId)
    );
    const elsewhere = conversation?.collaborationWorkspaceId;
    if (!elsewhere || elsewhere === t.workspaceId) throw new Error("The Page is in the App's");
    const frame = await openApp(t.kai.id, "published");
    const load = (called: typeof frame) => callAction(t.kai.id, called, "load", { text: "hello" });
    const asAgent = async (workspaceId: typeof elsewhere) =>
      (
        await t.invoke(
          t.kai,
          "app.orders.load",
          { text: "agent" },
          { origin: agentOrigin("app.orders.load"), workspaceId }
        )
      ).result.status;
    t.state.agentTools.set("assistant", ["app.orders.load"]);
    const setting = (value: "deny" | "confirm", workspaceId: string) => ({
      operation: "connection.crm.*",
      value,
      workspaceId
    });
    try {
      await withRight(t.kai.id, "connection.use", { assetId: crm }, async () => {
        // A read never waits, whatever is set, and what the App's workspace set is its own.
        for (const settings of [[], [setting("confirm", elsewhere)]]) {
          t.state.centralSettings = settings;
          expectStatus(await load(page), 200);
          expect(await asAgent(elsewhere)).toBe("done");
        }
        t.state.centralSettings = [setting("deny", elsewhere)];
        const refused = await load(page);
        expectStatus(refused, 403);
        expect(refusal(refused).code).toBe("POLICY_DENIED");
        expect((await can(t.kai.id, page)).load).toBe("deny");
        expect(await asAgent(elsewhere)).toBe("denied");
        // The App's own frame, and an agent's call in the App's workspace, are not meant.
        expectStatus(await load(frame), 200);
        expect(await asAgent(t.workspaceId)).toBe("done");
      });
    } finally {
      t.state.centralSettings = [];
      t.state.agentTools.clear();
    }
  });

  it("takes a call from the person the frame's address was made for, and from nobody else", async () => {
    const frame = await openApp(t.kai.id, "published");
    const before = (await runs()).length;
    const refused = [
      // Another person with the address of `kai`.
      await callAction(t.admin.id, frame, "load", { text: "x" }),
      // Another page session than the address names.
      await callAction(t.kai.id, { ...frame, pageSessionId: "another" }, "load", { text: "x" }),
      // The token under another file set.
      await callAction(
        t.kai.id,
        {
          ...frame,
          proof: { ...frame.proof, fileSetId: (await openApp(t.admin.id, "draft")).proof.fileSetId }
        },
        "load",
        { text: "x" }
      )
    ];
    for (const response of refused) {
      expect(response.statusCode).toBe(404);
      expect(refusal(response).details).toEqual({ reason: "session_invalid" });
    }
    expect((await runs()).length).toBe(before);
  });

  it("refuses an action the manifest does not name and an input that does not fit, before a run exists", async () => {
    const frame = await openApp(t.admin.id, "published");
    const before = { handed: t.handed.length, runs: (await runs()).length };

    const unknown = await callAction(t.admin.id, frame, "drop-all", {});
    expect(unknown.statusCode).toBe(404);
    expect(refusal(unknown).details).toEqual({ reason: "action_unknown" });

    for (const input of [{}, { text: 5 }, { text: "x", admin: true }]) {
      const invalid = await callAction(t.admin.id, frame, "load", input);
      expect(invalid.statusCode, JSON.stringify(input)).toBe(422);
      expect(refusal(invalid).details, JSON.stringify(input)).toMatchObject({
        reason: "input_invalid"
      });
    }
    const large = await callAction(t.admin.id, frame, "load", {
      text: "x".repeat(APP_ACTION_INPUT_MAX_BYTES)
    });
    expect(large.statusCode).toBe(422);
    expect(refusal(large)).toMatchObject({
      message: expect.stringContaining("APP_ACTION_INPUT_MAX_BYTES"),
      details: { reason: "input_invalid" }
    });
    expect({ handed: t.handed.length, runs: (await runs()).length }).toEqual(before);
  });

  it("lets an agent that lists the action call the published one as a tool, as the person in its chat", async () => {
    const tools = createAppActionToolSource({
      checkAppReach: t.operationCalls.checkAppReach,
      clientInstanceId,
      store: t.stores.configAssets,
      modules: { isEnabled: () => true },
      targetTools: createConnectionToolSource(t.sourceDeps)
    });
    // `save` stands for an operation agents are not exposed to, and `missing` for nothing.
    expect(
      await tools.describe(
        ["app.orders.load", "app.orders.save", "app.orders.agent-only", "app.orders.missing"],
        {}
      )
    ).toEqual([
      {
        name: "app.orders.load",
        description: "Reads one row.",
        inputJsonSchema: expect.objectContaining({ required: ["text"] }),
        effect: "reading",
        // The published revision the description was read from, which pins a held call.
        revisionId: expect.stringMatching(/^cfgr_/)
      },
      expect.objectContaining({ name: "app.orders.agent-only", effect: "reading" })
    ]);

    await withRight(t.kai.id, "connection.use", { assetId: crm }, async () => {
      const origin = agentOrigin("app.orders.load");
      const unlisted = await t.invoke(t.kai, "app.orders.load", { text: "agent" }, { origin });
      expect(unlisted.result).toMatchObject({ status: "denied" });

      t.state.agentTools.set("assistant", ["app.orders.load"]);
      const listed = await t.invoke(t.kai, "app.orders.load", { text: "agent" }, { origin });

      expect(listed.result).toMatchObject({ status: "done", output: { text: "agent" } });
      expect(listed.run).toMatchObject({
        operation: "app.orders.load",
        actor: { kind: "user", id: t.kai.id },
        origin: { kind: "agent", toolName: "app.orders.load" }
      });
    });
    // Without the right on the Connection the same call is refused with the right named.
    const refused = await t.invoke(
      t.kai,
      "app.orders.load",
      { text: "agent" },
      { origin: agentOrigin("app.orders.load") }
    );
    expect(refused.result).toMatchObject({
      status: "denied",
      reason: { kind: "forbidden", action: "connection.use" }
    });
  });

  it("leaves out only the App whose reach check fails for another reason, never the whole tool list", async () => {
    const warn = vi.fn();
    const tools = createAppActionToolSource({
      checkAppReach: () => Promise.reject(new Error("store unavailable")),
      clientInstanceId,
      store: t.stores.configAssets,
      modules: { isEnabled: () => true },
      logger: { warn },
      targetTools: createConnectionToolSource(t.sourceDeps)
    });
    await expect(tools.describe(["app.orders.load"], {})).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ type: "app_action.tools_reach_check_failed", app: "orders" }),
      expect.any(String)
    );
  });

  it("refuses to store an App whose action says it reads where the Connection's operation changes", async () => {
    const files = appSource("weak", "weak").map((file) =>
      file.path === "actions/load.action.yaml"
        ? {
            path: file.path,
            text: action(["connection: crm", "operation: write", "effect: reading"])
          }
        : file
    );

    const response = await t.putApp(t.admin.id, "weak", files);

    expect(response.statusCode).toBe(422);
    expect(JSON.stringify(response.json())).toContain("Declare the action changing");
  });

  // The write of an App is checked against the Connection as it is then. This is the rule of
  // the call itself, for a Connection whose operation came to change something afterwards.
  // Fails without it: the action would run the change as a read, with no Idempotency-Key and
  // from a draft.
  it("refuses a stored reading action at the call once the operation it stands for changes something, before the connector runs", async () => {
    const crmOperations = (echo: "reading" | "changing") => ({
      operations: [
        operationOf("echo", { effect: echo, exposure: ["bridge", "agent"] }),
        operationOf("write", { effect: "changing", exposure: ["bridge"] })
      ]
    });
    await t.seed("crm", crmOperations("changing"));
    try {
      for (const mode of ["draft", "published"] as const) {
        const frame = await openApp(t.admin.id, mode);
        const before = t.handed.length;

        expect((await can(t.admin.id, frame)).load).toBe("deny");
        const response = await callAction(t.admin.id, frame, "load", { text: "weak" });

        expect(response.statusCode, mode).toBe(409);
        expect(refusal(response), mode).toMatchObject({
          code: "CONFLICT",
          message:
            "The action 'load' is declared reading and the operation it calls changes something. Declare the action changing.",
          details: { reason: "action_effect_too_weak" }
        });
        expect(t.handed.length, mode).toBe(before);
      }
    } finally {
      // The Connection as every other test of the file reads it.
      await t.seed("crm", crmOperations("reading"));
    }
    const frame = await openApp(t.admin.id, "published");
    expectStatus(await callAction(t.admin.id, frame, "load", { text: "strong" }), 200);
  });
  it("check 56: private publication runs the builder's changing actions for real and refuses another member's retained frame", async () => {
    await withRight(t.kai.id, "connection.use", { assetId: crm }, async () => {
      const memberFrame = await openApp(t.kai.id, "published");
      const publish = (audience: "self" | "workspace") =>
        t.call(t.admin.id, "assets.publish", {
          params: { kind: "app", name: "orders" },
          payload: { workspaceId: t.workspaceId, revision: 1, audience }
        });
      expectStatus(await publish("self"), 200);
      try {
        const frame = await openApp(t.admin.id, "published");
        const before = t.handed.length;
        const changed = await callAction(
          t.admin.id,
          frame,
          "save",
          { note: "private live" },
          { "idempotency-key": "share-private-live" }
        );
        expectStatus(changed, 200);
        expect(resultSchema.parse(changed.json())).toMatchObject({
          status: "done",
          result: { note: "private live", source: "app" }
        });
        expect(t.handed.length).toBe(before + 1);
        const refused = await callAction(
          t.kai.id,
          memberFrame,
          "save",
          { note: "must not run" },
          { "idempotency-key": "share-private-refused" }
        );
        expect(refused.statusCode).toBe(404);
        expect(t.handed.length).toBe(before + 1);
      } finally {
        expectStatus(await publish("workspace"), 200);
      }
    });
  });

  // Replaces e2e/app-actions-view.spec.ts (09ba98a28), "a builder reads the actions of a draft,
  // tests a reading one and finds its run in Operations": the run stays after its App is
  // deleted, says the App is deleted and holds nothing of the input.
  it("keeps the run of an App's action after the App is deleted, and says the App is deleted", async () => {
    expectStatus(await t.putApp(t.admin.id, "gone", appSource("published", "gone")), 200);
    expectStatus(await t.publish(t.admin.id, "gone", 1), 200);
    const frame = await openApp(t.admin.id, "published", "gone");
    const called = await callAction(t.admin.id, frame, "load", { text: "gone-marker" });
    expectStatus(called, 200);
    const { runId } = resultSchema.parse(called.json());
    const read = async () => {
      const response = await t.call(t.admin.id, "operations.get_run", { params: { runId } });
      expectStatus(response, 200);
      return response.json();
    };
    expect(await read()).toMatchObject({ app: { title: "Orders", revision: 1, deleted: false } });

    expectStatus(
      await t.call(t.admin.id, "assets.delete", {
        params: { kind: "app", name: "gone" },
        payload: { expectedRevision: 1, workspaceId: t.workspaceId }
      }),
      200
    );

    const run = await read();
    expect(run).toMatchObject({
      id: runId,
      operation: "app.gone.load",
      status: "done",
      origin: { kind: "app", actionName: "load" }
    });
    expect(run.app).toEqual({ deleted: true });
    expect(run).not.toHaveProperty("input");
    expect(JSON.stringify(run)).not.toContain("gone-marker");
  });
});
