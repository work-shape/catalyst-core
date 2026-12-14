import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  asAgentRunId,
  asClientInstanceId,
  asConversationId,
  CONVERSATION_RENAME_TOOL_NAME,
  createPlatformId,
  defineProvider,
  type AgentRun,
  type AgentRunStatus,
  type CentralPolicySetting
} from "@work-shape/catalyst-core";
import type { ClientInstanceCapability } from "@work-shape/catalyst-client-assembly";
import {
  DETERMINISTIC_CAPABILITIES,
  modelContentText,
  modelContentWords,
  parseToolInput,
  type ModelAdapterFactory,
  type ModelAdapterRequest,
  type ModelCompletion
} from "@work-shape/catalyst-model-provider";
import { defineTool, toolSuccess } from "@work-shape/catalyst-tool-sdk";
import { deferred, required, waitUntil } from "./support/assertions";
import { injectStartConversationRun } from "./support/chat-server-run-harness";
import { createTestConfig, personalConversationListInput } from "./support/fixtures";
import { createTestInstance, getTestConfig, type TestInstance } from "./support/test-instance";
import { withTestSql } from "./support/test-sql";
import { applyAtCurrentRevisions } from "./support/asset-revisions";

// CR-1: an agent hands sub-tasks to subagents with `run_agent`. Checks 90, 92, 93, 95, 97 and
// 98 of events-workflows-and-guardrails.md, through a running instance and its workers; CR-3m's
// model and the tool generated per run, check 165.

const SUBAGENT_MODEL_PROVIDER = "subagent-test";
const executed: string[] = [];
const change = defineTool({
  name: "demo.change",
  effect: "changing",
  permission: { mode: "allow" },
  description: "Changes something.",
  inputSchema: z.object({ text: z.string() }),
  outputSchema: z.object({ changed: z.string() }),
  execute(input) {
    executed.push(input.text);
    return toolSuccess({ changed: input.text });
  }
});

const noUsage: ModelCompletion["usage"] = {
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  source: "not_reported",
  webSearchCallCount: 0
};

/**
 * The tool-calling model of the decision tests, with a hold: it makes every call a message
 * lists, one `/tool <name> <json>` per line, answers with the results once they follow, and
 * answers a message that says `/hold` only when the test releases it.
 */
function createSubagentModel() {
  const requests: ModelAdapterRequest[] = [];
  let hold = deferred<void>();
  let failedOnce = false;
  const answerTo = (request: ModelAdapterRequest): ModelCompletion => {
    requests.push(request);
    const lastUser = request.messages.findLastIndex((message) => message.role === "user");
    const results = request.messages
      .slice(lastUser + 1)
      .filter((message) => message.role === "tool")
      .map((message) => modelContentText(message.content));
    const answer = { toolCalls: [], sources: [], citations: [], usage: noUsage };
    const said = modelContentWords(request.messages[lastUser]?.content ?? "");
    // A message that says `/fail-once` fails its first answer to tool results, as a provider
    // that goes down after the subagents ended.
    if (results.length > 0 && said.includes("/fail-once") && !failedOnce) {
      failedOnce = true;
      throw new Error("The provider is down");
    }
    if (results.length > 0) {
      // This scripted parent can only make the call when its child's answer preserved the
      // operation. It deliberately does not infer the operation from the child's task.
      if (said.startsWith("/relay-confirmation") && results.length === 1) {
        const child = z.object({ answer: z.string() }).safeParse(JSON.parse(results[0] ?? "{}"));
        const operation = child.success
          ? child.data.answer.match(/"operation"\s*:\s*"([^"\n]+)"/u)?.[1]
          : undefined;
        if (operation) {
          return {
            ...answer,
            text: "",
            toolCalls: [
              {
                toolCallId: createPlatformId("toolcall"),
                toolName: operation,
                input: { text: "one" }
              }
            ]
          };
        }
      }
      return { ...answer, text: `Tool work completed:\n\n${results.join("\n\n")}` };
    }
    const toolCalls = said.split("\n").flatMap((line) => {
      const [, toolName, json = "{}"] = line.trim().match(/^\/tool\s+(\S+)\s*(.*)$/u) ?? [];
      return toolName
        ? [{ toolCallId: createPlatformId("toolcall"), toolName, ...parseToolInput(json) }]
        : [];
    });
    return toolCalls.length > 0
      ? { ...answer, text: "", toolCalls }
      : { ...answer, text: `I received: ${said}` };
  };
  const provider = defineProvider({
    port: "models",
    type: SUBAGENT_MODEL_PROVIDER,
    configSchema: z.object({}),
    external: false,
    create(): ModelAdapterFactory {
      return () => ({
        capabilities: () => DETERMINISTIC_CAPABILITIES,
        complete: async (request) => answerTo(request),
        async *stream(request) {
          const completion = answerTo(request);
          if (completion.text === "I received: /hold") await hold.promise;
          if (completion.text) yield { type: "text_delta", delta: completion.text };
          yield { type: "completed", completion };
        }
      });
    },
    check: async () => ({ ok: true }),
    describe() {
      return {};
    }
  });
  const capability: ClientInstanceCapability = {
    name: "subagent-model",
    providers: [provider],
    create: () => ({})
  };
  return {
    capability,
    requests,
    release() {
      hold.resolve();
    },
    reset() {
      requests.length = 0;
      hold = deferred<void>();
      failedOnce = false;
    }
  };
}

