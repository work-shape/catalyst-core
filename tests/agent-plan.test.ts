import { asAgentRunId, asClientInstanceId, UPDATE_PLAN_TOOL_NAME } from "@work-shape/catalyst-core";
import { createUpdatePlanTool } from "@work-shape/catalyst-tool-execution";
import { expect, it } from "vitest";
import { waitUntil } from "./support/assertions";
import { injectStartConversationRun } from "./support/chat-server-run-harness";
import { createTestConfig } from "./support/fixtures";
import { createToolCallingModel, TOOL_CALLING_MODEL_PROVIDER } from "./support/held-model";
import { createTestInstance, getTestConfig } from "./support/test-instance";

// The agent's plan (module `agentPlan`): `update_plan` takes the whole list of steps and changes
// nothing. The switch is off by default, and off, no agent is offered the tool.

const plan = {
  steps: [
    { id: "read", text: "Read the three offers", status: "completed" },
    { id: "compare", text: "Compare prices and terms", status: "in_progress" },
    { id: "write", text: "Write the recommendation", status: "pending" }
  ]
};

/** One run of an agent that lists no tools, on an instance with the given switch. */
async function runWith(switchOn: boolean | undefined, message: string) {
  const model = createToolCallingModel();
  const config = createTestConfig({ toolNames: [], tools: [] });
  if (switchOn !== undefined) config.modules.agentPlan = { enabled: switchOn };
  config.infrastructure.models = {
    local: { provider: TOOL_CALLING_MODEL_PROVIDER, model: "local" }
  };
  const app = await createTestInstance({ config, tools: [], capabilities: [model.capability] });
  try {
    const clientInstanceId = asClientInstanceId(getTestConfig(app).clientInstance.id);
    const created = await app.call("conversations.create", { payload: { title: "Offers" } });
    const conversation = created.json<{ id: string }>();
    const started = await injectStartConversationRun(app, conversation.id, message);
    await waitUntil(
      async () =>
        (
          await app.stores.agentRuns.getAgentRun({
            clientInstanceId,
            runId: asAgentRunId(started.run.id)
          })
        )?.status === "completed",
      "the run completes"
    );
    const offered = (model.requests[0]?.tools ?? []).flatMap((tool) =>
      "name" in tool ? [tool.name] : []
    );
    const operationRuns = await app.stores.operationRuns.list({ clientInstanceId });
    return { offered, operationRuns, requests: model.requests };
  } finally {
    await app.close();
  }
}

it("offers the plan tool only where the switch is on, and changes no other offer", async () => {
  const without = await runWith(undefined, "Hello");
  const off = await runWith(false, "Hello");
  const on = await runWith(true, "Hello");

  expect(without.offered).not.toContain(UPDATE_PLAN_TOOL_NAME);
  expect(off.offered).toEqual(without.offered);
  expect(on.offered.filter((name) => name !== UPDATE_PLAN_TOOL_NAME)).toEqual(without.offered);
  expect(on.offered).toContain(UPDATE_PLAN_TOOL_NAME);
});

it("takes the whole plan at once without an approval", async () => {
  const ran = await runWith(true, `/tool ${UPDATE_PLAN_TOOL_NAME} ${JSON.stringify(plan)}`);

  expect(ran.operationRuns.filter((run) => run.operation === UPDATE_PLAN_TOOL_NAME)).toMatchObject([
    { status: "done" }
  ]);
  // The model goes on with the tool's answer: the run did not wait for anybody.
  expect(ran.requests).toHaveLength(2);
});

it("refuses a step of more than 120 characters and two steps with one id", () => {
  const { inputSchema } = createUpdatePlanTool();
  const step = (id: string, text: string) => ({ id, text, status: "pending" });

  expect(inputSchema.safeParse(plan).success).toBe(true);
  expect(inputSchema.safeParse({ steps: [step("a", "x".repeat(120))] }).success).toBe(true);
  expect(inputSchema.safeParse({ steps: [step("a", "x".repeat(121))] }).success).toBe(false);
  expect(inputSchema.safeParse({ steps: [step("a", "One"), step("a", "Two")] }).success).toBe(
    false
  );
  expect(
    inputSchema.safeParse({ steps: [{ id: "a", text: "One", status: "waiting" }] }).success
  ).toBe(false);
});
