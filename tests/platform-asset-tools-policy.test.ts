import { PLATFORM_TOOL_NAMES } from "@work-shape/catalyst-client-assembly";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  WORKFLOW_ASSET_KIND,
  asClientInstanceId,
  asAgentRunId,
  type CentralPolicySetting
} from "@work-shape/catalyst-core";
import { drainRunEvents, injectStartConversationRun } from "./support/chat-server-run-harness";
import { waitUntil } from "./support/assertions";
import { createTestConfig } from "./support/fixtures";
import { createTestInstance, type TestInstance } from "./support/test-instance";

// The agent's save is a projection of `assets.put`: what an administrator sets on that
// operation for the Workflow of the conversation holds for the save of the agent too. Each
// case fails without the change: the tool declared `allow` and asked nothing of `assets.put`.

const WORKFLOW = "month-end";
const subject = { kind: WORKFLOW_ASSET_KIND, name: WORKFLOW };
const configOf = (label: string) => ({
  name: WORKFLOW,
  manifest: {
    id: WORKFLOW,
    name: label,
    runAs: "workflow-runner",
    inputs: { type: "object" },
    outputs: { type: "object" },
    steps: [
      { id: "start", name: "Start by hand", type: "trigger", triggers: [{ kind: "manual" }] },
      { id: "result", name: "Result", type: "output", input: {} }
    ]
  }
});
const messagesSchema = z.object({
  items: z.array(z.object({ role: z.string(), text: z.string() }))
});

