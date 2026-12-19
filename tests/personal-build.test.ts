import { afterEach, describe, expect, it, vi } from "vitest";
import { scheduledStartSchema } from "@work-shape/catalyst-api-contract";
import { z } from "zod";
import {
  asClientInstanceId,
  asCollaborationWorkspaceId,
  asConversationId,
  asUserId,
  createPlatformId,
  asToolCallId,
  type CollaborationWorkspaceId,
  type OperationOrigin
} from "@work-shape/catalyst-core";
import {
  agent,
  clientInstanceId,
  errorSchema,
  setupAccessInstance,
  skill,
  type AccessInstance,
  type AccessInstanceOptions
} from "./support/access-instance";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { fixtureOn } from "./support/connection-operations";
import { createTestInstance, getTestConfig, getTestJobs } from "./support/test-instance";
import { withTestSql } from "./support/test-sql";
import { required, waitUntil } from "./support/assertions";
import { createTestConfig } from "./support/fixtures";
import { createToolCallingModel, TOOL_CALLING_MODEL_PROVIDER } from "./support/held-model";

// PERSONAL-BUILD-1: with `allowPersonalBuilding` on, a plain `user` builds agents and skills in
// their own Personal Workspace, and nothing else. What they build never reaches further than
// they do: no tool, Knowledge Base or model they could not use themselves, and no shared
// Connection's tool handed on to them by their own agent.

afterEach(() => {
  vi.restoreAllMocks();
});

const ON = { editingLimits: { allowPersonalBuilding: true } } satisfies AccessInstanceOptions;

async function homeOf(t: AccessInstance, userId: string): Promise<CollaborationWorkspaceId> {
  return (
    await t.stores.workspaces.ensurePersonalWorkspace({
      clientInstanceId,
      userId: asUserId(userId)
    })
  ).id;
}

async function stored(
  t: AccessInstance,
  kind: string,
  name: string,
  workspaceId?: CollaborationWorkspaceId
) {
  await applyAtCurrentRevisions(t.stores.configAssets, {
    clientInstanceId,
    // As a draft its owner publishes is stored: offered nowhere.
    initialAgentAvailability: "hidden",
    mutations: [
      {
        type: "upsert",
        kind,
        name,
        config: kind === "agent" ? agent(name) : skill(name),
        ...(workspaceId ? { scope: { kind: "workspace" as const, workspaceId } } : {})
      }
    ]
  });
}

const put = (
  t: AccessInstance,
  userId: string,
  name: string,
  workspaceId: string,
  overrides: Record<string, unknown> = {}
) =>
  t.call(userId, "assets.put", {
    params: { kind: "agent", name },
    payload: { config: agent(name, overrides), workspaceId }
  });

const revisionOf = async (t: AccessInstance, kind: string, name: string) =>
  required(await t.stores.configAssets.getConfigAsset({ clientInstanceId, kind, name })).revision;

const refusalOf = (response: { statusCode: number; json(): unknown }) => {
  const { error } = errorSchema.parse(response.json());
  return { status: response.statusCode, code: error.code, details: error.details };
};