const model = createSubagentModel();

async function fixture(
  policies: CentralPolicySetting[] = [],
  unattended = false,
  modelBindings?: NonNullable<Parameters<typeof createTestConfig>[0]>["modelBindings"],
  workerSlots?: number
) {
  executed.length = 0;
  model.reset();
  const config = createTestConfig({
    tools: [{ name: change.name, enabled: true }],
    toolNames: ["run_agent", change.name, CONVERSATION_RENAME_TOOL_NAME],
    ...(modelBindings ? { modelBindings } : {})
  });
  config.infrastructure.models = { local: { provider: SUBAGENT_MODEL_PROVIDER, model: "local" } };
  const app: TestInstance = await createTestInstance({
    config,
    env: workerSlots ? { AGENT_RUN_WORKER_CONCURRENCY: String(workerSlots) } : {},
    capabilities: [model.capability],
    tools: [change],
    operations: { centralPolicySettings: () => policies },
    // Nobody watches the runs, as for a scheduled start (EW-8): a subagent's run still is not.
    ...(unattended ? { unattendedRuns: () => true } : {})
  });
  const clientInstanceId = asClientInstanceId(getTestConfig(app).clientInstance.id);
  const agentRun = async (runId: string): Promise<AgentRun> =>
    required(
      await app.stores.agentRuns.getAgentRun({ clientInstanceId, runId: asAgentRunId(runId) })
    );
  const events = async (runId: string) =>
    (
      await app.stores.agentRuns.listRunObservations({
        clientInstanceId,
        runId: asAgentRunId(runId)
      })
    ).map((observation) => observation.payload);
  return {
    app,
    clientInstanceId,
    agentRun,
    events,
    until: (runId: string, status: AgentRunStatus) =>
      waitUntil(async () => (await agentRun(runId)).status === status, `the run is ${status}`),
    /** A new conversation with one message to the agent. */
    async say(text: string) {
      const created = await app.call("conversations.create", { payload: { title: "Split" } });
      const conversationId = created.json<{ id: string }>().id;
      const started = await injectStartConversationRun(app, conversationId, text);
      return { conversationId, runId: started.run.id };
    },
    async subagents(conversationId: string) {
      const listed = await app.call("conversations.subagents.list", {
        params: { conversationId }
      });
      expect(listed.statusCode, listed.body).toBe(200);
      return listed.json<{
        items: Array<{
          runId: string;
          threadId: string;
          toolCallId: string;
          agentName: string;
          description: string;
          status: AgentRunStatus;
          actionCount: number;
        }>;
      }>().items;
    },
    /** The children a parent started, from its `subagent_started` events, in call order. */
    async children(parentRunId: string) {
      return (await events(parentRunId)).flatMap((event) =>
        event.type === "subagent_started" ? [event] : []
      );
    },
    /** Where a run stands in its tree, as stored: the domain run carries its parent only. */
    lineage: (runId: string) =>
      withTestSql(
        (sql) => sql<Array<{ rootRunId: string | null; depth: number }>>`
          select root_run_id as "rootRunId", depth from agent_runs where id = ${runId}`
      ).then((rows) => required(rows[0])),
    /** The `agent_run.execute` jobs of these runs that have not ended. */
    openJobs: (runIds: readonly string[]) =>
      withTestSql(
        (sql) => sql<Array<{ subject: string; status: string }>>`
          select subject, status from platform_jobs
          where kind = 'agent_run.execute' and subject = any(${[...runIds]})
            and status in ('queued', 'running')`
      ).then((rows) => rows.map((row) => ({ subject: row.subject, status: row.status }))),
    /** What the model was asked for a conversation whose first message is `text`. */
    requestsFor: (text: string) =>
      model.requests.filter(
        (request) =>
          modelContentWords(
            request.messages.find((message) => message.role === "user")?.content ?? ""
          ) === text
      )
  };
}