describe("a policy on assets.put and the agent's save", () => {
  let open: TestInstance | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });

  /**
   * The Workflow is the instance's, or with `owned` one of a workspace the conversation is not
   * in, or with `inside` one of the conversation's own.
   */
  async function fixture(owned = false, inside = false) {
    const settings: CentralPolicySetting[] = [];
    const config = createTestConfig({
      // The agent holds the platform's tools: its definition lists them.
      toolNames: [...PLATFORM_TOOL_NAMES],
      developmentAuth: {
        enabled: true,
        defaultUserId: "owner",
        users: [
          {
            id: "owner",
            externalUserId: "owner",
            displayLabel: "Owner",
            roles: ["user", "admin", "superadmin"]
          }
        ]
      }
    });
    config.modules = { assetManagement: { enabled: true }, workflows: { enabled: true } };
    const app = await createTestInstance({
      config,
      env: {},
      tools: [],
      operations: { centralPolicySettings: () => settings }
    });
    open = app;
    const clientInstanceId = asClientInstanceId(config.clientInstance.id);
    await app.stores.apiAccess.createServicePrincipal({
      clientInstanceId,
      displayLabel: "workflow-runner"
    });
    const workspaceId = owned
      ? z
          .object({ id: z.string() })
          .parse((await app.call("workspaces.create", { payload: { name: "Finance" } })).json()).id
      : undefined;
    const written = await app.call("assets.put", {
      params: subject,
      payload: { config: configOf("Month end"), workspaceId, expectedRevision: null }
    });
    expect(written.statusCode, written.body).toBe(200);
    const created = await app.call("conversations.create", {
      payload: {
        title: "Edit",
        subject,
        ...(inside ? { collaborationWorkspaceId: workspaceId, visibility: "private" } : {})
      }
    });
    expect(created.statusCode, created.body).toBe(200);
    const conversationId = z.object({ id: z.string() }).parse(created.json()).id;
    const revision = async () =>
      (await app.stores.configAssets.getConfigAsset({ clientInstanceId, ...subject }))?.revision;
    /** One save by the agent: the events of its run, and what the tool answered, if it did. */
    const save = async (label: string) => {
      const toolTexts = async () =>
        messagesSchema
          .parse(
            (await app.call("conversations.messages.list", { params: { conversationId } })).json()
          )
          .items.filter((message) => message.role === "tool")
          .map((message) => message.text);
      const before = (await toolTexts()).length;
      const input = { config: configOf(label), expectedRevision: await revision() };
      const started = await injectStartConversationRun(
        app,
        conversationId,
        `/tool platform.assets.put ${JSON.stringify(input)}`
      );
      await waitUntil(async () => {
        const run = await app.stores.agentRuns.getAgentRun({
          clientInstanceId,
          runId: asAgentRunId(started.run.id)
        });
        return (
          run?.status === "waiting_for_decision" ||
          run?.status === "completed" ||
          run?.status === "failed"
        );
      }, "the save completed or paused");
      const events = JSON.stringify(
        (
          await app.stores.agentRuns.listRunObservations({
            clientInstanceId,
            runId: asAgentRunId(started.run.id)
          })
        ).map((event) => event.payload)
      );
      const after = await toolTexts();
      return { events, answer: after.length > before ? after.at(-1) : undefined };
    };
    /** The agent's first save of a Workflow in a conversation about nothing: its answer. */
    const firstSave = async (name: string) => {
      const fresh = await app.call("conversations.create", { payload: { title: "New" } });
      const freshId = z.object({ id: z.string() }).parse(fresh.json()).id;
      const input = {
        kind: WORKFLOW_ASSET_KIND,
        name,
        config: { ...configOf("New"), name, manifest: { ...configOf("New").manifest, id: name } }
      };
      const started = await injectStartConversationRun(
        app,
        freshId,
        `/tool platform.assets.put ${JSON.stringify(input)}`
      );
      const events = await drainRunEvents(app, freshId, started.run.id);
      const texts = messagesSchema
        .parse(
          (
            await app.call("conversations.messages.list", { params: { conversationId: freshId } })
          ).json()
        )
        .items.filter((message) => message.role === "tool")
        .map((message) => message.text);
      const stored = await app.stores.configAssets.getConfigAsset({
        clientInstanceId,
        kind: WORKFLOW_ASSET_KIND,
        name
      });
      return { said: `${events}${texts.at(-1) ?? ""}`, stored };
    };
    return { settings, workspaceId, revision, save, firstSave };
  }

  it("holds the agent's save of another workspace's Workflow to what that workspace set", async () => {
    const t = await fixture(true);
    const before = (await t.revision()) ?? 0;
    expect(JSON.parse((await t.save("Nothing set")).answer ?? "null")).toMatchObject({
      saved: true
    });
    if (t.workspaceId === undefined) throw new Error("The Workflow has no workspace");
    t.settings.push({ operation: "assets.put", value: "deny", workspaceId: t.workspaceId });
    const { events, answer } = await t.save("Denied by its owner");
    expect(`${events}${answer ?? ""}`).toContain("A rule prevents this action here.");
    expect(await t.revision()).toBe(before + 1);
  }, 120_000);

  it("holds the agent's save of its own workspace's Workflow to what that workspace set", async () => {
    const t = await fixture(true, true);
    const before = (await t.revision()) ?? 0;
    if (t.workspaceId === undefined) throw new Error("The Workflow has no workspace");
    // The workspace's `allow` saves; its `deny` holds the save of its own chat too.
    t.settings.push({ operation: "assets.put", value: "allow", workspaceId: t.workspaceId });
    expect(JSON.parse((await t.save("Allowed")).answer ?? "null")).toMatchObject({ saved: true });
    t.settings.splice(0, 1, {
      operation: "assets.put",
      value: "deny",
      workspaceId: t.workspaceId
    });
    const { events, answer } = await t.save("Denied by its own workspace");
    expect(`${events}${answer ?? ""}`).toContain("A rule prevents this action here.");
    expect(await t.revision()).toBe(before + 1);
  }, 120_000);

  it("refuses, saves or holds the agent's save and first save as the setting on assets.put says", async () => {
    const t = await fixture();
    const before = (await t.revision()) ?? 0;
    for (const setting of [
      { operation: "assets.put", value: "deny", assetKind: WORKFLOW_ASSET_KIND },
      { operation: "assets.*", value: "deny" }
    ] satisfies CentralPolicySetting[]) {
      t.settings.splice(0, t.settings.length, setting);
      const { events, answer } = await t.save("Under deny");
      expect(`${events}${answer ?? ""}`, setting.operation).toContain(
        "A rule prevents this action here."
      );
      expect(answer ?? "").not.toContain('"saved":true');
      expect(await t.revision()).toBe(before);
    }

    // A setting of another kind of asset, or one that allows, saves.
    t.settings.splice(
      0,
      t.settings.length,
      { operation: "assets.put", value: "deny", assetKind: "agent" },
      { operation: "assets.put", value: "allow", assetKind: WORKFLOW_ASSET_KIND }
    );
    const { answer } = await t.save("Not meant");
    expect(JSON.parse(answer ?? "null")).toEqual({ saved: true, revision: before + 1 });

    // A first save that would create a Workflow is held to the setting too (NAV-2).
    t.settings.splice(0, t.settings.length, {
      operation: "assets.put",
      value: "deny",
      assetKind: WORKFLOW_ASSET_KIND
    });
    const denied = await t.firstSave("year-end");
    expect(denied.said).toContain("A rule prevents this action here.");
    expect(denied.stored).toBeUndefined();
    t.settings.splice(0);
    const created = await t.firstSave("year-end");
    expect(created.said).toContain('"created":true');
    expect(created.stored?.scope).toEqual({ kind: "workspace", workspaceId: expect.any(String) });

    // An approval holds the save, and nothing is saved until then.
    t.settings.push({ operation: "assets.put", value: "approval", assetKind: WORKFLOW_ASSET_KIND });
    const held = await t.save("Under approval");
    expect(held.answer).toBeUndefined();
    expect(held.events).toContain('"mode":"approval"');
    expect(await t.revision()).toBe(before + 1);
  }, 120_000);
});

// An administrator's setting on assets.put holds the agent's first save as it holds the same
// put through the API: it is asked of the kind and the owner the save creates, so a setting on
// a workspace applies to a save in its conversations and a setting on another kind does not
// (NAV-2, Platform Access check 44). The first case grew from the verifier's probe of PR 91.