describe("a plain user with personal building on", () => {
  it("creates, writes, publishes and deletes an agent and a skill in their own Personal Workspace", async () => {
    const t = await setupAccessInstance(ON);
    const home = await homeOf(t, t.kai.id);
    // The agent page's choosers read the instance's models and tools.
    await t.expectOk(t.kai.id, "platform.references.get", {});
    expect((await put(t, t.kai.id, "kai-helper", home)).statusCode).toBe(200);
    expect(
      (await put(t, t.kai.id, "kai-helper", home, { instructions: "Help more." })).statusCode
    ).toBe(200);
    const published = await t.call(t.kai.id, "assets.publish", {
      params: { kind: "agent", name: "kai-helper" },
      payload: { workspaceId: home, revision: await revisionOf(t, "agent", "kai-helper") }
    });
    expect(published.statusCode, published.body).toBe(200);
    await t.expectOk(t.kai.id, "assets.put", {
      params: { kind: "skill", name: "kai-notes" },
      payload: { config: skill("kai-notes"), workspaceId: home }
    });
    for (const kind of ["agent", "skill"]) {
      const name = kind === "agent" ? "kai-helper" : "kai-notes";
      await t.expectOk(t.kai.id, "assets.delete", {
        params: { kind, name },
        payload: { workspaceId: home, expectedRevision: await revisionOf(t, kind, name) }
      });
    }
  });

  it("reaches no agent outside it, and does not offer, open or move out its own", async () => {
    const t = await setupAccessInstance(ON);
    const home = await homeOf(t, t.kai.id);
    const lenaHome = await homeOf(t, t.lena.id);
    const team = await t.sharedWorkspace("Team");
    await t.stores.workspaces.addMembership({
      clientInstanceId,
      collaborationWorkspaceId: team,
      userId: asUserId(t.kai.id),
      role: "member"
    });
    await stored(t, "agent", "lena-helper", lenaHome);
    await stored(t, "agent", "team-helper", team);
    await stored(t, "agent", "kai-helper", home);
    const others = [
      { name: "assistant" },
      { name: "lena-helper", workspaceId: lenaHome },
      { name: "team-helper", workspaceId: team }
    ];
    for (const { name, workspaceId } of others) {
      const where = workspaceId ? { workspaceId } : {};
      const revision = await revisionOf(t, "agent", name);
      for (const [operation, payload] of [
        ["assets.put", { config: agent(name, { instructions: "Mine now." }), ...where }],
        ["assets.publish", { revision, ...where }],
        ["assets.delete", { expectedRevision: revision, ...where }]
      ] as const) {
        const response = await t.call(t.kai.id, operation, {
          params: { kind: "agent", name },
          payload
        });
        expect([403, 404], `${operation} ${name}: ${response.body}`).toContain(response.statusCode);
      }
    }
    // Another person's own agent is not even read.
    const read = await t.call(t.kai.id, "assets.get", {
      params: { kind: "agent", name: "lena-helper" },
      query: { workspaceId: lenaHome }
    });
    expect([403, 404]).toContain(read.statusCode);

    // Their own agent stays theirs: where it is offered and who uses it are not theirs to set.
    for (const [operation, params, payload] of [
      ["assets.set_availability", { kind: "agent", name: "kai-helper" }, { mode: "all" }],
      ["agents.use.set", { name: "kai-helper" }, { use: "granted" }]
    ] as const) {
      const response = await t.call(t.kai.id, operation, { params, payload });
      expect(response.statusCode, `${operation}: ${response.body}`).toBe(403);
    }
    // Out of it, to the team, it goes only as a request the team's admins decide.
    const moved = await t.call(t.kai.id, "assets.move", {
      params: { kind: "agent", name: "kai-helper" },
      payload: { workspaceId: home, to: { kind: "workspace", workspaceId: team } }
    });
    expect(moved.json()).toMatchObject({ status: "requested" });
    expect(
      required(
        await t.stores.configAssets.getConfigAsset({
          clientInstanceId,
          kind: "agent",
          name: "kai-helper"
        })
      ).scope
    ).toEqual({ kind: "workspace", workspaceId: home });
  });

  it("gives their agent no model binding they cannot use themselves", async () => {
    const t = await setupAccessInstance({
      ...ON,
      storedAssetSource: true,
      models: {
        local: { provider: "deterministic", model: "local" },
        second: { provider: "deterministic", model: "second" }
      }
    });
    const home = await homeOf(t, t.kai.id);
    // What is offered to Kai in his Personal Workspace runs on `plain`; nothing on `other`.
    const bound = (modelBindingId: string) => ({ modelProviderId: undefined, modelBindingId });
    await t.putAgent(t.root.id, "plain-helper", bound("plain"), "all");
    expect((await put(t, t.kai.id, "kai-plain", home, bound("plain"))).statusCode).toBe(200);
    // Left out, the instance default runs it.
    expect((await put(t, t.kai.id, "kai-default", home)).statusCode).toBe(200);
    for (const overrides of [
      bound("other"),
      { ...bound("plain"), userSelectableModelBindingIds: ["plain", "other"] }
    ]) {
      expect(refusalOf(await put(t, t.kai.id, "kai-other", home, overrides))).toEqual({
        status: 403,
        code: "FORBIDDEN",
        details: { reason: "model_not_usable", modelBindingId: "other" }
      });
    }
    // A provider named without a binding is a model choice too.
    expect(
      refusalOf(await put(t, t.kai.id, "kai-provider", home, { modelProviderId: "second" }))
    ).toEqual({
      status: 403,
      code: "FORBIDDEN",
      details: { reason: "model_not_usable", modelProviderId: "second" }
    });
    // Who manages models picks any binding, in their own Personal Workspace: another person's
    // is private, even to them (ADR-0015).
    const rootHome = await homeOf(t, t.root.id);
    expect((await put(t, t.root.id, "root-other", rootHome, bound("other"))).statusCode).toBe(200);
    expect([403, 404]).toContain(
      (await put(t, t.root.id, "kai-other", home, bound("other"))).statusCode
    );
  });

  it("holds nothing with the switch off", async () => {
    const t = await setupAccessInstance();
    expect((await t.call(t.kai.id, "platform.references.get", {})).statusCode).toBe(403);
    const home = await homeOf(t, t.kai.id);
    expect(refusalOf(await put(t, t.kai.id, "kai-helper", home))).toMatchObject({
      status: 403,
      details: { action: "agent.write", reason: "no_grant" }
    });
    await t.expectRefused(
      t.kai.id,
      "assets.put",
      {
        params: { kind: "skill", name: "kai-notes" },
        payload: { config: skill("kai-notes"), workspaceId: home }
      },
      t.forbidden("skill.write", "no_grant")
    );
  });
});