const runAgent = (input: Record<string, unknown>) => `/tool run_agent ${JSON.stringify(input)}`;

describe("subagents of a chat agent", () => {
  it("starts three in one step, waits for them without a job and answers with all three", async () => {
    const f = await fixture();
    const message = [
      runAgent({ description: "Markt", task: "Research the market." }),
      runAgent({ description: "Kosten", task: "Research the costs." }),
      runAgent({ description: "Recht", task: "Research the law." })
    ].join("\n");
    const said = await f.say(message);
    await f.until(said.runId, "completed");

    const children = await f.children(said.runId);
    expect(children.map((child) => child.description)).toEqual(["Markt", "Kosten", "Recht"]);
    for (const child of children) {
      expect(await f.agentRun(child.subagentRunId)).toMatchObject({
        status: "completed",
        parentRunId: said.runId,
        conversationId: child.threadId
      });
      expect(await f.lineage(child.subagentRunId)).toEqual({ rootRunId: said.runId, depth: 1 });
    }
    // One wake: the model was asked once for the step that started them and once after.
    expect(f.requestsFor(message)).toHaveLength(2);
    const parentEvents = await f.events(said.runId);
    expect(parentEvents.filter((event) => event.type === "run_completed")).toHaveLength(1);
    const answer = required(
      parentEvents.filter((event) => event.type === "message_completed").at(-1)
    );
    for (const task of ["Research the market.", "Research the costs.", "Research the law."]) {
      expect(JSON.stringify(answer)).toContain(`I received: ${task}`);
    }
    await waitUntil(
      async () =>
        (await f.openJobs([said.runId, ...children.map((child) => child.subagentRunId)])).length ===
        0,
      "no job of the parent or its children is left"
    );

    // The panel lists them; the conversation list shows the root alone.
    const listed = await f.subagents(said.conversationId);
    expect(listed.map((item) => item.description).sort()).toEqual(["Kosten", "Markt", "Recht"]);
    expect(listed.every((item) => item.status === "completed")).toBe(true);
    expect(listed.every((item) => item.agentName === "test_agent")).toBe(true);
    const conversations = await f.app.call(
      "conversations.list",
      await personalConversationListInput(f.app)
    );
    const listedIds = conversations
      .json<{ items: Array<{ id: string }> }>()
      .items.map((item) => item.id);
    expect(listedIds).toContain(said.conversationId);
    for (const child of children) expect(listedIds).not.toContain(child.threadId);

    // A thread reads through its root: the task is its first message.
    const thread = await f.app.call("conversations.thread.get", {
      params: { conversationId: required(children[0]).threadId }
    });
    expect(thread.statusCode, thread.body).toBe(200);
    const snapshot = thread.json<{
      conversation: { title: string };
      messages: Array<{ role: string; text: string }>;
    }>();
    expect(snapshot.conversation.title).toBe("Markt");
    expect(snapshot.messages[0]).toMatchObject({ role: "user", text: "Research the market." });
    await f.app.close();
  });

  it("lists how many actions each subagent ran, so no client reads their threads to count", async () => {
    const f = await fixture();
    try {
      const said = await f.say(
        [
          runAgent({ description: "Change", task: `/tool ${change.name} {"text":"one"}` }),
          runAgent({ description: "Read", task: "Research the market." })
        ].join("\n")
      );
      await f.until(said.runId, "completed");
      const listed = await f.subagents(said.conversationId);
      expect(
        Object.fromEntries(listed.map((item) => [item.description, item.actionCount]))
      ).toEqual({ Change: 1, Read: 0 });
    } finally {
      await f.app.close();
    }
  });

  it("gives up the parent's worker slot while it waits, so two parents of four on two slots finish", async () => {
    const f = await fixture([], false, undefined, 2);
    // Each child holds its model call until the test releases it.
    const message = ["Eins", "Zwei", "Drei", "Vier"]
      .map((description) => runAgent({ description, task: "/hold" }))
      .join("\n");
    const parents = [await f.say(message), await f.say(message)];
    for (const parent of parents) await f.until(parent.runId, "waiting_for_subagents");
    const children = (
      await Promise.all(parents.map(async (parent) => f.children(parent.runId)))
    ).flat();
    expect(children).toHaveLength(8);
    const childIds = children.map((child) => child.subagentRunId);

    // Both parents wait without a job, so both slots go to children: a parent that kept its
    // slot would leave one child running, and two such parents none.
    await waitUntil(async () => {
      const statuses = await Promise.all(childIds.map(async (id) => (await f.agentRun(id)).status));
      return statuses.filter((status) => status === "running").length === 2;
    }, "two children run at once");
    expect(await f.openJobs(parents.map((parent) => parent.runId))).toEqual([]);

    model.release();
    for (const parent of parents) await f.until(parent.runId, "completed");
    for (const id of childIds) expect((await f.agentRun(id)).status).toBe("completed");
    await f.app.close();
  });

  it("refuses every write of the conversation routes on a thread", async () => {
    const f = await fixture();
    const said = await f.say(runAgent({ description: "Eins", task: "Do one thing." }));
    await f.until(said.runId, "completed");
    const threadId = required((await f.children(said.runId))[0]).threadId;
    const params = { conversationId: threadId };
    const writes = await Promise.all([
      f.app.call("conversations.runs.start", {
        params,
        payload: { idempotencyKey: "thread-start", message: { text: "More" } }
      }),
      f.app.call("conversations.rename", { params, payload: { title: "Other" } }),
      f.app.call("conversations.delete", { params }),
      f.app.call("conversations.move", {
        params,
        payload: { collaborationWorkspaceId: "anywhere" }
      })
    ]);
    for (const write of writes) {
      expect(write.statusCode, write.body).toBe(409);
      expect(write.body).toContain("run_thread");
    }
    await f.app.close();
  });

  it("refuses a rename by a subagent, and leaves its thread and the root as they are", async () => {
    const f = await fixture();
    const rename = `/tool ${CONVERSATION_RENAME_TOOL_NAME} ${JSON.stringify({ title: "Other" })}`;
    const said = await f.say(runAgent({ description: "Name it", task: rename }));
    await f.until(said.runId, "completed");
    const child = required((await f.children(said.runId))[0]);
    await f.until(child.subagentRunId, "completed");

    const failed = (await f.events(child.subagentRunId)).filter(
      (event) => event.type === "tool_call_failed"
    );
    expect(failed).toHaveLength(1);
    expect(JSON.stringify(failed)).toContain("A subagent's thread is read only");
    const titleOf = async (conversationId: string) =>
      (
        await f.app.stores.conversations.getConversation(
          f.clientInstanceId,
          asConversationId(conversationId)
        )
      )?.title;
    expect(await titleOf(child.threadId)).toBe("Name it");
    expect(await titleOf(said.conversationId)).toBe("Split");
    await f.app.close();
  });

  it.each([
    ["", false],
    [" with the runtime marked unattended (operations check 38)", true]
  ] as const)(
    "answers a call needing a confirmation in a child as confirmation_required%s",
    async (_, unattended) => {
      const f = await fixture([{ operation: change.name, value: "confirm" }], unattended);
      const task = `/tool demo.change ${JSON.stringify({ text: "one" })}`;
      const said = await f.say(runAgent({ description: "Ändern", task }));
      await f.until(said.runId, "completed");

      const child = required((await f.children(said.runId))[0]);
      expect(await f.agentRun(child.subagentRunId)).toMatchObject({ status: "completed" });
      expect(executed).toEqual([]);
      // No card and no decision: the child read the refusal and went on.
      const childEvents = await f.events(child.subagentRunId);
      expect(childEvents.some((event) => event.type === "tool_decision_requested")).toBe(false);
      const refused = required(
        childEvents.find(
          (event) => event.type === "tool_call_failed" || event.type === "tool_call_completed"
        )
      );
      expect(JSON.stringify(refused)).toContain("confirmation_required");
      expect(JSON.stringify(refused)).toContain(change.name);
      const pending = (
        await f.app.stores.operationRuns.list({ clientInstanceId: f.clientInstanceId })
      )
        .filter(
          (run) => run.origin.kind === "agent" && run.origin.agentRunId === child.subagentRunId
        )
        .filter((run) => run.status === "pending_confirmation");
      expect(pending).toEqual([]);
      await f.app.close();
    }
  );

  it("ACCEPT-FIX-10b: relays a child's refused operation to the parent and reaches confirmation", async () => {
    const f = await fixture([{ operation: change.name, value: "confirm" }]);
    try {
      const task = `/tool ${change.name} ${JSON.stringify({ text: "one" })}`;
      const said = await f.say(`/relay-confirmation\n${runAgent({ description: "Change", task })}`);
      const calls = () => f.app.stores.operationRuns.list({ clientInstanceId: f.clientInstanceId });
      await waitUntil(
        async () =>
          (await calls()).some(
            (run) => run.operation === change.name && run.status === "pending_confirmation"
          ),
        "the parent received the operation and made the call for confirmation"
      );
      const children = await f.children(said.runId);
      const child = required(children[0]);
      expect(children).toHaveLength(1);
      expect(await f.agentRun(child.subagentRunId)).toMatchObject({ status: "completed" });
      expect(executed).toEqual([]);
      const waiting = required(
        (await calls()).find((run) => run.status === "pending_confirmation")
      );
      expect(waiting.origin).toMatchObject({ kind: "agent", agentRunId: said.runId });
      const parentRequest = required(
        f.requestsFor(`/relay-confirmation\n${runAgent({ description: "Change", task })}`).at(-1)
      );
      const parentAnswer = parentRequest.messages
        .filter((message) => message.role === "tool")
        .map((message) => modelContentText(message.content))
        .join("\n");
      expect(parentAnswer).toContain(change.name);
      expect(parentAnswer).toContain("still");
      const decided = await f.app.call("operations.decide", {
        params: { runId: waiting.id },
        payload: { decision: "confirm" }
      });
      expect(decided.statusCode, decided.body).toBe(200);
      await f.until(said.runId, "completed");
      expect(executed).toEqual(["one"]);
    } finally {
      await f.app.close();
    }
  });

  it("starts a subagent once its person confirmed the run_agent call", async () => {
    const f = await fixture([{ operation: "agents.run", value: "confirm" }]);
    const said = await f.say(runAgent({ description: "Bestätigt", task: "Research once." }));
    const calls = () =>
      f.app.stores.operationRuns
        .list({ clientInstanceId: f.clientInstanceId })
        .then((runs) =>
          runs.filter((run) => run.origin.kind === "agent" && run.origin.agentRunId === said.runId)
        );
    await waitUntil(
      async () => (await calls()).some((run) => run.status === "pending_confirmation"),
      "the run_agent call waits for a confirmation"
    );
    const waiting = required((await calls()).find((run) => run.status === "pending_confirmation"));
    expect(waiting.operation).toBe("agents.run");
    expect(await f.children(said.runId)).toEqual([]);

    const decided = await f.app.call("operations.decide", {
      params: { runId: waiting.id },
      payload: { decision: "confirm" }
    });
    expect(decided.statusCode, decided.body).toBe(200);
    await f.until(said.runId, "completed");

    const child = required((await f.children(said.runId))[0]);
    expect(await f.agentRun(child.subagentRunId)).toMatchObject({
      status: "completed",
      parentRunId: said.runId
    });
    expect(
      (await calls()).find((run) => run.id === waiting.id)?.status,
      "the confirmed call ran"
    ).toBe("done");
    const answer = required(
      (await f.events(said.runId)).filter((event) => event.type === "message_completed").at(-1)
    );
    expect(JSON.stringify(answer)).toContain("I received: Research once.");
    await f.app.close();
  });

  it("refuses an agent outside the list, a fifth call in a step and a reserved field", async () => {
    const f = await fixture();
    // The refused calls come first: they start nothing, so the step's limit is not yet reached.
    const message = [
      runAgent({ description: "F", task: "Task F.", agent: "nobody" }),
      runAgent({ description: "G", task: "Task G.", background: true }),
      ...["A", "B", "C", "D", "E"].map((name) =>
        runAgent({ description: name, task: `Task ${name}.` })
      )
    ].join("\n");
    const said = await f.say(message);
    await f.until(said.runId, "completed");

    const children = await f.children(said.runId);
    expect(children.map((child) => child.description)).toEqual(["A", "B", "C", "D"]);
    const failures = (await f.events(said.runId)).flatMap((event) =>
      event.type === "tool_call_failed" ? [JSON.stringify(event)] : []
    );
    expect(failures.some((failure) => failure.includes("subagent_limit"))).toBe(true);
    expect(failures.some((failure) => failure.includes("agent_not_available"))).toBe(true);
    expect(failures.some((failure) => failure.includes("background"))).toBe(true);
    // A subagent is never offered run_agent.
    const childRequest = required(f.requestsFor("Task A.")[0]);
    const offered = childRequest.tools.map((tool) => tool.name);
    expect(offered).toContain(change.name);
    expect(offered).not.toContain("run_agent");
    await f.app.close();
  });

  it("counts a child's model calls to the person and the root's workspace", async () => {
    const f = await fixture();
    const said = await f.say(runAgent({ description: "Zählen", task: "Count this." }));
    await f.until(said.runId, "completed");
    const child = required((await f.children(said.runId))[0]);
    const root = required(
      await f.app.stores.conversations.getConversation(
        f.clientInstanceId,
        asConversationId(said.conversationId)
      )
    );
    const events = await f.app.stores.usage.listModelUsageEvents({
      clientInstanceId: f.clientInstanceId
    });
    const ofChild = events.filter((event) => event.agentRunId === child.subagentRunId);
    expect(ofChild.length).toBeGreaterThan(0);
    for (const event of ofChild) {
      expect(event).toMatchObject({
        conversationId: child.threadId,
        userId: (await f.agentRun(said.runId)).ownerUserId,
        collaborationWorkspaceId: root.collaborationWorkspaceId
      });
    }
    await f.app.close();
  });
});