const firstWorkflowConfig = (name: string) => ({
  name,
  manifest: {
    id: name,
    name,
    runAs: "workflow-runner",
    inputs: { type: "object" },
    outputs: { type: "object" },
    steps: [
      { id: "start", name: "Start by hand", type: "trigger", triggers: [{ kind: "manual" }] },
      { id: "result", name: "Result", type: "output", input: {} }
    ]
  }
});
const skillConfig = (name: string) => ({
  name,
  title: name,
  description: "A skill",
  content: "Guidance."
});

describe("a setting on assets.put against the agent's first save", () => {
  let open: TestInstance | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });

  /** An instance with the Shared Workspace Finance and the settings the case gives for it. */
  async function instanceWith(settingsFor: (finance: string) => CentralPolicySetting[]) {
    let settings: CentralPolicySetting[] = [];
    const config = createTestConfig({
      toolNames: [...PLATFORM_TOOL_NAMES],
      developmentAuth: {
        enabled: true,
        defaultUserId: "owner",
        users: [
          {
            id: "owner",
            externalUserId: "owner",
            displayLabel: "Owner",
            roles: ["user", "admin", "superadmin"]
          }
        ]
      }
    });
    config.modules = { assetManagement: { enabled: true }, workflows: { enabled: true } };
    config.administration.agentConfiguration.enabled = true;
    config.administration.agentConfiguration.allowSkillEditing = true;
    const app = await createTestInstance({
      config,
      env: {},
      tools: [],
      operations: { centralPolicySettings: () => settings }
    });
    open = app;
    const clientInstanceId = asClientInstanceId(config.clientInstance.id);
    await app.stores.apiAccess.createServicePrincipal({
      clientInstanceId,
      displayLabel: "workflow-runner"
    });
    const workspace = await app.call("workspaces.create", { payload: { name: "Finance" } });
    expect(workspace.statusCode, workspace.body).toBe(200);
    const finance = z.object({ id: z.string() }).parse(workspace.json()).id;
    settings = settingsFor(finance);
    /**
     * The agent's first save of the Workflow or skill `name`, in a private conversation of the
     * workspace or of the caller's own, and what was stored.
     */
    const firstSave = async (
      kind: typeof WORKFLOW_ASSET_KIND | "skill",
      name: string,
      collaborationWorkspaceId?: string
    ) => {
      const created = await app.call("conversations.create", {
        payload: {
          title: "New",
          ...(collaborationWorkspaceId ? { collaborationWorkspaceId, visibility: "private" } : {})
        }
      });
      const id = z.object({ id: z.string() }).parse(created.json()).id;
      const config = kind === WORKFLOW_ASSET_KIND ? firstWorkflowConfig(name) : skillConfig(name);
      const put = { kind, name, config };
      const started = await injectStartConversationRun(
        app,
        id,
        `/tool platform.assets.put ${JSON.stringify(put)}`
      );
      let drained = false;
      const observing = drainRunEvents(app, id, started.run.id).then(() => {
        drained = true;
      });
      // A new skill is live at once, so a save no setting refuses waits for its person, who
      // confirms it here.
      const runId = asAgentRunId(started.run.id);
      await waitUntil(
        async () =>
          drained ||
          (await app.stores.agentRuns.getAgentRun({ clientInstanceId, runId }))?.status ===
            "waiting_for_decision",
        "the save is decided or waits for its person",
        60_000
      );
      if (!drained) {
        const held = (await app.stores.operationRuns.list({ clientInstanceId })).find(
          (run) =>
            run.origin.kind === "agent" &&
            run.origin.agentRunId === runId &&
            run.status === "pending_confirmation"
        );
        if (!held) throw new Error("The save waits for no confirmation");
        const confirmed = await app.call("operations.decide", {
          params: { runId: held.id },
          payload: { decision: "confirm" }
        });
        expect(confirmed.statusCode, confirmed.body).toBe(200);
      }
      await observing;
      return app.stores.configAssets.getConfigAsset({ clientInstanceId, kind, name });
    };
    return { app, firstSave, finance };
  }

  it("refuses the first save of the kind and workspace the setting denies, as the API's put is refused", async () => {
    const { app, firstSave, finance } = await instanceWith((finance) => [
      { operation: "assets.put", value: "deny", assetKind: "skill", workspaceId: finance },
      { operation: "assets.put", value: "deny", assetKind: "agent" }
    ]);
    const api = await app.call("assets.put", {
      params: { kind: "skill", name: "close-guide" },
      payload: { config: skillConfig("close-guide"), workspaceId: finance, expectedRevision: null }
    });
    expect(api.statusCode).toBe(403);
    expect(api.json()).toMatchObject({ error: { code: "POLICY_DENIED" } });
    expect(await firstSave("skill", "month-guide", finance)).toBeUndefined();
    // Outside the workspace, or of another kind, the setting does not reach.
    expect(await firstSave("skill", "payroll-guide")).toBeDefined();
    expect(await firstSave(WORKFLOW_ASSET_KIND, "month-close", finance)).toMatchObject({
      scope: { kind: "workspace", workspaceId: finance }
    });
  }, 120_000);
});