describe("a personal agent and a shared Connection", () => {
  const setup = () => fixtureOn((options) => setupAccessInstance({ ...options, ...ON }));

  it("takes a Connection's tool only from who may use it", async () => {
    const t = await setup();
    const home = await homeOf(t, t.kai.id);
    const crm = await t.seed("crm");
    const tools = { toolNames: ["connection.crm.echo"] };
    // Kai reads the Connection, so it is no unknown name to him, and may not use it.
    await t.grant(t.kai.id, "connection.read", { assetId: crm });
    expect(refusalOf(await put(t, t.kai.id, "kai-crm", home, tools))).toEqual({
      status: 403,
      code: "FORBIDDEN",
      details: { reason: "tool_not_usable", toolName: "connection.crm.echo" }
    });
    await t.grant(t.kai.id, "connection.use", { assetId: crm });
    const saved = await put(t, t.kai.id, "kai-crm", home, tools);
    expect(saved.statusCode, saved.body).toBe(200);
  });

  it("hands its tool on to nobody, as an agent of the instance does (CONN-WHO-2)", async () => {
    const t = await setup();
    const home = await homeOf(t, t.kai.id);
    await t.seed("crm");
    const toolNames = ["connection.crm.echo"];
    const origin = async (
      name: string,
      workspaceId?: CollaborationWorkspaceId
    ): Promise<OperationOrigin> => {
      await applyAtCurrentRevisions(t.stores.configAssets, {
        clientInstanceId,
        mutations: [
          {
            type: "upsert",
            kind: "agent",
            name,
            config: agent(name, { toolNames }),
            ...(workspaceId ? { scope: { kind: "workspace" as const, workspaceId } } : {})
          }
        ]
      });
      t.state.agentTools.set(name, toolNames);
      const chat = await t.stores.conversations.createConversation({
        clientInstanceId,
        collaborationWorkspaceId: home,
        createdByUserId: t.kai.id,
        createdByExternalUserId: t.kai.id,
        visibility: "private",
        title: "Agent tools",
        retainedUntil: "2099-01-01T00:00:00.000Z"
      });
      const message = await t.stores.conversations.appendMessage({
        clientInstanceId,
        conversationId: chat.id,
        role: "user",
        text: "hello"
      });
      const run = await t.stores.agentRuns.createAgentRun({
        id: createPlatformId<"AgentRunId">("run"),
        clientInstanceId,
        conversationId: chat.id,
        ownerUserId: t.kai.id,
        inputMessageId: message.id,
        agentName: name,
        correlationId: "corr_personal_build",
        startedAt: "2026-12-14T00:00:00.000Z"
      });
      return {
        kind: "agent",
        agentRunId: run.id,
        conversationId: chat.id,
        agentName: name,
        toolCallId: asToolCallId("call_test"),
        toolName: "connection.crm.echo"
      };
    };
    const instanceRun = await origin("assistant");
    expect(
      (await t.invoke(t.kai, "connection.crm.echo", { text: "hi" }, { origin: instanceRun })).result
    ).toMatchObject({ status: "done" });
    const ownRun = await origin("kai-crm", home);
    expect(
      (await t.invoke(t.kai, "connection.crm.echo", { text: "hi" }, { origin: ownRun })).result
    ).toMatchObject({ status: "denied", reason: { action: "connection.use" } });
  });
});