describe("trying a failed parent again (RETRY-1)", () => {
  it("goes on from the subagents the failed attempt finished and starts none again", async () => {
    const f = await fixture();
    const message = [
      runAgent({ description: "Markt", task: "Research the market." }),
      runAgent({ description: "Kosten", task: "Research the costs." }),
      "/fail-once"
    ].join("\n");
    const said = await f.say(message);
    await f.until(said.runId, "failed");
    expect(await f.children(said.runId)).toHaveLength(2);

    const retried = await f.app.call("conversations.runs.start", {
      params: { conversationId: said.conversationId },
      payload: { idempotencyKey: "retry", retryRunId: said.runId, message: { text: "" } }
    });
    expect(retried.statusCode, retried.body).toBe(200);
    const retryRunId = retried.json<{ run: { id: string } }>().run.id;
    await f.until(retryRunId, "completed");

    expect(await f.children(retryRunId)).toEqual([]);
    expect(await f.subagents(said.conversationId)).toHaveLength(2);
    const answer = required(
      (await f.events(retryRunId)).filter((event) => event.type === "message_completed").at(-1)
    );
    for (const task of ["Research the market.", "Research the costs."]) {
      expect(JSON.stringify(answer)).toContain(`I received: ${task}`);
    }
    await f.app.close();
  });
});

