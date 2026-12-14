import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  asAgentRunId,
  asClientInstanceId,
  asConversationId,
  type AgentRunStatus,
  type CentralPolicySetting,
  type OperationRun
} from "@work-shape/catalyst-core";
import { defineTool, toolSuccess } from "@work-shape/catalyst-tool-sdk";
import {
  createWorkspaceToolDefinitions,
  toolOperation,
  WorkspaceCommandService
} from "@work-shape/catalyst-tool-execution";
import { required, waitUntil } from "./support/assertions";
import { injectStartConversationRun } from "./support/chat-server-run-harness";
import { createTestConfig } from "./support/fixtures";
import { createToolCallingModel, TOOL_CALLING_MODEL_PROVIDER } from "./support/held-model";
import { MemoryObjectStorage } from "./support/memory-object-storage";
import {
  createTestInstance,
  getTestAgentRunJobs,
  getTestConfig,
  type TestInstance
} from "./support/test-instance";
import { withTestSql } from "./support/test-sql";

// CS-9b, Felix 2026-12-14: once a chat holds data of the person's own Connections, an agent's
// change is at least `confirm` only where it can carry that data to other people or outside. A
// change that stays with the person (the chat's own workspace, their own Connection) follows the
// ordinary policy in a chat only they read: the admin's `allow` runs it, and "Always allow"
// is offered and holds. A shared target and an outward change still ask, without "Always allow",
// and the card says why.

const executed: string[] = [];
const tool = (name: string, extra: Partial<Parameters<typeof defineTool>[0]>) =>
  defineTool({
    name,
    effect: "changing",
    permission: { mode: "allow" },
    description: `Changes ${name}.`,
    inputSchema: z.object({ text: z.string() }),
    ...extra,
    execute(input: { text: string }) {
      executed.push(`${name}:${input.text}`);
      return toolSuccess({ changed: input.text });
    }
  });
/** A change of what the person alone holds, as a workspace tool and an own Connection declare. */
const own = tool("demo.own_write", { changeClass: "reversible", reachesOwnOnly: true });
/** A change of a target others see, as a shared Connection's write. */
const shared = tool("demo.shared_write", { changeClass: "reversible" });
/** An outward change never stays with the person, whatever else it declares. */
const outward = tool("demo.send", { changeClass: "outward", reachesOwnOnly: true });
const tools = [own, shared, outward];
const central: CentralPolicySetting[] = [
  { operation: own.name, value: "confirm" },
  { operation: shared.name, value: "confirm" },
  // The admin lets it run without asking: only the personal-data floor holds it.
  { operation: outward.name, value: "allow" }
];
const model = createToolCallingModel();

function person(id: string) {
  return {
    id,
    externalUserId: id,
    displayLabel: id,
    roles: ["user", "admin", "superadmin"],
    permissionRefs: ["demo-tools"]
  };
}

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function fixture() {
  executed.length = 0;
  const workspaceObjectRoot = await mkdtemp(join(tmpdir(), "catalyst-personal-floor-"));
  const names = [...tools.map((entry) => entry.name), "workspace.write_file"];
  const config = createTestConfig({
    executionWorkspaces: { enabled: true },
    workspaceObjectRoot,
    tools: names.map((name) => ({ name, enabled: true })),
    toolNames: names,
    developmentAuth: { enabled: true, users: [person("user-1")], defaultUserId: "user-1" }
  });
  config.infrastructure.models = {
    local: { provider: TOOL_CALLING_MODEL_PROVIDER, model: "local" }
  };
  const app: TestInstance = await createTestInstance({
    config,
    env: {},
    capabilities: [model.capability],
    tools,
    operations: { centralPolicySettings: () => central },
    startAgentRunJobs: false
  });
  close = async () => {
    await app.close();
    await rm(workspaceObjectRoot, { recursive: true, force: true });
  };
  const jobs = getTestAgentRunJobs(app);
  const clientInstanceId = asClientInstanceId(getTestConfig(app).clientInstance.id);
  const headers = { "x-dev-user-id": "user-1" };
  const userId = z
    .object({ id: z.string() })
    .parse((await app.call("me.get", { headers })).json()).id;
  const statusOf = async (runId: string): Promise<AgentRunStatus> =>
    required(
      await app.stores.agentRuns.getAgentRun({ clientInstanceId, runId: asAgentRunId(runId) })
    ).status;
  const settled = (runId: string, statuses: AgentRunStatus[]) =>
    waitUntil(
      async () => {
        await jobs.runDue();
        return statuses.includes(await statusOf(runId));
      },
      `the run is ${statuses.join(" or ")}`
    );
  return {
    stores: app.stores,
    clientInstanceId,
    /**
     * The person's agent calls `name` once in a new private chat of theirs, which holds data of
     * their personal Connections where `personalData` says so.
     */
    async call(name: string, input: Record<string, unknown>, personalData = true) {
      const created = await app.call("conversations.create", {
        payload: { title: "Personal data", visibility: "private" },
        headers
      });
      const conversationId = z.object({ id: z.string() }).parse(created.json()).id;
      if (personalData) {
        await app.stores.conversations.markPersonalData({
          clientInstanceId,
          conversationId: asConversationId(conversationId),
          userId,
          at: new Date().toISOString()
        });
      }
      const started = await injectStartConversationRun(
        app,
        conversationId,
        `/tool ${name} ${JSON.stringify(input)}`,
        { headers }
      );
      // Started in the person's own signed-in session, which development sign-in is not.
      await withTestSql(
        (sql) =>
          sql`update agent_runs set authorization_context = authorization_context || '{"personalConnectionsAllowed": true}'::jsonb where id = ${started.run.id}`
      );
      await settled(started.run.id, ["completed", "waiting_for_decision", "failed"]);
      const calls = (await app.stores.operationRuns.list({ clientInstanceId })).filter(
        (run) => run.origin.kind === "agent" && run.origin.agentRunId === started.run.id
      );
      const waiting: OperationRun | undefined = calls.find(
        (run) => run.status === "pending_confirmation"
      );
      const requested = (
        await app.stores.agentRuns.listRunObservations({
          clientInstanceId,
          runId: asAgentRunId(started.run.id)
        })
      )
        .map((observation) => observation.payload)
        .filter((event) => event.type === "tool_decision_requested")
        .at(-1);
      return { runId: started.run.id, calls, waiting, requested };
    },
    async alwaysAllow(call: { runId: string; waiting?: OperationRun }) {
      const decided = await app.call("operations.decide", {
        params: { runId: required(call.waiting).id },
        payload: { decision: "confirm", alwaysAllow: true },
        headers
      });
      expect(decided.statusCode, decided.body).toBe(200);
      await settled(call.runId, ["completed"]);
    }
  };
}