describe("an own agent on a schedule", () => {
  // The whole instance: the start's check, its tick and the worker's check before the run.
  it("is scheduled by its owner and runs in a chat marked personal", async () => {
    const model = createToolCallingModel();
    const config = createTestConfig({
      developmentAuth: {
        enabled: true,
        users: [{ id: "owner", externalUserId: "owner", displayLabel: "Owner", roles: ["user"] }],
        defaultUserId: "owner"
      }
    });
    config.administration.agentConfiguration.allowPersonalBuilding = true;
    // A chat with personal data runs on a model of an allowed region only.
    config.infrastructure.models = {
      local: { provider: TOOL_CALLING_MODEL_PROVIDER, model: "local", region: "eu" }
    };
    const app = await createTestInstance({
      config,
      env: {
        CHAT_SESSION_TOKEN_SECRET: "personal-build-session-signing-key-for-tests",
        CHAT_SERVER_CREDENTIAL: "personal-build-test-server-credential"
      },
      capabilities: [model.capability],
      tools: []
    });
    const id = asClientInstanceId(getTestConfig(app).clientInstance.id);
    // The owner's first chat signs them in and makes their Personal Workspace.
    const first = await app.call("conversations.create", { payload: { title: "First" } });
    const home = asCollaborationWorkspaceId(
      z.object({ collaborationWorkspaceId: z.string() }).parse(first.json())
        .collaborationWorkspaceId
    );
    await applyAtCurrentRevisions(app.stores.configAssets, {
      clientInstanceId: id,
      initialAgentAvailability: "hidden",
      mutations: [
        {
          type: "upsert",
          kind: "agent",
          name: "owner-daily",
          config: agent("owner-daily"),
          scope: { kind: "workspace", workspaceId: home }
        }
      ]
    });
    const created = await app.call("scheduled_starts.create", {
      payload: {
        collaborationWorkspaceId: home,
        agentName: "owner-daily",
        prompt: "Summarize my day",
        cron: "0 6 * * *"
      }
    });
    expect(created.statusCode, created.body).toBe(200);
    const start = scheduledStartSchema.parse(created.json());
    await withTestSql(async (sql) => {
      await sql`update platform_jobs set run_after = 'epoch'::timestamptz where client_instance_id = ${id} and kind = 'scheduled_prompt.fire' and subject = ${start.id} and status = 'queued'`;
    });
    await getTestJobs(app).runDue();
    const runOf = async () =>
      (
        await app.stores.scheduledStarts.listRuns({
          clientInstanceId: id,
          scheduledStartId: start.id,
          page: { limit: 10 }
        })
      )[0];
    await waitUntil(async () => (await runOf())?.status === "completed", "the run completes");
    const conversation = await app.stores.conversations.getConversation(
      id,
      asConversationId(required((await runOf())?.conversationId))
    );
    expect(conversation?.personalDataAt).toBeDefined();
  });
});