describe("stopping subagents", () => {
  it("ends a parent waiting for its children within the request, and them with it", async () => {
    const f = await fixture();
    const said = await f.say(
      [
        runAgent({ description: "Lang", task: "/hold" }),
        runAgent({ description: "Länger", task: "/hold" })
      ].join("\n")
    );
    await f.until(said.runId, "waiting_for_subagents");
    const children = await f.children(said.runId);
    expect(children).toHaveLength(2);
    // It waits with no lease and no job.
    await waitUntil(
      async () => (await f.openJobs([said.runId])).length === 0,
      "the waiting parent holds no job"
    );

    const stopped = await f.app.call("conversations.runs.cancel", {
      params: { conversationId: said.conversationId, runId: said.runId },
      payload: { reason: "user_requested" }
    });
    expect(stopped.statusCode, stopped.body).toBe(200);
    expect((await f.agentRun(said.runId)).status).toBe("cancelled");
    model.release();
    for (const child of children) await f.until(child.subagentRunId, "cancelled");
    // A worker ends a cancelled run's job just after the run, so this waits rather than reads.
    await waitUntil(
      async () =>
        (await f.openJobs([said.runId, ...children.map((child) => child.subagentRunId)])).length ===
        0,
      "no job of the parent or its children is left"
    );
    await f.app.close();
  });

  it("ends one child from its thread, and the parent goes on with the other", async () => {
    const f = await fixture();
    const said = await f.say(
      [
        runAgent({ description: "Stoppen", task: "/hold" }),
        runAgent({ description: "Weiter", task: "Keep going." })
      ].join("\n")
    );
    await waitUntil(async () => (await f.children(said.runId)).length === 2, "both started");
    const [held, other] = await f.children(said.runId);
    const stopped = await f.app.call("conversations.runs.cancel", {
      params: { conversationId: required(held).threadId, runId: required(held).subagentRunId },
      payload: { reason: "user_requested" }
    });
    expect(stopped.statusCode, stopped.body).toBe(200);
    model.release();
    await f.until(required(held).subagentRunId, "cancelled");
    await f.until(required(other).subagentRunId, "completed");
    await f.until(said.runId, "completed");

    const answer = required(
      (await f.events(said.runId)).filter((event) => event.type === "message_completed").at(-1)
    );
    expect(JSON.stringify(answer)).toContain("cancelled");
    expect(JSON.stringify(answer)).toContain("I received: Keep going.");
    await f.app.close();
  });
});