describe("a chat that holds data of the person's own Connections (CS-9b)", () => {
  it("runs a write into its own workspace without asking", async () => {
    const f = await fixture();
    const wrote = await f.call("workspace.write_file", { path: "tmp/notes.md", content: "Hi" });
    expect(wrote.waiting).toBeUndefined();
    expect(wrote.calls).toMatchObject([{ operation: "workspace.write_file", status: "done" }]);
  });

  it("offers Always allow for a change that stays with the person, and it holds", async () => {
    const f = await fixture();
    const asked = await f.call(own.name, { text: "one" });
    expect(required(asked.waiting).offersAlwaysAllow).toBe(true);
    expect(asked.requested).toMatchObject({ alwaysAllow: true });
    expect(asked.requested).not.toHaveProperty("alwaysAllowWithheld");
    await f.alwaysAllow(asked);

    const next = await f.call(own.name, { text: "two" });
    expect(next.waiting).toBeUndefined();
    expect(executed).toEqual([`${own.name}:one`, `${own.name}:two`]);
  });

  it("asks once, without Always allow, before a change others see or one that goes out", async () => {
    const f = await fixture();
    for (const name of [shared.name, outward.name]) {
      const asked = await f.call(name, { text: "x" });
      expect(required(asked.waiting).offersAlwaysAllow, name).toBeUndefined();
      expect(asked.requested, name).toMatchObject({ alwaysAllowWithheld: "personal_data" });
      expect(asked.requested, name).not.toHaveProperty("alwaysAllow");
    }
    expect(executed).toEqual([]);

    // Without the chat's personal data the floor is gone: the same calls go by the policy.
    expect(
      required((await f.call(shared.name, { text: "y" }, false)).waiting).offersAlwaysAllow
    ).toBe(true);
    expect((await f.call(outward.name, { text: "z" }, false)).waiting).toBeUndefined();
    expect(executed).toEqual([`${outward.name}:z`]);
  });

  it("is told by the workspace tools themselves that their changes stay in the chat", async () => {
    const f = await fixture();
    const unused = () => Promise.reject(new Error("not called"));
    const service = new WorkspaceCommandService({
      store: f.stores,
      objectStore: new MemoryObjectStorage(),
      fileStore: new MemoryObjectStorage(),
      // Only their presence matters: with them the PDF and the download tool are offered too.
      htmlPdf: { render: unused },
      webDownload: { download: unused },
      now: () => new Date().toISOString()
    });
    const changing = createWorkspaceToolDefinitions({ service })
      .map((definition) => toolOperation(definition, { clientInstanceId: f.clientInstanceId }))
      .filter((definition) => definition.effect === "changing");
    expect(changing.map((definition) => definition.name)).toEqual(
      expect.arrayContaining(["workspace.write_file", "workspace.html_to_pdf", "web_download"])
    );
    for (const definition of changing) {
      // A download fetches an address the agent names: that is a way out.
      expect(definition.reachesOwnOnly, definition.name).toBe(
        definition.name === "web_download" ? undefined : true
      );
    }
  });
});