/**
 * An instance whose agent starts subagents on chosen models (CR-3m): `test_agent` runs on
 * `large` and offers `small`; `alpha` runs on `small` and offers `large`; `zeta` offers only
 * `large`; `outsider` is listed only through `"*"`. `other` is a binding no agent offers.
 */
async function modelFixture(subagentNames: string[] | "*") {
  const f = await fixture([], false, [
    { id: "large", providerId: "local", model: "local", label: "Large 5.5" },
    { id: "small", providerId: "local", model: "local", label: "Small 5.5" },
    { id: "other", providerId: "local", model: "local", label: "Other 5.5" }
  ]);
  const agent = (name: string, displayName: string, extra: Record<string, unknown>) => ({
    type: "upsert" as const,
    kind: "agent",
    name,
    config: {
      name,
      displayName,
      instructions: "Work.",
      toolNames: [change.name],
      initialPrompts: [],
      ...extra
    }
  });
  await applyAtCurrentRevisions(f.app.stores.configAssets, {
    clientInstanceId: f.clientInstanceId,
    mutations: [
      agent("test_agent", "Test Agent", {
        toolNames: ["run_agent", change.name],
        modelBindingId: "large",
        userSelectableModelBindingIds: ["small"],
        subagentNames
      }),
      agent("alpha", "Alpha", {
        description: "Sorts receipts.",
        modelBindingId: "small",
        userSelectableModelBindingIds: ["large"]
      }),
      agent("zeta", "Zeta", { modelBindingId: "large" }),
      agent("outsider", "Outsider", { modelBindingId: "large" })
    ]
  });
  return f;
}

/** The `run_agent` tool a model request offered, as the model read it. */
function runAgentToolOf(request: ModelAdapterRequest) {
  const tool = required(request.tools.find((candidate) => candidate.name === "run_agent"));
  return z
    .object({
      properties: z.object({
        agent: z.object({ enum: z.array(z.string()), description: z.string() }),
        model: z.object({ enum: z.array(z.string()), description: z.string() })
      })
    })
    .parse("inputJsonSchema" in tool ? tool.inputJsonSchema : undefined).properties;
}

describe("the model of a subagent (CR-3m)", () => {
  it("lists the agents and models the person may name, and runs each child on its binding", async () => {
    const f = await modelFixture(["zeta", "alpha"]);
    const message = [
      runAgent({ description: "Klein", task: "Task small.", agent: "alpha", model: "large" }),
      runAgent({ description: "Eigen", task: "Task own default.", agent: "alpha" }),
      runAgent({ description: "Kopie", task: "Task copy." }),
      runAgent({ description: "Falsch", task: "Task wrong.", agent: "zeta", model: "small" }),
      runAgent({ description: "Fremd", task: "Task other.", model: "other" })
    ].join("\n");
    const said = await f.say(message);
    await f.until(said.runId, "completed");

    // The schema: the run's own agent first, then by name; models by id; `other` nowhere.
    const tool = runAgentToolOf(required(f.requestsFor(message)[0]));
    expect(tool.agent.enum).toEqual(["test_agent", "alpha", "zeta"]);
    expect(tool.model.enum).toEqual(["large", "small"]);

    // A chosen model runs the child on it. Without one a named agent runs on its own default
    // and a copy of the parent on the parent's model.
    const children = await f.children(said.runId);
    expect(children.map((child) => child.description)).toEqual(["Klein", "Eigen", "Kopie"]);
    const [chosen, ownDefault, copy] = children.map((child) => child.subagentRunId);
    expect(await f.agentRun(required(chosen))).toMatchObject({ modelBindingId: "large" });

    // A binding outside the child agent's offer is refused and starts nothing.
    const failures = (await f.events(said.runId)).flatMap((event) =>
      event.type === "tool_call_failed" ? [JSON.stringify(event)] : []
    );
    expect(failures.filter((failure) => failure.includes("model_not_available"))).toHaveLength(2);

    // The child's usage records its binding.
    const usage = await f.app.stores.usage.listModelUsageEvents({
      clientInstanceId: f.clientInstanceId
    });
    const bindingsOf = (runId: string | undefined) => [
      ...new Set(usage.filter((event) => event.agentRunId === runId).map((e) => e.bindingId))
    ];
    expect(bindingsOf(chosen)).toEqual(["large"]);
    expect(bindingsOf(ownDefault)).toEqual(["small"]);
    expect(bindingsOf(copy)).toEqual(["large"]);

    // The panel's list names the agent and its model as a person reads them.
    const listed = await f.subagents(said.conversationId);
    expect(listed.find((item) => item.description === "Klein")).toMatchObject({
      agentName: "alpha",
      agentDisplayName: "Alpha",
      model: { model: "local", label: "Large 5.5" }
    });
    await f.app.close();
  });

  it("lists every agent the person may use for '*' and starts one of them", async () => {
    const f = await modelFixture("*");
    const message = runAgent({ description: "Außen", task: "Task outside.", agent: "outsider" });
    const said = await f.say(message);
    await f.until(said.runId, "completed");
    const tool = runAgentToolOf(required(f.requestsFor(message)[0]));
    expect(tool.agent.enum).toEqual(["test_agent", "alpha", "outsider", "zeta"]);
    expect((await f.children(said.runId)).map((child) => child.description)).toEqual(["Außen"]);
    await f.app.close();
  });
});
